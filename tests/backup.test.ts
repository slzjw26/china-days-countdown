import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs, { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EventRepository } from "../src/lib/repository";
import { MemoryStore } from "./support";
import { applyBackup, exportBackup, parseBackup, previewBackup } from "../src/lib/backup";
import { readBackupFile, writeBackupFile } from "../src/lib/backup-files";

const event = {
  id: "sample",
  title: "家庭出游",
  mode: "workday" as const,
  targetDate: "2026-09-25",
  includeToday: false,
  includeTarget: true,
  notes: "行程\n🚄",
  excludedDates: [{ date: "2026-09-20", reason: "个人安排" }],
};
const other = { ...event, id: "other", title: "项目交付", mode: "calendar" as const };
const backup = { format: "china-days-countdown", version: 1, events: [event, other], pinnedId: "sample" };

test("export only includes portable, validated records and the active pin", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  await repo.save(event);
  await repo.setPinned(event.id);
  await store.setItem("holiday:2026", "cache");
  await store.setItem("settings:menu-enabled", "true");
  const text = await exportBackup(store);
  assert.deepEqual(JSON.parse(text), { ...backup, events: [event] });
  await repo.setPinned("deleted");
  assert.equal(JSON.parse(await exportBackup(store)).pinnedId, undefined);
  await store.setItem("event:corrupt", "?");
  await assert.rejects(exportBackup(store), /无法读取/);
});

test("unsupported versions, duplicate IDs, invalid pins or invalid event data reject the whole input", () => {
  for (const payload of [
    null,
    {},
    { ...backup, format: "wrong" },
    { ...backup, version: 2 },
    { ...backup, pinnedId: "absent" },
    { ...backup, events: [event, event] },
    { ...backup, events: [event, { ...other, targetDate: "2026-02-30" }] },
    { ...backup, events: [{ ...event, excludedDates: [{ date: "invalid" }] }] },
    { ...backup, events: [{ ...event, notes: 9 }] },
  ])
    assert.throws(() => parseBackup(JSON.stringify(payload)));
  assert.throws(() => parseBackup('{"private":"invalid'), /JSON/);
});

test("preview is read-only, then import restores the pin, notes, exclusions and settings without duplication", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  const source = parseBackup(JSON.stringify(backup));
  const preview = await previewBackup(store, source);
  assert.deepEqual(
    preview.rows.map((row) => row.kind),
    ["new", "new"],
  );
  assert.deepEqual(await store.allItems(), {});
  assert.equal(await applyBackup(store, preview), 2);
  assert.equal(await repo.getPinned(), event.id);
  assert.deepEqual(
    (await repo.list()).events.sort((a, b) => a.id.localeCompare(b.id)),
    [other, event],
  );
  const again = await previewBackup(store, source);
  assert.deepEqual(
    again.rows.map((row) => row.kind),
    ["duplicate", "duplicate"],
  );
  assert.equal(await applyBackup(store, again), 0);
});

test("only selected conflicts become copies, and retrying never overwrites the local pin or duplicates the copy", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  await repo.save({ ...event, notes: "新备注" });
  await repo.save({ ...other, includeToday: true });
  await repo.setPinned(other.id);
  const source = parseBackup(JSON.stringify(backup));
  const before = await store.allItems();
  const preview = await previewBackup(store, source);
  assert.deepEqual(
    preview.rows.map((r) => r.kind),
    ["conflict", "conflict"],
  );
  assert.equal(await applyBackup(store, preview), 0);
  assert.deepEqual(await store.allItems(), before);
  const copies = new Set([event.id]);
  assert.equal(await applyBackup(store, preview, copies), 1);
  const events = (await repo.list()).events;
  const copy = events.find((e) => e.id !== event.id && e.id !== other.id);
  assert.ok(copy);
  assert.deepEqual(copy, { ...event, id: copy.id, title: "家庭出游（副本）" });
  assert.equal(await repo.getPinned(), other.id);
  for (const [key, raw] of Object.entries(before)) assert.equal(await store.getItem(key), raw);
  assert.equal(await applyBackup(store, await previewBackup(store, source), copies), 0);
  assert.equal((await repo.list()).events.length, 3);
});

test("corrupt records stay occupied and a skipped conflict is never pinned as the incoming event", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  await store.setItem("event:sample", "{");
  const source = parseBackup(JSON.stringify(backup));
  const preview = await previewBackup(store, source);
  assert.equal(preview.rows[0].kind, "conflict");
  assert.equal(await applyBackup(store, preview), 1);
  assert.equal(await repo.getPinned(), undefined);
  assert.equal(await store.getItem("event:sample"), "{");
  await applyBackup(store, await previewBackup(store, source), new Set([event.id]));
  const pin = await repo.getPinned();
  assert.ok(pin && pin !== event.id);
  assert.equal((await repo.list()).events.find((e) => e.id === pin)?.notes, event.notes);
  assert.equal(await store.getItem("event:sample"), "{");
});

test("a new local collision after preview aborts before writing anything", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  const preview = await previewBackup(store, parseBackup(JSON.stringify(backup)));
  await repo.save({ ...other, title: "本机刚创建" });
  const before = await store.allItems();
  await assert.rejects(applyBackup(store, preview), /重新预览/);
  assert.deepEqual(await store.allItems(), before);
});

test("after an interrupted save, retry skips copies already written and finishes the remaining pin", async () => {
  class Interrupted extends MemoryStore {
    failed = false;
    override async setItem(key: string, value: string) {
      if (!this.failed && key === "event:other") {
        this.failed = true;
        throw new Error("中断");
      }
      return super.setItem(key, value);
    }
  }
  const store = new Interrupted(),
    repo = new EventRepository(store);
  await repo.save({ ...event, title: "本机行程" });
  const source = parseBackup(JSON.stringify(backup));
  await assert.rejects(applyBackup(store, await previewBackup(store, source), new Set(["sample"])), /中断/);
  assert.equal((await repo.list()).events.length, 2);
  assert.equal(await repo.getPinned(), undefined);
  const retry = await previewBackup(store, source);
  assert.equal(retry.rows[0].kind, "duplicate");
  assert.equal(await applyBackup(store, retry), 1);
  const events = (await repo.list()).events;
  assert.equal(events.length, 3);
  const pin = await repo.getPinned();
  assert.equal(events.find((e) => e.id === pin)?.title, "家庭出游（副本）");
});

test("a local JSON file round-trips UTF-8, uses private permissions and never replaces an existing backup", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "days-backup-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const text = JSON.stringify(backup);
  const now = new Date("2026-09-14T07:00:00Z");
  const file = writeBackupFile(folder, text, now);
  assert.equal(statSync(file).mode & 0o077, 0);
  assert.equal(readBackupFile(file), text);
  assert.throws(() => writeBackupFile(folder, "{}", now));
  assert.equal(readFileSync(file, "utf8"), text);
  assert.throws(() => readBackupFile(folder));
  const huge = join(folder, "huge.json");
  writeFileSync(huge, "");
  truncateSync(huge, 11 * 1024 * 1024);
  assert.throws(() => readBackupFile(huge), /10 MiB/);
});

test("invalid local pins cannot take precedence over the restored pin", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  await repo.setPinned(other.id);
  const source = parseBackup(JSON.stringify(backup));
  await applyBackup(store, await previewBackup(store, source));
  assert.equal(await repo.getPinned(), event.id);
});

test("an edited local copy is preserved on the next transfer", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  await repo.save({ ...event, title: "原件" });
  const source = parseBackup(JSON.stringify(backup));
  await applyBackup(store, await previewBackup(store, source), new Set([event.id]));
  const pin = await repo.getPinned();
  const prior = (await repo.list()).events.find((e) => e.id === pin)!;
  await repo.save({ ...prior, notes: "本机修改" });
  await applyBackup(store, await previewBackup(store, source), new Set([event.id]));
  const { events } = await repo.list();
  assert.equal(events.length, 4);
  assert.equal(events.find((e) => e.id === prior.id)?.notes, "本机修改");
  assert.equal(await repo.getPinned(), prior.id);
});

test("reimport finds the unchanged copy even after an earlier edited copy was removed", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  await repo.save({ ...event, title: "本机原件" });
  const source = parseBackup(JSON.stringify({ ...backup, events: [event] }));
  const copies = new Set([event.id]);
  const first = await previewBackup(store, source);
  await applyBackup(store, first, copies);
  await repo.save({ ...first.rows[0].target, notes: "本机修改" });
  const second = await previewBackup(store, source);
  await applyBackup(store, second, copies);
  await repo.remove(first.rows[0].target.id);
  await repo.setPinned(undefined);

  const retry = await previewBackup(store, source);
  assert.equal(retry.rows[0].kind, "duplicate");
  assert.equal(retry.rows[0].target.id, second.rows[0].target.id);
  assert.equal(await applyBackup(store, retry, copies), 0);
  assert.equal(await repo.getPinned(), second.rows[0].target.id);
  assert.equal((await repo.list()).events.length, 2);
});

test("an unavailable hash implementation aborts conflict preview without touching data", async (t) => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  await repo.save({ ...event, notes: "本机" });
  const before = await store.allItems();
  t.mock.method(crypto, "createHash", () => {
    throw new Error("unsupported");
  });
  await assert.rejects(previewBackup(store, backup), /当前环境/);
  assert.deepEqual(await store.allItems(), before);
});

test("an interrupted or silently truncated export cannot appear successful", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "days-backup-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const text = JSON.stringify(backup);
  for (const count of [0, Buffer.byteLength(text), Number.NaN, -1]) {
    const write = t.mock.method(fs, "writeSync", () => count);
    assert.throws(() => writeBackupFile(folder, text), /写入|校验/);
    write.mock.restore();
    assert.deepEqual(readdirSync(folder), []);
  }
});

test("a failed import cannot revive the deleted event's stale pin", async () => {
  class Interrupted extends MemoryStore {
    override async setItem(key: string, value: string) {
      if (key === "event:other") throw new Error("interrupted");
      return super.setItem(key, value);
    }
  }
  const store = new Interrupted(),
    repo = new EventRepository(store);
  await repo.setPinned(event.id);
  const preview = await previewBackup(store, { ...backup, pinnedId: other.id });
  await assert.rejects(applyBackup(store, preview), /interrupted/);
  assert.equal(await repo.getPinned(), undefined);
});

test("a pin or same-ID edit after preview cancels the selected imports", async () => {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  await repo.save({ ...event, notes: "original" });
  const source = parseBackup(JSON.stringify(backup));
  const preview = await previewBackup(store, source);
  await repo.save({ ...event, notes: "edited" });
  await assert.rejects(applyBackup(store, preview, new Set([event.id])), /重新预览/);
  const afterEdit = await previewBackup(store, source);
  await repo.setPinned(event.id);
  await assert.rejects(applyBackup(store, afterEdit, new Set([event.id])), /重新预览/);
  assert.equal((await repo.list()).events.length, 1);
  assert.equal(await repo.getPinned(), event.id);
});

test("a write that reports success without storing the item is detected", async () => {
  class Missing extends MemoryStore {
    override async setItem(key: string, value: string) {
      if (key === "event:other") return;
      await super.setItem(key, value);
    }
  }
  const store = new Missing(),
    repo = new EventRepository(store);
  const source = parseBackup(JSON.stringify(backup));
  await assert.rejects(applyBackup(store, await previewBackup(store, source)), /写入/);
  assert.equal(await repo.getPinned(), undefined);
  assert.deepEqual(
    (await previewBackup(store, source)).rows.map((row) => row.kind),
    ["duplicate", "new"],
  );
});

test("invalid UTF-8 cannot silently replace the contents of the event notes", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "days-backup-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "invalid.json");
  const body = Buffer.from(JSON.stringify(backup));
  body[body.indexOf("行程")] = 0xff;
  writeFileSync(file, body);
  assert.throws(() => readBackupFile(file), /UTF-8/);
});

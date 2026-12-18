import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCachedSnapshot, loadSnapshot, menuTitle, type CountdownRow } from "../src/lib/snapshot";
import { countdownText, countdownTone, eventKeywords, featuredRows } from "../src/lib/overview";
import { EventRepository } from "../src/lib/repository";
import { MemoryStore } from "./support";

const today = "2026-09-14";
const item: CountdownRow = {
  event: {
    id: "event",
    title: "项目交付",
    targetDate: "2026-09-25",
    mode: "workday",
    includeToday: false,
    includeTarget: true,
  },
  remaining: 7,
  naturalDays: 11,
  estimated: false,
  expired: false,
};

test("compact menu never exposes the title and preserves warnings and units", () => {
  assert.equal(menuTitle(item, today, true), "7 工作日");
  assert.equal(menuTitle({ ...item, estimated: true }, today, true), "≈ 7 工作日");
  assert.match(menuTitle({ ...item, warning: "更新失败" }, today, true), /^7 工作日 ⚠/);
  assert.equal(menuTitle({ ...item, expired: true }, today, true), "已过期");
  assert.equal(menuTitle({ ...item, error: "计算失败" }, today, true), "日期超限");
  assert.equal(menuTitle({ ...item, event: { ...item.event, mode: "calendar" } }, today, true), "7 天");
  assert.equal(menuTitle(item, today, false), "项目交付 · 7 工作日");
});

test("menu style survives reload without changing visibility or pin selection", async () => {
  const store = new MemoryStore();
  const repo = new EventRepository(store);
  await repo.save({ ...item.event, mode: "calendar" });
  await repo.setPinned("event");
  const read = () => loadSnapshot(store, "Asia/Shanghai", false, new Date("2026-09-14T12:00Z"));
  assert.equal((await read()).menuCompact, false);
  await store.setItem("settings:menu-compact", "true");
  const data = await read();
  assert.equal(data.menuCompact, true);
  assert.equal(data.menuEnabled, false);
  assert.equal(data.pinnedId, "event");
});

async function example() {
  const store = new MemoryStore(),
    repo = new EventRepository(store);
  for (const [id, targetDate] of [
    ["old", "2026-09-13"],
    ["a", "2026-09-15"],
    ["b", "2026-09-16"],
    ["c", "2026-09-17"],
    ["d", "2026-09-25"],
  ])
    await repo.save({ ...item.event, mode: "calendar", id, targetDate });
  return loadSnapshot(store, "Asia/Shanghai", false, new Date("2026-09-14T12:00Z"));
}

test("the shared headline prioritizes the pin, even if overdue, then up to two upcoming items", async () => {
  const data = await example();
  const shown = (pinnedId?: string) => featuredRows({ ...data, pinnedId }).map((r) => r.event.id);
  assert.deepEqual(shown("d"), ["d", "a", "b"]);
  assert.deepEqual(shown("a"), ["a", "b", "c"]);
  assert.deepEqual(shown("old"), ["old", "a", "b"]);
  assert.deepEqual(shown("deleted"), ["a", "b", "c"]);
  assert.deepEqual(shown(), ["a", "b", "c"]);
  assert.deepEqual(featuredRows({ ...data, rows: [data.rows[0]] }), []);
});

test("today and a future target with zero workdays look distinct, without hiding counted today", () => {
  const due = { ...item, event: { ...item.event, targetDate: today }, remaining: 0 };
  assert.equal(countdownText(due, today), "今天到期");
  assert.equal(countdownText({ ...due, remaining: 1 }, today), "今天到期 · 1 工作日");
  assert.equal(countdownText({ ...item, remaining: 0 }, today), "0 工作日");
  assert.equal(countdownTone(item, today), "normal");
  assert.equal(countdownTone({ ...item, estimated: true }, today), "warning");
  assert.equal(countdownTone({ ...item, expired: true }, today), "expired");
  assert.equal(countdownTone(due, today), "soon");
  assert.equal(countdownTone({ ...item, event: { ...item.event, targetDate: "2026-09-16" } }, today), "soon");
  assert.equal(countdownTone({ ...item, event: { ...item.event, targetDate: "2026-09-18" } }, today), "normal");
  const keywords = eventKeywords(item.event);
  for (const term of ["2026-09-25", "09/25", "周五", "工作日"]) assert.ok(keywords.includes(term));
});

test("cache-only launch never downloads or records a failed attempt", async () => {
  const store = new MemoryStore();
  await new EventRepository(store).save(item.event);
  const before = await store.allItems();
  const data = await loadCachedSnapshot(store, "Asia/Shanghai", new Date("2026-09-14T12:00Z"));
  assert.ok(data.rows[0].estimated);
  assert.equal(data.rows[0].remaining, 9);
  assert.deepEqual(await store.allItems(), before);
});

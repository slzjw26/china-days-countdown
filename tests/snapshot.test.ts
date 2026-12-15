import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSnapshot, menuTitle, type Snapshot } from "../src/lib/snapshot";
import { EventRepository } from "../src/lib/repository";
import { MemoryStore } from "./support";
import type { HolidayData } from "../src/lib/holidays";

const now = new Date("2026-09-14T00:00:00Z");
const event = {
  id: "trip",
  title: "旅行",
  targetDate: "2026-09-25",
  mode: "workday" as const,
  includeToday: false,
  includeTarget: true,
};

test("snapshot combines persisted events and holiday rules into list and menu values", async () => {
  const store = new MemoryStore();
  await new EventRepository(store).save(event);
  const snapshot = await loadSnapshot(store, "Asia/Shanghai", false, now, async () => ({
    year: 2026,
    papers: ["notice"],
    days: [
      { date: "2026-09-20", name: "补班", isOffDay: false },
      { date: "2026-09-25", name: "中秋节", isOffDay: true },
    ],
  }));
  assert.equal(snapshot.rows[0].remaining, 9);
  assert.equal(snapshot.rows[0].naturalDays, 11);
  assert.equal(snapshot.rows[0].estimated, false);
  assert.equal(menuTitle(snapshot.rows[0]), "旅行 · 9 工作日");
});

test("offline workday result is visibly estimated in both row and menu", async () => {
  const store = new MemoryStore();
  await new EventRepository(store).save(event);
  const snapshot = await loadSnapshot(store, "Asia/Shanghai", false, now, async () => {
    throw new Error("offline");
  });
  assert.equal(snapshot.rows[0].estimated, true);
  assert.match(snapshot.rows[0].warning ?? "", /估算/);
  assert.match(menuTitle(snapshot.rows[0]), /≈/);
});

test("calendar and expired events need no holiday download", async () => {
  const store = new MemoryStore();
  const repo = new EventRepository(store);
  await repo.save({ ...event, id: "past", targetDate: "2026-09-01" });
  await repo.save({ ...event, id: "natural", mode: "calendar" });
  let requests = 0;
  const snapshot = await loadSnapshot(store, "Asia/Shanghai", false, now, async () => {
    requests++;
    throw new Error("unexpected network");
  });
  assert.equal(requests, 0);
  assert.equal(snapshot.rows[0].expired, true);
  assert.equal(snapshot.rows[0].remaining, 0);
  assert.match(menuTitle(snapshot.rows[0]), /已过期/);
  assert.equal(snapshot.rows[1].remaining, 11);
});

test("one unsupported range cannot break other events", async () => {
  const store = new MemoryStore();
  const repo = new EventRepository(store);
  await repo.save({ ...event, mode: "calendar" });
  await repo.save({ ...event, id: "far", targetDate: "2099-01-01" });
  const snapshot = await loadSnapshot(store, "Asia/Shanghai", false, now);
  assert.equal(snapshot.rows[0].remaining, 11);
  assert.ok(snapshot.rows[1].error);
  assert.match(menuTitle(snapshot.rows[1]), /日期超限/);
});

// Keep the download pending while another reader observes the local snapshot.
function pendingHolidayRequest() {
  const years: number[] = [];
  let finish!: (value: HolidayData) => void;
  let started!: () => void;
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  const response = new Promise<HolidayData>((resolve) => {
    finish = resolve;
  });
  const fetcher = async (year: number) => {
    years.push(year);
    started();
    return response;
  };
  return { years, requested, finish, fetcher };
}

test("manual refresh keeps the local archive visible while the holiday request is pending", async () => {
  const store = new MemoryStore();
  await new EventRepository(store).save(event);
  await store.setItem(
    "holiday:2026",
    JSON.stringify({
      fetchedAt: now.getTime() - 2 * 86_400_000,
      data: { year: 2026, papers: ["notice"], days: [{ date: "2026-09-25", name: "中秋节", isOffDay: true }] },
    }),
  );
  let cached: Snapshot | undefined;
  const { requested, finish, fetcher } = pendingHolidayRequest();
  const loading = loadSnapshot(store, "Asia/Shanghai", true, now, fetcher, (value) => {
    cached = value;
  });
  await requested;
  assert.ok(cached, "cached countdown must appear while the network promise is still pending");
  assert.equal(cached.rows[0].remaining, 8);
  assert.equal(cached.rows[0].estimated, false);
  assert.equal(cached.rows[0].warning, undefined, "archive age alone must not imply stale holiday rules");
  finish({
    year: 2026,
    papers: ["notice"],
    days: [
      { date: "2026-09-25", name: "中秋节", isOffDay: true },
      { date: "2026-09-20", name: "调休补班", isOffDay: false },
    ],
  });
  assert.equal((await loading).rows[0].remaining, 9);
});

test("without holiday cache the first local result is estimated and remains readable offline", async () => {
  const store = new MemoryStore();
  await new EventRepository(store).save(event);
  const calls: string[] = [];
  let cached: Snapshot | undefined;
  const result = await loadSnapshot(
    store,
    "Asia/Shanghai",
    false,
    now,
    async () => {
      calls.push("download");
      throw new Error("offline");
    },
    (value) => {
      calls.push("local");
      cached = value;
    },
  );
  assert.deepEqual(calls, ["local", "download"]);
  assert.ok(cached);
  assert.equal(cached.rows[0].estimated, true);
  assert.match(cached.rows[0].warning ?? "", /估算/);
  assert.equal(result.rows[0].estimated, true);
  assert.equal(result.rows[0].remaining, 9);
});

test("overlapping snapshots show a local estimate then share the first year's download", async () => {
  const store = new MemoryStore();
  await new EventRepository(store).save(event);
  const { years, requested, finish, fetcher } = pendingHolidayRequest();
  const first = loadSnapshot(store, "Asia/Shanghai", false, now, fetcher);
  await requested;

  let cached: Snapshot | undefined;
  const second = loadSnapshot(store, "Asia/Shanghai", false, now, fetcher, (value) => {
    cached = value;
  });
  // Drain local storage reads before releasing the first request.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(cached, "the second reader must see the local estimate while the request is pending");
  assert.equal(cached.rows[0].estimated, true);
  assert.equal(cached.rows[0].remaining, 9);

  finish({
    year: 2026,
    papers: ["notice"],
    days: [{ date: "2026-09-25", name: "中秋节", isOffDay: true }],
  });
  const results = await Promise.all([first, second]);
  assert.deepEqual(years, [2026]);
  for (const result of results) {
    assert.equal(result.rows[0].remaining, 8);
    assert.equal(result.rows[0].estimated, false);
    assert.equal(result.rows[0].warning, undefined);
  }
});

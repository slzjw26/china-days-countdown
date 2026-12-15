import { test } from "node:test";
import assert from "node:assert/strict";
import { loadCalendar, parseHolidayData, calendarWarning } from "../src/lib/holidays";
import { MemoryStore } from "./support";

const bulletin = (year = 2026) => ({
  year,
  papers: ["https://www.gov.cn/holiday-notice"],
  days: [{ date: `${year}-09-20`, name: "调休", isOffDay: false }],
});
const now = Date.parse("2026-09-14T00:00:00Z");

test("published annual archives remain local across years without automatic downloads", async () => {
  const store = new MemoryStore();
  const first = await loadCalendar([2026], store, async () => bulletin(), now);
  assert.equal(first.days.get("2026-09-20"), false);
  assert.deepEqual(first.missingYears, []);
  let requests = 0;
  const cached = await loadCalendar(
    [2026],
    store,
    async () => {
      requests++;
      return bulletin();
    },
    now + 3 * 365 * 86_400_000,
  );
  assert.equal(requests, 0);
  assert.equal(cached.days.get("2026-09-20"), false);
  assert.deepEqual(cached.staleYears, []);
});

test("simultaneous first reads share one download and cache-only reads never wait for it", async () => {
  const store = new MemoryStore();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  const fetcher = async () => {
    calls++;
    await pending;
    return bulletin();
  };
  const first = loadCalendar([2026], store, fetcher, now);
  const second = loadCalendar([2026], store, fetcher, now);
  await new Promise((resolve) => setImmediate(resolve));
  const local = await loadCalendar([2026], store, fetcher, now, false, true);
  assert.deepEqual(local.missingYears, [2026]);
  assert.equal(await store.getItem("holiday-attempt:2026"), undefined, "an interrupted request must stay retryable");
  finish();
  const results = await Promise.all([first, second]);
  assert.equal(calls, 1);
  for (const result of results) assert.equal(result.bulletins[2026].state, "ready");
});

test("late responses cannot undo a newer archive saved by another command", async () => {
  for (const response of ["offline", "empty", "old"]) {
    const store = new MemoryStore();
    // Simulate independent Raycast runtimes with distinct stores backed by the same storage.
    const other = Object.create(store) as MemoryStore;
    if (response !== "empty") await loadCalendar([2026], store, async () => bulletin(), now);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const slow = loadCalendar(
      [2026],
      store,
      async () => {
        await pending;
        if (response === "offline") throw new Error("offline");
        return response === "empty" ? { year: 2026, papers: [], days: [] } : bulletin();
      },
      now + 1,
      response !== "empty",
    );
    await new Promise((resolve) => setImmediate(resolve));
    const newer = { ...bulletin(), days: [{ date: "2026-09-25", name: "中秋节", isOffDay: true }] };
    await loadCalendar([2026], other, async () => newer, now + 2, true);
    finish();
    const late = await slow;
    const reopened = await loadCalendar([2026], store, undefined, now + 3, false, true);
    for (const result of [late, reopened]) {
      assert.equal(result.bulletins[2026].state, "ready", response);
      assert.equal(result.bulletins[2026].fetchedAt, now + 2);
      assert.equal(result.days.get("2026-09-25"), true);
      assert.equal(result.days.has("2026-09-20"), false);
    }
  }
});

test("failed refresh preserves last known data and marks it stale", async () => {
  const store = new MemoryStore();
  await loadCalendar([2026], store, async () => bulletin(), now);
  const result = await loadCalendar(
    [2026],
    store,
    async () => {
      throw new Error("offline");
    },
    now + 86_400_001,
    true,
  );
  assert.equal(result.days.get("2026-09-20"), false);
  assert.deepEqual(result.staleYears, [2026]);
  assert.deepEqual(result.missingYears, []);
});

test("force refresh bypasses fresh cache and changed data replaces old days", async () => {
  const store = new MemoryStore();
  await loadCalendar([2026], store, async () => bulletin(), now);
  const result = await loadCalendar(
    [2026],
    store,
    async () => ({ ...bulletin(), days: [{ date: "2026-09-25", name: "中秋节", isOffDay: true }] }),
    now + 1,
    true,
  );
  assert.equal(result.days.has("2026-09-20"), false);
  assert.equal(result.days.get("2026-09-25"), true);
});

test("empty announcements and network failure mean estimated, never confirmed", async () => {
  const empty = await loadCalendar([2027], new MemoryStore(), async () => ({ year: 2027, papers: [], days: [] }), now);
  assert.deepEqual(empty.missingYears, [2027]);
  const offline = await loadCalendar(
    [2026],
    new MemoryStore(),
    async () => {
      throw new Error("offline");
    },
    now,
  );
  assert.deepEqual(offline.missingYears, [2026]);
  assert.match(calendarWarning(offline, [2026]) ?? "", /估算/);
  assert.equal(calendarWarning(offline, []), undefined);
});

test("does not replace known bulletin with empty or corrupt upstream data", async () => {
  for (const bad of [
    { year: 2026, papers: [], days: [] },
    { ...bulletin(), days: [{ date: "2026-09-20", name: "bad", isOffDay: "false" }] },
  ]) {
    const store = new MemoryStore();
    await loadCalendar([2026], store, async () => bulletin(), now);
    const result = await loadCalendar([2026], store, async () => bad, now + 1, true);
    assert.equal(result.days.get("2026-09-20"), false);
    assert.deepEqual(result.staleYears, [2026]);
  }
});

test("merges next year's December changes after older bulletin regardless of request order", async () => {
  const result = await loadCalendar(
    [2027, 2026],
    new MemoryStore(),
    async (year) => ({
      year,
      papers: ["notice"],
      days: [{ date: "2026-12-31", name: "元旦", isOffDay: year === 2027 }],
    }),
    now,
  );
  assert.equal(result.days.get("2026-12-31"), true);
});

test("rejects wrong year, invalid date, conflicting duplicates and invalid types", () => {
  for (const data of [
    null,
    { ...bulletin(), year: 2025 },
    { ...bulletin(), papers: "bad" },
    { ...bulletin(), days: [{ date: "2026-02-30", name: "bad", isOffDay: true }] },
    { ...bulletin(), days: [{ date: "2024-12-31", name: "bad", isOffDay: true }] },
    { ...bulletin(), days: [bulletin().days[0], { ...bulletin().days[0], isOffDay: true }] },
  ]) {
    assert.throws(() => parseHolidayData(data, 2026));
  }
});

test("corrupt cache is recoverable without blocking other years", async () => {
  const store = new MemoryStore();
  await store.setItem("holiday:2026", "not json");
  const result = await loadCalendar(
    [2026, 2027],
    store,
    async (year) => (year === 2026 ? bulletin() : { year, papers: [], days: [] }),
    now,
  );
  assert.equal(result.days.get("2026-09-20"), false);
  assert.deepEqual(result.missingYears, [2027]);
});

test("failed manual refresh remains visible on the next cached read", async () => {
  const store = new MemoryStore();
  await loadCalendar([2026], store, async () => bulletin(), now);
  await loadCalendar(
    [2026],
    store,
    async () => {
      throw new Error("offline");
    },
    now + 1,
    true,
  );
  const reopened = await loadCalendar(
    [2026],
    store,
    async () => {
      throw new Error("offline");
    },
    now + 2,
  );
  assert.deepEqual(reopened.staleYears, [2026]);
  const recovered = await loadCalendar([2026], store, async () => bulletin(), now + 3, true);
  assert.deepEqual(recovered.staleYears, []);
});

test("HTTP downloader falls back after bad primary data and validates mirror payload", async () => {
  const { fetchHolidayYear } = await import("../src/lib/holidays");
  const requested: string[] = [];
  const data = await fetchHolidayYear(2026, async (url: string) => {
    requested.push(url);
    return JSON.stringify(requested.length === 1 ? { ...bulletin(), year: 2025 } : bulletin());
  });
  assert.equal(data.days[0].isOffDay, false);
  assert.deepEqual(requested, [
    "https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json",
    "https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2026.json",
  ]);
});

test("HTTP downloader rejects both unavailable sources", async () => {
  const { fetchHolidayYear } = await import("../src/lib/holidays");
  await assert.rejects(
    fetchHolidayYear(2027, async () => {
      throw new Error("HTTP 404");
    }),
    /2027/,
  );
});

test("missing years retry at most daily, with manual refresh bypassing the limit", async () => {
  for (const empty of [false, true]) {
    const store = new MemoryStore();
    let calls = 0;
    const fetcher = async (year: number) => {
      calls++;
      if (!empty) throw new Error("offline");
      return { year, papers: [], days: [] };
    };
    await loadCalendar([2027], store, fetcher, now);
    const again = await loadCalendar([2027], store, fetcher, now + 1000);
    assert.equal(calls, 1);
    assert.deepEqual(again.missingYears, [2027]);
    await loadCalendar([2027], store, fetcher, now + 2000, true);
    assert.equal(calls, 2);
    await loadCalendar([2027], store, fetcher, now + 86_400_001 + 2000);
    assert.equal(calls, 3);
  }
});

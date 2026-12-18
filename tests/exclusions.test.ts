import { test } from "node:test";
import assert from "node:assert/strict";
import { countDays } from "../src/lib/dates";
import { validateEvent, type CountdownEvent } from "../src/lib/model";
import { describeDay, dayAppearance } from "../src/lib/calendar";
import { emptyCalendar, type Calendar } from "../src/lib/holidays";
import { detailMarkdown } from "../src/lib/presentation";
import { EventRepository } from "../src/lib/repository";
import { loadSnapshot, menuTitle } from "../src/lib/snapshot";
import { MemoryStore } from "./support";

const base = {
  id: "leave",
  title: "休假",
  targetDate: "2026-09-25",
  mode: "workday" as const,
  includeToday: false,
  includeTarget: true,
};
const exclusions = [
  { date: "2026-09-14" }, // Today excluded by the boundary already.
  { date: "2026-09-19" }, // Ordinary Saturday.
  { date: "2026-09-20", reason: "请假" }, // Make-up Sunday.
  { date: "2026-09-21", reason: "个人安排" },
  { date: "2026-09-21" }, // Duplicate must not subtract twice.
  { date: "2026-09-25" }, // Holiday.
  { date: "2026-10-01" }, // Outside interval.
];
const days = new Map([
  ["2026-09-20", false],
  ["2026-09-25", true],
]);

test("only otherwise counted days are subtracted, once each", () => {
  assert.equal(countDays("2026-09-14", base.targetDate, { ...base, excludedDates: exclusions }, days), 7);
  assert.equal(
    countDays("2026-09-14", base.targetDate, { ...base, mode: "calendar", excludedDates: exclusions }, days),
    11,
  );
  assert.equal(countDays("2026-09-21", base.targetDate, { ...base, excludedDates: exclusions }, days), 3);
});

test("personal exclusions respect endpoints, same day, and expired events", () => {
  const options = { ...base, targetDate: "2026-09-21", excludedDates: [{ date: "2026-09-21" }] };
  assert.equal(countDays("2026-09-20", options.targetDate, options, days), 0);
  assert.equal(countDays("2026-09-20", options.targetDate, { ...options, includeTarget: false }, days), 0);
  assert.equal(countDays("2026-09-21", options.targetDate, { ...options, includeToday: true }, days), 0);
  assert.equal(countDays("2026-09-22", options.targetDate, options, days), 0);
});

test("event storage normalizes duplicate dates and preserves reasons through mode and target changes", async () => {
  const repo = new EventRepository(new MemoryStore());
  await repo.save({ ...base, excludedDates: exclusions });
  const saved = (await repo.list()).events[0];
  assert.equal(saved.excludedDates?.length, 6);
  assert.equal(saved.excludedDates?.find((entry) => entry.date === "2026-09-21")?.reason, "个人安排");
  await repo.save({ ...saved, mode: "calendar", targetDate: "2026-09-18" });
  assert.deepEqual((await repo.list()).events[0].excludedDates, saved.excludedDates);
  assert.equal(validateEvent(base).excludedDates, undefined);
  for (const invalid of [
    "2026-09-21",
    [{ date: "2026-02-30" }],
    [{ date: "2026-09-21", reason: 1 }],
    [{ date: "2026-09-21", reason: "字".repeat(201) }],
  ]) {
    assert.throws(() => validateEvent({ ...base, excludedDates: invalid }));
  }
});

test("calendar backgrounds distinguish rest and make-up days even without an event", () => {
  const calendar = emptyCalendar();
  calendar.days = days;
  calendar.bulletins[2026] = { state: "ready", papers: [], fetchedAt: 1 };
  const appearance = (date: string) => dayAppearance(date, describeDay(date, calendar, "2026-09-14"), "2026-09");
  assert.notEqual(appearance("2026-09-19").background, appearance("2026-09-21").background);
  assert.notEqual(appearance("2026-09-19").background, appearance("2026-09-25").background);
  assert.notEqual(appearance("2026-09-20").background, appearance("2026-09-21").background);
});

test("calendar explains excluded workdays, while natural days ignore personal exclusions", () => {
  const calendar = emptyCalendar();
  calendar.days = days;
  const event = { ...base, excludedDates: exclusions };
  const excluded = describeDay("2026-09-20", calendar, "2026-09-14", event);
  assert.equal(excluded.counted, false);
  assert.match(excluded.description, /个人排除.*请假/);
  assert.match(dayAppearance("2026-09-20", excluded, "2026-09").status, /排除/);
  assert.equal(describeDay("2026-09-20", calendar, "2026-09-14", { ...event, mode: "calendar" }).counted, true);
});

test("persisted exclusions affect shared list and menu totals, but not natural-day totals", async () => {
  const store = new MemoryStore();
  await new EventRepository(store).save({ ...base, excludedDates: exclusions });
  const snapshot = await loadSnapshot(store, "Asia/Shanghai", false, new Date("2026-09-14T00:00:00Z"), async () => ({
    year: 2026,
    papers: ["notice"],
    days: [
      { date: "2026-09-20", name: "国庆节", isOffDay: false },
      { date: "2026-09-25", name: "中秋节", isOffDay: true },
    ],
  }));
  assert.equal(snapshot.rows[0].remaining, 7);
  assert.equal(snapshot.rows[0].naturalDays, 11);
  assert.match(menuTitle(snapshot.rows[0]), /7 工作日/);
});

function renderDetail(today: string, event: CountdownEvent, calendar: Calendar, estimated = false) {
  return detailMarkdown(
    today,
    {
      event,
      estimated,
      remaining: countDays(today, event.targetDate, event, calendar.days),
      naturalDays: countDays(today, event.targetDate, { ...event, mode: "calendar" }),
      expired: event.targetDate < today,
    },
    calendar,
  );
}

test("detail shows a single count, one breakdown line and retained inactive dates without interpreting reason markup", () => {
  const calendar = emptyCalendar();
  calendar.days = days;
  const event = {
    ...base,
    excludedDates: [
      { date: "2026-09-20", reason: "![外部图片](https://example.com/x)" },
      { date: "2026-09-21", reason: "请假" },
      { date: "2026-09-19" },
      { date: "2026-10-01" },
    ],
  };
  const markdown = renderDetail("2026-09-14", event, calendar);
  assert.match(markdown, /# 剩余 7 个工作日/);
  assert.match(markdown, /共 11 个自然日 · 日历工作日 9 天 − 个人排除 2 天/);
  assert.doesNotMatch(markdown, /= 7 天/);
  assert.match(markdown, /2026-09-20/);
  assert.match(markdown, /本来就是休息日/);
  assert.match(markdown, /区间外/);
  assert.ok(!markdown.includes("![外部图片](https://example.com/x)"));
  assert.match(renderDetail("2026-09-14", { ...event, mode: "calendar" }, calendar), /自然日模式/);
  assert.doesNotMatch(renderDetail("2026-09-14", base, calendar), /个人排除|日历工作日/);
  const uncertain = renderDetail("2026-09-14", event, calendar, true);
  assert.match(uncertain, /剩余 ≈ 7 个工作日/);
  assert.match(uncertain, /日历工作日 ≈ 9 天 − 预计排除 2 天/);
  assert.match(uncertain, /估算/);
});

test("detail compacts consecutive exclusions with the same reason without changing stored dates", () => {
  const event = {
    ...base,
    targetDate: "2026-10-22",
    excludedDates: ["2026-09-28", "2026-09-29", "2026-09-30", "2026-10-08"].map((date) => ({ date })),
  };
  const before = JSON.stringify(event);
  const markdown = renderDetail("2026-09-16", event, emptyCalendar());
  assert.deepEqual(
    markdown.split("\n").filter((line) => line.startsWith("- ")),
    ["- **2026-09-28 → 2026-09-30 · 3 天** · 个人安排", "- **2026-10-08 · 1 天** · 个人安排"],
  );
  assert.match(markdown, /个人排除 4 天/);
  assert.equal(JSON.stringify(event), before);
});

test("detail keeps different reasons, gaps, and different inactive causes separate", () => {
  const event = {
    ...base,
    targetDate: "2026-09-24",
    excludedDates: [
      { date: "2026-09-17", reason: "请假" },
      { date: "2026-09-18", reason: "出行" },
      { date: "2026-09-21", reason: "出行" },
      { date: "2026-09-22", reason: "出行" },
      { date: "2026-09-23" },
      { date: "2026-09-24" },
      { date: "2026-09-25" },
    ],
  };
  const calendar = emptyCalendar();
  calendar.days.set("2026-09-24", true);
  const markdown = renderDetail("2026-09-16", event, calendar);
  const lines = markdown.split("\n").filter((line) => line.startsWith("- "));
  assert.equal(lines.length, 6);
  assert.ok(lines.includes("- **2026-09-21 → 2026-09-22 · 2 天** · 出行"));
  assert.match(lines[4], /2026-09-24 · 1 天.*本来就是休息日/);
  assert.match(lines[5], /2026-09-25 · 1 天.*区间外/);
  assert.ok(!markdown.includes("2026-09-18 → 2026-09-22"));
});

test("consecutive inactive dates can group across years with both years visible", () => {
  const event = {
    ...base,
    targetDate: "2027-01-10",
    mode: "calendar" as const,
    excludedDates: [{ date: "2026-12-31" }, { date: "2027-01-01" }],
  };
  const markdown = renderDetail("2026-12-30", event, emptyCalendar());
  assert.match(markdown, /\*\*2026-12-31 → 2027-01-01 · 2 天\*\* · 个人安排 · 自然日模式/);
  assert.ok(!markdown.includes("日历工作日"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { calculationStatus, dateRangeLabel, detailMarkdown, notesMarkdown } from "../src/lib/presentation";
import { emptyCalendar } from "../src/lib/holidays";
import type { CountdownRow } from "../src/lib/snapshot";
const row: CountdownRow = {
  event: {
    id: "test",
    title: "测试",
    targetDate: "2026-10-22",
    mode: "workday",
    includeToday: false,
    includeTarget: true,
  },
  remaining: 24,
  naturalDays: 38,
  expired: false,
  estimated: false,
};
test("detail only exposes status for incomplete data, stale cache or calculation errors", () => {
  assert.equal(calculationStatus(row), undefined);
  assert.equal(calculationStatus({ ...row, estimated: true })?.tone, "warning");
  assert.match(calculationStatus({ ...row, estimated: true })!.message, /估算/);
  assert.match(calculationStatus({ ...row, warning: "2026 年更新失败，使用缓存" })!.message, /缓存/);
  assert.equal(calculationStatus({ ...row, error: "日期超限" })?.tone, "error");
  assert.equal(calculationStatus({ ...row, expired: true }), undefined);
  assert.equal(calculationStatus({ ...row, naturalDays: 0 }), undefined);
  assert.equal(calculationStatus({ ...row, event: { ...row.event, mode: "calendar" } }), undefined);
});
test("range always includes both years and uses effective endpoints", () => {
  assert.equal(dateRangeLabel("2026-09-14", row.event), "2026-09-15 → 2026-10-22");
  assert.equal(dateRangeLabel("2026-09-14", { ...row.event, targetDate: "2026-09-24" }), "2026-09-15 → 2026-09-24");
  assert.equal(
    dateRangeLabel("2026-12-30", { ...row.event, targetDate: "2027-01-05", includeTarget: false }),
    "2026-12-31 → 2027-01-04",
  );
  assert.equal(dateRangeLabel("2026-09-14", { ...row.event, targetDate: "2026-09-14" }), "无计入日期");
});

test("detail retains zero counts, warnings and notes without repeating the result", () => {
  const calendar = emptyCalendar();
  const sameDay = {
    ...row,
    event: { ...row.event, title: "<事项>", notes: "记录", targetDate: "2026-09-14" },
    naturalDays: 0,
    remaining: 0,
  };
  assert.equal(
    detailMarkdown("2026-09-14", sameDay, calendar),
    "## &lt;事项&gt;\n\n# 剩余 0 个工作日\n\n共 0 个自然日\n\n---\n\n记录",
  );
  assert.match(detailMarkdown("2026-09-14", { ...row, warning: "使用缓存" }, calendar), /⚠ 使用缓存/);
  assert.equal(
    detailMarkdown("2026-09-14", { ...row, expired: true }, calendar),
    "## 测试\n\n# 已过期\n\n---\n\n*暂无备注*",
  );
  assert.equal(
    detailMarkdown("2026-09-14", { ...row, error: "超限" }, calendar),
    "## 测试\n\n# 超限\n\n---\n\n*暂无备注*",
  );
  assert.equal(
    detailMarkdown("2026-09-14", { ...row, event: { ...row.event, mode: "calendar" }, remaining: 38 }, calendar),
    "## 测试\n\n# 剩余 38 个自然日\n\n---\n\n*暂无备注*",
  );
});
test("notes are rendered as literal multiline text, with a quiet empty state", () => {
  assert.equal(notesMarkdown(undefined), "*暂无备注*");
  assert.equal(notesMarkdown("  \n "), "*暂无备注*");
  assert.equal(notesMarkdown("第一行\n第二行"), "第一行  \n第二行");
  const result = notesMarkdown("# 标题\n![图片](https://example.com/a.png)\n<script>&文本</script>");
  assert.ok(result.startsWith("\\# 标题"));
  assert.ok(result.includes("\\!\\[图片\\]\\("));
  assert.ok(result.includes("&lt;script&gt;&amp;文本&lt;/script&gt;"));
});

const tinycast = {
  supportPath: "/Library/Application Support/com.abueammar.tinycast/extension-support/test",
  appearance: "light",
};
const raycast = { supportPath: "/Library/Application Support/com.raycast.macos/extensions/test" };
function graphic(markdown: string) {
  const [first] = graphics(markdown);
  assert.ok(first, "expected a local countdown graphic");
  return first;
}

function graphics(markdown: string) {
  return [...markdown.matchAll(/data:image\/svg\+xml;base64,([a-zA-Z0-9+/=]+)/g)].map((match) =>
    Buffer.from(match[1], "base64").toString("utf8"),
  );
}

function labels(svg: string) {
  return [...svg.matchAll(/<text [^>]*>(.*?)<\/text>/g)].map(([, value]) => value).join(" ");
}

test("Tinycast keeps endpoint options beside the dates and distinguishes them from the effective interval", () => {
  const sample = {
    ...row,
    event: { ...row.event, targetDate: "2027-01-05", includeToday: true, includeTarget: false },
    remaining: 4,
    naturalDays: 6,
  };
  const md = detailMarkdown("2026-12-30", sample, emptyCalendar(), tinycast);
  const header = graphic(md);
  assert.match(labels(header), /目标日 2027-01-05 周二.*今天 2026-12-30 周三/);
  assert.match(header, /不含目标日/);
  assert.match(header, /✓ 含今天/);
  assert.match(labels(header), /计算区间 2026-12-30 周三 → 2027-01-04 周一/);
  assert.match(header, /中国工作日/);
  assert.match(graphics(md).at(-1)!, /暂无备注/);
  assert.doesNotMatch(header, /个人排除/);
  const normal = graphic(detailMarkdown("2026-09-14", row, emptyCalendar(), tinycast));
  assert.match(normal, /✓ 含目标日/);
  assert.match(normal, /不含今天/);
  assert.match(labels(normal), /计算区间 2026-09-15 周二 → 2026-10-22 周四/);
});

test("Tinycast centers the countdown and uses the event name as a standalone title", () => {
  const header = graphic(detailMarkdown("2026-09-14", row, emptyCalendar(), tinycast));
  assert.match(header, /font-size="22"[^>]*>测试<\/text>/);
  assert.doesNotMatch(header, /事项名称/);
  const centered = [...header.matchAll(/<text x="([^"]+)"[^>]*text-anchor="middle"[^>]*>(剩余工作日|24)<\/text>/g)];
  assert.deepEqual(
    centered.map((m) => m[2]),
    ["剩余工作日", "24"],
  );
  assert.equal(centered[0][1], centered[1][1]);
});

test("Tinycast marks separate ranges, never the individual days within a single range", () => {
  const excludedDates = [
    { date: "2026-09-15", reason: "年假" },
    { date: "2026-09-16", reason: "年假" },
    { date: "2026-09-19", reason: "探亲" },
  ];
  const draw = () =>
    graphics(
      detailMarkdown("2026-09-14", { ...row, event: { ...row.event, excludedDates } }, emptyCalendar(), tinycast),
    );
  const [, single, weekend] = draw();
  assert.match(labels(single), /已扣除 2 天.*2026-09-15 → 2026-09-16 · 2 天.*年假/);
  assert.doesNotMatch(single + weekend, /<circle/);
  excludedDates.push({ date: "2026-09-17", reason: "调休" });
  const [, multiple, stillSingle] = draw();
  assert.equal(multiple.match(/<circle/g)?.length, 2);
  assert.match(labels(multiple), /已扣除 3 天.*年假.*2026-09-17 周四 · 调休/);
  assert.doesNotMatch(stillSingle, /<circle/);
  excludedDates.push({ date: "2026-09-20", reason: "出行" });
  assert.equal(draw()[2].match(/<circle/g)?.length, 2);
});

test("Tinycast wraps longer explanations without adding markers to continuation lines", () => {
  const reason = "安排出行".repeat(15);
  const event = {
    ...row.event,
    notes: "留言".repeat(30) + "。\n另起一行",
    excludedDates: [
      { date: "2026-09-15", reason },
      { date: "2026-09-17", reason: "调休" },
    ],
  };
  const [, leave, notes] = graphics(detailMarkdown("2026-09-14", { ...row, event }, emptyCalendar(), tinycast));
  assert.equal(leave.match(/<circle/g)?.length, 2);
  assert.ok(labels(leave).replaceAll(" ", "").includes(reason));
  assert.ok(labels(notes).replaceAll(" ", "").endsWith(event.notes.replace("\n", "")));
  assert.doesNotMatch(notes, /<circle/);
});

test("Tinycast escapes card text and falls back to selectable text before long rows clip", () => {
  const event = {
    ...row.event,
    title: "A & B <旅行>",
    notes: "第一行\n</text><image href='x'/>",
    excludedDates: [{ date: "2026-09-15", reason: "<年假>" }],
  };
  const render = () => detailMarkdown("2026-09-14", { ...row, event }, emptyCalendar(), tinycast);
  const [top, leave, notes] = graphics(render());
  assert.match(top, /A &amp; B &lt;旅行&gt;/);
  assert.match(leave, /&lt;年假&gt;/);
  assert.match(notes, /第一行<\/text>[^]*&lt;\/text&gt;&lt;image/);
  assert.doesNotMatch(notes, /<image/);
  event.title = "长".repeat(80);
  event.excludedDates[0].reason = "因".repeat(200);
  event.excludedDates.push({ date: "2026-09-17", reason: "调休" });
  const long = render();
  assert.ok(long.includes(event.title));
  assert.ok(long.includes(event.excludedDates[0].reason));
  assert.equal(long.split("\n").filter((line) => line.startsWith("- ")).length, 2);
});

test("Tinycast retains selectable long notes and shows reasons within the correct section", () => {
  const sample = {
    ...row,
    event: {
      ...row.event,
      notes: "集合地点\n" + "说明".repeat(400),
      excludedDates: [
        { date: "2026-09-15", reason: "长假" },
        { date: "2026-09-16", reason: "长假" },
        { date: "2026-09-19", reason: "周末行程" },
      ],
    },
    remaining: 22,
  };
  const md = detailMarkdown("2026-09-14", sample, emptyCalendar(), tinycast);
  const panels = graphics(md);
  assert.match(panels[1] ?? "", /个人排除/);
  assert.match(panels[1], /扣除 2 天/);
  assert.match(panels[2], /未生效/);
  assert.match(panels[3], /备注/);
  assert.doesNotMatch(panels.join(""), /集合地点|暂无备注/);
  assert.match(labels(panels[1]), /2026-09-15 → 2026-09-16.*长假/);
  assert.match(labels(panels[2]), /周末行程.*休息日/);
  assert.ok(md.endsWith("集合地点\n\n" + "说明".repeat(400)));
  const estimate = graphics(detailMarkdown("2026-09-14", { ...sample, estimated: true }, emptyCalendar(), tinycast));
  assert.match(estimate[1], /预计扣除 2 天/);
});

test("Tinycast text view keeps line breaks and the same result without embedding cards", () => {
  const sample = { ...row, event: { ...row.event, notes: "集合地点\n行李清单" } };
  const md = detailMarkdown("2026-09-14", sample, emptyCalendar(), { ...tinycast, textOnly: true });
  assert.doesNotMatch(md, /data:image/);
  assert.match(md, /剩余 24 个工作日/);
  assert.match(md, /共 38 个自然日/);
  assert.ok(md.endsWith("集合地点\n\n行李清单"));
  assert.ok(detailMarkdown("2026-09-14", sample, emptyCalendar()).endsWith("集合地点  \n行李清单"));
});

test("Tinycast splits counts by actual participation and treats links in notes as literal text", () => {
  const calendar = emptyCalendar();
  calendar.days.set("2026-09-20", false);
  calendar.days.set("2026-09-25", true);
  const sample = {
    ...row,
    event: {
      ...row.event,
      title: "周末出行",
      targetDate: "2026-09-25",
      excludedDates: [
        { date: "2026-09-19" },
        { date: "2026-09-20", reason: "请假" },
        { date: "2026-09-21", reason: "请假" },
      ],
      notes: "先订票\n![图](https://example.com)",
    },
    remaining: 7,
    naturalDays: 11,
  };
  const markdown = detailMarkdown("2026-09-14", sample, calendar, tinycast);
  const svg = graphic(markdown);
  assert.match(svg, /计入 7 天/);
  assert.match(svg, /休息 2 天/);
  assert.match(svg, /个人排除 2 天/);
  assert.match(svg, /11 个自然日/);
  assert.doesNotMatch(svg, /请假|先订票|example/);
  const [, leave, inactive, notes] = graphics(markdown);
  assert.match(labels(leave), /2026-09-20 → 2026-09-21 · 2 天.*请假/);
  assert.match(svg, /排除前 9 个工作日/);
  assert.match(labels(inactive), /未生效.*本来就是休息日/);
  assert.match(labels(notes), /先订票 !\[图\]/);
  assert.doesNotMatch(notes, /<image|href=/);
  const text = detailMarkdown("2026-09-14", sample, calendar, { ...tinycast, textOnly: true });
  assert.match(text, /先订票\n\n\\!/);
  assert.match(text, /2026-09-20 → 2026-09-21 · 2 天.*请假/);
  assert.doesNotMatch(markdown, /!\[图\]/);
});

test("Raycast renders the same countdown cards and can switch to selectable Markdown with hard breaks", () => {
  const sample = {
    ...row,
    event: { ...row.event, notes: "第一行\n第二行", excludedDates: [{ date: "2026-09-15", reason: "年假" }] },
    remaining: 23,
  };
  const calendar = emptyCalendar();
  for (const appearance of ["light", "dark"]) {
    const host = { ...raycast, appearance };
    const cards = graphics(detailMarkdown("2026-09-14", sample, calendar, host));
    assert.equal(cards.length, 3);
    assert.deepEqual(cards, graphics(detailMarkdown("2026-09-14", sample, calendar, { ...tinycast, appearance })));
    assert.match(labels(cards[0]), /剩余工作日 23.*计算区间 2026-09-15.*2026-10-22/);
    assert.match(labels(cards[1]), /个人排除.*年假/);
    assert.match(labels(cards[2]), /第一行 第二行/);
    const text = detailMarkdown("2026-09-14", sample, calendar, { ...host, textOnly: true });
    assert.equal(text, detailMarkdown("2026-09-14", sample, calendar));
    assert.ok(text.endsWith("第一行  \n第二行"));
  }
});

test("unknown hosts and invalid or expired Raycast events retain native text", () => {
  const calendar = emptyCalendar();
  const unknown = { supportPath: "/Library/Application Support/other/extensions/test" };
  assert.equal(detailMarkdown("2026-09-14", row, calendar, unknown), detailMarkdown("2026-09-14", row, calendar));
  for (const state of [{ expired: true }, { error: "日期超限" }]) {
    const text = detailMarkdown("2026-10-23", { ...row, ...state }, calendar, raycast);
    assert.doesNotMatch(text, /data:image|剩余/);
    assert.match(text, /已过期|日期超限/);
  }
});

test("Tinycast distinguishes a future zero, a due date, and an uncertain workday count", () => {
  const calendar = emptyCalendar();
  const sample = { ...row, event: { ...row.event, targetDate: "2026-09-20" }, remaining: 0, naturalDays: 2 };
  const zero = detailMarkdown("2026-09-18", sample, calendar, tinycast);
  assert.match(graphic(zero), /休息 2 天/);
  assert.doesNotMatch(graphic(zero), /今天到期|已过期|NaN|Infinity/);
  const due = detailMarkdown("2026-09-20", { ...sample, naturalDays: 0 }, calendar, tinycast);
  assert.match(graphic(due), /今天到期/);
  assert.match(graphic(due), /无计入日期/);
  assert.doesNotMatch(graphic(due), /NaN|Infinity/);
  const estimate = detailMarkdown("2026-09-14", { ...row, estimated: true }, calendar, tinycast);
  assert.match(graphic(estimate), /预计|≈/);
  assert.match(estimate, /估算/);
});

test("Tinycast shows the full target week across New Year, with one highlighted target", () => {
  const sample = {
    ...row,
    event: { ...row.event, mode: "calendar" as const, targetDate: "2027-01-01" },
    remaining: 14,
    naturalDays: 14,
  };
  const svg = graphic(detailMarkdown("2026-12-18", sample, emptyCalendar(), tinycast));
  assert.match(svg, /2027 年 1 月/);
  assert.deepEqual(
    [...svg.matchAll(/>(\d{1,2})<\/text>/g)].map((match) => match[1]),
    ["14", "28", "29", "30", "31", "1", "2", "3"],
  );
  assert.match(svg, /<circle [^>]*\/>\s*<text [^>]*>1<\/text>/);
});

test("Tinycast natural days and terminal states never imply a workday deduction", () => {
  const calendar = emptyCalendar();
  const sample = { ...row, event: { ...row.event, mode: "calendar" as const }, remaining: 38 };
  const light = graphic(detailMarkdown("2026-09-14", sample, calendar, tinycast));
  const dark = graphic(detailMarkdown("2026-09-14", sample, calendar, { ...tinycast, appearance: "dark" }));
  assert.notEqual(light, dark);
  assert.match(light, /38/);
  assert.match(light, /自然日/);
  assert.doesNotMatch(light, /工作日|排除|休息/);
  for (const state of [{ expired: true }, { error: "日期超限" }]) {
    const text = detailMarkdown("2026-10-23", { ...sample, ...state }, calendar, tinycast);
    assert.doesNotMatch(text, /data:image|剩余/);
    assert.match(text, /已过期|日期超限/);
  }
});

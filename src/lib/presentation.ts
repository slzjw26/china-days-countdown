import { describeDay } from "./calendar";
import type { Calendar } from "./holidays";
import { countDays, formatDay, interval, parseDay, requiredYears, type CountOptions, type ExcludedDate } from "./dates";
import type { CountdownEvent } from "./model";
import type { CountdownRow } from "./snapshot";

/** Preview a validated draft against the same holiday data that colors its calendar. */
export function countdownPreview(today: string, event: CountOptions & { targetDate: string }, calendar: Calendar) {
  if (event.targetDate < today) return { result: "已过期", deduction: "不扣减", years: [] };
  const remaining = countDays(today, event.targetDate, event, calendar.days);
  if (event.mode === "calendar") return { result: `${remaining} 自然日`, deduction: "不扣减", years: [] };
  const years = requiredYears(today, event.targetDate, event);
  const estimated = years.some((year) => !calendar.bulletins[year] || calendar.bulletins[year].state === "missing");
  const baseline = event.excludedDates?.length
    ? countDays(today, event.targetDate, { ...event, excludedDates: undefined }, calendar.days)
    : remaining;
  return {
    years,
    result: `${estimated ? "≈ " : ""}${remaining} 工作日`,
    deduction: `${estimated ? "预计扣" : "实扣"} ${baseline - remaining} 天`,
  };
}

/** Normal results need no extra status; only incomplete data and failures are surfaced. */
export function calculationStatus(row: CountdownRow):
  | {
      tone: "warning" | "error";
      message: string;
    }
  | undefined {
  if (row.error) return { tone: "error", message: row.error };
  if (row.expired || !row.naturalDays || row.event.mode === "calendar") return undefined;
  if (row.estimated) return { tone: "warning", message: "假期信息不完整，当前为估算。" };
  if (row.warning) return { tone: "warning", message: row.warning };
  return undefined;
}

/** Both endpoints always retain the year, even when the range stays within one year. */
export function dateRangeLabel(today: string, event: CountdownEvent): string {
  const [first, last] = interval(today, event.targetDate, event);
  return first <= last ? `${formatDay(first)} → ${formatDay(last)}` : "无计入日期";
}

/** Notes are plain text: escape Markdown/HTML so images and formatting are never interpreted. */
export function notesMarkdown(notes?: string): string {
  if (!notes?.trim()) return "*暂无备注*";
  return notes
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/[\\`*_{}[\]()#+.!|~-]/g, "\\$&"),
    )
    .join("  \n");
}

/** Collapse adjacent calendar dates only when their reason and effective status match. */
function groupExclusionRanges(entries: (ExcludedDate & { active?: boolean; status?: string })[]) {
  const ranges: { first: string; last: string; reason: string; active?: boolean; status?: string; count: number }[] =
    [];
  for (const entry of [...entries].sort((a, b) => a.date.localeCompare(b.date))) {
    const reason = entry.reason || "个人安排";
    const previous = ranges.at(-1);
    if (
      previous &&
      parseDay(entry.date) === parseDay(previous.last) + 1 &&
      reason === previous.reason &&
      entry.active === previous.active &&
      entry.status === previous.status
    ) {
      previous.last = entry.date;
      previous.count++;
    } else {
      ranges.push({
        first: entry.date,
        last: entry.date,
        reason,
        active: entry.active,
        status: entry.status,
        count: 1,
      });
    }
  }
  return ranges;
}

function exclusionRangeLabel(range: { first: string; last: string; count: number }): string {
  const dates = range.first === range.last ? range.first : `${range.first} → ${range.last}`;
  return `${dates} · ${range.count} 天`;
}

/** A form summarizes selected dates, without claiming that all of them will be deducted. */
export function exclusionSelectionSummary(entries: ExcludedDate[], mode: string): string {
  if (!entries.length) return "⌘⇧X 从日历多选请假等日期，也可在 Actions 中打开";
  const ranges = groupExclusionRanges(entries);
  return [
    `已选 ${entries.length} 天 · ${mode === "calendar" ? "自然日模式不生效" : "仅扣除区间内工作日"}`,
    ...ranges.slice(0, 3).map(exclusionRangeLabel),
    ...(ranges.length > 3 ? [`另有 ${ranges.length - 3} 段`] : []),
    "⌘⇧X 管理日期与原因",
  ].join("\n");
}

function exclusionRangesMarkdown(entries: (ExcludedDate & { day: ReturnType<typeof describeDay> })[]): string {
  return groupExclusionRanges(
    entries.map((entry) => ({ ...entry, active: entry.day.exclusionActive, status: entry.day.exclusionStatus })),
  )
    .map((range) => {
      return `- **${exclusionRangeLabel(range)}** · ${notesMarkdown(range.reason)}${range.active ? "" : ` · ${range.status}`}`;
    })
    .join("\n");
}

/** The headline owns the result. One line explains its inputs, followed by the selected dates. */
export function detailMarkdown(today: string, row: CountdownRow, calendar: Calendar): string {
  const { event, estimated } = row;
  const status = calculationStatus(row);
  const result =
    row.error ??
    (row.expired
      ? "已过期"
      : `剩余 ${estimated ? "≈ " : ""}${row.remaining} 个${event.mode === "workday" ? "工作日" : "自然日"}`);
  const sections = [`## ${notesMarkdown(event.title)}`, `# ${result}`];
  const entries = row.error
    ? []
    : (event.excludedDates ?? []).map((entry) => ({
        ...entry,
        day: describeDay(entry.date, calendar, today, event),
      }));
  const active = entries.filter((entry) => entry.day.exclusionActive);
  const inactive = entries.filter((entry) => !entry.day.exclusionActive);
  if (event.mode === "workday" && !row.expired && !row.error) {
    const baseline = row.remaining + active.length;
    const formula = active.length
      ? ` · 日历工作日 ${estimated ? "≈ " : ""}${baseline} 天 − ${estimated ? "预计" : "个人"}排除 ${active.length} 天`
      : "";
    sections.push(`共 ${row.naturalDays} 个自然日${formula}`);
  }
  if (status?.tone === "warning") sections.push(`> ⚠ ${status.message}`);
  if (active.length) sections.push(exclusionRangesMarkdown(active));
  if (inactive.length) {
    sections.push("### 未生效的排除日期");
    sections.push(exclusionRangesMarkdown(inactive));
  }
  sections.push("---", notesMarkdown(event.notes));
  return sections.join("\n\n");
}

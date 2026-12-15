import { describeDay } from "./calendar";
import type { Calendar } from "./holidays";
import { countDays, formatDay, interval, parseDay, type ExcludedDate } from "./dates";
import type { CountdownEvent } from "./model";
import type { CountdownRow } from "./snapshot";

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

/** Explain actual deductions, retaining inactive records instead of silently deleting them. */
export function exclusionsMarkdown(
  today: string,
  event: CountdownEvent,
  calendar: Calendar,
  estimated = false,
): string {
  if (!event.excludedDates?.length) return "";
  const entries = event.excludedDates.map((entry) => ({
    ...entry,
    day: describeDay(entry.date, calendar, today, event),
  }));
  const active = entries.filter((entry) => entry.day.exclusionActive);
  const inactive = entries.filter((entry) => !entry.day.exclusionActive);
  const sections: string[] = [];
  if (active.length) {
    const baseline = countDays(today, event.targetDate, { ...event, excludedDates: undefined }, calendar.days);
    const remaining = countDays(today, event.targetDate, event, calendar.days);
    sections.push(
      `日历工作日 ${estimated ? "≈ " : ""}${baseline} 天 − 个人排除 ${active.length} 天 = ${estimated ? "≈ " : ""}${remaining} 天`,
    );
    sections.push(exclusionRangesMarkdown(active));
  }
  if (inactive.length) {
    sections.push("### 未生效的排除日期");
    sections.push(exclusionRangesMarkdown(inactive));
  }
  return sections.join("\n\n") + "\n\n";
}

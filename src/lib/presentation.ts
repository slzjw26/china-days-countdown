import { describeDay, weekday } from "./calendar";
import type { Calendar } from "./holidays";
import { countDays, formatDay, interval, parseDay, requiredYears, type CountOptions, type ExcludedDate } from "./dates";
import type { CountdownEvent } from "./model";
import type { CountdownRow } from "./snapshot";
import { tinycastGraphic, tinycastSection } from "./tinycast-detail";

// Tinycast injects its own support directory. Unknown hosts retain the plain Markdown layout.
export function isTinycast(host?: { supportPath?: string }) {
  return !!host?.supportPath?.includes("/com.abueammar.tinycast/extension-support/");
}

export function supportsDetailCards(host: { supportPath?: string } | undefined, row: CountdownRow) {
  const raycast = host?.supportPath?.includes("/com.raycast.macos/extensions/");
  return (isTinycast(host) || !!raycast) && !row.error && !row.expired;
}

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
export function exclusionSelectionSummary(entries: ExcludedDate[], deduction?: string): string {
  if (!entries.length) return "⌘⇧X 选择排除日期";
  const ranges = groupExclusionRanges(entries);
  return [
    [`已选 ${entries.length} 天`, deduction, "⌘⇧X 管理"].filter(Boolean).join(" · "),
    ...ranges.slice(0, 3).map(exclusionRangeLabel),
    ...(ranges.length > 3 ? [`另有 ${ranges.length - 3} 段`] : []),
  ].join("\n");
}

function exclusionSection(
  entries: (ExcludedDate & { day: ReturnType<typeof describeDay> })[],
  cards: boolean,
  dark: boolean,
  estimated: boolean,
): string {
  const ranges = groupExclusionRanges(
    entries.map((entry) => ({ ...entry, active: entry.day.exclusionActive, status: entry.day.exclusionStatus })),
  );
  const active = ranges[0].active;
  const parts: string[] = [];
  if (cards) {
    const panel = tinycastSection(
      active ? { kind: "active", count: entries.length, estimated } : { kind: "inactive", count: entries.length },
      ranges.map((range) => {
        const label = range.count === 1 ? `${range.first} ${weekday(range.first)}` : exclusionRangeLabel(range);
        return `${label} · ${range.reason}${active ? "" : ` · ${range.status}`}`;
      }),
      dark,
    );
    if (panel.inline) return panel.markdown;
    parts.push(panel.markdown);
  } else if (!active) {
    parts.push("### 未生效的排除日期");
  }
  const prefix = cards && ranges.length === 1 ? "" : "- ";
  const list = ranges.map((range) => {
    const status = range.active ? "" : ` · ${range.status}`;
    return `${prefix}**${exclusionRangeLabel(range)}** · ${notesMarkdown(range.reason)}${status}`;
  });
  return [...parts, list.join("\n")].join("\n\n");
}

/** The headline owns the result. One line explains its inputs, followed by the selected dates. */
export function detailMarkdown(
  today: string,
  row: CountdownRow,
  calendar: Calendar,
  host?: { supportPath?: string; appearance?: string; textOnly?: boolean },
): string {
  const { event, estimated } = row;
  const cards = supportsDetailCards(host, row) && !host?.textOnly;
  const dark = host?.appearance === "dark";
  const status = calculationStatus(row);
  const result =
    row.error ??
    (row.expired
      ? "已过期"
      : `剩余 ${estimated ? "≈ " : ""}${row.remaining} 个${event.mode === "workday" ? "工作日" : "自然日"}`);
  const sections: string[] = [];
  const entries = row.error
    ? []
    : (event.excludedDates ?? []).map((entry) => ({
        ...entry,
        day: describeDay(entry.date, calendar, today, event),
      }));
  const active = entries.filter((entry) => entry.day.exclusionActive);
  const inactive = entries.filter((entry) => !entry.day.exclusionActive);
  if (cards) {
    const range = dateRangeLabel(today, event);
    const header = tinycastGraphic(today, row, active.length, dark);
    if (!header.hasTitle) sections.push(`# ${notesMarkdown(event.title)}`);
    sections.push(`![${result} · ${range}](${header.src})`);
  } else {
    sections.push(`## ${notesMarkdown(event.title)}`, `# ${result}`);
  }
  if (!cards && event.mode === "workday" && !row.expired && !row.error) {
    const baseline = row.remaining + active.length;
    const formula = active.length
      ? ` · 日历工作日 ${estimated ? "≈ " : ""}${baseline} 天 − ${estimated ? "预计" : "个人"}排除 ${active.length} 天`
      : "";
    sections.push(`共 ${row.naturalDays} 个自然日${formula}`);
  }
  if (status?.tone === "warning") sections.push(`> ⚠ ${status.message}`);
  for (const entries of [active, inactive]) {
    if (entries.length) sections.push(exclusionSection(entries, cards, dark, estimated));
  }
  if (cards) {
    const lines = event.notes?.trim() ? event.notes.split(/\r\n?|\n/) : [];
    const panel = tinycastSection({ kind: "notes" }, lines, dark);
    sections.push(panel.markdown);
    if (panel.inline) return sections.join("\n\n");
  } else {
    sections.push("---");
  }
  // Tinycast joins single line breaks inside a paragraph and ignores Markdown hard breaks.
  const notes = notesMarkdown(event.notes);
  sections.push(isTinycast(host) ? notes.replaceAll("  \n", "\n\n") : notes);
  return sections.join("\n\n");
}

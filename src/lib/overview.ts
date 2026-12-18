import { weekNames } from "./calendar";
import { parseDay } from "./dates";
import { selectEvent, type CountdownEvent } from "./model";
import type { CountdownRow, Snapshot } from "./snapshot";

/** Repositories return target-date order. Only a deliberate pin can surface a past event. */
export function featuredRows(snapshot: Snapshot): CountdownRow[] {
  const { rows, pinnedId, today } = snapshot;
  const selected = selectEvent(
    rows.map((row) => row.event),
    pinnedId,
    today,
  );
  const first = rows.find((row) => row.event.id === selected?.id);
  if (!first) return [];
  return [first, ...rows.filter((row) => !row.expired && row !== first).slice(0, 2)];
}

/** Zero working days may still mean a future target. Only the actual date means due today. */
export function countdownText(row: CountdownRow, today: string, compact = false) {
  if (row.error) return "日期超限";
  if (row.expired) return "已过期";
  const unit = row.event.mode === "workday" ? "工作日" : compact ? "天" : "自然日";
  const count = `${row.estimated ? "≈ " : ""}${row.remaining} ${unit}`;
  if (row.event.targetDate !== today) return count;
  return row.remaining || row.estimated ? `今天到期 · ${count}` : "今天到期";
}

export function countdownTone(row: CountdownRow, today: string) {
  if (row.expired) return "expired";
  if (row.error || row.warning || row.estimated) return "warning";
  return parseDay(row.event.targetDate) - parseDay(today) <= 3 ? "soon" : "normal";
}

export function eventKeywords(event: CountdownEvent) {
  const date = event.targetDate,
    week = weekNames[new Date(date + "T00:00:00Z").getUTCDay()];
  return [
    date,
    date.replaceAll("-", "/"),
    date.slice(5).replace("-", "/"),
    week,
    week.replace("周", "星期"),
    event.mode === "workday" ? "工作日" : "自然日",
  ];
}

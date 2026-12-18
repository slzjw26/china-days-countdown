import { formatDay, interval, isWorkday, parseDay } from "./dates";
import type { Calendar } from "./holidays";
import type { CountdownEvent } from "./model";

export const weekNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function weekday(date: string) {
  return weekNames[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

function monthInfo(month: string) {
  const first = parseDay(`${month}-01`);
  const date = new Date(first * 86_400_000);
  const offset = (date.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return { first, offset, length };
}

/** Retain the focused day when switching months, including a shorter month or a leap year. */
export function monthFocus(month: string, selected?: string | null): string {
  const { first, length } = monthInfo(month);
  const day = selected && /^\d{4}-\d{2}-\d{2}$/.test(selected) ? Number(selected.slice(8)) : 1;
  return formatDay(first + Math.max(1, Math.min(day, length)) - 1);
}

/** Adjacent dates complete Monday–Sunday weeks; only unsupported boundary years stay blank. */
export function monthCells(month: string, sixWeeks = false): (string | null)[] {
  const { first, offset, length } = monthInfo(month);
  const weeks = sixWeeks ? 6 : Math.ceil((offset + length) / 7);
  return Array.from({ length: weeks * 7 }, (_, index) => {
    const day = first + index - offset;
    return day < parseDay("1900-01-01") || day > parseDay("2199-12-31") ? null : formatDay(day);
  });
}

export function shiftMonth(month: string, delta: number): string {
  parseDay(`${month}-01`);
  const [year, number] = month.split("-").map(Number);
  const result = new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7);
  return result < "1900-01" ? "1900-01" : result > "2199-12" ? "2199-12" : result;
}

export function calendarYears(month: string): number[] {
  parseDay(`${month}-01`);
  const year = Number(month.slice(0, 4));
  return month.endsWith("-12") ? [year, year + 1] : [year];
}

/** Include holiday sources for selectable adjacent dates, including cross-year padding. */
export function visibleCalendarYears(month: string, sixWeeks = false): number[] {
  return [
    ...new Set(monthCells(month, sixWeeks).flatMap((date) => (date ? calendarYears(date.slice(0, 7)) : []))),
  ].sort((a, b) => a - b);
}

export interface DayDescription {
  kind: "holiday" | "makeup" | "weekend" | "weekday";
  uncertain: boolean;
  inRange: boolean;
  rangeStart: boolean;
  rangeEnd: boolean;
  counted: boolean;
  label: string;
  participation?: string;
  estimatedCount: boolean;
  description: string;
  personalExcluded: boolean;
  exclusionActive: boolean;
  exclusionStatus?: string;
  holidayName?: string;
}

/** Explain the same override-first rule used by the counter, including excluded endpoints. */
export function describeDay(date: string, calendar: Calendar, today: string, event?: CountdownEvent): DayDescription {
  const ordinal = parseDay(date);
  const week = new Date(ordinal * 86_400_000).getUTCDay();
  const off = calendar.days.get(date);
  const detail = calendar.details.get(date);
  const weekend = week === 0 || week === 6;
  const kind = off === true ? "holiday" : off === false ? "makeup" : weekend ? "weekend" : "weekday";
  const uncertain = calendarYears(date.slice(0, 7)).some(
    (year) => !calendar.bulletins[year] || calendar.bulletins[year].state === "missing",
  );
  const working = isWorkday(date, calendar.days);
  const [first, last] = event ? interval(today, event.targetDate, event) : [1, 0];
  const inRange = Boolean(event && ordinal >= first && ordinal <= last);
  const exclusion = event?.excludedDates?.find((entry) => entry.date === date);
  const personalExcluded = Boolean(exclusion);
  const exclusionActive = personalExcluded && event?.mode === "workday" && inRange && working;
  const exclusionStatus = !exclusion
    ? undefined
    : event?.mode !== "workday"
      ? "自然日模式，不生效"
      : !inRange
        ? "区间外，不生效"
        : !working
          ? "本来就是休息日，不重复扣减"
          : "个人排除";
  const counted = inRange && (event?.mode === "calendar" || (working && !personalExcluded));
  const estimatedCount = uncertain && event?.mode === "workday";
  const participation = !event
    ? undefined
    : exclusionActive
      ? "− 个人排除"
      : inRange
        ? counted
          ? "✓ 计入"
          : "− 不计"
        : date === today && !event.includeToday
          ? "今天不计"
          : date === event.targetDate && !event.includeTarget
            ? "目标日不计"
            : "区间外";
  const label = kind === "holiday" ? "休" : kind === "makeup" ? "班" : kind === "weekend" ? "周末" : "工作日";
  const reason = detail ? `${detail.name} · ${off ? "放假" : "调休补班"}` : weekend ? "普通周末" : "周一至周五规则";
  const rangeReason = !event
    ? ""
    : !inRange
      ? " · 不在计数区间"
      : counted
        ? " · 计入"
        : exclusionActive
          ? " · 不计入"
          : " · 休息日，不计入";
  const exclusionNote = exclusion
    ? ` · 个人排除${exclusion.reason ? `：${exclusion.reason}` : ""}${exclusionActive ? "" : `（${exclusionStatus}）`}`
    : "";
  return {
    kind,
    personalExcluded,
    exclusionActive,
    exclusionStatus,
    holidayName: detail?.name,
    uncertain,
    inRange,
    rangeStart: inRange && ordinal === first,
    rangeEnd: inRange && ordinal === last,
    counted,
    participation,
    estimatedCount,
    label,
    description: `${date} · ${weekNames[week]} · ${reason}${uncertain ? " · 假期信息未确认（按已知数据估算）" : ""}${rangeReason}${exclusionNote}`,
  };
}

/** The picker and form show the same short summary, including uncertainty across bulletins. */
export function daySummary(date: string, day: DayDescription): string {
  const special = day.kind === "holiday" ? "放假" : day.kind === "makeup" ? "补班" : "";
  const label = special ? `${day.holidayName ?? ""}${special}` : day.uncertain ? "" : day.label;
  return [weekday(date), label, day.uncertain && "假期未确认"].filter(Boolean).join(" · ");
}

/** Background encodes day type; the status badge independently explains participation. */
export function dayAppearance(date: string, day: DayDescription, month: string) {
  const surfaces = { weekday: "#f1f5f9", weekend: "#fff0f1", holiday: "#fbe0e5", makeup: "#d8efe3" };
  // Dimmed cells already indicate the outside interval. Keep explicit endpoint exceptions.
  const participation = day.participation === "区间外" ? "" : day.participation;
  return {
    color: day.uncertain
      ? "#976400"
      : day.kind === "holiday" || day.kind === "weekend"
        ? "#ba3042"
        : day.kind === "makeup"
          ? "#167849"
          : "#334155",
    background: day.exclusionActive ? "#ede2fa" : day.uncertain ? "#fff1d6" : surfaces[day.kind],
    statusColor: day.exclusionActive ? "#7040a0" : day.counted ? "#17633c" : "#64748b",
    status:
      day.estimatedCount && day.inRange
        ? `≈ ${day.exclusionActive ? "个人排除" : day.counted ? "计入" : "不计"}`
        : (participation ?? (day.uncertain ? "假期未确认" : "")),
    adjacent: !date.startsWith(month),
    opacity: day.inRange ? 1 : day.participation !== undefined ? 0.45 : !date.startsWith(month) ? 0.55 : 1,
  };
}

function escapeSvg(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!,
  );
}

/** Fixed status labels and escaped holiday names keep SVG content safe. */
export function dayImage(
  date: string,
  day: DayDescription,
  today: string,
  target?: string,
  month = date.slice(0, 7),
  dark = false,
): string {
  const { color, background, status, statusColor, adjacent, opacity } = dayAppearance(date, day, month);
  const isToday = date === today;
  const week = weekday(date);
  // Reserve room for today's tag and the weekday; keep the full holiday name in the tooltip.
  const labelX = isToday ? 46 : 14;
  const label = `${adjacent ? `${Number(date.slice(5, 7))}月 ` : ""}${day.holidayName ?? ""}`;
  let labelWidth = 0;
  let visibleLabel = "";
  for (const character of label) {
    labelWidth += character.codePointAt(0)! <= 127 ? 5.5 : 10;
    if (labelWidth > 116 - labelX) {
      visibleLabel = `${[...visibleLabel].slice(0, -1).join("")}…`;
      break;
    }
    visibleLabel += character;
  }
  // Range edges express date boundaries, independently of workday participation and target markers.
  const rangePath = day.inRange
    ? `${day.rangeStart ? "M4 77 V13 Q4 4 13 4" : "M13 4"} H147${day.rangeEnd ? " Q156 4 156 13 V77" : ""}`
    : "";
  // Keep the selection tick outside the dimmed layer, even when a selected day is not deducted.
  const selection = day.personalExcluded
    ? '<g transform="translate(9 64)"><title>已选排除日期</title><rect width="13" height="13" rx="3" fill="#7040a0"/><path d="M3 6.5 L5.5 9 L10 4" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g>'
    : "";
  // Keep the number, type and flag aligned when the picker has no participation strip.
  const offset = !status && day.participation === undefined ? 9 : 0;
  const type = day.uncertain ? `? ${day.label}` : day.kind === "weekday" ? "" : day.label;
  const badge = status
    ? `<rect x="27" y="60" width="106" height="21" rx="5" fill="#ffffff" opacity="0.8"/>
<text x="80" y="75" text-anchor="middle" fill="${statusColor}" font-size="12" font-weight="600">${status}</text>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" viewBox="0 0 160 90">
<g opacity="${opacity}" font-family="sans-serif">
<rect x="3" y="3" width="154" height="84" rx="9" fill="${background}" stroke="#dbe2ea" stroke-width="1"/>
${rangePath ? `<path d="${rangePath}" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round"/>` : ""}
<text x="${labelX}" y="21" fill="#475569" font-size="10">${escapeSvg(visibleLabel)}</text>
<text x="144" y="21" text-anchor="end" fill="#475569" font-size="11">${week}</text>
<text x="14" y="${53 + offset}" fill="${color}" font-size="29" font-weight="600">${Number(date.slice(8))}</text>
<text x="144" y="${50 + offset}" text-anchor="end" fill="${color}" font-size="14">${type}</text>
${badge}
</g>
${selection}
${isToday ? '<rect x="10" y="11" width="32" height="14" rx="3" fill="#d9f3e9"/><text x="26" y="21.5" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="600" fill="#176f55">今天</text>' : ""}
${date === target ? `<g transform="translate(66 ${32 + offset})" stroke="#aa6b0d" stroke-width="1.8" stroke-linejoin="round"><title>目标日期</title><path d="M1 22 V1"/><path d="M2 2 H17 L13 8 L17 14 H2 Z" fill="#c78622"/></g>` : ""}
</svg>`;
  const darkColors: Record<string, string> = {
    "#ede2fa": "#3d2c53",
    "#fff1d6": "#453b23",
    "#fff0f1": "#402c34",
    "#fbe0e5": "#522d38",
    "#d8efe3": "#243e32",
    "#f1f5f9": "#29313c",
    "#976400": "#f1c36b",
    "#ba3042": "#ff9da9",
    "#167849": "#83dbaf",
    "#334155": "#e2e8f0",
    "#475569": "#bac6d5",
    "#7040a0": "#d7b4ff",
    "#17633c": "#83dbaf",
    "#64748b": "#bac6d5",
    "#ffffff": "#17202c",
    "#dbe2ea": "#516071",
    "#2563eb": "#78a6ff",
    "#d9f3e9": "#24473e",
    "#176f55": "#91e5c8",
    "#aa6b0d": "#f2c27a",
    "#c78622": "#f2c27a",
  };
  const themed = dark ? svg.replace(/#[0-9a-f]{6}/g, (color) => darkColors[color] ?? color) : svg;
  return `data:image/svg+xml;base64,${Buffer.from(themed).toString("base64")}`;
}

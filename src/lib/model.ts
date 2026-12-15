import { parseDay, type ExcludedDate, type CountOptions } from "./dates";

export interface CountdownEvent extends CountOptions {
  id: string;
  title: string;
  targetDate: string;
  notes?: string;
}

/** Preserve multiline plain text; an absent or blank note remains compatible with older records. */
export function validateNotes(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("备注须为文本");
  if ([...value].length > 1000) throw new Error("备注最多 1000 字");
  return value.trim() ? value.replace(/\r\n?/g, "\n") : undefined;
}

/** Normalize optional personal dates without changing official calendars or older events. */
export function validateExcludedDates(value: unknown): ExcludedDate[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("个人排除日期须为日期列表");
  const entries = new Map<string, ExcludedDate>();
  for (const item of value) {
    if (!item || typeof item !== "object" || typeof item.date !== "string") throw new Error("个人排除日期无效");
    parseDay(item.date);
    if (item.reason !== undefined && (typeof item.reason !== "string" || [...item.reason].length > 200))
      throw new Error("排除原因须为不超过 200 字的文本");
    const reason = item.reason?.trim() || entries.get(item.date)?.reason;
    entries.set(item.date, { date: item.date, ...(reason ? { reason } : {}) });
  }
  return entries.size ? [...entries.values()].sort((a, b) => a.date.localeCompare(b.date)) : undefined;
}

/** Validate both form values and persisted records at their boundary. */
export function validateEvent(value: unknown): CountdownEvent {
  if (!value || typeof value !== "object") throw new Error("事件数据格式错误");
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(v.id)) throw new Error("事件 ID 无效");
  if (typeof v.title !== "string" || !v.title.trim() || v.title.trim().length > 80)
    throw new Error("名称须为 1–80 个字符");
  if (typeof v.targetDate !== "string") throw new Error("目标日期无效");
  parseDay(v.targetDate);
  if (v.mode !== "calendar" && v.mode !== "workday") throw new Error("计算模式无效");
  if (typeof v.includeToday !== "boolean" || typeof v.includeTarget !== "boolean") throw new Error("日期包含选项无效");
  const notes = validateNotes(v.notes);
  const excludedDates = validateExcludedDates(v.excludedDates);
  return {
    id: v.id,
    title: v.title.trim(),
    targetDate: v.targetDate,
    mode: v.mode,
    includeToday: v.includeToday,
    includeTarget: v.includeTarget,
    ...(notes === undefined ? {} : { notes }),
    ...(excludedDates === undefined ? {} : { excludedDates }),
  };
}

export function sortEvents(events: CountdownEvent[]): CountdownEvent[] {
  return [...events].sort(
    (a, b) => a.targetDate.localeCompare(b.targetDate) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  );
}

export function selectEvent(
  events: CountdownEvent[],
  pinnedId: string | undefined,
  today: string,
): CountdownEvent | undefined {
  return events.find((event) => event.id === pinnedId) ?? sortEvents(events).find((event) => event.targetDate >= today);
}

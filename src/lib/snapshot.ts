import { countDays, interval, requiredYears, todayInZone } from "./dates";
import { calendarWarning, fetchHolidayYear, loadCalendar, type Calendar } from "./holidays";
import { EventRepository, type Store } from "./repository";
import type { CountdownEvent } from "./model";
import { countdownText } from "./overview";

export interface CountdownRow {
  event: CountdownEvent;
  remaining: number;
  naturalDays: number;
  expired: boolean;
  estimated: boolean;
  warning?: string;
  error?: string;
}
export interface Snapshot {
  calendar: Calendar;
  today: string;
  rows: CountdownRow[];
  pinnedId?: string;
  invalidCount: number;
  menuEnabled: boolean;
  menuCompact?: boolean;
}

/** Every host surface uses these counts and uncertainty labels. */
export async function loadSnapshot(
  store: Store,
  zone: string,
  force = false,
  now = new Date(),
  fetcher = fetchHolidayYear,
  onCached?: (snapshot: Snapshot) => void,
): Promise<Snapshot> {
  const { years, snapshot } = await prepareSnapshot(store, zone, now);
  // Foreground views can show saved data before a refresh of missing years finishes.
  if (onCached) onCached(snapshot(await loadCalendar(years, store, fetcher, now.getTime(), false, true), force));
  return snapshot(await loadCalendar(years, store, fetcher, now.getTime(), force));
}

/** A launcher action can open the detail immediately, leaving downloads to the destination. */
export async function loadCachedSnapshot(store: Store, zone: string, now = new Date()): Promise<Snapshot> {
  const { years, snapshot } = await prepareSnapshot(store, zone, now);
  return snapshot(await loadCalendar(years, store, undefined, now.getTime(), false, true));
}

async function prepareSnapshot(store: Store, zone: string, now: Date) {
  const today = todayInZone(zone, now);
  const repository = new EventRepository(store);
  const [{ events, invalidCount }, pinnedId, enabled, compact] = await Promise.all([
    repository.list(),
    repository.getPinned(),
    store.getItem("settings:menu-enabled"),
    store.getItem("settings:menu-compact"),
  ]);
  const requests = events.map((event) => {
    try {
      interval(today, event.targetDate, event);
      return {
        event,
        years: event.mode === "workday" ? requiredYears(today, event.targetDate, event) : [],
        error: undefined,
      };
    } catch (error) {
      return { event, years: [], error: error instanceof Error ? error.message : "日期计算失败" };
    }
  });
  function snapshot(calendar: Calendar, refreshing = false): Snapshot {
    const rows = requests.map(({ event, years, error }): CountdownRow => ({
      event,
      error,
      expired: event.targetDate < today,
      remaining: error ? 0 : countDays(today, event.targetDate, event, calendar.days),
      naturalDays: error ? 0 : countDays(today, event.targetDate, { ...event, mode: "calendar" }),
      estimated: years.some((year) => calendar.missingYears.includes(year)),
      warning: calendarWarning(calendar, years, refreshing),
    }));
    return {
      calendar,
      today,
      rows,
      pinnedId,
      invalidCount,
      menuEnabled: enabled === "true",
      menuCompact: compact === "true",
    };
  }
  return { years: requests.flatMap((item) => item.years), snapshot };
}

export function menuTitle(row?: CountdownRow, today = "", compact = false): string {
  if (!row) return "暂无倒计时";
  const title = compact ? "" : [...row.event.title].slice(0, 16).join("") + " · ";
  return title + countdownText(row, today, true) + (row.warning && !row.estimated ? " ⚠" : "");
}

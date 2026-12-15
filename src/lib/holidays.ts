import { parseDay } from "./dates";
import { downloadHolidayText } from "./download";
import type { Store } from "./repository";

export interface HolidayData {
  year: number;
  papers: string[];
  days: { date: string; name: string; isOffDay: boolean }[];
}
export interface Calendar {
  days: Map<string, boolean>;
  details: Map<string, { name: string; isOffDay: boolean; bulletinYear: number }>;
  bulletins: Record<number, { papers: string[]; fetchedAt?: number; state: "ready" | "missing" | "stale" }>;
  missingYears: number[];
  staleYears: number[];
}
interface CachedYear {
  data: HolidayData;
  fetchedAt: number;
  refreshFailed?: boolean;
}
export const emptyCalendar = (): Calendar => ({
  days: new Map(),
  details: new Map(),
  bulletins: {},
  missingYears: [],
  staleYears: [],
});

export function parseHolidayData(value: unknown, expectedYear: number): HolidayData {
  if (!value || typeof value !== "object") throw new Error("假期数据格式错误");
  const v = value as Record<string, unknown>;
  if (
    v.year !== expectedYear ||
    !Array.isArray(v.papers) ||
    !v.papers.every((p) => typeof p === "string") ||
    !Array.isArray(v.days) ||
    v.days.length > 400
  ) {
    throw new Error("假期数据年份或结构无效");
  }
  const seen = new Map<string, boolean>();
  const days = v.days.map((item: unknown) => {
    if (!item || typeof item !== "object") throw new Error("假期记录无效");
    const day = item as Record<string, unknown>;
    if (typeof day.date !== "string" || typeof day.name !== "string" || typeof day.isOffDay !== "boolean")
      throw new Error("假期记录字段无效");
    parseDay(day.date);
    const year = Number(day.date.slice(0, 4));
    if (year !== expectedYear && !(year === expectedYear - 1 && day.date.slice(5, 7) === "12"))
      throw new Error("假期记录超出公告年份");
    if (seen.has(day.date) && seen.get(day.date) !== day.isOffDay) throw new Error("假期记录冲突");
    seen.set(day.date, day.isOffDay);
    return { date: day.date, name: day.name, isOffDay: day.isOffDay };
  });
  return { year: expectedYear, papers: v.papers as string[], days };
}

const published = (data: HolidayData) => data.papers.length > 0 && data.days.length > 0;

/** Only public annual JSON is requested; no event names or dates are transmitted. */
export async function fetchHolidayYear(year: number, download = downloadHolidayText): Promise<HolidayData> {
  const urls = [
    `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`,
    `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
  ];
  let lastError: unknown;
  for (const url of urls) {
    try {
      const body = await download(url);
      if (body.length > 1_000_000) throw new Error("假期响应过大");
      return parseHolidayData(JSON.parse(body), year);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`${year} 年假期下载失败`, { cause: lastError });
}

type YearFetcher = (year: number) => Promise<unknown>;
const inFlight = new WeakMap<Store, Map<number, Promise<CachedYear | undefined>>>();

async function readArchive(store: Store, year: number): Promise<CachedYear | undefined> {
  try {
    const raw = await store.getItem(`holiday:${year}`);
    if (!raw) return;
    const value = JSON.parse(raw);
    if (!Number.isFinite(value.fetchedAt)) return;
    const data = parseHolidayData(value.data, year);
    return { data, fetchedAt: value.fetchedAt, refreshFailed: value.refreshFailed === true };
  } catch {
    // Corrupt holiday data is replaceable. Never touch the event records.
    return;
  }
}

async function readAttempt(store: Store, year: number): Promise<number> {
  try {
    const value = Number(await store.getItem(`holiday-attempt:${year}`));
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

async function refreshYear(
  store: Store,
  year: number,
  fetcher: YearFetcher,
  now: number,
  archive?: CachedYear,
): Promise<CachedYear | undefined> {
  try {
    const data = parseHolidayData(await fetcher(year), year);
    if (!published(data)) throw new Error("上游公告暂不可用");
    // A separate Raycast command may have updated the same year during the download.
    const latest = await readArchive(store, year);
    if (latest && published(latest.data) && latest.fetchedAt > now) return latest;
    const next = { data, fetchedAt: now };
    await store.setItem(`holiday:${year}`, JSON.stringify(next));
    return next;
  } catch {
    // Failures update retry metadata only. Never overwrite a successful bulletin with an old copy.
    const latest = await readArchive(store, year);
    const current = latest && published(latest.data) ? latest : archive;
    if (current && current.fetchedAt > now) return current;
    try {
      await store.setItem(`holiday-attempt:${year}`, String(now));
    } catch {
      // A failed retry marker must not hide the last usable bulletin.
    }
    return current && { ...current, refreshFailed: true };
  }
}

async function loadYear(
  year: number,
  store: Store,
  fetcher: YearFetcher,
  now: number,
  force: boolean,
  cacheOnly: boolean,
): Promise<CachedYear | undefined> {
  let requests = inFlight.get(store);
  if (!requests) {
    requests = new Map();
    inFlight.set(store, requests);
  }
  const pending = requests.get(year);
  if (!cacheOnly && pending) return pending;
  const [cached, attemptedAt] = await Promise.all([readArchive(store, year), readAttempt(store, year)]);
  const archive = cached && published(cached.data) ? cached : undefined;
  if (archive && attemptedAt > archive.fetchedAt) archive.refreshFailed = true;
  if (cacheOnly) return archive;

  // Another view may have started a download while local storage was being read.
  const started = requests.get(year);
  if (started) return started;
  if (!force) {
    if (archive) return archive;
    const previous = Math.max(attemptedAt, cached?.fetchedAt ?? 0);
    if (previous > 0 && now >= previous && now - previous < 86_400_000) return;
  }
  const request = refreshYear(store, year, fetcher, now, archive).finally(() => requests.delete(year));
  requests.set(year, request);
  return request;
}

export async function loadCalendar(
  years: number[],
  store: Store,
  fetcher: YearFetcher = fetchHolidayYear,
  now = Date.now(),
  force = false,
  cacheOnly = false,
): Promise<Calendar> {
  const result = emptyCalendar();
  const sortedYears = [...new Set(years)].sort((a, b) => a - b);
  // Batch downloads so long ranges cannot start unbounded network requests.
  for (let offset = 0; offset < sortedYears.length; offset += 4) {
    const rows = await Promise.all(
      sortedYears.slice(offset, offset + 4).map(async (year) => {
        const archive = await loadYear(year, store, fetcher, now, force, cacheOnly);
        return { year, data: archive?.data, fetchedAt: archive?.fetchedAt, stale: archive?.refreshFailed };
      }),
    );
    for (const row of rows) {
      if (!row.data) result.missingYears.push(row.year);
      if (row.stale) result.staleYears.push(row.year);
      result.bulletins[row.year] = {
        papers: row.data?.papers ?? [],
        fetchedAt: row.fetchedAt,
        state: !row.data ? "missing" : row.stale ? "stale" : "ready",
      };
      for (const day of row.data?.days ?? []) {
        result.days.set(day.date, day.isOffDay);
        result.details.set(day.date, { name: day.name, isOffDay: day.isOffDay, bulletinYear: row.year });
      }
    }
  }
  return result;
}

export function calendarWarning(calendar: Calendar, years: number[], refreshing = false): string | undefined {
  const missing = years.filter((year) => calendar.missingYears.includes(year));
  const stale = years.filter((year) => calendar.staleYears.includes(year));
  const warnings: string[] = [];
  if (missing.length) warnings.push(`估算：${missing.join("、")} 年公告未发布或无法获取，未知日期按周一至周五计算`);
  if (stale.length) warnings.push(`${stale.join("、")} 年${refreshing ? "正在更新，暂用缓存" : "更新失败，使用缓存"}`);
  return warnings.length ? warnings.join("；") : undefined;
}

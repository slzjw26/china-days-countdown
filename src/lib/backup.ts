import { createHash } from "node:crypto";
import { validateEvent, type CountdownEvent } from "./model";
import { EventRepository, type Store } from "./repository";

const format = "china-days-countdown";
const version = 1;

interface Backup {
  events: CountdownEvent[];
  pinnedId?: string;
}

type ImportRow = {
  event: CountdownEvent;
  kind: "new" | "duplicate" | "conflict";
  local?: CountdownEvent;
  target: CountdownEvent;
};

export interface ImportPreview {
  backup: Backup;
  rows: ImportRow[];
  localPin?: string;
  stalePin?: string;
}

/** Only portable settings enter a backup. Never present an incomplete export as successful. */
export async function exportBackup(store: Store): Promise<string> {
  const repo = new EventRepository(store);
  const { events, invalidCount } = await repo.list();
  if (invalidCount) throw new Error(`有 ${invalidCount} 条事项无法读取，已停止导出以免遗漏`);
  const pin = await repo.getPinned();
  const pinnedId = events.find((event) => event.id === pin)?.id;
  return JSON.stringify({ format, version, events, pinnedId }, null, 2);
}

/** Validate the entire file before showing any selectable changes. */
export function parseBackup(text: string): Backup {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("无法解析 JSON，请选择完整的倒计时备份");
  }
  if (!value || value.format !== format || value.version !== version || !Array.isArray(value.events)) {
    throw new Error("不支持的备份格式或版本");
  }
  const events: CountdownEvent[] = value.events.map(validateEvent);
  const ids = new Set(events.map((event) => event.id));
  if (ids.size !== events.length) throw new Error("备份内含重复的事项 ID");
  if (value.pinnedId !== undefined && !ids.has(value.pinnedId)) throw new Error("备份中的固定事项不存在");
  return { events, pinnedId: value.pinnedId };
}

// Reuse the same copy on a retry, even after restarting the launcher halfway through an import.
function copyOf(event: CountdownEvent, copies: Map<string, CountdownEvent[]>, occupied: Set<string>): CountdownEvent {
  let hash: string;
  try {
    hash = createHash("sha256").update(JSON.stringify(event)).digest("hex");
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid SHA-256 digest");
  } catch (cause) {
    throw new Error("当前环境无法识别已导入的副本，请更新启动器后重试", { cause });
  }
  const title = event.title.length <= 76 ? event.title + "（副本）" : event.title;
  // Deleting an earlier copy can leave a gap. Check surviving copies before reusing a free ID.
  for (const candidate of copies.get(hash) ?? []) {
    if (JSON.stringify(candidate) === JSON.stringify({ ...event, id: candidate.id, title })) return candidate;
  }
  for (let n = 1; ; n++) {
    const id = `copy-${hash}-${n}`;
    if (!occupied.has(id)) return { ...event, id, title };
  }
}

export async function previewBackup(store: Store, backup: Backup): Promise<ImportPreview> {
  const repo = new EventRepository(store);
  const { events, invalidCount } = await repo.list();
  const local = new Map(events.map((event) => [event.id, event]));
  const copies = new Map<string, CountdownEvent[]>();
  for (const candidate of events) {
    const hash = /^copy-([a-f0-9]{64})-[1-9]\d*$/.exec(candidate.id)?.[1];
    if (!hash) continue;
    const group = copies.get(hash) ?? [];
    group.push(candidate);
    copies.set(hash, group);
  }
  const pin = await repo.getPinned();
  const localPin = local.get(pin ?? "")?.id;
  // An unreadable local record still owns its key and must never be replaced.
  const occupied = new Set(local.keys());
  if (invalidCount) {
    for (const key of Object.keys(await store.allItems())) if (key.startsWith("event:")) occupied.add(key.slice(6));
  }
  const reserved = new Set([...occupied, ...backup.events.map((e) => e.id)]);
  const rows = backup.events.map((event): ImportRow => {
    const current = local.get(event.id);
    if (!occupied.has(event.id)) return { event, kind: "new", target: event };
    if (JSON.stringify(current) === JSON.stringify(event)) return { event, kind: "duplicate", target: event };
    const target = copyOf(event, copies, reserved);
    return { event, kind: local.has(target.id) ? "duplicate" : "conflict", local: current, target };
  });
  return { backup, rows, localPin, stalePin: localPin ? undefined : pin };
}

export function importPin(preview: ImportPreview, copies: ReadonlySet<string>): string | undefined {
  if (preview.localPin) return preview.localPin;
  const row = preview.rows.find((row) => row.event.id === preview.backup.pinnedId);
  return row && (row.kind !== "conflict" || copies.has(row.event.id)) ? row.target.id : undefined;
}

/** Insert only. A failed write leaves earlier additions intact for a fresh, idempotent preview. */
export async function applyBackup(
  store: Store,
  preview: ImportPreview,
  copies: ReadonlySet<string> = new Set(),
): Promise<number> {
  const repo = new EventRepository(store);
  const changed = () => new Error("本机事项已变化，请重新预览");
  const fresh = await previewBackup(store, preview.backup);
  if (JSON.stringify(fresh) !== JSON.stringify(preview)) throw changed();
  // An old pin can survive deletion. Clear it before inserting the same ID, even if the next save fails.
  let stalePin = preview.stalePin;
  if (
    stalePin &&
    preview.rows.some((row) => row.target.id === stalePin && (row.kind === "new" || copies.has(row.event.id)))
  ) {
    if ((await repo.getPinned()) !== stalePin || (await store.getItem("event:" + stalePin)) !== undefined)
      throw changed();
    await repo.setPinned(undefined);
    if ((await repo.getPinned()) !== undefined) throw new Error("无法清理已失效的固定事项");
    stalePin = undefined;
  }
  let count = 0;
  for (const { kind, event, target } of preview.rows) {
    if (kind === "duplicate" || (kind === "conflict" && !copies.has(event.id))) continue;
    if ((await store.getItem("event:" + target.id)) !== undefined) throw changed();
    await repo.save(target);
    if ((await store.getItem("event:" + target.id)) !== JSON.stringify(validateEvent(target)))
      throw new Error("事项写入校验失败");
    count++;
  }
  const pin = importPin(preview, copies);
  if (pin && !preview.localPin) {
    if ((await repo.getPinned()) !== stalePin) throw changed();
    if ((await store.getItem("event:" + pin)) === undefined) throw changed();
    await repo.setPinned(pin);
    if ((await repo.getPinned()) !== pin) throw new Error("固定事项写入校验失败");
  }
  return count;
}

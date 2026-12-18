import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { emptyCalendar } from "../src/lib/holidays";
import { EventRepository } from "../src/lib/repository";
import { loadCachedSnapshot, loadSnapshot, type Snapshot } from "../src/lib/snapshot";
import { MemoryStore } from "./support";

const now = new Date("2026-09-14T03:00:00Z");
const trip = {
  id: "trip",
  title: "出发",
  targetDate: "2026-09-25",
  mode: "workday" as const,
  includeToday: false,
  includeTarget: true,
  notes: "私人备注",
};
type Launch = { name: string; type: string; context?: { eventId: string } };
type Element = { type: unknown; props: Record<string, unknown> };
function children(element: Element): Element[] {
  return [element.props.children].flat(3).filter(Boolean) as Element[];
}
async function invoke(element: Element, index = 0) {
  const action = children(element.props.actions as Element)[index];
  await (action.props.onAction as () => Promise<void>)();
}

// Keep the repository, selection and formatting real. Only the launcher, time and network are simulated.
function host(state: { snapshot?: Snapshot; isLoading?: boolean; error?: string } = {}, user = false) {
  const store = new MemoryStore();
  const launches: Launch[] = [];
  const subtitles: string[] = [];
  const requests: number[] = [];
  const api = {
    ActionPanel: "panel",
    Action: "action",
    Icon: {},
    Color: {},
    Widget: {
      List: Object.assign(() => null, { Item: "row" }),
      Stats: Object.assign(() => null, { Item: "stat" }),
      EmptyState: "empty",
    },
    environment: { launchType: user ? "userInitiated" : "background" },
    LaunchType: { UserInitiated: "userInitiated", Background: "background" },
    launchCommand: async (request: Launch) => void launches.push(request),
    updateCommandMetadata: async ({ subtitle }: { subtitle: string }) => void subtitles.push(subtitle),
  };
  function load(entry: string) {
    const file = resolve("src", entry);
    const localRequire = createRequire(file);
    const exports: Record<string, unknown> = {};
    const source = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    });
    runInNewContext(source.outputText, {
      exports,
      require(name: string) {
        if (name === "@raycast/api") return api;
        if (name === "../components/widget-actions") return load("components/widget-actions.tsx");
        if (name === "../hooks/use-countdowns") return { useCountdowns: () => ({ isLoading: false, ...state }) };
        if (name.endsWith("/lib/runtime"))
          return {
            store,
            timeZone: () => "Asia/Shanghai",
            showError: (_title: string, error: unknown) => {
              throw error;
            },
          };
        if (name === "./lib/snapshot")
          return {
            ...localRequire(name),
            loadCachedSnapshot: (storage: MemoryStore, zone: string) => loadCachedSnapshot(storage, zone, now),
            loadSnapshot: (storage: MemoryStore, zone: string) =>
              loadSnapshot(storage, zone, false, now, async (year) => {
                requests.push(year);
                return { year, papers: ["notice"], days: [{ date: "2026-09-25", name: "中秋节", isOffDay: true }] };
              }),
          };
        return localRequire(name);
      },
    });
    return exports;
  }
  return {
    launches,
    subtitles,
    requests,
    store,
    glance: () => (load("glance.ts").default as () => Promise<void>)(),
    widget: (name: string) => (load("widgets/" + name + ".tsx").default as () => Element)(),
  };
}

function data(): Snapshot {
  const row = { event: trip, remaining: 9, naturalDays: 11, expired: false, estimated: true, warning: "假期未确认" };
  return {
    today: "2026-09-14",
    menuEnabled: false,
    pinnedId: "trip",
    calendar: emptyCalendar(),
    invalidCount: 0,
    rows: [
      {
        ...row,
        estimated: false,
        warning: undefined,
        event: { ...trip, id: "demo", title: "演示", targetDate: "2026-09-17" },
        remaining: 3,
        naturalDays: 3,
      },
      row,
    ],
  };
}

test("upcoming rows retain the pinned ID, distinguish estimates and link each item to its own detail", async () => {
  const app = host({ snapshot: data(), isLoading: true });
  const card = app.widget("upcoming");
  assert.equal(card.props.layout, "rows");
  assert.equal(card.props.isLoading, true);
  const rows = children(card).filter((c) => c.type === "row");
  assert.deepEqual(
    rows.map((c) => c.props.id),
    ["trip", "demo"],
  );
  assert.match(JSON.stringify(rows[0].props.accessories), /≈\s*9 工作日/);
  assert.doesNotMatch(JSON.stringify(rows), /私人备注/);
  await invoke(rows[1]);
  await invoke(card);
  await invoke(card, 1);
  assert.deepEqual(
    app.launches.map((l) => [l.name, l.type, l.context?.eventId]),
    [
      ["countdowns", "userInitiated", "demo"],
      ["countdowns", "userInitiated", undefined],
      ["create-countdown", "userInitiated", undefined],
    ],
  );
});

test("featured widget renders one estimated count and opens the pinned detail even with the menu hidden", async () => {
  const app = host({ snapshot: data() });
  const stats = children(app.widget("featured")).filter((c) => c.type === "stat");
  assert.equal(stats.length, 1);
  assert.equal(stats[0].props.title, "出发");
  assert.match(String(stats[0].props.value), /≈\s*9 工作日/);
  assert.match(String(stats[0].props.tooltip), /假期未确认/);
  await invoke(stats[0]);
  assert.equal(app.launches[0].context?.eventId, "trip");
});

test("empty widgets offer creation but read failures hide the old values and open the list", async () => {
  for (const name of ["featured", "upcoming"]) {
    const app = host({ snapshot: { ...data(), rows: [] } });
    const card = app.widget(name);
    await invoke(card);
    assert.equal(app.launches[0].name, "create-countdown");
    for (const error of ["storage error", ""]) {
      const failed = host({ snapshot: data(), error });
      const errorCard = failed.widget(name);
      assert.deepEqual(
        children(errorCard).map((c) => c.type),
        ["empty"],
      );
      assert.match(String(children(errorCard)[0].props.title), /失败/);
      await invoke(errorCard);
      assert.equal(failed.launches[0].name, "countdowns");
    }
  }
});

test("manual glance opens the selected detail using local data without waiting for holidays", async () => {
  const app = host({}, true);
  const repository = new EventRepository(app.store);
  await repository.save({ ...trip, id: "near", title: "明天", targetDate: "2026-09-15" });
  await repository.save(trip);
  await repository.setPinned("trip");
  await app.glance();
  assert.equal(app.requests.length, 0);
  assert.match(app.subtitles[0], /^出发 · ≈\s*9 工作日$/);
  assert.equal(app.launches[0].context?.eventId, "trip");
});

test("scheduled glance updates its subtitle after fetching the missing year without opening the launcher", async () => {
  const app = host();
  await new EventRepository(app.store).save(trip);
  await app.glance();
  assert.deepEqual(app.requests, [2026]);
  assert.deepEqual(app.subtitles, ["出发 · 8 工作日"]);
  assert.equal(app.launches.length, 0);
});

test("glance replaces a previous count on storage failure and falls back to the list when empty", async () => {
  const app = host();
  app.store.allItems = async () => {
    throw new Error("storage error");
  };
  await app.glance();
  assert.match(app.subtitles[0], /失败/);
  assert.equal(app.launches.length, 0);
  const empty = host({}, true);
  await empty.glance();
  assert.equal(empty.launches[0].name, "countdowns");
  assert.equal(empty.launches[0].context?.eventId, undefined);
});

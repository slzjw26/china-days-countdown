import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { Snapshot } from "../src/lib/snapshot";
import { emptyCalendar } from "../src/lib/holidays";
import { MemoryStore } from "./support";

type Element = { type: unknown; props: Record<string, unknown> };
function elements(root: unknown): Element[] {
  if (Array.isArray(root)) return root.flatMap(elements);
  if (!root || typeof root !== "object" || !("props" in root)) return [];
  const element = root as Element;
  return [element, ...elements(element.props.children)];
}

function sample(): Snapshot {
  return {
    today: "2026-09-14",
    rows: [
      {
        event: {
          id: "event",
          title: "项目交付",
          mode: "workday",
          targetDate: "2026-09-25",
          includeToday: false,
          includeTarget: true,
        },
        expired: false,
        estimated: false,
        remaining: 9,
        naturalDays: 11,
      },
    ],
    invalidCount: 0,
    calendar: emptyCalendar(),
    menuEnabled: false,
  };
}

// Exercise real list and menu callbacks without launching either host or accessing its storage.
function renderCommand(entry: string, snapshot: Snapshot | undefined, eventId?: string, isLoading = false) {
  const file = resolve("src/" + entry + ".tsx"),
    localRequire = createRequire(file);
  const launch: { name: string; type: string; context?: { eventId?: string } }[] = [];
  const pushed: Element[] = [];
  const store = new MemoryStore();
  const host = {
    List: Object.assign(() => null, { Item: "item", Section: "section", EmptyView: "empty" }),
    Action: Object.assign(() => null, { Push: "push", Style: { Destructive: "destructive" } }),
    ActionPanel: Object.assign(() => null, { Section: "section" }),
    MenuBarExtra: Object.assign(() => null, { Item: "menu", Submenu: "submenu", Separator: "separator" }),
    Color: {},
    Icon: {},
    Keyboard: { Shortcut: { Common: {} } },
    LaunchType: { UserInitiated: "user", Background: "background" },
    launchCommand: async (request: (typeof launch)[number]) => {
      launch.push(request);
    },
    useNavigation: () => ({ push: (element: Element) => pushed.push(element) }),
  };
  const moduleExports: Record<string, (props: unknown) => Element> = {};
  const runtime = {
    store,
    timeZone: () => "Asia/Shanghai",
    showError: (_: string, error: unknown) => {
      throw error;
    },
  };
  runInNewContext(
    ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports: moduleExports,
      require(name: string) {
        if (name === "@raycast/api") return host;
        if (name === "react")
          return { useEffect: (fn: () => void) => fn(), useRef: (initial: unknown) => ({ current: initial }) };
        if (name === "./hooks/use-countdowns")
          return { useCountdowns: () => ({ snapshot, isLoading, reload: async () => {} }) };
        if (name === "./lib/runtime") return runtime;
        if (name.startsWith("./components/"))
          return { EventDetail: "detail", EventForm: "form", BackupActions: "backup" };
        return localRequire(name);
      },
    },
  );
  const element = moduleExports.default({ launchContext: { eventId } });
  const items = elements(element);
  const row = items.find((v) => v.type === "item");
  const actions = entry === "menu-bar" ? items : elements(row?.props.actions);
  return {
    launch,
    pushed,
    store,
    row,
    element,
    async invoke(title: string) {
      const action = actions.find((v) => v.props.title === title);
      assert.ok(action, "missing action " + title);
      await (action.props.onAction as () => Promise<void>)();
    },
  };
}

test("a card link opens the matching detail and deleted links leave the list usable", () => {
  const data = sample();
  assert.equal(renderCommand("countdowns", data, "event").pushed[0]?.props.eventId, "event");
  const stale = renderCommand("countdowns", data, "deleted");
  assert.equal(stale.pushed.length, 0);
  assert.equal(stale.row?.props.id, "event");
  assert.ok((stale.row?.props.keywords as string[]).includes("周五"));
});

test("a new installation exposes backup actions on the list itself when there are no rows", () => {
  const { element } = renderCommand("countdowns", { ...sample(), rows: [] });
  const actions = elements(element.props.actions);
  assert.ok(actions.some((item) => item.type === "backup"));
  assert.ok(actions.some((item) => item.props.title === "创建事件"));
});

test("first activation runs the menu as a user instead of scheduling a background refresh", async () => {
  const app = renderCommand("countdowns", sample());
  await app.invoke("启用菜单栏");
  assert.equal(app.launch[0].type, "user");
  assert.equal(app.launch[0].name, "menu-bar");
  assert.equal(await app.store.getItem("settings:menu-enabled"), undefined);
});

test("compact mode hides personal titles in the idle menu and routes explicitly to the pinned detail", async () => {
  const data = { ...sample(), menuEnabled: true, menuCompact: true };
  const app = renderCommand("menu-bar", data);
  assert.equal(app.element.props.title, "9 工作日");
  assert.doesNotMatch(String(app.element.props.tooltip), /项目交付/);
  await app.invoke("查看事项详情");
  assert.equal(app.launch[0].context?.eventId, "event");
  await app.invoke("显示事项名称");
  assert.equal(await app.store.getItem("settings:menu-compact"), "false");
});

test("a hidden menu never displays the cached event even during a pending refresh", () => {
  assert.equal(renderCommand("menu-bar", sample(), undefined, true).element, null);
  assert.equal(renderCommand("menu-bar", undefined).element, null);
});

// Hidden widget snapshots must wait for the final result. A visible widget still needs to cross midnight.
function runHook(surface: "widget" | "menu" | "view", type: "user" | "background") {
  const file = resolve("src/hooks/use-countdowns.ts"),
    localRequire = createRequire(file);
  const store = new MemoryStore(),
    state: unknown[] = [];
  let timer: (() => void) | undefined,
    cleanup: () => void = () => {},
    complete!: () => void;
  const pending = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const data = sample();
  const hooks = {
    useState: (initial: unknown) => {
      const i = state.push(initial) - 1;
      return [initial, (v: unknown) => (state[i] = v)];
    },
    useEffect: (start: () => () => void) => {
      cleanup = start();
    },
    useCallback: (fn: unknown) => fn,
    useRef: (current: unknown) => ({ current }),
  };
  const exported: Record<string, (surface: string) => void> = {};
  runInNewContext(
    ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports: exported,
      Error,
      setInterval: (tick: () => void) => {
        timer = tick;
        return 1;
      },
      clearInterval: () => {
        timer = undefined;
      },
      require(name: string) {
        if (name === "react") return hooks;
        if (name === "@raycast/api")
          return { environment: { launchType: type }, LaunchType: { UserInitiated: "user" } };
        if (name === "../lib/runtime") return { store, timeZone: () => "Asia/Shanghai" };
        if (name === "../lib/snapshot")
          return {
            loadSnapshot: async (...args: unknown[]) => {
              const cached = args[5] as ((s: Snapshot) => void) | undefined;
              cached?.(data);
              await pending;
              return { ...data, today: "2026-09-15" };
            },
          };
        return localRequire(name);
      },
    },
  );
  exported.useCountdowns(surface);
  return {
    hasTimer: () => Boolean(timer),
    store,
    cleanup,
    complete,
    loading: () => state[1],
    date: () => (state[0] as Snapshot)?.today,
  };
}

test("widget snapshots wait for fresh data and can roll over while visible without activating the menu", async () => {
  const hook = runHook("widget", "background");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(hook.date(), "2026-09-14");
  assert.equal(hook.loading(), true);
  assert.equal(hook.hasTimer(), true);
  hook.complete();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(hook.loading(), false);
  assert.equal(hook.date(), "2026-09-15");
  assert.equal(await hook.store.getItem("settings:menu-enabled"), undefined);
  hook.cleanup();
  assert.equal(hook.hasTimer(), false);
});

test("scheduled menu runs skip event and holiday loading while hidden", async () => {
  const menu = runHook("menu", "background");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(menu.loading(), false);
  assert.equal(menu.date(), undefined);
  menu.cleanup();
  menu.complete();
});

test("foreground views release loading after cache and only the menu command enables the status item", async () => {
  const view = runHook("view", "user"),
    menu = runHook("menu", "user");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await view.store.getItem("settings:menu-enabled"), undefined);
  assert.equal(view.loading(), false);
  assert.equal(await menu.store.getItem("settings:menu-enabled"), "true");
  assert.equal(menu.hasTimer(), false);
  assert.equal(menu.loading(), true);
  view.cleanup();
  menu.cleanup();
  view.complete();
  menu.complete();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.date(), "2026-09-14");
});

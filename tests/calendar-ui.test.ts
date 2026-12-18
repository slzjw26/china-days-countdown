import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { countDays, type ExcludedDate } from "../src/lib/dates";
import { emptyCalendar, type Calendar } from "../src/lib/holidays";

type Element = { props: Record<string, unknown> };
type Effect = { dependencies: unknown[]; cleanup?: () => void };

function descendants(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(descendants);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const element = value as Element;
  return [element, ...descendants(element.props.children)];
}

/** Execute the actual calendar component with controlled host hooks and delayed downloads. */
function harness(selectable = false, multiple = false, missing = false, mode: "workday" | "calendar" = "workday") {
  const filename = resolve("src/components/holiday-calendar.tsx");
  const localRequire = createRequire(filename);
  const initial = emptyCalendar();
  initial.bulletins[2026] = missing ? { papers: [], state: "missing" } : { papers: ["notice"], state: "ready" };
  if (missing) initial.missingYears.push(2026);
  const refreshed = emptyCalendar();
  refreshed.bulletins[2026] = { papers: ["notice"], state: "ready" };
  refreshed.days.set("2026-09-25", true);
  refreshed.details.set("2026-09-25", { name: "中秋节", isOffDay: true, bulletinYear: 2026 });
  const event = {
    id: "calendar-race",
    title: "刷新测试",
    targetDate: "2026-09-25",
    mode,
    includeToday: false,
    includeTarget: true,
  };
  let release: ((value: Calendar) => void) | undefined;
  const states: unknown[] = [];
  const parentCounts: number[] = [];
  let chosenDate: string | undefined;
  let applied: ExcludedDate[] | undefined;
  let popped = 0;
  let cursor = 0;
  let effects: (() => void)[] = [];
  const same = (left: unknown[], right: unknown[]) =>
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  const hooks = {
    useState(initialValue: unknown) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initialValue === "function" ? initialValue() : initialValue;
      return [
        states[index],
        (value: unknown) => {
          states[index] = typeof value === "function" ? value(states[index]) : value;
        },
      ];
    },
    useRef(value: unknown) {
      const index = cursor++;
      return states[index] ?? (states[index] = { current: value });
    },
    useMemo(compute: () => unknown, dependencies: unknown[]) {
      const index = cursor++;
      const old = states[index] as { value: unknown; dependencies: unknown[] } | undefined;
      if (!old || !same(old.dependencies, dependencies)) states[index] = { value: compute(), dependencies };
      return (states[index] as { value: unknown }).value;
    },
    useCallback(callback: unknown, dependencies: unknown[]) {
      const index = cursor++;
      const old = states[index] as { callback: unknown; dependencies: unknown[] } | undefined;
      if (!old || !same(old.dependencies, dependencies)) states[index] = { callback, dependencies };
      return (states[index] as { callback: unknown }).callback;
    },
    useEffect(callback: () => (() => void) | undefined, dependencies: unknown[]) {
      const index = cursor++;
      const old = states[index] as Effect | undefined;
      if (!old || !same(old.dependencies, dependencies)) {
        effects.push(() => {
          old?.cleanup?.();
          states[index] = { dependencies, cleanup: callback() };
        });
      }
    },
  };
  const host = {
    Action: Object.assign(() => null, {
      CopyToClipboard: "copy",
      OpenInBrowser: "open",
      Push: "push",
      SubmitForm: "submit",
    }),
    ActionPanel: Object.assign(() => null, { Section: "section", Submenu: "submenu" }),
    Form: Object.assign(() => null, { TextField: "text" }),
    Grid: Object.assign(() => null, {
      Dropdown: Object.assign(() => null, { Item: "dropdown-item" }),
      Section: "grid-section",
      Item: "grid-item",
    }),
    Icon: new Proxy({}, { get: (_target, key) => key }),
    Keyboard: { Shortcut: { Common: { Refresh: {} } } },
    useNavigation: () => ({
      pop: () => {
        popped++;
      },
    }),
  };
  const exports: Record<string, unknown> = {};
  runInNewContext(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      Buffer,
      Error,
      require(name: string) {
        if (name === "react") return hooks;
        if (name === "@raycast/api") return host;
        if (name === "../lib/runtime") return { store: {} };
        if (name === "../lib/holidays")
          return {
            ...localRequire(name),
            loadCalendar: async (years: number[], _store: unknown, _fetch: unknown, _now: number, force: boolean) =>
              force || (missing && years.includes(2026))
                ? await new Promise<Calendar>((resolve) => {
                    release = resolve;
                  })
                : emptyCalendar(),
          };
        return localRequire(name);
      },
    },
  );
  const onRefresh = async () => {
    const current = states.find((value): value is Calendar =>
      Boolean(value && typeof value === "object" && "bulletins" in value),
    )!;
    parentCounts.push(countDays("2026-09-14", event.targetDate, event, current.days));
  };
  function render() {
    cursor = 0;
    effects = [];
    const tree = (exports.HolidayCalendar as (props: unknown) => Element)({
      today: "2026-09-14",
      initialDate: selectable ? undefined : event.targetDate,
      initialCalendar: initial,
      event: selectable ? undefined : event,
      onRefresh,
      onApplyExclusions: multiple
        ? (dates: ExcludedDate[]) => {
            applied = dates;
          }
        : undefined,
      onSelect: selectable
        ? (date: string) => {
            chosenDate = date;
          }
        : undefined,
    });
    effects.forEach((effect) => effect());
    return tree;
  }
  return {
    render,
    renderReason(entry: ExcludedDate, onSave: (reason: string | undefined) => void, onRemove: () => void) {
      cursor = 0;
      return (exports.ExclusionReasonForm as (props: unknown) => Element)({ entry, onSave, onRemove });
    },
    content(date: string) {
      return descendants(render().props.children).find((item) => item.props.id === date)!.props.content as {
        tooltip: string;
        value: { source: string };
      };
    },
    parentCounts,
    applied: () => applied,
    popped: () => popped,
    select(date: string) {
      (render().props.onSelectionChange as (id: string) => void)(date);
    },
    dayAction(date: string, title: string) {
      const item = descendants(render().props.children).find((item) => item.props.id === date)!;
      const action = descendants(item.props.actions).find((element) => element.props.title === title);
      assert.ok(action, `missing day action: ${title}`);
      return (action.props.onAction as () => void)();
    },
    chosenDate: () => chosenDate,
    action(title: string) {
      const action = descendants(render().props.actions).find((element) => element.props.title === title);
      assert.ok(action, `missing action: ${title}`);
      return (action.props.onAction as () => Promise<void> | void)();
    },
    finishRefresh() {
      assert.ok(release, "the requested download must have started");
      release(refreshed);
    },
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a blank picker starts on today without a target flag", async () => {
  const app = harness(true);
  const tree = app.render();
  await settle();
  assert.equal(tree.props.selectedItemId, "2026-09-14");
  const day = app.content("2026-09-14");
  assert.match(day.tooltip, /今天/);
  assert.doesNotMatch(day.tooltip, /目标日期/);
  assert.doesNotMatch(Buffer.from(day.value.source.split(",")[1], "base64").toString(), /目标日期/);
});

test("selection preview distinguishes checked dates from deductions before and after loading holidays", async () => {
  const app = harness(false, true, true);
  app.render();
  await settle();
  for (const date of ["2026-09-19", "2026-09-21", "2026-09-25"]) app.dayAction(date, "排除此日期");
  assert.match(app.render().props.navigationTitle as string, /已选 3 天 · 预计扣 2 天 · 余 ≈ 7 工作日/);
  app.finishRefresh();
  await settle();
  assert.match(app.render().props.navigationTitle as string, /已选 3 天 · 实扣 1 天 · 余 7 工作日/);
  assert.match(app.content("2026-09-25").tooltip, /不重复扣减.*回车取消排除/);
  assert.doesNotMatch(app.content("2026-09-21").tooltip, /个人排除（个人排除）/);
  app.dayAction("2026-09-25", "取消排除");
  assert.match(app.render().props.navigationTitle as string, /已选 2 天 · 实扣 1 天 · 余 7 工作日/);
  assert.doesNotMatch(app.content("2026-09-25").tooltip, /回车取消排除/);
});

test("calendar mode keeps selections without deducting them", async () => {
  const app = harness(false, true, false, "calendar");
  app.render();
  await settle();
  app.dayAction("2026-09-21", "排除此日期");
  assert.match(app.render().props.navigationTitle as string, /已选 1 天 · 不扣减 · 余 11 自然日/);
});

test("a calendar opened from an estimate adopts the completed bulletin without manual refresh", async () => {
  const app = harness(false, false, true);
  app.render();
  await settle();
  assert.match(app.content("2026-09-25").tooltip, /假期信息未确认/);
  app.finishRefresh();
  await settle();
  assert.equal(app.render().props.navigationTitle, "假期日历 · 8 工作日");
  assert.match(app.content("2026-09-25").tooltip, /中秋节/);
  assert.doesNotMatch(app.content("2026-09-25").tooltip, /假期信息未确认/);
});

test("switching month during a forced refresh keeps calendar and parent on the new snapshot", async () => {
  const app = harness();
  app.render();
  await settle();
  const refresh = app.action("刷新假期数据");
  await settle();
  app.action("下个月");
  app.render();
  await settle();
  app.finishRefresh();
  await refresh;
  await settle();
  assert.deepEqual(app.parentCounts, [8], "parent refresh must follow adoption of the new calendar");
  assert.equal(app.render().props.navigationTitle, "假期日历 · 8 工作日");
});

test("adjacent-month cells show their own explanation and return their actual date", async () => {
  const app = harness(true);
  app.render();
  await settle();
  const tree = app.render();
  (tree.props.onSelectionChange as (id: string) => void)("2026-10-01");
  const selectedTree = app.render();
  const section = descendants(selectedTree.props.children).find((item) => typeof item.props.subtitle === "string");
  assert.match(section!.props.subtitle as string, /2026-10-01/);
  const day = descendants(selectedTree.props.children).find((item) => item.props.id === "2026-10-01");
  assert.ok(day, "month padding must contain a selectable date");
  const choose = descendants(day.props.actions).find((item) => item.props.title === "选择此日期");
  assert.ok(choose);
  (choose.props.onAction as () => void)();
  assert.equal(app.chosenDate(), "2026-10-01");
});

test("multi-selection toggles across months and applies only on explicit confirmation", async () => {
  const app = harness(false, true);
  app.render();
  await settle();
  app.dayAction("2026-09-21", "排除此日期");
  assert.match(app.content("2026-09-21").tooltip, /个人排除/);
  const svg = Buffer.from(app.content("2026-09-21").value.source.split(",")[1], "base64").toString();
  assert.match(svg, /− 个人排除/);
  app.dayAction("2026-09-22", "排除此日期");
  app.dayAction("2026-09-21", "取消排除");
  assert.equal(app.applied(), undefined);
  assert.equal(app.popped(), 0);
  app.action("下个月");
  app.render();
  await settle();
  app.dayAction("2026-10-01", "排除此日期");
  app.action("确认排除日期");
  assert.equal(JSON.stringify(app.applied()), JSON.stringify([{ date: "2026-09-22" }, { date: "2026-10-01" }]));
  assert.equal(app.popped(), 1);
});

test("reason editor validates before applying, allows clearing, and removes only its date", () => {
  const app = harness();
  let saved: string | undefined = "unchanged";
  let removed = false;
  const render = () =>
    app.renderReason(
      { date: "2026-09-21", reason: "原原因" },
      (reason) => {
        saved = reason;
      },
      () => {
        removed = true;
      },
    );
  const submit = (reason: string) => {
    const action = descendants(render().props.actions).find((item) => item.props.title === "保存原因")!;
    (action.props.onSubmit as (values: { reason: string }) => void)({ reason });
  };
  submit("字".repeat(201));
  assert.equal(saved, "unchanged");
  assert.equal(app.popped(), 0);
  assert.match(
    descendants(render().props.children).find((item) => item.props.id === "reason")!.props.error as string,
    /200/,
  );
  submit(" 请假 ");
  assert.equal(saved, "请假");
  submit("");
  assert.equal(saved, undefined);
  const remove = descendants(render().props.actions).find((item) => item.props.title === "取消排除此日期")!;
  (remove.props.onAction as () => void)();
  assert.equal(removed, true);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadCalendar } from "../src/lib/holidays";
import type { CountdownEvent } from "../src/lib/model";
import { EventRepository } from "../src/lib/repository";
import { MemoryStore } from "./support";

type Element = { type: unknown; props: Record<string, unknown> };
function elements(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const item = value as Element;
  return [item, ...elements(item.props.children)];
}
// Real form handlers with host navigation and hook state simulated outside Raycast.
function harness(nested: boolean, event?: CountdownEvent) {
  const filename = resolve("src/components/event-form.tsx"),
    localRequire = createRequire(filename);
  const store = new MemoryStore();
  const repository = new EventRepository(store);
  let location = "form",
    refreshed = false,
    cursor = 0;
  let pushed: Element | undefined;
  let onPop: (() => void) | undefined;
  const states: unknown[] = [];
  const archiveRequests: number[][] = [];
  function memoize<T>(compute: () => T, dependencies: unknown[], dispose?: (value: T) => void) {
    const index = cursor++;
    const prior = states[index] as { dependencies: unknown[]; value: T } | undefined;
    if (prior && dependencies.every((value, i) => Object.is(value, prior.dependencies[i]))) return prior.value;
    if (prior) dispose?.(prior.value);
    const value = compute();
    states[index] = { value, dependencies };
    return value;
  }
  const host = {
    Action: Object.assign(() => null, { SubmitForm: "submit" }),
    ActionPanel: "actions",
    Icon: { Calendar: "calendar" },
    Form: Object.assign(() => null, {
      TextField: "text",
      TextArea: "textarea",
      Dropdown: Object.assign(() => null, { Item: "item" }),
      Separator: "separator",
      Checkbox: "checkbox",
      Description: "description",
    }),
    useNavigation: () => ({
      pop: () => {
        if (nested) location = "list";
      },
      push: (element: Element, callback?: () => void) => {
        pushed = element;
        onPop = callback;
      },
    }),
    popToRoot: async () => {
      location = "root";
    },
  };
  const exports: Record<string, unknown> = {};
  runInNewContext(
    ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    {
      exports,
      setTimeout: (callback: () => void) => setImmediate(callback),
      Error, // Match the application realm for errors thrown by imported validators.
      require: (name: string) => {
        if (name === "@raycast/api") return host;
        if (name === "../lib/dates") return { ...localRequire(name), todayInZone: () => "2026-09-14" };
        if (name === "../lib/holidays")
          return {
            ...localRequire(name),
            loadCalendar: (...args: Parameters<typeof loadCalendar>) => {
              assert.equal(args[5], true, "draft previews must read local archives only");
              archiveRequests.push([...args[0]]);
              return loadCalendar(...args);
            },
          };
        if (name === "./holiday-calendar") return { HolidayCalendar: "calendar" };
        if (name === "react")
          return {
            useRef: (initial: unknown) => memoize(() => ({ current: initial }), []),
            useEffect: (effect: () => (() => void) | undefined, deps: unknown[]) =>
              memoize(effect, deps, (cleanup) => cleanup?.()),
            useMemo: memoize,
            useState: (initial: unknown) => {
              const index = cursor++;
              if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
              return [
                states[index],
                (value: unknown) => {
                  states[index] = typeof value === "function" ? value(states[index]) : value;
                },
              ];
            },
          };
        if (name === "../lib/runtime")
          return {
            store,
            repository,
            timeZone: () => "Asia/Shanghai",
            savedToast: async () => undefined,
            showError: async (_title: string, error: unknown) => {
              throw error;
            },
          };
        return localRequire(name);
      },
    },
  );
  const render = () => {
    cursor = 0;
    return (exports.EventForm as (props: unknown) => Element)({
      event,
      onSaved: nested
        ? async () => {
            refreshed = true;
          }
        : undefined,
    });
  };
  const action = (title: string) => elements(render().props.actions).find((e) => e.props.title === title);
  const fields = () => elements(render().props.children);
  return {
    store,
    archiveRequests,
    repository,
    location: () => location,
    refreshed: () => refreshed,
    returnToForm: () => {
      let focused: string | undefined;
      for (const field of fields()) {
        const ref = field.props.ref as { current: unknown } | undefined;
        if (ref)
          ref.current = {
            focus: () => {
              focused = String(field.props.id);
            },
          };
      }
      onPop?.();
      return () => focused;
    },
    submit: async (values: unknown) => {
      const submit = elements(render().props.actions).find((e) => e.type === "submit")!;
      await (submit.props.onSubmit as (v: unknown) => Promise<void>)(values);
    },
    change: (id: string, value: unknown) => {
      const field = fields().find((e) => e.props.id === id)!;
      (field.props.onChange as (v: unknown) => void)(value);
    },
    boundaryOptions: () => {
      const dropdown = fields().find((e) => e.props.id === "boundary");
      return elements(dropdown?.props.children).map(({ props }) => ({ title: props.title, value: props.value }));
    },
    exclusionSummary: () => fields().find((e) => e.props.title === "个人排除")?.props.text as string,
    preview: () => fields().find((e) => e.props.title === "计算预览")?.props.text,
    value: (id: string) => fields().find((e) => e.props.id === id)?.props.value,
    error: (id: string) => fields().find((e) => e.props.id === id)?.props.error,
    openExclusions: (): Element | undefined => {
      pushed = undefined;
      const choose = action("管理个人排除日期");
      assert.ok(choose);
      (choose.props.onAction as () => void)();
      return pushed;
    },
    openCalendar: () => {
      const choose = action("从假期日历选择");
      assert.ok(choose, "form must expose calendar selection");
      (choose.props.onAction as () => void)();
      return pushed!;
    },
  };
}
const values = {
  title: "导航测试",
  targetDate: "2026-09-25",
  mode: "calendar",
  boundary: "target",
};

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("returning from either calendar restores keyboard focus to the date field without changing the draft", async () => {
  const app = harness(false);
  app.change("targetDate", values.targetDate);
  for (const open of [app.openCalendar, app.openExclusions]) {
    assert.ok(open());
    const focus = app.returnToForm();
    await settle();
    assert.equal(focus(), "targetDate");
    assert.equal(app.value("targetDate"), values.targetDate);
  }
});

test("one boundary selector preserves both flags on edit and saves the submitted choice", async () => {
  const fresh = harness(false);
  const options = fresh.boundaryOptions();
  assert.equal(options.length, 4);
  assert.equal(options.find((option) => option.value === fresh.value("boundary"))?.title, "不含今天 · 含目标日");
  for (const [title, includeToday, includeTarget, days] of [
    ["不含今天 · 含目标日", false, true, 2],
    ["含今天 · 含目标日", true, true, 3],
    ["含今天 · 不含目标日", true, false, 2],
    ["不含今天 · 不含目标日", false, false, 1],
  ] as const) {
    const option = options.find((item) => item.title === title);
    assert.ok(option);
    const event: CountdownEvent = {
      id: "edit",
      title: values.title,
      mode: "calendar",
      targetDate: "2026-09-16",
      includeToday,
      includeTarget,
    };
    const app = harness(true, event);
    assert.equal(app.value("boundary"), option.value);
    assert.match(String(app.preview()), new RegExp(`剩余 ${days} 自然日`));
    const calendar = app.openExclusions()!;
    assert.equal((calendar.props.event as CountdownEvent).includeToday, includeToday);
    assert.equal((calendar.props.event as CountdownEvent).includeTarget, includeTarget);
    // Submission can arrive before the host redraws the previously selected value.
    app.change("boundary", includeToday ? "target" : "both");
    await app.submit({ ...values, targetDate: event.targetDate, boundary: option.value });
    assert.deepEqual((await app.repository.list()).events, [event]);
  }
});

test("a missing or unknown boundary is rejected before saving an event", async () => {
  const app = harness(false);
  for (const boundary of [undefined, "unknown"]) {
    await app.submit({ ...values, boundary });
    assert.ok(app.error("boundary"));
    assert.equal((await app.repository.list()).events.length, 0);
  }
});

test("a valid local workday preview updates with exclusions, boundaries and mode but ignores notes", async () => {
  const app = harness(false);
  await loadCalendar([2026], app.store, async () => ({
    year: 2026,
    papers: ["notice"],
    days: [
      { date: "2026-09-20", name: "国庆节", isOffDay: false },
      { date: "2026-09-25", name: "中秋节", isOffDay: true },
    ],
  }));
  assert.equal(app.preview(), undefined);
  app.change("targetDate", "2026-09-2");
  assert.equal(app.preview(), undefined);
  assert.deepEqual(app.archiveRequests, []);
  app.change("targetDate", "2026-09-25");
  const calendar = app.openExclusions()!;
  (calendar.props.onApplyExclusions as (dates: unknown[]) => void)(
    ["2026-09-19", "2026-09-20", "2026-09-21"].map((date) => ({ date })),
  );
  app.preview();
  await settle();
  assert.equal(app.preview(), "剩余 7 工作日 · 周五 · 中秋节放假");
  assert.match(app.exclusionSummary(), /已选 3 天 · 实扣 2 天/);
  const requests = app.archiveRequests.length;
  app.change("title", "示例");
  app.change("notes", "备注");
  assert.equal(app.preview(), "剩余 7 工作日 · 周五 · 中秋节放假");
  assert.equal(app.archiveRequests.length, requests);
  app.change("boundary", "both");
  assert.equal(app.preview(), "剩余 8 工作日 · 周五 · 中秋节放假");
  app.change("mode", "calendar");
  assert.equal(app.preview(), "剩余 12 自然日 · 周五 · 中秋节放假");
  assert.match(app.exclusionSummary(), /已选 3 天 · 不扣减/);
  app.change("boundary", "today");
  assert.equal(app.preview(), "剩余 11 自然日 · 周五 · 中秋节放假");
  app.change("targetDate", "2026-09-13");
  assert.equal(app.preview(), "已过期 · 周日 · 周末");
  app.change("targetDate", "2026-09-31");
  assert.equal(app.preview(), undefined);
});

test("the target day uses its own local bulletin even for natural days or an empty interval", async () => {
  const app = harness(false);
  await loadCalendar([2026], app.store, async () => ({
    year: 2026,
    papers: ["notice"],
    days: [{ date: "2026-09-20", name: "国庆节", isOffDay: false }],
  }));
  app.change("mode", "calendar");
  app.change("targetDate", "2026-09-20");
  assert.equal(app.exclusionSummary(), undefined);
  await settle();
  assert.equal(app.preview(), "剩余 6 自然日 · 周日 · 国庆节补班");
  app.change("targetDate", "2026-12-01");
  app.preview();
  await settle();
  assert.equal(app.preview(), "剩余 78 自然日 · 周二 · 假期未确认");
  assert.deepEqual(app.archiveRequests, [[2026], [2026, 2027]]);
  const fresh = harness(false);
  await loadCalendar([2026], fresh.store, async () => ({
    year: 2026,
    papers: ["notice"],
    days: [{ date: "2026-09-25", name: "中秋节", isOffDay: true }],
  }));
  fresh.change("targetDate", "2026-09-14");
  assert.equal(fresh.preview(), "剩余 0 工作日 · 周一 · 假期未确认");
  await settle();
  assert.equal(fresh.preview(), "剩余 0 工作日 · 周一 · 工作日");
});

test("editing an event estimates from missing local data and reflects a returned calendar selection", async () => {
  const app = harness(true, {
    title: values.title,
    targetDate: values.targetDate,
    includeToday: false,
    includeTarget: true,
    id: "edited",
    mode: "workday",
    excludedDates: [{ date: "2026-09-21" }],
  });
  assert.equal(app.preview(), "剩余 ≈ 8 工作日 · 周五 · 假期未确认");
  assert.match(app.exclusionSummary(), /已选 1 天 · 预计扣 1 天/);
  await settle();
  assert.equal(app.preview(), "剩余 ≈ 8 工作日 · 周五 · 假期未确认");
  assert.deepEqual(app.archiveRequests, [[2026]]);
  const calendar = app.openCalendar();
  (calendar.props.onSelect as (date: string) => void)("2026-09-14");
  assert.equal(app.preview(), "剩余 0 工作日 · 周一 · 假期未确认");
  assert.match(app.exclusionSummary(), /已选 1 天 · 实扣 0 天/);
});

test("an earlier archive read cannot replace the preview after selecting a different year", async () => {
  const app = harness(false);
  await loadCalendar([2026, 2027], app.store, async (year) => ({
    year,
    papers: ["notice"],
    days: [{ date: `${year}-01-01`, name: "元旦", isOffDay: true }],
  }));
  const read = app.store.getItem.bind(app.store);
  let unblock: () => void = () => {
    throw new Error("first read did not start");
  };
  let delayed = true;
  app.store.getItem = async (key) => {
    if (delayed && key === "holiday:2026") {
      delayed = false;
      await new Promise<void>((resolve) => {
        unblock = resolve;
      });
    }
    return read(key);
  };
  app.change("targetDate", "2026-09-25");
  assert.equal(app.preview(), "剩余 ≈ 9 工作日 · 周五 · 假期未确认");
  app.change("targetDate", "2027-01-01");
  app.preview();
  await settle();
  const newer = app.preview() as string;
  assert.match(newer, /^剩余 \d+ 工作日 · 周五 · 元旦放假$/);
  unblock();
  await settle();
  assert.equal(app.preview(), newer);
});

test("leaving either calendar without confirming keeps the draft and adopts newly archived holidays", async () => {
  for (const open of ["openCalendar", "openExclusions"] as const) {
    const app = harness(false);
    app.change("title", "出行");
    app.change("targetDate", "2026-09-25");
    const picker = app[open]()!;
    await settle();
    assert.equal(app.preview(), "剩余 ≈ 9 工作日 · 周五 · 假期未确认");
    await loadCalendar([2026], app.store, async () => ({
      year: 2026,
      papers: ["notice"],
      days: [{ date: "2026-09-25", name: "中秋节", isOffDay: true }],
    }));
    await (picker.props.onRefresh as (() => void) | undefined)?.();
    app.returnToForm();
    await settle();
    assert.equal(app.preview(), "剩余 8 工作日 · 周五 · 中秋节放假");
    assert.equal(app.value("title"), "出行");
    assert.equal(app.value("targetDate"), "2026-09-25");
    assert.equal((await app.repository.list()).events.length, 0);
  }
});

test("confirming exclusions reads newly archived data even when the target year did not change", async () => {
  const app = harness(false);
  app.change("targetDate", "2026-09-25");
  const picker = app.openExclusions()!;
  await settle();
  assert.equal(app.preview(), "剩余 ≈ 9 工作日 · 周五 · 假期未确认");
  await loadCalendar([2026], app.store, async () => ({
    year: 2026,
    papers: ["notice"],
    days: [{ date: "2026-09-25", name: "中秋节", isOffDay: true }],
  }));
  (picker.props.onApplyExclusions as (dates: unknown[]) => void)([{ date: "2026-09-25" }]);
  app.preview();
  await settle();
  assert.equal(app.preview(), "剩余 8 工作日 · 周五 · 中秋节放假");
  assert.match(app.exclusionSummary(), /已选 1 天 · 实扣 0 天/);
});
test("standalone create saves once then leaves the root form", async () => {
  const app = harness(false);
  await app.submit(values);
  assert.equal((await app.repository.list()).events.length, 1);
  assert.equal(app.location(), "root");
});
test("nested form saves and refreshes the list before returning", async () => {
  const app = harness(true);
  await app.submit(values);
  assert.equal((await app.repository.list()).events[0].title, "导航测试");
  assert.equal(app.refreshed(), true);
  assert.equal(app.location(), "list");
});
test("calendar selection fills only the date and preserves other form values", () => {
  const app = harness(false);
  app.change("title", "准备向媳妇求婚");
  app.change("mode", "calendar");
  app.change("boundary", "both");
  app.change("notes", "保留备注\n第二行");
  const calendar = app.openCalendar();
  (calendar.props.onSelect as (date: string) => void)("2026-10-01");
  assert.equal(app.value("targetDate"), "2026-10-01");
  assert.equal(app.value("title"), "准备向媳妇求婚");
  assert.equal(app.value("mode"), "calendar");
  assert.equal(app.value("boundary"), "both");
  assert.equal(app.value("notes"), "保留备注\n第二行");
});
test("opening and cancelling calendar leaves typed date and name untouched", () => {
  const app = harness(false);
  app.change("title", "保持内容");
  app.change("targetDate", "2026-10-22");
  app.change("notes", "取消也保留");
  app.openCalendar();
  assert.equal(app.value("targetDate"), "2026-10-22");
  assert.equal(app.value("title"), "保持内容");
  assert.equal(app.value("notes"), "取消也保留");
});

test("missing, malformed or unreachable dates do not invent a target or open the exclusion editor", () => {
  const app = harness(false);
  for (const date of ["", "2026-09-31", "2046-09-15"]) {
    app.change("targetDate", date);
    assert.equal(app.openCalendar().props.initialDate, undefined);
    assert.equal(app.openExclusions(), undefined);
    assert.ok(app.error("targetDate"));
  }
  app.change("targetDate", "2026-09-14");
  assert.equal(app.openCalendar().props.initialDate, "2026-09-14");
  assert.ok(app.openExclusions());
  assert.equal(app.error("targetDate"), undefined);
});

test("form saves notes and reports over-limit errors on notes rather than date", async () => {
  const app = harness(false);
  await app.submit({ ...values, notes: "字".repeat(1001) });
  assert.match(app.error("notes") as string, /1000/);
  assert.equal(app.error("targetDate"), undefined);
  assert.equal((await app.repository.list()).events.length, 0);
  await app.submit({ ...values, notes: "本地备注\n第二行" });
  assert.equal((await app.repository.list()).events[0].notes, "本地备注\n第二行");
});

test("excluded-date draft applies without losing fields, survives mode changes, and saves with the event", async () => {
  const app = harness(false);
  app.change("title", "保留名称");
  app.change("targetDate", "2026-09-25");
  app.change("notes", "保留备注");
  const calendar = app.openExclusions()!;
  (calendar.props.onApplyExclusions as (dates: unknown[]) => void)([{ date: "2026-09-21", reason: "请假" }]);
  assert.equal(app.value("title"), "保留名称");
  assert.equal(app.value("targetDate"), "2026-09-25");
  assert.equal(app.value("notes"), "保留备注");
  app.change("mode", "calendar");
  app.change("boundary", "today");
  const pickerOptions = app.openCalendar().props.pickerOptions as object;
  assert.deepEqual(
    { ...pickerOptions },
    {
      mode: "calendar",
      includeToday: true,
      includeTarget: false,
      excludedDates: [{ date: "2026-09-21", reason: "请假" }],
    },
  );
  const reopened = app.openExclusions()!;
  assert.equal((reopened.props.event as { excludedDates: { date: string }[] }).excludedDates[0].date, "2026-09-21");
  // Leaving this second calendar without applying must retain the earlier draft.
  await app.submit({ ...values, mode: "calendar" });
  assert.deepEqual((await app.repository.list()).events[0].excludedDates, [{ date: "2026-09-21", reason: "请假" }]);
});

test("form summary shows all four selected days as two complete ranges", () => {
  const app = harness(false);
  app.change("targetDate", "2026-10-22");
  const calendar = app.openExclusions()!;
  (calendar.props.onApplyExclusions as (dates: unknown[]) => void)(
    ["2026-09-28", "2026-09-29", "2026-09-30", "2026-10-08"].map((date) => ({ date })),
  );
  assert.equal(
    app.exclusionSummary(),
    "已选 4 天 · 预计扣 4 天 · ⌘⇧X 管理\n2026-09-28 → 2026-09-30 · 3 天\n2026-10-08 · 1 天",
  );
  app.change("mode", "calendar");
  assert.match(app.exclusionSummary(), /已选 4 天 · 不扣减/);
  assert.match(app.exclusionSummary(), /2026-10-08 · 1 天/);
  app.change("targetDate", "2026-10-");
  app.change("mode", "workday");
  assert.match(app.exclusionSummary(), /已选 4 天/);
  assert.doesNotMatch(app.exclusionSummary(), /实扣|预计扣/);
});

test("form truncates by ranges rather than days and separates different reasons", () => {
  const app = harness(true);
  app.change("targetDate", "2026-10-22");
  const calendar = app.openExclusions()!;
  (calendar.props.onApplyExclusions as (dates: unknown[]) => void)([
    { date: "2026-09-28", reason: "请假" },
    { date: "2026-09-29", reason: "出行" },
    { date: "2026-09-30", reason: "出行" },
    { date: "2026-10-08" },
    { date: "2026-10-10" },
    { date: "2026-10-12" },
  ]);
  assert.equal(
    app.exclusionSummary(),
    "已选 6 天 · 预计扣 5 天 · ⌘⇧X 管理\n2026-09-28 · 1 天\n2026-09-29 → 2026-09-30 · 2 天\n2026-10-08 · 1 天\n另有 2 段",
  );
});

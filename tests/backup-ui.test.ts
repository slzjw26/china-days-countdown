import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { EventRepository } from "../src/lib/repository";
import { MemoryStore } from "./support";

type Element = { type: unknown; props: Record<string, unknown> };
function elements(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const item = value as Element;
  return [item, ...elements(item.props.children)];
}

// Exercise the real file picker and submit handlers in a temporary directory, never a launcher's storage.
function harness(title: string) {
  const file = resolve("src/components/backup.tsx");
  const localRequire = createRequire(file);
  const store = new MemoryStore();
  const states: unknown[] = [];
  let cursor = 0;
  const calls: string[] = [];
  const host = {
    Action: { Push: "push", SubmitForm: "submit" },
    ActionPanel: { Section: "section" },
    Icon: {},
    Form: { FilePicker: "picker", Checkbox: "check", Description: "description", Separator: "separator" },
    useNavigation: () => ({ pop: () => calls.push("pop") }),
    Toast: { Style: {} },
    showToast: () => calls.push("toast"),
  };
  const exports: Record<string, unknown> = {};
  runInNewContext(
    ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      Error,
      require: (name: string) => {
        if (name === "@raycast/api") return host;
        if (name === "react")
          return {
            useRef: (value: unknown) => ({ current: value }),
            useState: (initial: unknown) => {
              const i = cursor++;
              if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
              return [
                states[i],
                (value: unknown) => {
                  states[i] = typeof value === "function" ? value(states[i]) : value;
                },
              ];
            },
          };
        if (name === "../lib/runtime")
          return {
            store,
            savedToast: () => calls.push("saved"),
            showError: (_title: string, error: unknown) => {
              throw error;
            },
          };
        return localRequire(name);
      },
    },
  );
  const actions = (exports.BackupActions as (props: unknown) => Element)({
    onImported: async () => {
      calls.push("reload");
    },
  });
  const target = elements(actions).find((e) => e.props.title === title)!.props.target as Element;
  function render() {
    cursor = 0;
    return (target.type as (props: unknown) => Element)(target.props);
  }
  return {
    repo: new EventRepository(store),
    calls,
    fields: () => elements(render().props.children),
    submit: async (path?: string) => {
      const action = elements(render().props.actions).find((e) => e.type === "submit")!;
      await (action.props.onSubmit as (v: unknown) => Promise<void>)({ path: path ? [path] : [] });
    },
  };
}

test("file picker exports then previews a conflict, writing only the selected copy after confirmation", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "days-transfer-"));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const source = harness("导出事项备份");
  const event = {
    id: "one",
    title: "团建",
    mode: "calendar" as const,
    targetDate: "2027-01-01",
    includeToday: true,
    includeTarget: false,
    notes: "原备注",
  };
  await source.repo.save(event);
  assert.equal(source.fields().find((e) => e.type === "picker")?.props.canChooseDirectories, true);
  assert.ok(source.fields().some((e) => String(e.props.text).includes("明文")));
  await source.submit(folder);
  const destination = harness("导入事项备份");
  await destination.repo.save({ ...event, notes: "本机备注" });
  await destination.submit(join(folder, readdirSync(folder)[0]));
  const checkbox = () => destination.fields().find((e) => e.type === "check")!;
  assert.equal(checkbox().props.value, false);
  (checkbox().props.onChange as (value: boolean) => void)(true);
  assert.equal(checkbox().props.value, true);
  assert.equal((await destination.repo.list()).events.length, 1);
  assert.deepEqual(destination.calls, []);
  await destination.submit();
  assert.deepEqual((await destination.repo.list()).events.map((e) => e.notes).sort(), ["原备注", "本机备注"]);
  assert.deepEqual(destination.calls.sort(), ["pop", "reload", "saved"]);
});

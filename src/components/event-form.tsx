import { Action, ActionPanel, environment, Form, Icon, popToRoot, useNavigation } from "@raycast/api";
import { randomUUID } from "node:crypto";
import { useEffect, useMemo, useRef, useState } from "react";
import { calendarYears, daySummary, describeDay } from "../lib/calendar";
import { interval, todayInZone, type ExcludedDate } from "../lib/dates";
import { emptyCalendar, loadCalendar } from "../lib/holidays";
import { HolidayCalendar } from "./holiday-calendar";
import { validateEvent, validateNotes, type CountdownEvent } from "../lib/model";
import { countdownPreview, exclusionSelectionSummary, isTinycast } from "../lib/presentation";
import { repository, savedToast, showError, store, timeZone } from "../lib/runtime";

interface Values {
  title: string;
  notes: string;
  targetDate: string;
  mode: string;
  boundary: string;
}

// The dropdown is local to the form. Calendars, saved events and backups keep the two independent flags.
const boundaries = [
  { value: "target", title: "不含今天 · 含目标日", includeToday: false, includeTarget: true },
  { value: "both", title: "含今天 · 含目标日", includeToday: true, includeTarget: true },
  { value: "today", title: "含今天 · 不含目标日", includeToday: true, includeTarget: false },
  { value: "neither", title: "不含今天 · 不含目标日", includeToday: false, includeTarget: false },
];

export function EventForm({ event, onSaved }: { event?: CountdownEvent; onSaved?: () => Promise<void> }) {
  const { pop, push } = useNavigation();
  const dateField = useRef<Form.TextField>(null);
  const [busy, setBusy] = useState(false);
  const [dateError, setDateError] = useState<string>();
  const [titleError, setTitleError] = useState<string>();
  const [notesError, setNotesError] = useState<string>();
  const [boundaryError, setBoundaryError] = useState<string>();
  const [excludedDates, setExcludedDates] = useState<ExcludedDate[]>(event?.excludedDates ?? []);
  const [id] = useState(() => event?.id ?? randomUUID());
  const [draft, setDraft] = useState<Values>(() => ({
    title: event?.title ?? "",
    notes: event?.notes ?? "",
    targetDate: event?.targetDate ?? "",
    mode: event?.mode ?? "workday",
    boundary:
      boundaries.find(
        (item) => item.includeToday === event?.includeToday && item.includeTarget === event?.includeTarget,
      )?.value ?? "target",
  }));

  const today = todayInZone(timeZone());
  const [calendar, setCalendar] = useState(emptyCalendar);
  const [revision, setRevision] = useState(0);
  const { targetDate, title, notes } = draft;
  const { includeToday, includeTarget } = boundaries.find((item) => item.value === draft.boundary) ?? boundaries[0];
  const mode = draft.mode === "workday" ? "workday" : "calendar";
  const { invalidTarget, preview, years } = useMemo(() => {
    const options = { targetDate, mode, includeToday, includeTarget, excludedDates } as const;
    try {
      interval(today, targetDate, options);
    } catch (error) {
      return { invalidTarget: error instanceof Error ? error.message : "请先填写有效的目标日期" };
    }
    const { result, deduction, years: countYears } = countdownPreview(today, options, calendar);
    const target = daySummary(targetDate, describeDay(targetDate, calendar, today));
    // Even when the target itself isn't counted, its holiday label needs the local bulletin.
    return {
      years: [...new Set([...countYears, ...calendarYears(targetDate.slice(0, 7))])].join(","),
      preview: { deduction, text: `${targetDate < today ? "" : "剩余 "}${result} · ${target}` },
    };
  }, [today, targetDate, mode, includeToday, includeTarget, excludedDates, calendar]);

  // Never wait for the network while typing. An opened calendar may have refreshed the archive.
  useEffect(() => {
    if (!years) return;
    let current = true;
    void loadCalendar(years.split(",").map(Number), store, undefined, Date.now(), false, true).then((data) => {
      if (current) setCalendar(data);
    });
    return () => {
      current = false;
    };
  }, [years, revision]);

  // Raycast tears down the grid after onPop, so a synchronous focus is lost during the transition.
  function restoreDateFocus() {
    if (!isTinycast(environment)) setTimeout(() => dateField.current?.focus(), 180);
  }

  function refreshPreview() {
    setRevision((value) => value + 1);
  }

  function chooseDate() {
    push(
      <HolidayCalendar
        today={today}
        initialCalendar={calendar}
        initialDate={invalidTarget ? undefined : draft.targetDate}
        pickerOptions={{ mode, includeToday, includeTarget, excludedDates }}
        onRefresh={refreshPreview}
        onSelect={(date) => {
          setDraft((previous) => ({ ...previous, targetDate: date }));
          setDateError(undefined);
          refreshPreview();
        }}
      />,
      restoreDateFocus,
    );
  }

  function chooseExclusions() {
    if (invalidTarget) {
      setDateError(invalidTarget);
      return;
    }
    push(
      <HolidayCalendar
        today={today}
        initialCalendar={calendar}
        initialDate={draft.targetDate}
        event={{ id, title, notes, targetDate, mode, includeToday, includeTarget, excludedDates }}
        onRefresh={refreshPreview}
        onApplyExclusions={(dates) => {
          setExcludedDates(dates);
          refreshPreview();
        }}
      />,
      restoreDateFocus,
    );
  }

  async function submit(values: Values) {
    if (busy) return;
    setTitleError(undefined);
    setDateError(undefined);
    setNotesError(undefined);
    setBoundaryError(undefined);
    if (!values.title.trim() || values.title.trim().length > 80) {
      setTitleError("名称须为 1–80 个字符");
      return;
    }
    try {
      validateNotes(values.notes);
    } catch (error) {
      setNotesError(error instanceof Error ? error.message : "请检查备注");
      return;
    }
    const selected = boundaries.find((item) => item.value === values.boundary);
    if (!selected) {
      setBoundaryError("请选择日期计入方式");
      return;
    }
    let candidate: CountdownEvent;
    try {
      candidate = validateEvent({
        ...values,
        id,
        excludedDates,
        includeToday: selected.includeToday,
        includeTarget: selected.includeTarget,
      });
      interval(todayInZone(timeZone()), candidate.targetDate, candidate);
    } catch (error) {
      setDateError(error instanceof Error ? error.message : "请检查输入");
      return;
    }
    setBusy(true);
    try {
      await repository.save(candidate);
      await savedToast(event ? "事件已更新" : "事件已创建");
      if (onSaved) {
        await onSaved();
        pop();
      } else {
        // The standalone command is already the root view; pop() would do nothing.
        await popToRoot({ clearSearchBar: true });
      }
    } catch (error) {
      await showError("保存失败", error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Form
      navigationTitle={event ? "编辑倒计时" : "创建倒计时"}
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={event ? "保存修改" : "创建事项"} onSubmit={submit} />
          <Action
            title="从假期日历选择"
            icon={Icon.Calendar}
            shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
            onAction={chooseDate}
          />
          <Action
            title="管理个人排除日期"
            icon={Icon.Calendar}
            shortcut={{ modifiers: ["cmd", "shift"], key: "x" }}
            onAction={chooseExclusions}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="title"
        title="事项名称"
        placeholder="例如：准备向媳妇求婚"
        value={draft.title}
        error={titleError}
        onChange={(title) => {
          setDraft((previous) => ({ ...previous, title }));
          setTitleError(undefined);
        }}
      />
      <Form.TextField
        id="targetDate"
        ref={dateField}
        title="目标日期"
        placeholder="YYYY-MM-DD 或 ⌘⇧D 选日期"
        value={draft.targetDate}
        error={dateError}
        onChange={(targetDate) => {
          setDraft((previous) => ({ ...previous, targetDate }));
          setDateError(undefined);
        }}
        info="输入 YYYY-MM-DD，或按 ⌘⇧D 从假期日历选择（也可在 Actions 中打开）。1900–2199 年，未来最长 20 年。"
      />
      <Form.Dropdown
        id="mode"
        title="计算方式"
        info="工作日：排除周末和节假日，计入调休补班；自然日：每天都算。假期数据不完整时，工作日结果显示估算。"
        value={draft.mode}
        onChange={(mode) => setDraft((previous) => ({ ...previous, mode }))}
      >
        <Form.Dropdown.Item value="workday" title="中国工作日（含调休补班）" />
        <Form.Dropdown.Item value="calendar" title="自然日" />
      </Form.Dropdown>
      <Form.Dropdown
        id="boundary"
        title="日期计入"
        info="今天就是目标日时，两端都计入才算一天。按工作日计算时，休息日仍不计入。"
        value={draft.boundary}
        error={boundaryError}
        onChange={(boundary) => {
          setDraft((previous) => ({ ...previous, boundary }));
          setBoundaryError(undefined);
        }}
      >
        {boundaries.map(({ value, title }) => (
          <Form.Dropdown.Item key={value} value={value} title={title} />
        ))}
      </Form.Dropdown>
      <Form.Separator />
      {preview && <Form.Description title="计算预览" text={preview.text} />}
      {(mode === "workday" || excludedDates.length > 0) && (
        <Form.Description
          title="个人排除"
          text={exclusionSelectionSummary(excludedDates, mode === "calendar" ? "不扣减" : preview?.deduction)}
        />
      )}
      <Form.TextArea
        id="notes"
        title="备注"
        placeholder="选填"
        info="最多 1000 字，仅保存在本地，并在事项详情中展示。"
        value={draft.notes}
        error={notesError}
        onChange={(notes) => {
          setDraft((previous) => ({ ...previous, notes }));
          setNotesError(undefined);
        }}
      />
    </Form>
  );
}

import {
  Action,
  ActionPanel,
  clearSearchBar,
  environment,
  Form,
  Grid,
  Icon,
  Keyboard,
  useNavigation,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  visibleCalendarYears,
  dayImage,
  daySummary,
  describeDay,
  monthCells,
  monthFocus,
  shiftMonth,
} from "../lib/calendar";
import { parseDay, requiredYears, type CountOptions, type ExcludedDate } from "../lib/dates";
import { emptyCalendar, loadCalendar, type Calendar } from "../lib/holidays";
import { validateExcludedDates, type CountdownEvent } from "../lib/model";
import { countdownPreview, isTinycast } from "../lib/presentation";
import { showError, store } from "../lib/runtime";

const monthNumbers = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
const navigationHint = "⌘← / ⌘→ 切月 · ⌘T 今天";

export interface HolidayCalendarProps {
  today: string;
  initialDate?: string;
  initialCalendar?: Calendar;
  event?: CountdownEvent;
  pickerOptions?: CountOptions;
  onSelect?: (date: string) => void;
  onRefresh?: () => void | Promise<void>;
  onApplyExclusions?: (dates: ExcludedDate[]) => void;
}

/** Prefer the newest applicable bulletin, including next year's overrides for December. */
function mergeCalendar(previous: Calendar, fetched: Calendar): Calendar {
  const next = {
    days: new Map(previous.days),
    details: new Map(previous.details),
    bulletins: { ...previous.bulletins, ...fetched.bulletins },
    missingYears: [...previous.missingYears.filter((year) => !fetched.bulletins[year]), ...fetched.missingYears],
    staleYears: [...previous.staleYears.filter((year) => !fetched.bulletins[year]), ...fetched.staleYears],
  };
  for (const [date, detail] of fetched.details) {
    if ((next.details.get(date)?.bulletinYear ?? 0) <= detail.bulletinYear) {
      next.details.set(date, detail);
      next.days.set(date, detail.isOffDay);
    }
  }
  return next;
}

/** One month grid serves selection and read-only inspection; editing never mutates storage here. */
export function HolidayCalendar({
  today,
  initialDate,
  initialCalendar,
  event,
  pickerOptions,
  onSelect,
  onRefresh,
  onApplyExclusions,
}: HolidayCalendarProps) {
  const { pop } = useNavigation();
  const [excludedDates, setExcludedDates] = useState<ExcludedDate[]>(event?.excludedDates ?? []);
  const editingExclusions = Boolean(onApplyExclusions);
  const displayEvent = useMemo(
    () => (editingExclusions && event ? { ...event, excludedDates } : event),
    [editingExclusions, event, excludedDates],
  );
  // With no valid target, focus today without marking it as a confirmed choice.
  const target = event?.targetDate ?? initialDate;
  const focus = initialDate ?? target ?? today;
  const [month, setMonth] = useState(focus.slice(0, 7));
  const [selected, setSelected] = useState<string | null>(focus);
  const [query, setQuery] = useState("");
  const tinycast = isTinycast(environment);
  const cells = useMemo(() => monthCells(month, tinycast), [month, tinycast]);
  const sourceYears = useMemo(() => visibleCalendarYears(month, tinycast), [month, tinycast]);
  const [gridKey, setGridKey] = useState(0);
  const pendingDate = useRef<string | undefined>(undefined);
  const latest = `${Number(today.slice(0, 4)) + 20}${today.slice(4)}`;
  const editingDraft = Boolean(onSelect || onApplyExclusions);
  // The following month may still show selectable dates from the end of the allowed range.
  const previewWorkdays = pickerOptions?.mode === "workday" && cells.some((day) => day && day <= latest);
  const [calendar, setCalendar] = useState<Calendar>(initialCalendar ?? emptyCalendar());
  const calendarRef = useRef(calendar);
  const sequence = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const refresh = useCallback(
    async (force = false) => {
      const ticket = ++sequence.current;
      setLoading(true);
      setError(undefined);
      const pending = queue.current.then(async () => {
        try {
          const previous = calendarRef.current;
          const needed = [
            ...new Set([
              ...sourceYears,
              ...(event?.mode === "workday" ? requiredYears(today, event.targetDate, event) : []),
            ]),
          ];
          // A provisional snapshot can arrive before the list finishes downloading the bulletin.
          const missing = needed.filter(
            (year) => !previous.bulletins[year] || previous.bulletins[year].state === "missing",
          );
          const fetched = await loadCalendar(force ? needed : missing, store, undefined, Date.now(), force);
          let next = force ? fetched : mergeCalendar(previous, fetched);
          // A date jump may skip many years. Only read their archives, never download them on focus.
          if (previewWorkdays) {
            const extra: number[] = [];
            for (let year = Number(today.slice(0, 4)); year < Number(month.slice(0, 4)); year++) {
              if (!next.bulletins[year] && !needed.includes(year)) extra.push(year);
            }
            if (extra.length)
              next = mergeCalendar(next, await loadCalendar(extra, store, undefined, Date.now(), false, true));
          }
          // Serialize data changes across month navigation so a forced refresh is never discarded.
          calendarRef.current = next;
          setCalendar(next);
          // Esc cancels the draft selection, but a downloaded bulletin is already in the local archive.
          const archiveUpdated = Object.values(fetched.bulletins).some((entry) => entry.state !== "missing");
          if (force || (editingDraft && archiveUpdated)) await onRefresh?.();
        } catch (error) {
          if (ticket === sequence.current) setError(error instanceof Error ? error.message : "日历读取失败");
        } finally {
          if (ticket === sequence.current) setLoading(false);
        }
      });
      queue.current = pending;
      await pending;
    },
    [month, sourceYears, event, today, onRefresh, previewWorkdays, editingDraft],
  );
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, [refresh]);

  function jump(date: string) {
    setQuery("");
    setMonth(date.slice(0, 7));
    setSelected(date);
    // Tinycast reads selectedItemId only once per native grid. Keep drafts in the parent.
    if (tinycast) setGridKey((key) => key + 1);
  }
  function changeMonth(next: string) {
    jump(monthFocus(next, selected));
  }
  function selectMonthOrYear(value: string) {
    changeMonth(value.length === 4 ? value + month.slice(4) : `${month.slice(0, 4)}-${value}`);
  }
  function searchDate(text: string) {
    // Clearing Tinycast's native query resets its grid to the first cell. Jump after that reset.
    if (!text && pendingDate.current) {
      jump(pendingDate.current);
      pendingDate.current = undefined;
      return;
    }
    pendingDate.current = undefined;
    const date = text.trim();
    try {
      parseDay(date);
    } catch {
      setQuery(text);
      return;
    }
    if (!tinycast) return jump(date);
    pendingDate.current = date;
    setQuery(text);
    clearQuery();
  }
  function clearQuery() {
    if (!tinycast) return setQuery("");
    void clearSearchBar({ forceScrollToTop: false }).catch((error) => {
      pendingDate.current = undefined;
      void showError("无法清空日期输入", error);
    });
  }
  const selectedDate = selected && cells.includes(selected) ? selected : undefined;
  const info = selectedDate ? describeDay(selectedDate, calendar, today, displayEvent) : undefined;
  // Only a target picker changes the end of the calculation when focus moves.
  const candidate = onSelect && selectedDate && selectedDate <= latest ? selectedDate : undefined;
  const preview = useMemo(() => {
    if (displayEvent) return countdownPreview(today, displayEvent, calendar);
    if (candidate && pickerOptions)
      return countdownPreview(today, { ...pickerOptions, targetDate: candidate }, calendar);
  }, [today, displayEvent, calendar, candidate, pickerOptions]);
  const summary =
    onApplyExclusions && preview
      ? `已选 ${excludedDates.length} 天 · ${preview.deduction} · ${target && target < today ? "" : "余 "}${preview.result}`
      : (preview?.result ?? (loading ? "正在读取假期…" : "选日后回填 · 休息日也可选"));
  // Tinycast omits the section and navigation titles. Fit the shortcuts and preview in one line.
  function calendarHint() {
    const hint = tinycast ? "⌘←/→ 切月  ⌘T 今天" : "";
    if (onApplyExclusions && preview) {
      if (!tinycast) return `${summary} · ⌘↵ 确认`;
      const deduction = preview.deduction.replaceAll(" ", "");
      const remaining = target && target < today ? preview.result : `余${preview.result.replaceAll(" ", "")}`;
      return `${hint}  ⌘↵ 确认 · 已选${excludedDates.length}天 ${deduction} ${remaining}`;
    }
    if (!selectedDate || !info) return `${hint} 输入 YYYY-MM-DD 定位日期`.trim();
    const day = daySummary(selectedDate, info);
    const dateLabel = tinycast
      ? `${selectedDate.slice(5).replace("-", "/")} ${day.replaceAll(" · ", " ")}`
      : `${Number(selectedDate.slice(5, 7))} 月 ${Number(selectedDate.slice(8))} 日 ${day}`;
    let result = info.participation;
    if (onSelect && selectedDate > latest) result = "目标日期超过 20 年";
    if (candidate && preview) {
      result = preview.result;
      if (candidate >= today) result = tinycast ? `余${result.replaceAll(" ", "")}` : `剩余 ${result}`;
    }
    return [hint, dateLabel, result].filter(Boolean).join(" · ");
  }
  const year = month.slice(0, 4);
  const years = useMemo(
    () =>
      Array.from({ length: 300 }, (_, i) => String(1900 + i)).map((value) => (
        <Grid.Dropdown.Item key={value} value={value} title={`${value} 年`} />
      )),
    [],
  );

  function toggleExclusion(date: string) {
    setExcludedDates((previous) =>
      previous.some((entry) => entry.date === date)
        ? previous.filter((entry) => entry.date !== date)
        : [...previous, { date }].sort((a, b) => a.date.localeCompare(b.date)),
    );
  }

  function actions(date?: string, explanation = "") {
    const entry = excludedDates.find((entry) => entry.date === date);
    if (query) {
      return (
        <ActionPanel>
          <Action
            title="请输入有效的 YYYY-MM-DD"
            icon={Icon.Warning}
            onAction={() => showError("无法定位日期", new Error("请输入 1900–2199 年的有效日期，如 2027-01-07"))}
          />
          <Action title="清空日期输入" onAction={clearQuery} />
        </ActionPanel>
      );
    }
    return (
      <ActionPanel>
        {date && onApplyExclusions && (
          <Action
            title={entry ? "取消排除" : "排除此日期"}
            icon={entry ? Icon.Minus : Icon.Plus}
            onAction={() => toggleExclusion(date)}
          />
        )}
        {onApplyExclusions && (
          <Action
            title="确认排除日期"
            icon={Icon.Checkmark}
            shortcut={{ modifiers: ["cmd"], key: "return" }}
            onAction={() => {
              onApplyExclusions(excludedDates);
              pop();
            }}
          />
        )}
        {entry && onApplyExclusions && (
          <Action.Push
            title="编辑排除原因"
            icon={Icon.Pencil}
            shortcut={Keyboard.Shortcut.Common.Edit}
            target={
              <ExclusionReasonForm
                entry={entry}
                onSave={(reason) =>
                  setExcludedDates((previous) =>
                    previous.map((item) =>
                      item.date === entry.date ? { date: entry.date, ...(reason ? { reason } : {}) } : item,
                    ),
                  )
                }
                onRemove={() => setExcludedDates((previous) => previous.filter((item) => item.date !== entry.date))}
              />
            }
          />
        )}
        {onApplyExclusions && excludedDates.length > 0 && (
          <ActionPanel.Submenu title={`已选日期（${excludedDates.length}）`} icon={Icon.List}>
            {excludedDates.map((entry) => (
              <Action
                key={entry.date}
                title={`${entry.date} · ${entry.reason || "个人安排"}`}
                onAction={() => jump(entry.date)}
              />
            ))}
          </ActionPanel.Submenu>
        )}
        {date && onSelect && date <= latest && (
          <Action
            title="选择此日期"
            icon={Icon.Checkmark}
            onAction={() => {
              onSelect(date);
              pop();
            }}
          />
        )}
        {date && onSelect && date > latest && (
          <Action
            title="目标日期超过 20 年"
            icon={Icon.Warning}
            onAction={() => showError("无法选择此日期", new Error(`最晚可选 ${latest}`))}
          />
        )}
        {date && <Action.CopyToClipboard title="复制日期说明" content={explanation} />}
        <ActionPanel.Section title="切换日期">
          <Action
            title="上个月"
            icon={Icon.ArrowLeft}
            shortcut={{ modifiers: ["cmd"], key: "arrowLeft" }}
            onAction={() => changeMonth(shiftMonth(month, -1))}
          />
          <Action
            title="下个月"
            icon={Icon.ArrowRight}
            shortcut={{ modifiers: ["cmd"], key: "arrowRight" }}
            onAction={() => changeMonth(shiftMonth(month, 1))}
          />
          <Action
            title="回到今天"
            icon={Icon.Calendar}
            shortcut={{ modifiers: ["cmd"], key: "t" }}
            onAction={() => jump(today)}
          />
          <ActionPanel.Submenu title="选择月份" icon={Icon.Calendar}>
            {monthNumbers.map((value, i) => (
              <Action key={value} title={`${i + 1} 月`} onAction={() => selectMonthOrYear(value)} />
            ))}
          </ActionPanel.Submenu>
        </ActionPanel.Section>
        <ActionPanel.Section title="日历数据">
          <Action
            title="刷新假期数据"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={() => refresh(true)}
          />
          <Action.OpenInBrowser title="数据来源：Holiday CN" url="https://github.com/NateScarlet/holiday-cn" />
        </ActionPanel.Section>
        {sourceYears.map((year) => {
          const bulletin = calendar.bulletins[year];
          const state =
            bulletin?.state === "ready" ? "已加载" : bulletin?.state === "stale" ? "使用缓存，待更新" : "假期未确认";
          const updated = bulletin?.fetchedAt ? new Date(bulletin.fetchedAt).toLocaleString("zh-CN") : "尚无缓存";
          return (
            <ActionPanel.Section key={year} title={`${year} · ${state} · ${updated}`}>
              <Action.CopyToClipboard
                title={`复制 ${year} 年数据状态`}
                content={`${year} 年：${state}\n缓存更新时间：${updated}\n${bulletin?.papers.join("\n") ?? ""}`}
              />
              {bulletin?.papers
                .filter((url) => /^https:\/\//.test(url))
                .map((url, index) => (
                  <Action.OpenInBrowser key={url} title={`查看 ${year} 年国务院公告 ${index + 1}`} url={url} />
                ))}
            </ActionPanel.Section>
          );
        })}
      </ActionPanel>
    );
  }

  return (
    <Grid
      key={gridKey}
      columns={7}
      aspectRatio="16/9"
      filtering={false}
      isLoading={loading}
      selectedItemId={selected ?? undefined}
      onSelectionChange={setSelected}
      searchText={query}
      onSearchTextChange={searchDate}
      navigationTitle={`${onApplyExclusions ? "个人排除日期" : onSelect ? "选择目标日期" : "假期日历"} · ${summary}`}
      searchBarPlaceholder={error ?? calendarHint()}
      searchBarAccessory={
        <Grid.Dropdown
          tooltip="选择年月"
          placeholder="搜索月份或年份"
          value={month.slice(5)}
          onChange={selectMonthOrYear}
        >
          <Grid.Dropdown.Section title="切换月份">
            {/* Keep month IDs stable. When all options disappear Raycast selects January. */}
            {monthNumbers.map((value, i) => (
              <Grid.Dropdown.Item
                key={value}
                value={value}
                title={`${year} 年 ${i + 1} 月`}
                keywords={[`${year}-${value}`]}
              />
            ))}
          </Grid.Dropdown.Section>
          <Grid.Dropdown.Section title="切换年份">{years}</Grid.Dropdown.Section>
        </Grid.Dropdown>
      }
      actions={actions()}
    >
      <Grid.Section
        title={query ? "输入 YYYY-MM-DD 定位日期" : navigationHint}
        subtitle={error ?? info?.description ?? "请选择日期"}
      >
        {cells.map((date, index) => {
          if (!date)
            return <Grid.Item key={`blank-${index}`} id={`blank-${index}`} content={Icon.Minus} actions={actions()} />;
          const day = describeDay(date, calendar, today, displayEvent);
          return (
            <Grid.Item
              key={date}
              id={date}
              content={{
                tooltip: [
                  day.description,
                  date === today ? "今天" : "",
                  date === target ? "目标日期（小旗）" : "",
                  onApplyExclusions && day.personalExcluded ? "回车取消排除" : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
                value: { source: dayImage(date, day, today, target, month, environment?.appearance === "dark") },
              }}
              actions={actions(date, day.description)}
            />
          );
        })}
      </Grid.Section>
    </Grid>
  );
}

/** Reasons stay in the calendar draft until the entire selection is confirmed. */
export function ExclusionReasonForm({
  entry,
  onSave,
  onRemove,
}: {
  entry: ExcludedDate;
  onSave: (reason: string | undefined) => void;
  onRemove: () => void;
}) {
  const { pop } = useNavigation();
  const [reason, setReason] = useState(entry.reason ?? "");
  const [error, setError] = useState<string>();
  return (
    <Form
      navigationTitle={`${entry.date} · 排除原因`}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="保存原因"
            onSubmit={(values: { reason: string }) => {
              try {
                const validated = validateExcludedDates([{ date: entry.date, reason: values.reason }]);
                onSave(validated?.[0].reason);
                pop();
              } catch (error) {
                setError(error instanceof Error ? error.message : "请检查排除原因");
              }
            }}
          />
          <Action
            title="取消排除此日期"
            icon={Icon.Minus}
            onAction={() => {
              onRemove();
              pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="reason"
        title="原因"
        placeholder="选填，例如：请假（最多 200 字）"
        value={reason}
        error={error}
        onChange={(value) => {
          setReason(value);
          setError(undefined);
        }}
      />
    </Form>
  );
}

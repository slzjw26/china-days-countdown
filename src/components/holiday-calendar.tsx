import { Action, ActionPanel, environment, Form, Grid, Icon, Keyboard, useNavigation } from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { visibleCalendarYears, dayImage, describeDay, monthCells, shiftMonth } from "../lib/calendar";
import { requiredYears, type ExcludedDate } from "../lib/dates";
import { emptyCalendar, loadCalendar, type Calendar } from "../lib/holidays";
import { validateExcludedDates, type CountdownEvent } from "../lib/model";
import { countdownPreview } from "../lib/presentation";
import { store } from "../lib/runtime";

export interface HolidayCalendarProps {
  today: string;
  initialDate?: string;
  initialCalendar?: Calendar;
  event?: CountdownEvent;
  onSelect?: (date: string) => void;
  onRefresh?: () => Promise<void>;
  onApplyExclusions?: (dates: ExcludedDate[]) => void;
}

/** One month grid serves selection and read-only inspection; editing never mutates storage here. */
export function HolidayCalendar({
  today,
  initialDate,
  initialCalendar,
  event,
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
              ...visibleCalendarYears(month),
              ...(event?.mode === "workday" ? requiredYears(today, event.targetDate, event) : []),
            ]),
          ];
          // A provisional snapshot can arrive before the list finishes downloading the bulletin.
          const missing = needed.filter(
            (year) => !previous.bulletins[year] || previous.bulletins[year].state === "missing",
          );
          const fetched = await loadCalendar(force ? needed : missing, store, undefined, Date.now(), force);
          const next = force
            ? fetched
            : {
                days: new Map(previous.days),
                details: new Map(previous.details),
                bulletins: { ...previous.bulletins, ...fetched.bulletins },
                missingYears: [
                  ...previous.missingYears.filter((year) => !fetched.bulletins[year]),
                  ...fetched.missingYears,
                ],
                staleYears: [...previous.staleYears.filter((year) => !fetched.bulletins[year]), ...fetched.staleYears],
              };
          if (!force)
            for (const [date, detail] of fetched.details) {
              if ((next.details.get(date)?.bulletinYear ?? 0) <= detail.bulletinYear) {
                next.details.set(date, detail);
                next.days.set(date, detail.isOffDay);
              }
            }
          // Serialize data changes across month navigation so a forced refresh is never discarded.
          calendarRef.current = next;
          setCalendar(next);
          if (force) await onRefresh?.();
        } catch (error) {
          if (ticket === sequence.current) setError(error instanceof Error ? error.message : "日历读取失败");
        } finally {
          if (ticket === sequence.current) setLoading(false);
        }
      });
      queue.current = pending;
      await pending;
    },
    [month, event, today, onRefresh],
  );
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, [refresh]);

  function changeMonth(value: string) {
    setMonth(value);
    setSelected(`${value}-01`);
  }
  const selectedDate = selected && monthCells(month).includes(selected) ? selected : undefined;
  const info = selectedDate ? describeDay(selectedDate, calendar, today, displayEvent) : undefined;
  // Moving focus should not recount a multi-year interval.
  const preview = useMemo(
    () => displayEvent && countdownPreview(today, displayEvent, calendar),
    [today, displayEvent, calendar],
  );
  const summary =
    onApplyExclusions && preview
      ? `已选 ${excludedDates.length} 天 · ${preview.deduction} · ${target && target < today ? "" : "余 "}${preview.result}`
      : (preview?.result ?? (loading ? "正在读取假期…" : "选日后回填 · 休息日也可选"));
  const latest = `${Math.min(2199, Number(today.slice(0, 4)) + 20)}${today.slice(4)}`;
  const sourceYears = visibleCalendarYears(month);

  function toggleExclusion(date: string) {
    setExcludedDates((previous) =>
      previous.some((entry) => entry.date === date)
        ? previous.filter((entry) => entry.date !== date)
        : [...previous, { date }].sort((a, b) => a.date.localeCompare(b.date)),
    );
  }

  function actions(date?: string, explanation = "") {
    const entry = excludedDates.find((entry) => entry.date === date);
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
                onAction={() => {
                  setMonth(entry.date.slice(0, 7));
                  setSelected(entry.date);
                }}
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
            onAction={() => {
              setMonth(today.slice(0, 7));
              setSelected(today);
            }}
          />
          <ActionPanel.Submenu title="选择月份" icon={Icon.Calendar}>
            {Array.from({ length: 12 }, (_, i) => {
              const value = `${month.slice(0, 4)}-${String(i + 1).padStart(2, "0")}`;
              return <Action key={value} title={`${i + 1} 月`} onAction={() => changeMonth(value)} />;
            })}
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
      columns={7}
      aspectRatio="16/9"
      filtering={false}
      isLoading={loading}
      selectedItemId={selected ?? undefined}
      onSelectionChange={setSelected}
      navigationTitle={`${onApplyExclusions ? "个人排除日期" : onSelect ? "选择目标日期" : "假期日历"} · ${summary}`}
      searchBarPlaceholder={
        onApplyExclusions ? "回车选 / 取消 · ⌘↩ 确认 · Esc 取消全部修改" : "⌘← / ⌘→ 切月 · ⌘T 今天 · ⌘K 更多"
      }
      searchBarAccessory={
        <Grid.Dropdown
          tooltip="选择年份"
          value={month.slice(0, 4)}
          onChange={(year) => changeMonth(`${year}${month.slice(4)}`)}
        >
          {Array.from({ length: 300 }, (_, i) => String(1900 + i)).map((year) => (
            <Grid.Dropdown.Item key={year} value={year} title={`${year} 年`} />
          ))}
        </Grid.Dropdown>
      }
      actions={actions()}
    >
      <Grid.Section title={`${month} · ${summary}`} subtitle={error ?? info?.description ?? "请选择日期"}>
        {monthCells(month).map((date, index) => {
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

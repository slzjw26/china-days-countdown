import { Action, ActionPanel, Color, Detail, environment, Icon, Keyboard } from "@raycast/api";
import { useCallback, useState } from "react";
import { useCountdowns } from "../hooks/use-countdowns";
import { dateRangeLabel, detailMarkdown, supportsDetailCards } from "../lib/presentation";
import { EventForm } from "./event-form";
import { HolidayCalendar } from "./holiday-calendar";

/** Detail owns live event data so an edit returns to an up-to-date page. */
export function EventDetail({ eventId, onChanged }: { eventId: string; onChanged: () => Promise<void> }) {
  const { snapshot, isLoading, error, reload } = useCountdowns();
  const [textOnly, setTextOnly] = useState(false);
  const row = snapshot?.rows.find((row) => row.event.id === eventId);
  const updated = useCallback(async () => {
    await reload();
    await onChanged();
  }, [reload, onChanged]);
  if (!row || !snapshot)
    return (
      <Detail
        isLoading={isLoading}
        markdown={error ?? (isLoading ? "正在读取事项…" : "事项不存在或已删除，请返回列表。")}
      />
    );

  const { event } = row;
  const canShowCards = supportsDetailCards(environment, row);
  const cards = canShowCards && !textOnly;
  const mode = event.mode === "workday" ? "中国工作日" : "自然日";
  return (
    <Detail
      isLoading={isLoading}
      navigationTitle={event.title}
      markdown={detailMarkdown(snapshot.today, row, snapshot.calendar, {
        supportPath: environment.supportPath,
        appearance: environment.appearance,
        textOnly,
      })}
      metadata={
        cards ? undefined : (
          <Detail.Metadata>
            <Detail.Metadata.Label
              title="目标日期"
              text={event.targetDate}
              icon={{ source: Icon.Calendar, tintColor: Color.Blue }}
            />
            <Detail.Metadata.Label title="今天" text={snapshot.today} icon={Icon.Clock} />
            <Detail.Metadata.Separator />
            <Detail.Metadata.TagList title="日期选项">
              <Detail.Metadata.TagList.Item
                text={event.includeToday ? "✓ 含今天" : "− 不含今天"}
                color={event.includeToday ? Color.Green : Color.SecondaryText}
              />
              <Detail.Metadata.TagList.Item
                text={event.includeTarget ? "✓ 含目标日" : "− 不含目标日"}
                color={event.includeTarget ? Color.Green : Color.SecondaryText}
              />
            </Detail.Metadata.TagList>
            <Detail.Metadata.Label
              title="计算区间"
              text={row.error ? "无法计算" : dateRangeLabel(snapshot.today, event)}
            />
            <Detail.Metadata.Separator />
            <Detail.Metadata.Label title="计算方式" text={mode} />
          </Detail.Metadata>
        )
      }
      actions={
        <ActionPanel>
          {!row.error && (
            <Action.Push
              title="查看假期日历"
              icon={Icon.Calendar}
              target={
                <HolidayCalendar
                  today={snapshot.today}
                  initialDate={event.targetDate}
                  event={event}
                  initialCalendar={snapshot.calendar}
                  onRefresh={updated}
                />
              }
            />
          )}
          <Action.Push
            title="编辑事项"
            icon={Icon.Pencil}
            shortcut={Keyboard.Shortcut.Common.Edit}
            target={<EventForm event={event} onSaved={updated} />}
          />
          <Action
            title="刷新事项"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={updated}
          />
          {canShowCards && (
            <Action
              title={cards ? "查看文字详情" : "查看图文详情"}
              icon={cards ? Icon.Text : Icon.Calendar}
              onAction={() => setTextOnly((value) => !value)}
            />
          )}
        </ActionPanel>
      }
    />
  );
}

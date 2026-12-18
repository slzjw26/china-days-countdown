import { Action, ActionPanel, Icon, launchCommand, LaunchType, Widget } from "@raycast/api";
import { useCountdowns } from "../hooks/use-countdowns";
import { featuredRows } from "../lib/overview";
import { showError } from "../lib/runtime";
import type { CountdownRow } from "../lib/snapshot";

// Widget actions launch a view command by ID. The destination resolves the latest record.
async function open(name: "countdowns" | "create-countdown", eventId?: string) {
  try {
    await launchCommand({ name, type: LaunchType.UserInitiated, context: eventId ? { eventId } : undefined });
  } catch (error) {
    await showError("打开倒计时失败", error);
  }
}

export function itemActions(eventId: string) {
  return (
    <ActionPanel>
      <Action title="查看事项详情" icon={Icon.Document} onAction={() => open("countdowns", eventId)} />
    </ActionPanel>
  );
}

export function itemTooltip({ event, warning, error }: CountdownRow) {
  return [event.title, event.targetDate, error ?? warning].filter(Boolean).join(" · ");
}

/** Both templates render the same live selection, independently of the menu bar's visibility. */
export function useWidgetCountdowns() {
  const { snapshot, isLoading, error } = useCountdowns("widget");
  const rows = snapshot && error === undefined ? featuredRows(snapshot) : [];
  const failed = error !== undefined || (!rows.length && !!snapshot?.invalidCount);
  const list = <Action title="查看全部倒计时" icon={Icon.List} onAction={() => open("countdowns")} />;
  const create = <Action title="创建倒计时" icon={Icon.Plus} onAction={() => open("create-countdown")} />;
  const createFirst = !rows.length && !failed && !isLoading;
  const actions = (
    <ActionPanel>
      {createFirst ? create : list}
      {createFirst ? list : create}
    </ActionPanel>
  );
  const empty = (
    <Widget.EmptyState
      title={failed ? "倒计时读取失败" : "暂无即将到来的事项"}
      subtitle={failed ? "打开列表检查本地数据" : "回车创建倒计时"}
    />
  );
  return { rows, today: snapshot?.today ?? "", pinnedId: snapshot?.pinnedId, isLoading, actions, empty };
}

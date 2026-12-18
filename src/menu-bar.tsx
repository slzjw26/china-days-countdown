import { Icon, launchCommand, LaunchType, MenuBarExtra } from "@raycast/api";
import { useCountdowns } from "./hooks/use-countdowns";
import { featuredRows } from "./lib/overview";
import { selectionOptions } from "./lib/selection";
import { repository, showError, store } from "./lib/runtime";
import { menuTitle } from "./lib/snapshot";

export default function Command() {
  const { snapshot, isLoading, error, reload } = useCountdowns("menu");
  const row = snapshot && featuredRows(snapshot)[0];
  const compact = snapshot?.menuCompact;

  const options = selectionOptions(snapshot?.rows.map((item) => item.event) ?? [], snapshot?.pinnedId);
  async function pin(id?: string) {
    if (options.find((option) => option.id === id)?.disabled) return;
    try {
      await repository.setPinned(id);
      await reload();
    } catch (error) {
      await showError("设置失败", error);
    }
  }
  async function openList(eventId?: string) {
    try {
      await launchCommand({
        name: "countdowns",
        type: LaunchType.UserInitiated,
        context: eventId ? { eventId } : undefined,
      });
    } catch (error) {
      await showError("打开列表失败", error);
    }
  }
  if (snapshot ? !snapshot.menuEnabled : !isLoading && !error) return null;
  return (
    <MenuBarExtra
      icon={error ? Icon.Warning : Icon.Calendar}
      isLoading={isLoading}
      title={error ? "倒计时读取失败" : snapshot ? menuTitle(row, snapshot.today, compact) : "倒计时…"}
      tooltip={
        error ?? `${compact || !row ? "中国工作日倒计时" : row.event.title}${row?.warning ? ` · ${row.warning}` : ""}`
      }
    >
      {row && <MenuBarExtra.Item title={menuTitle(row, snapshot?.today)} />}
      <MenuBarExtra.Item title={`今天：${snapshot?.today ?? "加载中"}`} />
      {row && (
        <MenuBarExtra.Item
          title={`目标：${row.event.targetDate} · ${row.event.includeToday ? "含" : "不含"}今天 / ${row.event.includeTarget ? "含" : "不含"}目标日`}
        />
      )}
      {row?.warning && <MenuBarExtra.Item title={row.warning} icon={Icon.Warning} />}
      {row?.error && <MenuBarExtra.Item title={row.error} icon={Icon.Warning} />}
      {!!snapshot?.invalidCount && (
        <MenuBarExtra.Item title={`${snapshot.invalidCount} 条本地记录无法读取，原始数据已保留`} icon={Icon.Warning} />
      )}
      <MenuBarExtra.Separator />
      {row && <MenuBarExtra.Item title="查看事项详情" icon={Icon.Document} onAction={() => openList(row.event.id)} />}
      <MenuBarExtra.Item title="查看和管理倒计时" icon={Icon.List} onAction={() => openList()} />
      <MenuBarExtra.Submenu title="选择首选事项" icon={Icon.Pin}>
        {options.map((option) => (
          <MenuBarExtra.Item
            key={option.id ?? "automatic"}
            title={option.selected ? "● " + option.title : option.title}
            onAction={option.disabled ? undefined : () => pin(option.id)}
          />
        ))}
      </MenuBarExtra.Submenu>
      <MenuBarExtra.Item
        title={compact ? "显示事项名称" : "精简为仅显示天数"}
        onAction={async () => {
          try {
            await store.setItem("settings:menu-compact", String(!compact));
            await reload();
          } catch (error) {
            await showError("菜单栏样式设置失败", error);
          }
        }}
      />
      <MenuBarExtra.Item title="刷新节假日数据" icon={Icon.ArrowClockwise} onAction={() => reload(true)} />
      <MenuBarExtra.Item
        title="隐藏菜单栏"
        onAction={async () => {
          try {
            await store.setItem("settings:menu-enabled", "false");
            await reload();
          } catch (error) {
            await showError("隐藏失败", error);
          }
        }}
      />
    </MenuBarExtra>
  );
}

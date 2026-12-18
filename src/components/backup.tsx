import { Action, ActionPanel, Form, Icon, showToast, Toast, useNavigation } from "@raycast/api";
import { basename } from "node:path";
import { useRef, useState } from "react";
import { applyBackup, exportBackup, importPin, parseBackup, previewBackup, type ImportPreview } from "../lib/backup";
import { readBackupFile, writeBackupFile } from "../lib/backup-files";
import { savedToast, showError, store } from "../lib/runtime";
import type { CountdownEvent } from "../lib/model";

type ImportProps = { onImported: () => Promise<void> };

export function BackupActions({ onImported }: ImportProps) {
  return (
    <ActionPanel.Section title="备份与迁移">
      <Action.Push title="导出事项备份" icon={Icon.Upload} target={<BackupForm />} />
      <Action.Push title="导入事项备份" icon={Icon.Download} target={<BackupForm onImported={onImported} />} />
    </ActionPanel.Section>
  );
}

function describe(event: CountdownEvent) {
  return `${event.title} · ${event.targetDate}`;
}

function changes(local: CountdownEvent | undefined, incoming: CountdownEvent) {
  if (!local) return "本机记录无法读取，原记录将保留";
  const labels = [
    local.title !== incoming.title && "名称",
    local.targetDate !== incoming.targetDate && "目标日期",
    local.mode !== incoming.mode && "计算方式",
    (local.includeToday !== incoming.includeToday || local.includeTarget !== incoming.includeTarget) && "日期边界",
    local.notes !== incoming.notes && "备注",
    JSON.stringify(local.excludedDates) !== JSON.stringify(incoming.excludedDates) && "个人排除日期",
  ];
  return `本机：${describe(local)}\n差异：${labels.filter(Boolean).join("、")}`;
}

function BackupForm({ onImported }: Partial<ImportProps>) {
  const { pop } = useNavigation();
  const [preview, setPreview] = useState<ImportPreview>();
  const [copies, setCopies] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  function reset() {
    setPreview(undefined);
    setCopies(new Set());
  }

  async function submit({ path }: { path?: string[] }) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      if (!preview || !onImported) {
        if (path?.length !== 1) throw new Error(onImported ? "请选择一个备份文件" : "请选择一个保存目录");
        if (onImported) {
          const backup = parseBackup(readBackupFile(path[0]));
          setPreview(await previewBackup(store, backup));
        } else {
          const file = writeBackupFile(path[0], await exportBackup(store));
          await showToast({ style: Toast.Style.Success, title: "已导出事项备份", message: basename(file) });
          pop();
        }
        return;
      }
      let count: number;
      try {
        count = await applyBackup(store, preview, copies);
      } catch (error) {
        reset();
        await onImported();
        await showError("导入中断，已写入的事项会保留，请重新预览", error);
        return;
      }
      pop();
      await savedToast(`已导入 ${count} 条事项`);
      await onImported();
    } catch (error) {
      await showError(preview ? "列表刷新失败，请重新打开倒计时" : onImported ? "无法预览备份" : "导出失败", error);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (!preview)
    return (
      <Form
        key="file"
        navigationTitle={onImported ? "导入事项备份" : "导出事项备份"}
        isLoading={busy}
        actions={
          <ActionPanel>
            <Action.SubmitForm title={onImported ? "预览导入" : "导出事项备份"} onSubmit={submit} />
          </ActionPanel>
        }
      >
        <Form.FilePicker
          id="path"
          title={onImported ? "备份文件" : "保存目录"}
          canChooseFiles={!!onImported}
          canChooseDirectories={!onImported}
          allowMultipleSelection={false}
        />
        <Form.Description
          text={
            onImported
              ? "选择本扩展导出的 JSON 文件（最大 10 MiB）。确认前只预览，导入时不会覆盖本机事项。"
              : "JSON 文件为明文，包含所有事项、备注、个人排除日期及原因和固定项。请选择私密目录妥善保存。"
          }
        />
      </Form>
    );

  const added = preview.rows.filter((row) => row.kind === "new");
  const conflicts = preview.rows.filter((row) => row.kind === "conflict");
  const duplicates = preview.rows.length - added.length - conflicts.length;
  const pin = importPin(preview, copies);
  const pinned = preview.rows.find((row) => row.target.id === pin)?.target;
  return (
    <Form
      key="preview"
      navigationTitle="预览导入"
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="确认导入" onSubmit={submit} />
          <Action
            title="重新选择文件"
            icon={Icon.Folder}
            onAction={() => {
              if (!running.current) reset();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description
        title="导入预览"
        text={`新增 ${added.length} · 重复跳过 ${duplicates} · 冲突 ${conflicts.length} · 另存副本 ${copies.size}`}
      />
      <Form.Description
        title="固定事项"
        text={preview.localPin ? "保留本机固定事项" : pinned ? `恢复固定：${describe(pinned)}` : "自动选择最近事项"}
      />
      {conflicts.length > 0 && (
        <Form.Description title="处理冲突" text="默认跳过。仅勾选需要另存副本的事项，本机原件会保留。" />
      )}
      {conflicts.map(({ event, local }) => (
        <Form.Checkbox
          key={event.id}
          id={`copy-${event.id}`}
          label={`另存副本 · ${describe(event)}`}
          info={changes(local, event)}
          value={copies.has(event.id)}
          onChange={(include) =>
            setCopies((previous) => {
              const next = new Set(previous);
              if (include) next.add(event.id);
              else next.delete(event.id);
              return next;
            })
          }
        />
      ))}
      {added.length > 0 && (
        <Form.Description title="新增事项" text={added.map((row) => describe(row.event)).join("\n")} />
      )}
    </Form>
  );
}

import { Buffer } from "node:buffer";
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

function checkSize(bytes: number) {
  if (bytes > 10 * 1024 * 1024) throw new Error("备份文件不能超过 10 MiB");
}

export function readBackupFile(file: string): string {
  const entry = statSync(file);
  if (!entry.isFile()) throw new Error("请选择 JSON 文件");
  checkSize(entry.size);
  const bytes = readFileSync(file);
  if (bytes.length !== entry.size) throw new Error("文件读取不完整，请重新选择");
  const text = bytes.toString("utf8");
  if (!bytes.equals(Buffer.from(text, "utf8"))) throw new Error("备份文件不是有效的 UTF-8 文本");
  return text;
}

export function writeBackupFile(folder: string, text: string, now = new Date()): string {
  const bytes = Buffer.from(text, "utf8");
  checkSize(bytes.length);
  const path = join(folder, `china-days-countdown-${now.toISOString().replace(/[:.]/g, "-")}.json`);
  // Tinycast forwards openSync flags and permissions but ignores writeFile options.
  const fd = openSync(path, "wx", 0o600);
  try {
    try {
      for (let offset = 0; offset < bytes.length;) {
        const written = writeSync(fd, bytes, offset, bytes.length - offset);
        if (!Number.isInteger(written) || written <= 0 || written > bytes.length - offset)
          throw new Error("备份文件写入中断");
        offset += written;
      }
    } finally {
      closeSync(fd);
    }
    if (readBackupFile(path) !== text) throw new Error("备份文件回读校验失败");
  } catch (error) {
    // Clean up only after a successful exclusive open, never an existing user's file.
    try {
      unlinkSync(path);
    } catch {
      throw new Error(`导出失败，请自行清理未完成的文件 ${path}`, { cause: error });
    }
    throw error;
  }
  return path;
}

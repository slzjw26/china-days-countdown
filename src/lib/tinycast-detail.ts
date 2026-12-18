import { Buffer } from "node:buffer";
import { weekday, weekNames } from "./calendar";
import { formatDay, interval } from "./dates";
import type { CountdownRow } from "./snapshot";

const light = {
  panel: "#edf4ff",
  ink: "#142e56",
  muted: "#415a78",
  accent: "#205ddb",
  divider: "#cfdef5",
  work: "#3776ee",
  rest: "#9eb2cd",
  leave: "#9561d9",
  warning: "#9c550a",
  onAccent: "#ffffff",
  surface: "#f3f6fa",
  neutral: "#e3eaf2",
  selected: "#dceaff",
  leavePanel: "#f5f0fc",
  leaveText: "#7242af",
  notePanel: "#edf7f5",
  noteText: "#176c61",
};
const dark = {
  panel: "#1c2a40",
  ink: "#f0f6ff",
  muted: "#c0d1eb",
  accent: "#96bfff",
  divider: "#374862",
  work: "#78adff",
  rest: "#627997",
  leave: "#c5a1ff",
  warning: "#ffcb78",
  onAccent: "#14233a",
  surface: "#252f3e",
  neutral: "#354155",
  selected: "#293f62",
  leavePanel: "#332842",
  leaveText: "#d3b1ff",
  notePanel: "#203835",
  noteText: "#91e0d3",
};

// The bar partitions the counted interval, not time elapsed. Never deduct a holiday twice.
function breakdown(row: CountdownRow, excluded: number, colors: typeof light) {
  const { naturalDays, remaining } = row;
  if (!naturalDays) {
    return `<text x="184" y="54" font-size="16" font-weight="600">无计入日期</text>
      <text x="184" y="80" font-size="13" fill="${colors.muted}">当前日期选项下，区间为空</text>`;
  }
  const parts = [
    { label: "计入", days: remaining, color: colors.work },
    { label: "休息", days: naturalDays - remaining - excluded, color: colors.rest },
    ...(excluded ? [{ label: "个人排除", days: excluded, color: colors.leave }] : []),
  ];
  const visible = parts.filter((part) => part.days > 0);
  const width = 284 - (visible.length - 1) * 3;
  let x = 184;
  const bar = visible
    .map(({ days, color }) => {
      const size = (width * days) / naturalDays;
      const segment = `<rect x="${x}" y="56" width="${size}" height="11" rx="3" fill="${color}"/>`;
      x += size + 3;
      return segment;
    })
    .join("");
  const fontSize = naturalDays >= 1000 ? 11 : 12;
  const legend = parts
    .map(
      ({ label, days, color }, index) =>
        `<circle cx="${188 + index * 88}" cy="92" r="4" fill="${color}"/><text x="${198 + index * 88}" y="96" font-size="${fontSize}" fill="${colors.muted}">${label} ${days} 天</text>`,
    )
    .join("");
  const baseline = excluded
    ? `<text x="468" y="35" text-anchor="end" font-size="12" fill="${colors.muted}">排除前 ${row.estimated ? "约 " : ""}${remaining + excluded} 个工作日</text>`
    : "";
  return `<text x="184" y="35" font-size="14" font-weight="600">共 ${naturalDays} 个自然日</text>
    ${baseline}${bar}${legend}`;
}

// Natural-day events count every date. Show the target's Monday–Sunday week instead of a workday split.
function targetWeek(target: string, colors: typeof light) {
  const date = new Date(target + "T00:00:00Z");
  const offset = (date.getUTCDay() + 6) % 7;
  const days = Array.from({ length: 7 }, (_, i) => {
    const x = 201 + i * 41;
    const day = new Date(date.getTime() + (i - offset) * 86_400_000);
    const opacity = day.getUTCMonth() === date.getUTCMonth() ? 1 : 0.5;
    return `<text x="${x}" y="56" font-size="11" fill="${colors.muted}">${weekNames[(i + 1) % 7].slice(1)}</text>
      ${i === offset ? `<circle cx="${x}" cy="83" r="15" fill="${colors.accent}"/>` : ""}
      <text x="${x}" y="88" font-size="14" font-weight="600" fill="${i === offset ? colors.onAccent : colors.ink}" opacity="${opacity}">${day.getUTCDate()}</text>`;
  }).join("");
  return `<text x="184" y="29" font-size="13" font-weight="600">${date.getUTCFullYear()} 年 ${date.getUTCMonth() + 1} 月 · 目标周</text><g text-anchor="middle">${days}</g>`;
}

// A single image keeps the two panels and the range aligned when the launcher scales its content.
function inlineImage(height: number, body: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="728" height="${height}" viewBox="0 0 728 ${height}">
    <g font-family="PingFang SC, sans-serif">${body}</g></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

function symbol(path: string, x: number, y: number, color: string) {
  return `<path d="${path}" transform="translate(${x} ${y})" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`;
}

// Keep emoji clusters intact. Older hosts can fall back to native wrapping for non-ASCII text.
const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh-CN") : undefined;

// SVG doesn't wrap text. Reserve extra space for wide glyphs and leave large blocks to native text.
function wrapLine(value: string, size: number, maxLines: number): string[] | undefined {
  if (/[^\p{L}\p{N}\p{P}\p{S}\p{Zs}\p{M}\u200d]/u.test(value)) return;
  const lines = [""];
  let width = 0;
  for (const part of graphemes?.segment(value) ?? value) {
    const segment = typeof part === "string" ? part : part.segment;
    const advance = size * (/^[0-9 .,:/-]$/.test(segment) ? 0.7 : 1.1);
    if (width + advance > 660) {
      if (!graphemes || lines.length === maxLines) return;
      lines.push("");
      width = 0;
    }
    lines[lines.length - 1] += segment;
    width += advance;
  }
  return lines;
}

// Only interpolate user content into escaped text nodes.
function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function rangeDates(today: string, row: CountdownRow, colors: typeof light) {
  const [first, last] = interval(today, row.event.targetDate, row.event);
  if (first > last) return `<text x="104" y="159" font-size="14" fill="${colors.muted}">无计入日期</text>`;
  function dateAt(date: string, x: number) {
    return `<text x="${x}" y="159" font-size="14" font-weight="600" fill="${colors.ink}">${date}</text>
      <text x="${x + 89}" y="159" font-size="12" fill="${colors.muted}">${weekday(date)}</text>`;
  }
  return `${dateAt(formatDay(first), 104)}
    <text x="228" y="159" font-size="16" fill="${colors.muted}">→</text>
    ${dateAt(formatDay(last), 256)}`;
}

// Inclusion is the user's date boundary setting. A holiday at that boundary can still be a rest day.
function dateCard(today: string, row: CountdownRow, colors: typeof light) {
  const { event } = row;
  function endpoint(date: string, target: boolean, included: boolean) {
    const name = target ? "目标日" : "今天";
    const badge = included ? `✓ 含${name}` : `− 不含${name}`;
    const icon = target ? "M3 15V2L14 3L11 7L14 11L3 10" : "M15 8A7 7 0 1 1 1 8A7 7 0 1 1 15 8M8 4V8L11 10";
    return `<g transform="translate(514 ${target ? 7 : 68})">
      ${symbol(icon, 0, 2, target ? colors.accent : colors.muted)}
      <text x="24" y="15" font-size="13" font-weight="500" fill="${colors.muted}">${name}</text>
      <text x="24" y="41" font-size="15" font-weight="600" fill="${colors.ink}">${date}</text>
      <text x="120" y="41" font-size="12" fill="${colors.muted}">${weekday(date)}</text>
      <rect x="111" width="87" height="21" rx="6" fill="${included ? colors.selected : colors.neutral}"/>
      <text x="154.5" y="14.5" text-anchor="middle" font-size="11.5" font-weight="500" fill="${included ? colors.accent : colors.muted}">${badge}</text>
    </g>`;
  }
  return `<rect x="498" width="230" height="122" rx="13" fill="${colors.surface}"/>
    <path d="M514 61H712" stroke="${colors.divider}"/>
    ${endpoint(event.targetDate, true, event.includeTarget)}
    ${endpoint(today, false, event.includeToday)}
    <rect y="131" width="728" height="46" rx="11" fill="${colors.surface}"/>
    ${symbol("M2 3H14V15H2ZM2 7H14M5 1V5M11 1V5", 16, 146, colors.muted)}
    <text x="40" y="159" font-size="13" fill="${colors.muted}">计算区间</text>
    ${rangeDates(today, row, colors)}
    <path d="M493 144V164" stroke="${colors.divider}"/>
    ${symbol("M1 5H15V14H1ZM5 5V2H11V5M1 8Q8 11 15 8M8 9V11", 514, 146, colors.muted)}
    <text x="538" y="159" font-size="13" fill="${colors.muted}">计算方式</text>
    <text x="602" y="159" font-size="14" font-weight="600" fill="${colors.ink}">${event.mode === "workday" ? "中国工作日" : "自然日"}</text>`;
}

type Section =
  { kind: "active"; count: number; estimated: boolean } | { kind: "inactive"; count: number } | { kind: "notes" };

/** One marker per displayed range, independently for effective and inactive exclusions. */
export function tinycastSection(section: Section, lines: string[], isDark: boolean) {
  const colors = isDark ? dark : light;
  const active = section.kind === "active";
  const notes = section.kind === "notes";
  const label = notes ? "备注" : active ? "个人排除" : "未生效的排除日期";
  const caption = notes
    ? !lines.length
      ? "暂无备注"
      : ""
    : active
      ? `${section.estimated ? "预计" : "已"}扣除 ${section.count} 天`
      : `${section.count} 天未扣除`;
  const ink = notes ? colors.noteText : active ? colors.leaveText : colors.muted;
  const bg = notes ? colors.notePanel : active ? colors.leavePanel : colors.surface;
  const icon = notes ? "M2 1H14V11L10 15H2ZM10 15V11H14M5 5H11M5 8H9" : "M2 3H14V15H2ZM2 7H14M5 1V5M11 1V5M6 11H10";
  const rows: { text: string; marker: boolean }[] = [];
  const inline =
    lines.length <= 8 &&
    lines.every((line) => {
      const wrapped = wrapLine(line, 14, 4);
      if (!wrapped || rows.length + wrapped.length > 8) return false;
      wrapped.forEach((text, i) => rows.push({ text, marker: !notes && lines.length > 1 && i === 0 }));
      return true;
    });
  if (!inline) rows.length = 0;
  const height = rows.length ? 42 + rows.length * 23 : 38;
  const body = rows
    .map(({ text, marker }, index) => {
      const y = 49 + index * 23;
      const bullet = marker ? `<circle cx="24" cy="${y - 5}" r="2.5" fill="${ink}"/>` : "";
      return `${bullet}<text x="40" y="${y}" font-size="14" fill="${colors.ink}" xml:space="preserve">${escapeText(text)}</text>`;
    })
    .join("");
  const src = inlineImage(
    height,
    `<rect y="3" width="728" height="${height - 3}" rx="11" fill="${bg}"/>
    ${symbol(icon, 16, 13, ink)}
    <text x="40" y="26" font-size="14" font-weight="600" fill="${ink}">${label}</text>
    <text x="712" y="26" text-anchor="end" font-size="13" fill="${ink}">${caption}</text>${body}`,
  );
  return { markdown: `![${caption ? label + " " + caption : label}](${src})`, inline };
}

/** A long name gets its own wrapping heading above the summary. */
export function tinycastGraphic(today: string, row: CountdownRow, excluded: number, isDark: boolean) {
  const colors = isDark ? dark : light;
  const workday = row.event.mode === "workday";
  const unit = workday ? "工作日" : "自然日";
  const due = row.event.targetDate === today;
  const label = due ? "今天到期" : row.estimated ? "预计剩余" : "剩余";
  const value = String(row.remaining);
  const size = value.length > 3 ? 36 : 46;
  const hasTitle = !!wrapLine(row.event.title, 22, 1);
  const offset = hasTitle ? 38 : 0;
  const src = inlineImage(
    177 + offset,
    `${hasTitle ? `<text x="16" y="24" font-size="22" font-weight="600" fill="${colors.ink}" xml:space="preserve">${escapeText(row.event.title)}</text>` : ""}
    <g transform="translate(0 ${offset})">
    <rect width="488" height="122" rx="13" fill="${colors.panel}"/>
    <path d="M161 19V103" stroke="${colors.divider}" stroke-width="1"/>
    <g font-family="PingFang SC, sans-serif" fill="${colors.ink}">
      <text x="80.5" y="35" text-anchor="middle" font-size="14" font-weight="600" fill="${row.estimated ? colors.warning : colors.muted}">${label}${due ? " · " : ""}${unit}</text>
      <text x="80.5" y="93" text-anchor="middle" font-size="${size}" font-weight="700" fill="${colors.accent}">${row.estimated ? "≈" : ""}${value}</text>
      ${workday ? breakdown(row, excluded, colors) : targetWeek(row.event.targetDate, colors)}
    </g>
    ${dateCard(today, row, colors)}</g>`,
  );
  return { src, hasTitle };
}

/**
 * ホーム画面のウィジェットへ渡す返信の文（#1696）。ウィジェットは見出し・表などを描けないので、
 * マークダウンの記号を取り除き、太字だけを区間の印で残す。依存を足さない行単位の変換。
 */
export type WidgetSegment = { text: string; bold: boolean };
export type WidgetText = { text: string; segments: WidgetSegment[] };

// 太字の始まりと終わり、退避した文字列の目印。入力からは先に取り除く。
const OPEN = "\u0001";
const CLOSE = "\u0002";
const HOLD = "\u0000";

export function widgetText(markdown: string): WidgetText {
  const lines: string[] = [];
  let fence: string | null = null;

  for (const raw of markdown.replace(/[\u0000-\u0002]/g, "").split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = null;
      else if (raw.trim()) lines.push(raw.trimEnd());
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    const line = convertLine(raw);
    if (line.trim()) lines.push(line.trimEnd());
  }

  const segments: WidgetSegment[] = [];
  let depth = 0;
  for (const piece of lines.join("\n").trim().split(/([\u0001\u0002])/)) {
    if (piece === OPEN) depth += 1;
    else if (piece === CLOSE) depth -= 1;
    else if (piece) {
      const bold = depth > 0;
      const last = segments.at(-1);
      if (last && last.bold === bold) last.text += piece;
      else segments.push({ text: piece, bold });
    }
  }
  return { text: segments.map((segment) => segment.text).join(""), segments };
}

function convertLine(raw: string): string {
  // 区切り線・表の罫線・見出しの下線
  if (/^\s*(?:([-*_])(?:\s*\1){2,}|=+)\s*$/.test(raw)) return "";
  if (/^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-*:?\s*)*$/.test(raw) && raw.includes("|")) return "";

  let line = raw.replace(/^(\s*>)+\s?/, "");

  const heading = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line)?.[1];
  if (heading !== undefined) return heading ? `${OPEN}${inline(heading).replace(/[\u0001\u0002]/g, "")}${CLOSE}` : "";

  if (/^\s*\|.*\|\s*$/.test(line)) {
    const cells = line.trim().slice(1, -1).split(/(?<!\\)\|/);
    return cells.map((cell) => inline(cell.trim())).filter(Boolean).join("　");
  }

  line = line.replace(/^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?/, (_, indent: string, done?: string) =>
    `${indent}・${done && done !== " " ? "✓" : ""}`,
  );
  return inline(line);
}

function inline(value: string): string {
  const held: string[] = [];
  const hold = (text: string) => `${HOLD}${held.push(text) - 1}${HOLD}`;

  const text = value
    // コードの中身とエスケープした記号は、そのまま出す
    .replace(/(`+)\s?(.+?)\s?\1(?!`)/g, (_, _tick, code: string) => hold(code))
    .replace(/\\([!-/:-@[-`{-~])/g, (_, char: string) => hold(char))
    // 画像は代わりの文、リンクは名前だけ
    .replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, (_, alt: string) => alt || "画像")
    .replace(/\[((?:[^[\]]|\[[^\]]*\])*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/<(https?:\/\/[^\s<>]+)>/g, (_, url: string) => hold(url))
    // URLの中の _ や ~ は記号として扱わない
    .replace(/https?:\/\/[^\s*<>\u0080-￿]+/g, (url) => hold(url))
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, `${OPEN}$1${CLOSE}`)
    .replace(/(?<![A-Za-z0-9])__(?=\S)(.+?)(?<=\S)__(?![A-Za-z0-9])/g, `${OPEN}$1${CLOSE}`)
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
    .replace(/\*(?=[^\s*])([^*]+?)(?<=[^\s*])\*/g, "$1")
    .replace(/(?<![A-Za-z0-9_])_(?=[^\s_])([^_]+?)(?<=[^\s_])_(?![A-Za-z0-9_])/g, "$1")
    // 組にならなかった太字の記号
    .replace(/\*\*/g, "");

  // URLの中にコードやエスケープした記号があると目印が入れ子になるので、中身もさらに戻す
  const restore = (value: string): string => value.replace(/\u0000(\d+)\u0000/g, (_, index: string) => restore(held[Number(index)]));
  return restore(text);
}

/**
 * メール本文のURL（#1276。純粋。`test/mail-body-links.test.ts`）。
 *
 * - 本文の表示: 文字のまま書かれたURLをリンクにする（テキスト本文は `splitLinks()`、HTML本文は `linkifyHtml()`）
 * - AI分析の「重要なリンク」: 本文からURLを番号つきで抜き出し（`mailLinkCandidates()`）、モデルには**番号を選ばせるだけ**にする。
 *   URLはモデルに書かせず、保存もしない（認証用の使い切りURLが残らないように）。表示のたびに本文から引き直す（`resolveLinkPicks()`）
 * - 対象は http(s) だけ。外から来た文章なので、ほかのスキームは扱わない
 */

import { splitLinks } from "@/lib/hermes/linkify";

import { flattenText } from "@/lib/mail/triage-core";

/** 本文にあったURL1件。`ref` は本文の中の順番（`u1`…）で、同じ本文なら同じ値になる。 */
export type BodyLink = { ref: string; url: string; host: string; path: string; text: string };
/** モデルが選んだリンク（保存する形。URLは持たない）。 */
export type LinkPick = { ref: string; host: string; label: string };
/** 画面へ返すリンク。 */
export type ImportantLink = { url: string; host: string; label: string };

export const LINK_CANDIDATES_MAX = 30;
export const IMPORTANT_LINKS_MAX = 3;
export const LINK_LABEL_LIMIT = 40;
const CONTEXT_LIMIT = 60;
const PATH_LIMIT = 80;
const URL_LIMIT = 4000;

/** `&amp;` 以外の文字参照（`&nbsp;` `&gt;` など）。URLの区切りにする。 */
const OTHER_ENTITY = /(&(?!amp;)(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);)/i;
/** コメント・中身を読まない要素・タグ。属性値の中の `>` で切れないようにする。 */
const HTML_TOKEN = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/\1\s*>|<[a-z/!?](?:"[^"]*"|'[^']*'|[^'">])*>/gi;

const escapeAmp = (value: string) => value.replace(/&/g, "&amp;");

/** HTMLの文章部分1つをリンクにする。URLが無ければ元の文字列をそのまま返す。 */
function linkifyTextNode(segment: string): string {
  if (!/https?:\/\//.test(segment)) return segment;
  return segment
    .split(OTHER_ENTITY)
    .map((chunk, index) => {
      if (index % 2 === 1) return chunk;
      const parts = splitLinks(chunk.replace(/&amp;/g, "&"));
      if (!parts.some((part) => part.type === "link")) return chunk;
      return parts
        .map((part) => (part.type === "link" ? `<a href="${escapeAmp(part.href)}" target="_blank" rel="noopener noreferrer nofollow">${escapeAmp(part.text)}</a>` : escapeAmp(part.text)))
        .join("");
    })
    .join("");
}

/** HTML本文の、文字のまま書かれたURLをリンクにする。タグ・属性と、もともとのリンクの中は変えない。 */
export function linkifyHtml(html: string): string {
  let out = "";
  let last = 0;
  let inAnchor = false;
  for (const match of html.matchAll(HTML_TOKEN)) {
    const segment = html.slice(last, match.index);
    out += inAnchor ? segment : linkifyTextNode(segment);
    const token = match[0];
    if (/^<a[\s>]/i.test(token)) inAnchor = !token.endsWith("/>");
    else if (/^<\/a[\s>]/i.test(token)) inAnchor = false;
    out += token;
    last = match.index + token.length;
  }
  const rest = html.slice(last);
  return out + (inAnchor ? rest : linkifyTextNode(rest));
}

export function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (whole, code: string) => (Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : whole))
    .replace(/&#x([\da-f]+);/gi, (whole, code: string) => (parseInt(code, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(code, 16)) : whole))
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, "&");
}

function safeUrl(raw: string): URL | null {
  if (raw.length > URL_LIMIT) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** HTMLの `<a href>`（リンクの文言つき）。画像だけのリンクは `alt` を文言にする。 */
function anchorLinks(html: string): { href: string; text: string }[] {
  const out: { href: string; text: string }[] = [];
  const anchor = /<a\s(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
  const visible = html.replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  for (const match of visible.matchAll(anchor)) {
    const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(match[0]);
    if (!href) continue;
    const start = match.index + match[0].length;
    const end = visible.slice(start, start + 2000).search(/<\/a\s*>|<a\s/i);
    const inner = end < 0 ? "" : visible.slice(start, start + end);
    const alt = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(inner);
    const text = inner.replace(/<[^>]*>/g, " ").trim() || alt?.[1] || alt?.[2] || "";
    out.push({ href: decodeEntities(href[1] ?? href[2] ?? href[3] ?? "").trim(), text: decodeEntities(text) });
  }
  return out;
}

/** 文章の中のURL。手掛かりの文は、URLより前の同じ行、無ければ直前の中身のある行。 */
function textLinks(body: string): { href: string; text: string }[] {
  const out: { href: string; text: string }[] = [];
  let previous = "";
  for (const line of body.split(/\r?\n/)) {
    let before = "";
    for (const part of splitLinks(line)) {
      if (part.type === "text") before += part.text;
      else out.push({ href: part.href, text: /[\p{L}\p{N}]/u.test(before) ? before : previous });
    }
    // 罫線だけの行は手掛かりにしない
    if (/[\p{L}\p{N}]/u.test(line) && !/https?:\/\//.test(line)) previous = line;
  }
  return out;
}

/** 本文のURLを、出てきた順に番号を付けて返す（同じURLは1件。最大 `LINK_CANDIDATES_MAX`）。 */
export function mailLinkCandidates(html: string | null, text: string | null): BodyLink[] {
  const fromHtml = html
    ? [...anchorLinks(html), ...textLinks(decodeEntities(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(?:p|div|tr|li|h\d)>/gi, "\n").replace(/<[^>]*>/g, " ")))]
    : [];
  const found = [...fromHtml, ...textLinks(text ?? "")];
  const seen = new Set<string>();
  const out: BodyLink[] = [];
  for (const { href, text: context } of found) {
    const url = safeUrl(href);
    if (!url || seen.has(url.href)) continue;
    seen.add(url.href);
    // モデルへ渡す手掛かりにはクエリ（使い切りの鍵が入りうる）を含めない
    out.push({ ref: `u${out.length + 1}`, url: url.href, host: url.host, path: url.pathname.slice(0, PATH_LIMIT), text: flattenText(context.replace(/https?:\/\/\S+/g, " "), CONTEXT_LIMIT) });
    if (out.length >= LINK_CANDIDATES_MAX) break;
  }
  return out;
}

/** モデルの返答の `links` を候補で検証して、保存する形にする。候補に無い番号は落とし、説明の中のURLは取り除く。 */
export function validLinkPicks(raw: unknown, candidates: BodyLink[]): LinkPick[] {
  if (!Array.isArray(raw)) return [];
  const byRef = new Map(candidates.map((c) => [c.ref, c]));
  const out: LinkPick[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { ref, label } = item as Record<string, unknown>;
    const hit = typeof ref === "string" ? byRef.get(ref) : undefined;
    if (!hit || out.some((p) => p.ref === hit.ref)) continue;
    out.push({ ref: hit.ref, host: hit.host, label: cleanLabel(label) || cleanLabel(hit.text) || hit.host });
    if (out.length >= IMPORTANT_LINKS_MAX) break;
  }
  return out;
}

function cleanLabel(value: unknown): string {
  return typeof value === "string" ? flattenText(value.replace(/https?:\/\/\S+/g, " "), LINK_LABEL_LIMIT) : "";
}

/** 保存した返答の `links` を読む（`validLinkPicks()` を通した形だけ）。 */
export function parseLinkPicks(answer: string): LinkPick[] {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let links: unknown;
  try {
    links = (JSON.parse(answer.slice(start, end + 1)) as { links?: unknown } | null)?.links;
  } catch {
    return [];
  }
  if (!Array.isArray(links)) return [];
  return links
    .flatMap((item) => {
      const { ref, host, label } = (item ?? {}) as Record<string, unknown>;
      return typeof ref === "string" && typeof host === "string" && typeof label === "string" && label !== "" ? [{ ref, host, label }] : [];
    })
    .slice(0, IMPORTANT_LINKS_MAX);
}

/** 保存した番号を、いまの本文のURLへ引き直す。行き先のホストが変わっていたら出さない（番号のずれで別のURLを出さない）。 */
export function resolveLinkPicks(picks: LinkPick[], candidates: BodyLink[]): ImportantLink[] {
  const byRef = new Map(candidates.map((c) => [c.ref, c]));
  return picks.flatMap((pick) => {
    const hit = byRef.get(pick.ref);
    return hit && hit.host === pick.host ? [{ url: hit.url, host: hit.host, label: pick.label }] : [];
  });
}

/** プロンプトへ渡す候補（1行1件のJSON）。 */
export function linkCandidateLines(candidates: BodyLink[]): string {
  return candidates.map((c) => JSON.stringify({ ref: c.ref, text: c.text, to: `${c.host}${c.path}` })).join("\n");
}

export const IMPORTANT_LINK_RULES: readonly string[] = [
  `links は、このメールを受け取った利用者が開く必要のありそうなリンクを、下の「本文のリンク」から重要な順に選ぶ（最大${IMPORTANT_LINKS_MAX}件）。手続き・確認・認証・支払い・予約の確認・追跡など。当てはまるものが無ければ空配列`,
  `links の各要素は ref（リンクの番号）と label（そのリンクで何ができるかを日本語で${LINK_LABEL_LIMIT}文字以内。URLは書かない）`,
  "配信停止・利用規約・プライバシーポリシー・SNS・会社のトップページ・広告のリンクは選ばない",
];

export const IMPORTANT_LINK_EXAMPLE = { links: [{ ref: "u1", label: "手続きを完了する" }] };

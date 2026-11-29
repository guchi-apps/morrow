/**
 * 記事ページの共有用の情報（og:image・og:description）を読むための純粋な部分（#1269）。
 *
 * 読みに行くURLはモデルが検索結果から書いたもの（外から来る値）なので、**社内・ローカル宛てを
 * 読まないための判定をここに閉じる**（`test/link-preview.test.ts`）。通信は `link-preview.ts`。
 */

import { BlockList, isIP } from "node:net";

/** `Topic.imageUrl` の列の長さ。超えるURLは切らずに捨てる（切ると別のURLになる）。 */
export const PREVIEW_IMAGE_URL_MAX = 1000;
/** `Topic.excerpt` の列の長さ。 */
export const PREVIEW_EXCERPT_MAX = 400;

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  blocked.addSubnet(network, prefix, "ipv4");
}
// IPv6はグローバルユニキャスト（2000::/3）だけを通し、そのうちIPv4を埋め込める範囲と文書用を除く。
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
blockedV6.addSubnet("2001::", 32, "ipv6");
blockedV6.addSubnet("2001:db8::", 32, "ipv6");
blockedV6.addSubnet("2002::", 16, "ipv6");

/** 公開のインターネット上のアドレスか。 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) return globalV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
  return false;
}

/**
 * 読みに行ってよいURLか。httpsの443番だけ・認証情報なし・**ホスト名はDNS名だけ**（IPの直書きは断る）。
 * 名前の解決先が公開アドレスかは、接続の直前に `link-preview.ts` が確かめる。
 */
export function previewTarget(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return null;
  const host = url.hostname.replace(/\.$/, "");
  if (host.startsWith("[") || isIP(host) !== 0) return null;
  if (!host.includes(".") || /\.(localhost|local|internal|home|lan|arpa)$/i.test(host)) return null;
  return url;
}

/** 画面の `<img>` へ渡してよい画像のURL。httpsだけ。 */
export function safeImageUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string" || value.length > PREVIEW_IMAGE_URL_MAX) return null;
  return previewTarget(value) ? value : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** `<meta>` の属性。引用符の中の `>` を終わりと読まないように、引用符ごと読む。 */
const META_TAG = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const ATTRIBUTE = /([a-zA-Z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function metaValues(html: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const [tag] of html.matchAll(META_TAG)) {
    const attributes = new Map<string, string>();
    for (const match of tag.matchAll(ATTRIBUTE)) {
      attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? "");
    }
    const key = (attributes.get("property") ?? attributes.get("name"))?.toLowerCase();
    const content = decodeEntities(attributes.get("content") ?? "").trim();
    if (key && content !== "" && !values.has(key)) values.set(key, content);
  }
  return values;
}

export type LinkPreview = { imageUrl: string | null; excerpt: string | null };

/** HTMLから共有用の画像と紹介文を読む。相対URLの画像は、読んだページを基準に解決する。 */
export function extractPreview(html: string, pageUrl: string): LinkPreview {
  const values = metaValues(html);

  let imageUrl: string | null = null;
  const image = values.get("og:image:secure_url") ?? values.get("og:image") ?? values.get("twitter:image");
  if (image) {
    try {
      imageUrl = safeImageUrl(new URL(image, pageUrl).toString());
    } catch {
      imageUrl = null;
    }
  }

  const description = (values.get("og:description") ?? values.get("twitter:description") ?? values.get("description") ?? "")
    .replace(/[\u0000-\u001f\u007f\s]+/g, " ")
    .trim();
  const excerpt = Array.from(description).slice(0, PREVIEW_EXCERPT_MAX).join("");

  return { imageUrl, excerpt: excerpt === "" ? null : excerpt };
}

/** 応答の文字コードに合わせて読む。日本の媒体にはShift_JIS・EUC-JPが残っている。 */
export function decodeHtml(body: Uint8Array, contentType: string): string {
  const head = new TextDecoder("latin1").decode(body.subarray(0, 4096));
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

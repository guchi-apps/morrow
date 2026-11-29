import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PREVIEW_EXCERPT_MAX,
  decodeHtml,
  extractPreview,
  isPublicAddress,
  previewTarget,
  safeImageUrl,
} from "../src/lib/link-preview-core.ts";

test("社内・ローカル宛てのアドレスは公開扱いにしない", () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.100.100.100",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fe80::1",
    "fd7a:115c:a1e0::1",
    "::ffff:127.0.0.1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "example.com",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ["8.8.8.8", "203.104.209.1", "2606:4700::1111"]) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test("読みに行くのは https のDNS名だけ", () => {
  assert.ok(previewTarget("https://example.com/a?b=1"));
  for (const value of [
    "http://example.com/",
    "https://127.0.0.1/",
    "https://2130706433/",
    "https://[::1]/",
    "https://localhost/",
    "https://localhost./",
    "https://printer.local/",
    "https://host.internal/",
    "https://example.com:8443/",
    "https://user:pass@example.com/",
    "file:///etc/passwd",
    "/topics",
  ]) {
    assert.equal(previewTarget(value), null, value);
  }
  assert.equal(safeImageUrl("data:image/png;base64,AAAA"), null);
  assert.equal(safeImageUrl(`https://example.com/${"a".repeat(1000)}`), null);
  assert.equal(safeImageUrl(null), null);
});

test("og:image と紹介文を読み、相対URLと文字参照を解く", () => {
  const html = `<head>
    <meta charset="utf-8">
    <meta property="og:image" content="/img/a.jpg?x=1&amp;y=2">
    <meta content='点灯は17時から。&#x3000;&quot;冬&quot;の催し > 公園' property='og:description'>
    <meta name="description" content="こちらは使わない">
  </head>`;
  assert.deepEqual(extractPreview(html, "https://news.example.com/a/b"), {
    imageUrl: "https://news.example.com/img/a.jpg?x=1&y=2",
    excerpt: '点灯は17時から。 "冬"の催し > 公園',
  });
});

test("無い・使えない値は null", () => {
  assert.deepEqual(extractPreview("<html></html>", "https://example.com/"), { imageUrl: null, excerpt: null });
  assert.equal(extractPreview('<meta property="og:image" content="http://example.com/a.jpg">', "https://example.com/").imageUrl, null);
  const long = `<meta property="og:description" content="${"あ".repeat(600)}">`;
  assert.equal(extractPreview(long, "https://example.com/").excerpt?.length, PREVIEW_EXCERPT_MAX);
});

test("Shift_JIS の本文を読める", () => {
  // 「冬」は Shift_JIS で 0x93 0x7E
  const body = new Uint8Array([...Buffer.from('<meta charset="Shift_JIS">'), 0x93, 0x7e]);
  assert.match(decodeHtml(body, "text/html"), /冬$/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// proxy.ts はSupabaseなどを引き込むので、config.matcher の文字列だけを読む。
const source = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
const literal = source.match(/matcher:\s*\[\s*("(?:[^"\\]|\\.)*")/);
assert.ok(literal, "proxy.ts から matcher を読めない");
const pattern: string = JSON.parse(literal[1]);
// Next.js はmatcherを `^` と `$` で挟んだ正規表現として扱う。
const re = new RegExp(`^${pattern}$`);

test("/api/ 配下は拡張子が何であってもmiddlewareを通る（#1480）", () => {
  for (const p of [
    "/api/hermes/skills/installed/x.png",
    "/api/mail/attachments/a/b.png",
    "/api/settings/topics/k.svg",
    "/api/x.jpg",
    "/api/x.jpeg",
    "/api/x.webp",
    "/api/icon",
    "/api/apple-icon",
    "/api/sw.js",
    "/api/favicon.ico",
    "/api/_next/static/x",
  ]) {
    assert.ok(re.test(p), p);
  }
});

test("画面のパスは拡張子付きでもmiddlewareを通る", () => {
  for (const p of ["/", "/mail/x.png", "/icon-evil", "/apple-iconx", "/iconfoo/bar", "/chat"]) {
    assert.ok(re.test(p), p);
  }
});

test("実在する静的ファイルだけが除外される", () => {
  for (const p of [
    "/_next/static/chunks/a.js",
    "/_next/image",
    "/favicon.ico",
    "/manifest.webmanifest",
    "/sw.js",
    "/.well-known/apple-app-site-association",
    "/apple-icon.png",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-512.png",
    "/icon.svg",
    "/icon-maskable.svg",
  ]) {
    assert.ok(!re.test(p), p);
  }
});

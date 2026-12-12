import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAuthorizeUrl, exchangeCode } from "../src/lib/mcp/oauth.ts";
import { MCP_PRESETS } from "../src/lib/mcp/presets.ts";
import { MISSING_SCOPE_REASON, toolErrorReason } from "../src/lib/mcp/tool-error.ts";

const text = (value: string) => ({ content: [{ type: "text", text: value }], isError: true });

test("JSONの reason はそのまま（改行を畳んで）返す", () => {
  assert.equal(toolErrorReason(text(JSON.stringify({ ok: false, reason: "place は\n必須です" }))), "place は 必須です");
  assert.equal(toolErrorReason({ structuredContent: { reason: "HTTP 400" }, isError: true }), "HTTP 400");
});

test("AIDEのscope不足の断り（#788）は繋ぎ直しを促す文になる", () => {
  const result = text("ツール create_task には tasks:write の認可が必要です。再接続して明示的に許可してください。");
  assert.equal(toolErrorReason(result), MISSING_SCOPE_REASON);
});

test("理由の無い失敗・例外の本文は出さない", () => {
  assert.equal(toolErrorReason(text("ツール create_task が失敗しました: TypeError at foo.ts:1")), null);
  assert.equal(toolErrorReason({ isError: true }), null);
  assert.equal(toolErrorReason(text(JSON.stringify({ ok: false, reason: "  " }))), null);
});

test("AIDEへ繋ぐときは assistant と、それに含まれない権限を求める（#1599）", () => {
  const aide = MCP_PRESETS.find((p) => p.id === "aide")!;
  assert.deepEqual(aide.scopes, ["assistant", "kurashio-bills:write", "salary-agent:read", "salary-agent:write"]);
  const url = new URL(
    buildAuthorizeUrl({
      authorizationEndpoint: "https://aide.example/authorize",
      clientId: "c",
      redirectUri: "https://morrow.example/cb",
      state: "s",
      challenge: "x",
      resource: aide.url,
      scopes: aide.scopes,
    }),
  );
  assert.equal(url.searchParams.get("scope"), "assistant kurashio-bills:write salary-agent:read salary-agent:write");
});

test("scopeを持たない接続先では scope を付けない", () => {
  const url = new URL(
    buildAuthorizeUrl({
      authorizationEndpoint: "https://x.example/authorize",
      clientId: "c",
      redirectUri: "https://morrow.example/cb",
      state: "s",
      challenge: "x",
      resource: "https://x.example/mcp",
    }),
  );
  assert.equal(url.searchParams.has("scope"), false);
});

test("認可の応答の scope を読む。ASCIIの印字文字だけにし、無ければ null（#1599）", async (t) => {
  let body: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", async () => Response.json(body));
  const exchange = () =>
    exchangeCode({
      tokenEndpoint: "https://aide.example/token",
      clientId: "c",
      clientSecret: null,
      code: "x",
      redirectUri: "https://morrow.example/cb",
      verifier: "v",
      resource: "https://aide.example/mcp",
    });

  body = { access_token: "dummy", scope: "assistant salary-agent:read\n偽の行" };
  assert.equal((await exchange()).scope, "assistant salary-agent:read");
  body = { access_token: "dummy" };
  assert.equal((await exchange()).scope, null);
});

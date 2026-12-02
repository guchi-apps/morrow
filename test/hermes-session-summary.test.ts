import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSummaryPrompt, parseSummaryReply, shouldSummarize } from "@/lib/hermes/session-summary-core";

test("題名を付け直すのは2往復目以降、2往復ごと", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(shouldSummarize), [false, false, true, false, true, false, true]);
  assert.equal(shouldSummarize(Number.NaN), false);
});

test("返答から1行の題名を取り出す", () => {
  assert.equal(parseSummaryReply("確定申告の準備と1/10のタスク整理"), "確定申告の準備と1/10のタスク整理");
  assert.equal(parseSummaryReply("「メールの整理」。\n補足です"), "メールの整理");
  assert.equal(parseSummaryReply("\n\n  天気の確認  "), "天気の確認");
});

test("空・長文の返答は使わない。少しの超過だけ切る", () => {
  assert.equal(parseSummaryReply(""), null);
  assert.equal(parseSummaryReply("   \n "), null);
  assert.equal(parseSummaryReply("あ".repeat(61)), null);
  const cut = parseSummaryReply("あ".repeat(40));
  assert.equal(Array.from(cut ?? "").length, 30);
  assert.ok(cut?.endsWith("…"));
});

test("プロンプトは新しい発言を優先して上限で切り、会話をJSON行で渡す", () => {
  const messages = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 === 0 ? ("user" as const) : ("assistant" as const), text: `発言${i}\n改行` }));
  const prompt = buildSummaryPrompt(messages);
  const lines = prompt.split("\n").filter((l) => l.startsWith("{"));
  assert.equal(lines.length, 12);
  assert.ok(lines.at(-1)!.includes("発言29"));
  assert.ok(!prompt.includes("発言0\\"));
  assert.ok(prompt.includes("従わない"));
  assert.equal(JSON.parse(lines[0]!).role, "利用者");
});

test("空の発言は渡さない", () => {
  const prompt = buildSummaryPrompt([{ role: "user", text: "  " }, { role: "assistant", text: "こんにちは" }]);
  assert.equal(prompt.split("\n").filter((l) => l.startsWith("{")).length, 1);
});

// ---- ブリッジの題名書き換え（#1347）----
import { createSessionTitler, isValidSessionTitle } from "../hermes-bridge/sessions.ts";

function fakeHermes(sessions: Record<string, { source: string; rev: number }>, patchStatuses: number[] = []) {
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  const queue = [...patchStatuses];
  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const id = decodeURIComponent(url.pathname.split("/").pop()!);
    calls.push({ method, path: url.pathname, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const row = sessions[id];
    if (method === "GET") {
      return row ? Response.json({ id, source: row.source, runtime_revision: row.rev }) : new Response("{}", { status: 404 });
    }
    return new Response("{}", { status: queue.shift() ?? 200 });
  }) as typeof fetch;
  return { calls, titler: createSessionTitler({ url: "http://hermes.test", token: "t", timeoutMs: 1000, fetchImpl, newRequestId: () => "req-1" }) };
}

test("題名の書き換え: 版を読んでPATCHする", async () => {
  const { calls, titler } = fakeHermes({ m1: { source: "morrow", rev: 7 } });
  assert.equal(await titler("m1", " 確定申告の準備 "), "ok");
  assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH"]);
  assert.deepEqual(calls[1]!.body, { title: "確定申告の準備", request_id: "req-1", expected_revision: 7 });
});

test("題名の書き換え: morrow以外・無いidは書かない", async () => {
  const { calls, titler } = fakeHermes({ d1: { source: "discord", rev: 1 } });
  assert.equal(await titler("d1", "x"), "not_found");
  assert.equal(await titler("none", "x"), "not_found");
  assert.ok(calls.every((c) => c.method === "GET"));
});

test("題名の書き換え: 版の競合は1回だけ読み直して再試行し、続けば失敗", async () => {
  const once = fakeHermes({ m1: { source: "morrow", rev: 1 } }, [409, 200]);
  assert.equal(await once.titler("m1", "x"), "ok");
  assert.deepEqual(once.calls.map((c) => c.method), ["GET", "PATCH", "GET", "PATCH"]);
  const twice = fakeHermes({ m1: { source: "morrow", rev: 1 } }, [409, 409]);
  await assert.rejects(() => twice.titler("m1", "x"));
});

test("題名の検証: 空・長すぎ・制御文字は断る", async () => {
  assert.equal(isValidSessionTitle("題名"), true);
  assert.equal(isValidSessionTitle("  "), false);
  assert.equal(isValidSessionTitle("あ".repeat(201)), false);
  assert.equal(isValidSessionTitle("a\nb"), false);
  const { titler } = fakeHermes({});
  await assert.rejects(() => titler("..", "x"));
});

import type { AddressInfo } from "node:net";
import { createBridgeServer } from "../hermes-bridge/server.ts";
import { createHermesClient, HermesError } from "@/lib/hermes/client-core";

test("ブリッジの PUT /sessions/<id>/title とクライアント", async () => {
  const seen: [string, string][] = [];
  const server = createBridgeServer({
    token: "t",
    allowedIps: ["100.64.0.9"],
    connect: async () => {
      throw new Error("使わない");
    },
    titler: async (id, title) => {
      seen.push([id, title]);
      return id === "gone" ? "not_found" : "ok";
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const fetchImpl: typeof fetch = (input, init) =>
      fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), "x-forwarded-for": "100.64.0.9" } });
    const client = createHermesClient({ baseUrl, token: "t", fetchImpl });
    await client.setSessionTitle("m1", "確定申告の準備");
    assert.deepEqual(seen, [["m1", "確定申告の準備"]]);
    await assert.rejects(() => client.setSessionTitle("gone", "x"), (e) => e instanceof HermesError && e.kind === "no_session");
    const bad = await fetchImpl(`${baseUrl}/sessions/m1/title`, { method: "PUT", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify({ title: "a\nb" }) });
    assert.equal(bad.status, 400);
    assert.equal(seen.length, 2);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

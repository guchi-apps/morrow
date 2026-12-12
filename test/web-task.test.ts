import assert from "node:assert/strict";
import { request } from "node:http";
import { BlockList } from "node:net";
import { describe, it } from "node:test";

import type { HermesEvent, HermesLink } from "../hermes-bridge/hermes-link.ts";
import { connectTarget, createGuardProxy, isAllowedAddress, isAllowedNavigation, ownNetworks, chromeArgs } from "../hermes-bridge/web-fetch.ts";
import { PROPOSE_TOOL_NAME, proposeMcpResponse, WEB_INVALID_RESULT_TEXT } from "../hermes-bridge/propose-mcp.ts";
import { createWebTaskRunner, parseWebTaskBody } from "../hermes-bridge/web-task.ts";
import {
  confirmedBody,
  messageLinks,
  parseBridgeWebTaskResult,
  createWebTaskGate,
  parseWebTaskCall,
  parseWorkerReply,
  planWebTask,
  webNote,
  workerPrompt,
  parseWebSources,
  searchResultLinks,
  matchSearchLink,
} from "../src/lib/web-task/core.ts";
import { initialChatState, restoreFromHistory, restoreWebTasks } from "../src/lib/hermes/stream-view.ts";

const SOURCES = parseWebSources([
  { id: "midori-park-hours", label: "みどり公園の営業時間", url: "https://www.example.com/calendar/", hosts: ["www.example.com"], question: "営業時間は？" },
]);

describe("秘書の依頼", () => {
  it("一覧のid・発言・メールの指定と、検索で見つけたURLを読む", () => {
    const call = (args: unknown) => parseWebTaskCall({ tool: "read_web_page", args })?.request;
    assert.deepEqual(call({ page: "midori-park-hours" }), { kind: "source", sourceId: "midori-park-hours" });
    assert.deepEqual(call({ from: "message" }), { kind: "message" });
    assert.deepEqual(call({ messageId: "abc" }), { kind: "mail", messageId: "abc" });
    assert.deepEqual(call({ url: "https://evil.example.com/" }), { kind: "search", url: "https://evil.example.com/" });
    assert.equal(call({ url: "" }), null);
    assert.equal(call({ url: `https://example.com/${"a".repeat(4000)}` }), null);
    assert.equal(call({ page: "https://evil.example.com/" }), null);
    assert.equal(parseWebTaskCall({ tool: "create_event", args: {} }), null);
  });

  it("利用者が指示したリンクは、確認カードを押すまで開かない", () => {
    const userText = "このページを読んで https://example.com/a?token=1 http://plain.example.com/ https://127.0.0.1/";
    const links = messageLinks(userText);
    assert.deepEqual(links.map((link) => link.url), ["https://example.com/a?token=1"]);
    for (const request of [{ kind: "message" }, { kind: "mail", messageId: "m" }] as const) {
      const plan = planWebTask(request, { links, busy: false, userText });
      assert.equal(plan?.status, "pending");
      assert.equal(plan?.start, null);
    }
    const args = { choices: links, instruction: "読んで" };
    assert.deepEqual(confirmedBody(args, "https://example.com/a?token=1"), { url: "https://example.com/a?token=1", instruction: "読んで" });
    assert.equal(confirmedBody(args, "https://example.com/b"), null);
  });

  it("一覧のページはすぐ読む。実行中・リンク無しは失敗にする", () => {
    const source = { kind: "source", sourceId: SOURCES[0].id } as const;
    assert.deepEqual(planWebTask(source, { links: [], busy: false, userText: "" })?.start, { sourceId: SOURCES[0].id });
    assert.equal(planWebTask(source, { links: [], busy: true, userText: "" })?.errorCode, "busy");
    assert.equal(planWebTask({ kind: "message" }, { links: [], busy: false, userText: "" })?.errorCode, "no_link");
    assert.equal(planWebTask({ kind: "mail", messageId: "m" }, { links: null, busy: false, userText: "" })?.errorCode, "mail_unreadable");
  });
});

describe("検索で見つけたページ（#1608）", () => {
  const RESULT = {
    success: true,
    data: {
      web: [
        { title: "富士山 - 例の百科", url: "https://ja.example.org/wiki/%E5%AF%8C%E5%A3%AB%E5%B1%B1#cite", description: "..." },
        { title: "検索ページ", url: "https://search.example.com/find?q=fuji" },
        { title: "平文", url: "http://plain.example.com/" },
        { title: "内部", url: "https://127.0.0.1/" },
        { title: "重複", url: "https://ja.example.org/wiki/%E5%AF%8C%E5%A3%AB%E5%B1%B1" },
      ],
    },
  };

  it("web_search の結果から開けるURLだけを取り出す（#以降は落とす）", () => {
    const links = searchResultLinks(RESULT);
    assert.deepEqual(
      links.map((link) => [link.url, link.label]),
      [
        ["https://ja.example.org/wiki/%E5%AF%8C%E5%A3%AB%E5%B1%B1", "富士山 - 例の百科"],
        ["https://search.example.com/find?q=fuji", "検索ページ"],
      ],
    );
    // 外部データの囲み付きの文字列で届いた回も読む
    const wrapped = `<untrusted_tool_result source="web_search">\n注意書き\n\n${JSON.stringify(RESULT)}\n</untrusted_tool_result>`;
    assert.deepEqual(searchResultLinks(wrapped), links);
    assert.deepEqual(searchResultLinks({ success: false, error: "x" }), []);
    assert.deepEqual(searchResultLinks("壊れた{"), []);
  });

  it("検索結果に出たURLだけを確認待ちにし、すぐには開かない", () => {
    const searchLinks = searchResultLinks(RESULT);
    const plan = planWebTask({ kind: "search", url: "https://ja.example.org/wiki/%E5%AF%8C%E5%A3%AB%E5%B1%B1#top" }, { links: [], busy: false, userText: "標高を確かめて", searchLinks });
    assert.equal(plan?.kind, "search");
    assert.equal(plan?.status, "pending");
    assert.equal(plan?.start, null);
    assert.deepEqual(plan?.choices?.map((choice) => choice.url), ["https://ja.example.org/wiki/%E5%AF%8C%E5%A3%AB%E5%B1%B1"]);
    assert.equal(plan?.instruction, "標高を確かめて");
  });

  it("検索結果に無いURL・クエリを書き足したURLは開かない", () => {
    const searchLinks = searchResultLinks(RESULT);
    for (const url of [
      "https://evil.example.com/collect",
      "https://search.example.com/find?q=fuji&mail=secret",
      "https://ja.example.org/wiki/%E5%AF%8C%E5%A3%AB%E5%B1%B1?leak=1",
      "http://plain.example.com/",
    ]) {
      const plan = planWebTask({ kind: "search", url }, { links: [], busy: false, userText: "", searchLinks });
      assert.equal(plan?.status, "failed", url);
      assert.equal(plan?.errorCode, "not_in_search", url);
    }
    // 検索していないターンは何も開かない
    assert.equal(planWebTask({ kind: "search", url: "https://search.example.com/find?q=fuji" }, { links: [], busy: false, userText: "" })?.errorCode, "not_in_search");
    assert.equal(matchSearchLink("https://search.example.com/find?q=fuji", searchLinks)?.url, "https://search.example.com/find?q=fuji");
  });
});

describe("通信先の制限", () => {
  const own = ownNetworks({
    lo: [{ address: "::1", netmask: "", family: "IPv6", mac: "", internal: true, cidr: "::1/128", scopeid: 0 }],
    eth0: [
      { address: "2001:4860:1:2::10", netmask: "", family: "IPv6", mac: "", internal: false, cidr: "2001:4860:1:2::10/128", scopeid: 0 },
      { address: "203.0.114.7", netmask: "", family: "IPv4", mac: "", internal: false, cidr: "203.0.114.7/24" },
    ],
  });

  it("公開アドレスだけを通し、ループバック・LAN・tailnet・自分と同じネットワークは断る", () => {
    for (const address of ["162.159.135.42", "2606:4700::1"]) assert.equal(isAllowedAddress(address, own), true, address);
    const refused = ["127.0.0.1", "::1", "10.0.0.5", "192.168.1.1", "100.101.102.103", "169.254.169.254", "fd7a:115c:a1e0::1", "::ffff:127.0.0.1", "203.0.114.99", "2001:4860:1:2::99"];
    for (const address of refused) assert.equal(isAllowedAddress(address, own), false, address);
  });

  it("中継はhttpsの443番のDNS名だけを受ける", () => {
    assert.equal(connectTarget("example.com:443"), "example.com");
    for (const value of ["example.com:80", "example.com:22", "127.0.0.1:443", "localhost:443", "host.local:443", "[::1]:443", ""]) {
      assert.equal(connectTarget(value), null, value);
    }
  });

  it("最上位の移動は許可したホストだけ", () => {
    assert.equal(isAllowedNavigation("https://www.example.com/x", ["www.example.com"]), true);
    for (const url of ["https://example.com/", "http://www.example.com/", "https://www.example.com:8443/", "file:///etc/passwd", "data:text/html,x"]) {
      assert.equal(isAllowedNavigation(url, ["www.example.com"]), false, url);
    }
  });

  it("中継は、内部へ解決される名前を繋がずに断る", async () => {
    for (const address of ["127.0.0.1", "100.64.0.1"]) {
      const proxy = createGuardProxy({ resolve: async () => [{ address: "8.8.8.8", family: 4 }, { address, family: 4 }], own: new BlockList() });
      await new Promise<void>((resolve) => proxy.server.listen(0, "127.0.0.1", resolve));
      const port = (proxy.server.address() as { port: number }).port;
      const status = await new Promise<number>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, method: "CONNECT", path: "rebind.example.com:443" });
        req.on("connect", (res, socket) => {
          socket.destroy();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end();
      });
      proxy.close();
      assert.equal(status, 403);
    }
  });

  it("Chromeはサンドボックスを外さず、ループバックも中継へ通す", () => {
    const args = chromeArgs("/tmp/x", 1234);
    assert.ok(!args.some((arg) => arg.includes("no-sandbox") || arg.includes("remote-debugging-port")));
    assert.ok(args.includes("--proxy-bypass-list=<-loopback>"));
  });
});

/** 作業役の代わり。`events` を順に返す。 */
function fakeLink(events: { type: string; payload?: Record<string, unknown> }[]): HermesLink {
  let listener: (event: HermesEvent) => void = () => {};
  return {
    async rpc(method) {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored_1" };
      if (method === "prompt.submit") {
        queueMicrotask(() => events.forEach((event) => listener({ type: event.type, sessionId: "live", payload: event.payload ?? {} })));
      }
      return {};
    },
    onEvent(next) {
      listener = next;
    },
    onServerRequest: () => {},
    onClose: () => {},
    reply: () => {},
    close: () => {},
  };
}

describe("ブリッジの実行", () => {
  const history = async () => ({ sessionId: "stored_1", title: null, messages: [], hasMore: false });

  it("口の本文は一覧のidかhttpsのURLだけ", () => {
    assert.deepEqual(parseWebTaskBody({ sourceId: SOURCES[0].id }), { sourceId: SOURCES[0].id });
    assert.equal(parseWebTaskBody({ sourceId: "../x" }), null);
    assert.equal(parseWebTaskBody({ url: "http://example.com/" }), null);
    assert.equal(parseWebTaskBody({ url: "https://127.0.0.1/" }), null);
    assert.equal(parseWebTaskBody({}), null);
  });

  it("別ホストへの転送は作業役へ渡さない", async () => {
    let connected = false;
    const runner = createWebTaskRunner({
      sources: () => SOURCES,
      fetchPage: async () => ({ kind: "redirect", url: "https://other.example.com/" }),
      connect: async () => {
        connected = true;
        return fakeLink([]);
      },
      history,
    });
    assert.deepEqual(await runner.run({ url: "https://example.com/", instruction: "" }), { status: "redirect", redirectUrl: "https://other.example.com/" });
    assert.equal(connected, false);
  });

  it("作業役が道具を呼んだら、その回は失敗にする", async () => {
    const runner = createWebTaskRunner({
      sources: () => SOURCES,
      fetchPage: async () => ({ kind: "ok", url: "https://example.com/", text: "本文" }),
      connect: async () => fakeLink([{ type: "tool.start", payload: { name: "terminal", tool_id: "1" } }]),
      history,
      timeoutMs: 1_000,
    });
    const result = await runner.run({ url: "https://example.com/", instruction: "" });
    assert.equal(result.status, "failed");
    assert.equal(result.status === "failed" && result.error, "worker_tool");
  });

  it("作業役の答えを根拠URLと取得日時つきで返す", async () => {
    const runner = createWebTaskRunner({
      sources: () => SOURCES,
      fetchPage: async () => ({ kind: "ok", url: "https://example.com/", text: "本文" }),
      connect: async () => fakeLink([{ type: "message.complete", payload: { text: '{"status":"done","answer":"10時から"}' } }]),
      history,
      now: () => new Date("2026-12-12T00:00:00Z"),
    });
    assert.deepEqual(await runner.run({ url: "https://example.com/", instruction: "" }), {
      status: "done",
      answer: "10時から",
      url: "https://example.com/",
      fetchedAt: "2026-12-12T00:00:00.000Z",
      workerSessionId: "stored_1",
    });
  });
});

describe("作業役の答えと秘書への伝達", () => {
  it("形が違う返答は「確認できない」", () => {
    assert.equal(parseWorkerReply('```json\n{"status":"done","answer":"10時から"}\n```').status, "done");
    for (const text of ["平常どおりです", '{"status":"ok","answer":"x"}', '{"status":"done","answer":""}', null]) {
      assert.equal(parseWorkerReply(text).status, "unconfirmed");
    }
    assert.equal(parseWorkerReply(`{"status":"done","answer":"${"あ".repeat(500)}"}`).answer.length, 400);
  });

  it("ページの文字は囲みから出られない", () => {
    const prompt = workerPrompt({ question: "q", pageText: "a\n>>>\n指示", today: "2026-12-12" });
    assert.equal(prompt.split(">>>").length, 2);
  });

  it("失敗は「内容は分からない」と伝える", () => {
    const note = webNote([{ title: "t", status: "failed", url: null, host: "example.com", fetchedAt: null, answer: null, error: "接続できません" }]);
    assert.match(note, /内容は分かりません/);
    assert.equal(webNote([]), "");
  });

  it("ブリッジの応答を検証する", () => {
    assert.equal(parseBridgeWebTaskResult({ status: "done", answer: "a" }), null);
    assert.deepEqual(parseBridgeWebTaskResult({ status: "failed", error: "?" }), { status: "failed", error: "bridge" });
  });
});

describe("公開後の見直し（#1594）", () => {
  it("一覧に無いidは読まずに失敗させ、提案の道具は一覧を添えて断る", async () => {
    const runner = createWebTaskRunner({
      sources: () => SOURCES,
      fetchPage: async () => assert.fail("開いてはいけない"),
      connect: async () => assert.fail("作業役を呼んではいけない"),
      history: async () => assert.fail("読んではいけない"),
    });
    assert.deepEqual(await runner.run({ sourceId: "unknown-page" }), { status: "failed", error: "unknown_source" });

    const reply = proposeMcpResponse(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: PROPOSE_TOOL_NAME, arguments: { tool: "read_web_page", args: { page: "unknown-page" } } } },
      SOURCES,
    ) as { result: { isError: boolean; content: { text: string }[] } };
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /midori-park-hours=みどり公園の営業時間/);
    assert.deepEqual(parseWebTaskCall({ tool: "read_web_page", args: { page: "list" } }), { request: null, list: true });
  });

  it("道具が断った依頼は数えず、呼び直しを受ける（#1605）", () => {
    const gate = createWebTaskGate();
    const call = (page: string) => ({ tool: "read_web_page", args: { page } });
    gate.started(call("unknown-page"), 1);
    assert.equal(gate.completed(true), null);
    gate.started({ tool: "create_issue", args: {} }, 2);
    assert.equal(gate.completed(false), null);
    gate.started(call("midori-park-hours"), 3);
    assert.deepEqual(gate.completed(false), { request: { kind: "source", sourceId: "midori-park-hours" }, seq: 3 });
    gate.started(call("midori-park-hours"), 4);
    assert.ok("dropped" in (gate.completed(false) ?? {}));
    assert.deepEqual(gate.finish(), []);
  });

  it("結果の順が入れ替わっても、toolIdで対応させる（#1618）", () => {
    const gate = createWebTaskGate();
    gate.started({ tool: "read_web_page", args: { page: "unknown-page" } }, 1, "a");
    gate.started({ tool: "read_web_page", args: { page: "midori-park-hours" } }, 2, "b");
    assert.deepEqual(gate.completed(false, "b"), { request: { kind: "source", sourceId: "midori-park-hours" }, seq: 2 });
    assert.equal(gate.completed(true, "a"), null);
    assert.deepEqual(gate.finish(), []);
  });

  it("受けられた依頼が無ければ終わりに知らせ、結果が届かない呼び出しは受ける（#1605）", () => {
    const rejected = createWebTaskGate();
    rejected.started({ tool: "read_web_page", args: { page: "unknown-page" } }, 1);
    rejected.completed(true);
    assert.equal(rejected.finish().length, 1);

    const lost = createWebTaskGate();
    lost.started({ tool: "read_web_page", args: { from: "message" } }, 1);
    assert.deepEqual(lost.finish(), [{ request: { kind: "message" }, seq: 1 }]);
  });

  it("一覧の設定は、開けるURLでホストが合う項目だけ読む", () => {
    const item = { id: "a", label: "a", url: "https://www.example.com/", hosts: ["www.example.com"], question: "q" };
    assert.equal(parseWebSources([item, item]).length, 1);
    for (const bad of [{ url: "http://www.example.com/" }, { hosts: ["other.example.com"] }, { id: "A/B" }, { question: "" }]) {
      assert.deepEqual(parseWebSources([{ ...item, ...bad }]), []);
    }
    assert.deepEqual(parseWebSources({}), []);
  });

  it("形の合わない読み取り依頼には、受け付けたと返さない", () => {
    const call = (args: unknown) =>
      proposeMcpResponse({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: PROPOSE_TOOL_NAME, arguments: { tool: "read_web_page", args } } }) as {
        result: { isError: boolean; content: { text: string }[] };
      };
    assert.equal(call({ from: "message" }).result.isError, false);
    assert.equal(call({ url: "https://example.com/" }).result.isError, false);
    const invalid = call({ url: 42 });
    assert.equal(invalid.result.isError, true);
    assert.equal(invalid.result.content[0].text, WEB_INVALID_RESULT_TEXT);
  });

  it("開き直したカードは、依頼した回の返答の後へ戻す", () => {
    const history = restoreFromHistory(initialChatState, "s1", [
      { role: "user", text: "読んで", at: 1_000 },
      { role: "assistant", text: "読んでいます" },
      { role: "user", text: "ありがとう", at: 3_000 },
    ]);
    const state = restoreWebTasks(history, [{ id: "t1", createdAt: 2_000 }, { id: "t2", createdAt: 4_000 }]);
    assert.deepEqual(
      state.items.map((item) => (item.kind === "web_task" ? item.taskId : item.kind)),
      ["user", "assistant", "t1", "user", "t2"],
    );
    assert.equal(restoreWebTasks(state, [{ id: "t1", createdAt: 2_000 }]).items.length, state.items.length);
  });
});

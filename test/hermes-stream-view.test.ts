import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { describeHermesError, SESSION_BUSY_RUNNING, SESSION_BUSY_UNKNOWN } from "@/lib/hermes/errors";
import type { ProposalView } from "@/lib/hermes/proposal-core";
import { parseSseBlockOf } from "@/lib/hermes/sse";
import {
  addNotice,
  addNoticeOnce,
  removeNotice,
  answerApproval,
  applyEvent,
  applyEventAt,
  attachTurn,
  correctTurnTimes,
  busyIndicator,
  refreshProposals,
  clarifyText,
  endTurn,
  initialChatState,
  restoreFromHistory,
  prependTimeline,
  RELAY_EVENT_TYPES,
  retryOf,
  startTurn,
  usageText,
  widgetReply,
  type ChatState,
  type RelayEvent,
} from "@/lib/hermes/stream-view";
import { argLines, isAutoWriteTool, isProposeTool, knownToolKey, resultFailed, resultSummary, toolHint, toolLabel } from "@/lib/hermes/tool-labels";

/** チャット画面の状態の畳み込み・道具の表示名・失敗の読み替え（#794）。 */

function run(events: RelayEvent[], from: ChatState = startTurn(initialChatState, "こんにちは")): ChatState {
  return events.reduce(applyEvent, from);
}

const proposal = { id: "p1", label: "家計簿の登録", status: "pending" } as unknown as ProposalView;

describe("イベントの畳み込み", () => {
  it("turnでセッションとターンのidを持ち、deltaを1つの吹き出しへ繋ぐ", () => {
    const state = run([
      { type: "turn", data: { turnId: "t1", sessionId: "s1" } },
      { type: "message.delta", data: { text: "こん" } },
      { type: "message.delta", data: { text: "にちは" } },
    ]);
    assert.equal(state.turnId, "t1");
    assert.equal(state.sessionId, "s1");
    assert.equal(state.running, true);
    const last = state.items.at(-1);
    assert.deepEqual(last && last.kind === "assistant" ? [last.text, last.done] : null, ["こんにちは", false]);
  });

  it("message.completeの全文で吹き出しを確定し、実行中を終える", () => {
    const state = run([
      { type: "message.delta", data: { text: "こん" } },
      { type: "message.complete", data: { text: "こんにちは。", status: "complete" } },
    ]);
    assert.equal(state.running, false);
    assert.equal(state.turnId, null);
    const assistants = state.items.filter((i) => i.kind === "assistant");
    assert.equal(assistants.length, 1);
    assert.equal(assistants[0].kind === "assistant" && assistants[0].text, "こんにちは。");
  });

  it("Hermes組み込みの道具は日本語名と手掛かりで出す（#814）", () => {
    assert.equal(toolLabel("web_search"), "ウェブ検索");
    assert.equal(toolLabel("clarify"), "質問");
    assert.equal(toolLabel("mcp_aide_search_mail"), "メールの検索");
    assert.equal(toolLabel("get_mail"), "メールの読み取り");
    assert.equal(isAutoWriteTool("get_mail"), false);
    assert.equal(toolHint("search_mail", { query: "クリーニング 仕上がり" }), "「クリーニング 仕上がり」");
    assert.equal(toolHint("get_mail", { ids: ["m1"] }), null);
    assert.equal(toolHint("web_search", { query: "石巻市 天気" }), "「石巻市 天気」");
    assert.equal(toolLabel("mcp_x_web_extract"), "ウェブページの読み取り");
    // URLのパス・クエリは出さずドメインだけ
    assert.equal(toolHint("web_extract", { urls: ["https://tenki.jp/forecast/6/30?q=secret"] }), "tenki.jp");
    assert.equal(toolHint("tool_search", { queries: ["gmail search", "x"] }), "「gmail search」");
    assert.equal(toolLabel("tool_describe"), "道具の使い方を確認");
    // 知らない道具でも、URLのパス・クエリは手掛かりに出さない
    assert.equal(toolHint("unknown_fetch", { url: "https://a.example/p?token=x" }), "unknown_fetch");
    assert.equal(isAutoWriteTool("web_search"), false);
  });

  it("tool_callの中継は呼び先の名前で表示する。知らない道具は名前を添える", () => {
    const args = JSON.stringify({ calls: [{ name: "desktop_project", arguments: { action: "list" } }] });
    assert.equal(toolLabel("tool_call", args), "プロジェクトを確認");
    assert.equal(toolLabel("tool_call", { calls: [{ name: "get_weather" }] }), "天気の確認");
    assert.equal(toolLabel("something_new"), "その他の操作");
    assert.equal(toolHint("something_new", {}), "something_new");
    assert.equal(toolHint("list_events", {}), null);
    const state = run([{ type: "tool.start", data: { name: "web_search", args: { query: "天気" } } }]);
    const item = state.items[1];
    assert.ok(item.kind === "tool" && item.label === "ウェブ検索" && item.hint === "「天気」");
  });

  it("途中の本文が無い回は、全文を1つの吹き出しにする。あれば足さない", () => {
    const none = run([{ type: "message.complete", data: { text: "終わりました" } }]);
    assert.equal(none.items.filter((i) => i.kind === "assistant").length, 1);
    const some = run([
      { type: "message.delta", data: { text: "確認します" } },
      { type: "tool.start", data: { name: "list_events", args: {} } },
      { type: "tool.complete", data: { name: "list_events" } },
      { type: "message.complete", data: { text: "確認します予定は空です" } },
    ]);
    assert.equal(some.items.filter((i) => i.kind === "assistant").length, 1);
  });

  it("道具は実行中→完了。取り消せる書き込みは引数の行を持ち、読み取りは持たない", () => {
    const started = run([
      { type: "tool.start", data: { name: "mcp_aide_create_event", args: { title: "歯医者", date: "2026-11-09", idempotencyKey: "k" } } },
      { type: "tool.start", data: { name: "list_events", args: { days: 3 } } },
    ]);
    const [, write, read] = started.items;
    assert.ok(write.kind === "tool" && write.auto && write.status === "running");
    assert.deepEqual(write.kind === "tool" && write.lines, [
      { label: "件名", value: "歯医者" },
      { label: "日付", value: "2026-11-09" },
    ]);
    assert.ok(read.kind === "tool" && !read.auto && read.lines.length === 0);

    const done = applyEvent(started, { type: "tool.complete", data: { name: "mcp_aide_create_event", result: { ok: true } } });
    assert.ok(done.items[1].kind === "tool" && done.items[1].status === "done");
    assert.ok(done.items[2].kind === "tool" && done.items[2].status === "running");
    const failed = applyEvent(done, { type: "tool.complete", data: { name: "list_events", result: { error: "x" } } });
    assert.ok(failed.items[2].kind === "tool" && failed.items[2].status === "failed");
  });

  it("対応する実行中の道具が無いtool.completeは無視する", () => {
    const state = run([{ type: "tool.complete", data: { name: "list_events" } }]);
    assert.equal(state.items.length, 1);
  });

  it("確認カードは同じ提案を二重に並べない", () => {
    const event: RelayEvent = { type: "proposal", data: { proposal } };
    assert.equal(run([event, event]).items.filter((i) => i.kind === "proposal").length, 1);
  });

  it("Hermesの承認は待ち→once/denyに変わる", () => {
    const state = run([{ type: "approval", data: { requestId: "r1", command: "ls", choices: ["once", "deny"] } }]);
    const item = state.items.at(-1);
    assert.ok(item?.kind === "approval" && item.status === "waiting");
    const answered = answerApproval(state, "r1", "once");
    const after = answered.items.at(-1);
    assert.ok(after?.kind === "approval" && after.status === "once");
  });

  it("errorはお知らせ（赤）にして実行中を終える。中断は情報として出す", () => {
    const failed = run([{ type: "error", data: { reason: "timeout", message: "上限を超えました" } }]);
    assert.equal(failed.running, false);
    const notice = failed.items.at(-1);
    assert.ok(notice?.kind === "notice" && notice.tone === "error" && notice.text === "上限を超えました");
    const interrupted = run([{ type: "message.complete", data: { text: null, status: "interrupted" } }]);
    const info = interrupted.items.at(-1);
    assert.ok(info?.kind === "notice" && info.tone === "info");
  });

  it("tool.completeを受けずに終わった道具は成功にせず結果不明にする", () => {
    const state = endTurn(run([{ type: "tool.start", data: { name: "create_task", args: {} } }]));
    assert.ok(state.items[1].kind === "tool" && state.items[1].status === "unknown");
    const completed = endTurn(
      run([
        { type: "tool.start", data: { name: "create_task", args: {} } },
        { type: "tool.complete", data: { name: "create_task", result: "{}" } },
      ]),
    );
    assert.ok(completed.items[1].kind === "tool" && completed.items[1].status === "done");
  });

  it("endTurnは実行中の道具と生成中の吹き出しを閉じる", () => {
    const state = endTurn(run([{ type: "message.delta", data: { text: "a" } }, { type: "tool.start", data: { name: "list_tasks", args: {} } }]));
    assert.ok(state.items.every((i) => (i.kind === "assistant" ? i.done : i.kind !== "tool" || i.status !== "running")));
  });

  it("選択肢つきの質問は質問文として出す", () => {
    assert.equal(clarifyText([{ question: "どの予定？" }]), "どの予定？");
    assert.match(clarifyText(null), /確認したい/);
    assert.equal(addNotice(initialChatState, "info", "x").items.length, 1);
  });
});

describe("ブラウザ向けSSE", () => {
  it("中継の種類（proposal）を読み、知らない種類・壊れたデータは捨てる", () => {
    const ok = parseSseBlockOf<RelayEvent>('event: proposal\ndata: {"proposal":{"id":"p1"}}', RELAY_EVENT_TYPES);
    assert.equal(ok?.type, "proposal");
    assert.equal(parseSseBlockOf('event: reasoning.delta\ndata: {"text":"x"}', RELAY_EVENT_TYPES), null);
    assert.equal(parseSseBlockOf("event: message.delta\ndata: {broken", RELAY_EVENT_TYPES), null);
    assert.equal(parseSseBlockOf(": ping", RELAY_EVENT_TYPES), null);
  });
});

describe("道具の表示名", () => {
  it("改名前の道具名（過去の会話）も今の名前で引く（#1263）", () => {
    assert.equal(knownToolKey("mcp_aide_aide_schedule"), "list_events");
    assert.equal(toolLabel("aide_create_task"), "タスクを作成");
    assert.equal(isAutoWriteTool("mcp_aide_aide_create_task"), true);
    assert.equal(knownToolKey("mcp_aide_aide_unskip_task"), "unskip_task");
    assert.equal(toolHint("mcp_aide_aide_mail_search", { query: "請求" }), "「請求」");
  });

  it("mcp_<サーバー>_の接頭辞があっても既知の名前で照合し、知らない道具は名前を見せない", () => {
    assert.equal(knownToolKey("mcp_aide_list_events"), "list_events");
    assert.equal(toolLabel("mcp_aide_list_events"), "予定の確認");
    assert.equal(toolLabel("terminal"), "その他の操作");
    // Hermes組み込みの道具（#809）
    assert.equal(toolLabel("tool_search"), "使える道具の検索");
    assert.equal(toolLabel("web_search"), "ウェブ検索");
    assert.equal(toolLabel("web_extract"), "ウェブページの読み取り");
    assert.equal(isAutoWriteTool("web_search"), false);
    assert.equal(toolLabel(undefined), "その他の操作");
  });

  it("自動実行の書き込みと提案の道具を見分ける。取り消せない書き込みは自動に含めない", () => {
    assert.ok(isAutoWriteTool("create_task"));
    assert.ok(!isAutoWriteTool("delete_event"));
    assert.ok(!isAutoWriteTool("import_payment"));
    assert.ok(!isAutoWriteTool("list_events"));
    assert.ok(isProposeTool("mcp_morrow_morrow_propose_action"));
    assert.ok(!isProposeTool("create_task"));
  });

  it("引数の行は項目名のあるものだけ。JSON文字列でも読み、長い値は切る", () => {
    assert.deepEqual(argLines('{"title":"a","idempotencyKey":"k","version":2}'), [{ label: "件名", value: "a" }]);
    assert.equal(argLines("not json").length, 0);
    assert.ok(argLines({ memo: "あ".repeat(200) })[0].value.endsWith("…"));
  });

  it("タスクの期限・予定日（#1443）は件名の次に読める日付で出す", () => {
    assert.deepEqual(argLines({ memo: "m", planned: "2026-12-08T06:00:00Z", due: "2026-12-31", title: "寄付する" }, "mcp_aide_create_task"), [
      { label: "件名", value: "寄付する" },
      { label: "期限", value: "2026年12月31日（木）" },
      { label: "予定日", value: "2026年12月8日（火） 15:00" },
      { label: "メモ", value: "m" },
    ]);
    // 時差の無い時刻は書かれたまま。読めない値は元の文字列
    assert.equal(argLines({ due: "2026-12-06T10:00" })[0].value, "2026年12月6日（日） 10:00");
    assert.equal(argLines({ due: "2026-02-30" })[0].value, "2026-02-30");
    assert.equal(argLines({ due: "年内" })[0].value, "年内");
    // null は更新なら「解除」、作成なら指定なし
    assert.deepEqual(argLines({ due: null }, "mcp_aide_update_task"), [{ label: "期限", value: "解除" }]);
    assert.deepEqual(argLines({ due: null, planned: null }, "create_task"), []);
  });

  it("島の飾り（#1863）は絵と冪等キーを出さず、重複を出す", () => {
    const name = "mcp_aide_add_island_item";
    assert.equal(toolLabel(name), "島に飾りを追加");
    assert.ok(isAutoWriteTool(name));
    const args = { idempotencyKey: "gym-2026-12-29", kind: "gym", name: "ダンベル", date: "2026-12-29", art: ["KK"], afloat: false };
    assert.deepEqual(argLines(args, name), [
      { label: "名称", value: "ダンベル" },
      { label: "日付", value: "2026-12-29" },
    ]);
    assert.equal(resultSummary({ result: JSON.stringify({ status: "created", id: "1" }) }, name), null);
    assert.equal(
      resultSummary({ result: JSON.stringify({ status: "duplicate", id: "1" }) }, name)?.note,
      "同じ飾りを受付済みのため、追加していません",
    );
  });

  it("島の飾りの失敗はカードを残さず、呼び直して成功した回だけ出す（#1873）", () => {
    const name = "mcp_aide_add_island_item";
    const invalid = { error: JSON.stringify({ status: "invalid", reason: "絵が大きすぎます" }) };
    const start: RelayEvent = { type: "tool.start", data: { name, args: { name: "ダンベル" } } };
    const complete = (result: unknown): RelayEvent => ({ type: "tool.complete", data: { name, result } });
    const tools = (events: RelayEvent[]) =>
      events.reduce(applyEvent, initialChatState).items.flatMap((item) => (item.kind === "tool" ? [item.status] : []));
    assert.deepEqual(tools([start, complete(invalid)]), []);
    assert.deepEqual(tools([start, complete(invalid), start, complete({ result: JSON.stringify({ status: "created", id: "1" }) })]), ["done"]);
    // ほかの道具の失敗は変えない
    const other: RelayEvent[] = [
      { type: "tool.start", data: { name: "mcp_aide_create_task", args: {} } },
      { type: "tool.complete", data: { name: "mcp_aide_create_task", result: invalid } },
    ];
    assert.deepEqual(tools(other), ["failed"]);
  });

  it("買い物リスト（#1258）の道具は表示名を持ち、結果カードに項目と変えなかった理由を出す", () => {
    assert.equal(toolLabel("mcp_aide_list_shopping_items"), "買い物リストの確認");
    assert.equal(toolLabel("mcp_aide_add_shopping_item"), "買い物リストに追加");
    assert.equal(toolLabel("mark_shopping_item_purchased"), "買い物リストを更新");
    assert.ok(isAutoWriteTool("mcp_aide_add_shopping_item"));
    assert.ok(isAutoWriteTool("mcp_aide_mark_shopping_item_purchased"));
    assert.ok(!isAutoWriteTool("mcp_aide_list_shopping_items"));
    assert.deepEqual(argLines({ name: "洗剤", wanted: false, category: "日用品", priority: "中", memo: "詰め替え" }), [
      { label: "名称", value: "洗剤" },
      { label: "区分", value: "買うもの" },
      { label: "メモ", value: "詰め替え" },
      { label: "カテゴリ", value: "日用品" },
      { label: "優先度", value: "中" },
    ]);

    // AIDEは結果を `content[].text` のJSON文字列で返す
    const wrap = (body: unknown) => ({ content: [{ type: "text", text: JSON.stringify(body) }], isError: false });
    const item = { id: "11111111-1111-4111-8111-111111111111", name: "牛乳", purchased: false };
    assert.equal(resultSummary(wrap({ ok: true, created: true, item })), null);
    assert.equal(resultSummary(wrap({ ok: true, created: false, item }))?.note, "同じ名前の未購入があるため、追加していません: 「牛乳」");
    assert.deepEqual(argLines({ name: "ヘッドホン", wanted: true })[1], { label: "区分", value: "欲しいもの" });
    assert.equal(
      resultSummary(wrap({ ok: true, created: false, item: { ...item, wanted: true } }))?.note,
      "同じ名前の未購入が「欲しいもの」にあるため、追加していません: 「牛乳」",
    );
    assert.equal(
      resultSummary(wrap({ ok: true, created: false, dryRun: true, item: { name: "洗剤" } }))?.note,
      "下見だけで、追加していません: 「洗剤」",
    );
    assert.equal(resultSummary(wrap({ ok: true, changed: true, item: { ...item, purchased: true } }))?.note, "「牛乳」を購入済みにしました");
    assert.equal(resultSummary(wrap({ ok: true, changed: false, item: { ...item, purchased: true } }))?.note, "「牛乳」はすでに購入済みです");
    assert.equal(resultSummary(wrap({ ok: true, changed: true, item }))?.note, "「牛乳」を未購入にしました");

    // `ok:false` は `isError` が立たなくても失敗にする
    const failed = wrap({ ok: false, kind: "not_found", reason: "買い物リストにその項目はありません" });
    assert.ok(resultFailed(failed));
    assert.equal(resultSummary(failed)?.failure, "買い物リストにその項目はありません");
    assert.equal(resultSummary(failed)?.note, null);
  });

  it("買い物リストの編集（#1607）は自動の結果カードに直した項目と消した欄を出し、削除は自動にしない", () => {
    assert.equal(toolLabel("mcp_aide_update_shopping_item"), "買い物リストの項目を編集");
    assert.ok(isAutoWriteTool("mcp_aide_update_shopping_item"));
    assert.ok(!isAutoWriteTool("mcp_aide_delete_shopping_item"));
    assert.deepEqual(argLines({ itemId: "x", name: "豆乳", memo: null, category: null }, "mcp_aide_update_shopping_item"), [
      { label: "名称", value: "豆乳" },
      { label: "メモ", value: "消去" },
      { label: "カテゴリ", value: "消去" },
    ]);
    const wrap = (body: unknown) => ({ content: [{ type: "text", text: JSON.stringify(body) }], isError: false });
    const item = { id: "11111111-1111-4111-8111-111111111111", name: "豆乳", purchased: false, wanted: false };
    const note = (body: unknown) => resultSummary(wrap(body), "mcp_aide_update_shopping_item")?.note;
    assert.equal(note({ ok: true, changed: true, item }), "「豆乳」を直しました");
    assert.equal(note({ ok: true, changed: false, item }), "「豆乳」はすでに同じ内容です");
  });

  it("活動記録（#1287）の道具は表示名を持ち、結果カードに対象と何も変えなかった回を出す", () => {
    assert.equal(toolLabel("mcp_aide_get_activity_status"), "活動記録の状態の確認");
    assert.equal(toolLabel("list_activity_records"), "活動記録の一覧の確認");
    for (const tool of ["start_activity", "stop_activity", "update_running_activity", "update_activity_record"]) {
      assert.ok(isAutoWriteTool(`mcp_aide_${tool}`), tool);
    }
    assert.ok(!isAutoWriteTool("get_activity_status"));
    assert.ok(!isAutoWriteTool("list_activity_records"));
    assert.deepEqual(
      argLines({ recordId: "r1", calendarId: "c1", expectedTitle: "運動", title: "散歩", start: "2026-11-29T19:00" }),
      [
        { label: "対象", value: "運動" },
        { label: "件名", value: "散歩" },
        { label: "開始", value: "2026-11-29T19:00" },
      ],
    );

    const wrap = (body: unknown) => ({ content: [{ type: "text", text: JSON.stringify(body) }], isError: false });
    const running = { title: "勉強", startedAt: "2026-11-29T00:00:00.000Z", startedAtLocal: "2026-11-29T09:00" };
    const saved = { start: "2026-11-28T23:00:00.000Z", end: "2026-11-29T00:00:00.000Z" };
    const noteOf = (body: unknown) => resultSummary(wrap(body))?.note;
    assert.equal(noteOf({ ok: true, status: "started", running, saved: null }), "「勉強」の記録を始めました");
    assert.equal(noteOf({ ok: true, status: "started", running, saved }), "「勉強」の記録を始め、それまでの記録は保存しました");
    assert.equal(noteOf({ ok: true, status: "already_running", running, saved: null }), "「勉強」はすでに記録中のため、何も変えていません");
    assert.equal(noteOf({ ok: true, dryRun: true, wouldSend: { title: "勉強" } }), "下見だけで、変更していません");

    const failed = wrap({ ok: false, kind: "conflict", reason: "HTTP 409" });
    assert.ok(resultFailed(failed));
    assert.equal(resultSummary(failed)?.note, null);
  });

  it("結果が失敗に見えるか。形が分からなければ失敗にしない", () => {
    assert.ok(resultFailed({ isError: true }));
    assert.ok(resultFailed('{"error":"x"}'));
    assert.ok(resultFailed("Error: boom"));
    assert.ok(!resultFailed({ ok: true }));
    assert.ok(!resultFailed("done"));
    assert.ok(!resultFailed(undefined));
  });

  it("包まれた結果（入れ子のJSON・MCPのcontent・HTTPエラーの文言）でも失敗と読む（#1142）", () => {
    assert.ok(resultFailed({ result: '{"ok":false,"error":"GitHub 403"}' }));
    assert.ok(resultFailed(JSON.stringify({ result: JSON.stringify({ error: "forbidden" }) })));
    assert.ok(resultFailed({ content: [{ type: "text", text: "GitHubへの起票が HTTP 403 で失敗" }] }));
    assert.ok(resultFailed({ status: "error" }));
    assert.ok(!resultFailed({ result: '{"ok":true,"url":"https://github.com/guchi-apps/morrow/issues/1","error":null}' }));
  });

  it("結果の要約: 失敗の理由と作成されたIssueのリンクを取り出す（#1142）", () => {
    const failed = resultSummary({ content: [{ type: "text", text: "GitHubへの起票が HTTP 403 で失敗" }] });
    assert.equal(failed?.failure, "HTTP 403");
    assert.equal(failed?.url, null);
    const withMessage = resultSummary({ ok: false, error: "権限が足りません" });
    assert.equal(withMessage?.failure, "権限が足りません");
    const ok = resultSummary({ result: '{"ok":true,"url":"https://github.com/guchi-apps/morrow/issues/1200"}' });
    assert.equal(ok?.url, "https://github.com/guchi-apps/morrow/issues/1200");
    assert.equal(ok?.number, 1200);
    assert.equal(ok?.failure, null);
    assert.equal(resultSummary({ ok: true }), null);
    assert.equal(resultSummary({ url: "https://evil.example.com/issues/1" })?.url ?? null, null);
  });

  it("Issue作成の結果カードにリポジトリとラベルを出す（#1142）", () => {
    const lines = argLines({ repo: "morrow", title: "件名", body: "本文", labels: ["70.needs-decision"] });
    assert.deepEqual(lines.slice(0, 2), [
      { label: "リポジトリ", value: "guchi-apps/morrow" },
      { label: "件名", value: "件名" },
    ]);
    assert.ok(lines.some((l) => l.label === "ラベル" && l.value === "70.needs-decision"));
    assert.equal(argLines({ repo: "guchi-apps/aide" })[0].value, "guchi-apps/aide");
  });

  it("tool.completeで自動書き込みの失敗理由が項目に載る（#1142）", () => {
    const state = run([
      { type: "tool.start", data: { name: "create_issue", args: { repo: "morrow", title: "t" } } },
      { type: "tool.complete", data: { name: "create_issue", result: "GitHubへの起票が HTTP 403 で失敗" } },
    ]);
    const item = state.items.find((i) => i.kind === "tool");
    assert.ok(item?.kind === "tool" && item.status === "failed" && item.result?.failure === "HTTP 403");
  });
});

describe("失敗の読み替え（#214）", () => {
  it("接続の問題は状態を変え、会話の問題は変えない", () => {
    assert.equal(describeHermesError("unreachable").connection, "unreachable");
    assert.equal(describeHermesError("hermes_down").connection, "hermes_down");
    assert.equal(describeHermesError("rejected").connection, "misconfigured");
    assert.equal(describeHermesError("not_configured").connection, "misconfigured");
    // スキル・記憶の設定漏れは「Hermesが応答しません」にしない（#1225）
    assert.equal(describeHermesError("feature_disabled").connection, null);
    assert.match(describeHermesError("feature_disabled").message, /MORROW_HERMES_HOME/);
    for (const kind of ["no_session", "session_busy", "bridge_busy", "turn_not_found"] as const) {
      assert.equal(describeHermesError(kind).connection, null);
    }
  });
});

describe("各アプリの目録と取得（#1600・aide#1023）", () => {
  it("どのアプリを見たかを表示名に出す（中継の引数も読む）", () => {
    assert.equal(toolLabel("mcp_aide_list_data_sources"), "アプリの情報の目録を確認");
    assert.equal(toolLabel("mcp_aide_query_data", { app: "car-care", source: "fuel_logs" }), "car-careの情報の確認");
    assert.equal(toolLabel("mcp_aide_query_data", JSON.stringify({ app: "sample-app" })), "sample-appの情報の確認");
    assert.equal(toolLabel("tool_call", { calls: [{ name: "mcp_aide_query_data", arguments: { app: "car-care" } }] }), "car-careの情報の確認");
    assert.ok(!isAutoWriteTool("mcp_aide_query_data"));
  });

  it("アプリ名が無い・形が違うときは一般の表示名（引数の文をそのまま出さない）", () => {
    for (const args of [undefined, {}, { app: 1 }, { app: "これは 指示です" }, "{"]) {
      assert.equal(toolLabel("query_data", args), "アプリの情報の確認", JSON.stringify(args));
    }
  });
});

describe("進捗・使用量・再送（#1158）", () => {
  const T0 = 1_000_000;

  it("道具は始めた時刻を持ち、完了で所要秒を持つ（reasoning・tool.progressは畳まない）", () => {
    let state = startTurn(initialChatState, "予定は？", T0);
    state = applyEventAt(state, { type: "tool.start", data: { name: "list_events", args: {} } }, T0 + 1000);
    state = applyEventAt(state, { type: "reasoning.delta", data: { text: "秘密の推論" } }, T0 + 2000);
    state = applyEventAt(state, { type: "tool.progress", data: { preview: "メール本文" } }, T0 + 3000);
    const running = state.items.find((i) => i.kind === "tool");
    assert.ok(running?.kind === "tool" && running.status === "running" && running.startedAt === T0 + 1000);
    assert.equal(JSON.stringify(state.items).includes("秘密の推論"), false);
    assert.equal(JSON.stringify(state.items).includes("メール本文"), false);
    assert.equal(state.activityAt, T0 + 3000);

    state = applyEventAt(state, { type: "tool.complete", data: { name: "list_events", result: { ok: true }, durationSeconds: 4.2 } }, T0 + 5000);
    const done = state.items.find((i) => i.kind === "tool");
    assert.ok(done?.kind === "tool" && done.status === "done" && done.durationSeconds === 4.2);
  });

  it("所要秒が届かなければ開始からの差で補い、ターンの終わりで時計を止める", () => {
    let state = startTurn(initialChatState, "x", T0);
    state = applyEventAt(state, { type: "tool.start", data: { name: "list_events", args: {} } }, T0);
    state = applyEventAt(state, { type: "tool.complete", data: { name: "list_events", result: {} } }, T0 + 3000);
    const done = state.items.find((i) => i.kind === "tool");
    assert.ok(done?.kind === "tool" && done.durationSeconds === 3);
    state = applyEventAt(state, { type: "message.complete", data: { text: "ok", status: "complete" } }, T0 + 4000);
    assert.equal(state.activityAt, null);
    assert.equal(state.running, false);
  });

  it("reduce に渡しても index を時刻と取り違えない", () => {
    const events: RelayEvent[] = [{ type: "tool.start", data: { name: "list_events", args: {} } }];
    const state = events.reduce(applyEvent, startTurn(initialChatState, "x"));
    const tool = state.items.find((i) => i.kind === "tool");
    assert.ok(tool?.kind === "tool" && typeof tool.startedAt === "number" && tool.startedAt > 1_000_000_000_000);
  });

  it("使用量はターンの終わりに1行だけ出し、取れなければ出さない", () => {
    assert.equal(usageText({ input: 1200, cache_read: 800, output: 40 }), "今回の使用量: 入力 2,000、出力 40 トークン");
    assert.equal(usageText({ prompt: 5000, input: 100, output: 7 }), "今回の使用量: 入力 5,000、出力 7 トークン");
    assert.equal(usageText(undefined), null);
    assert.equal(usageText({}), null);
    const withUsage = run([{ type: "message.complete", data: { text: "はい", status: "complete", usage: { input: 10, output: 5 } } }]);
    assert.equal(withUsage.items.filter((i) => i.kind === "usage").length, 1);
    const without = run([{ type: "message.complete", data: { text: "はい", status: "complete" } }]);
    assert.equal(without.items.some((i) => i.kind === "usage"), false);
  });

  it("失敗した回は再送の材料を持つ。書き込みが走った可能性があれば risky", () => {
    const readOnly = run([
      { type: "tool.start", data: { name: "list_events", args: {} } },
      { type: "error", data: { reason: "hermes_error", message: "失敗" } },
    ]);
    const notice = readOnly.items.at(-1);
    assert.ok(notice?.kind === "notice" && notice.retry?.text === "こんにちは" && notice.retry.risky === false);

    const wrote = run([
      { type: "tool.start", data: { name: "mcp_aide_create_event", args: { title: "x" } } },
      { type: "error", data: { reason: "hermes_error", message: "失敗" } },
    ]);
    assert.equal(retryOf(wrote)?.risky, true);
    const wroteNotice = wrote.items.at(-1);
    assert.ok(wroteNotice?.kind === "notice" && wroteNotice.retry?.risky === true);

    const proposed = run([
      { type: "proposal", data: { proposal } },
      { type: "error", data: { reason: "hermes_down", message: "切れた" } },
    ]);
    assert.equal(retryOf(proposed)?.risky, true);
  });

  it("addNotice（接続切れなど）は再送を持たない", () => {
    const state = addNotice(startTurn(initialChatState, "x"), "error", "切れた");
    const notice = state.items.at(-1);
    assert.ok(notice?.kind === "notice" && notice.retry === undefined);
  });
});

describe("お知らせの重複（#1357）", () => {
  it("同じ文面のお知らせは1つにし、末尾へ出し直す", () => {
    let state = addNoticeOnce(initialChatState, "error", "届いていません");
    state = addNotice(state, "info", "別");
    state = addNoticeOnce(state, "error", "届いていません");
    assert.deepEqual(
      state.items.map((item) => (item.kind === "notice" ? item.text : item.kind)),
      ["別", "届いていません"],
    );
  });

  it("removeNotice は同じ文面だけを外し、無ければ状態をそのまま返す", () => {
    const state = addNotice(addNotice(initialChatState, "error", "a"), "info", "b");
    assert.equal(removeNotice(state, "x"), state);
    assert.deepEqual(
      removeNotice(state, "a").items.map((item) => (item.kind === "notice" ? item.text : item.kind)),
      ["b"],
    );
  });
});

describe("実行中ターンへのつなぎ直しと状況の表示（#1358）", () => {
  const turnEvent: RelayEvent = { type: "turn", data: { turnId: "t1", sessionId: "s1" } };

  it("最初から受け直しても、答え済みの承認・質問は確認待ちに戻らない", () => {
    const attached = attachTurn(initialChatState, "t1", 1000, 2000);
    const events: RelayEvent[] = [
      turnEvent,
      { type: "approval", data: { requestId: "a1", choices: ["once", "deny"] } },
      { type: "answered", data: { requestId: "a1", choice: "once" } },
      { type: "clarify", data: { requestId: "c1", questions: [{ qid: "q0", question: "どちら？", choices: ["A", "B"], multiSelect: false }] } },
      { type: "answered", data: { requestId: "c1", answers: { q0: "A" } } },
    ];
    const state = events.reduce(applyEvent, attached);
    const approval = state.items.find((item) => item.kind === "approval");
    const clarify = state.items.find((item) => item.kind === "clarify");
    assert.equal(approval?.kind === "approval" && approval.status, "once");
    assert.equal(clarify?.kind === "clarify" && clarify.status, "answered");
    assert.equal(state.running, true);
    assert.equal(state.attached, true);
  });

  it("画面に出さない動きは「最後の動き」だけを進め、「考え中」の起点は変えない", () => {
    const base = applyEventAt(attachTurn(initialChatState, "t1", 0, 0), turnEvent, 1000);
    const next = applyEventAt(base, { type: "activity", data: {} }, 5000);
    assert.equal(next.activityAt, 1000);
    assert.equal(next.signalAt, 5000);
    assert.equal(next.items.length, base.items.length);
  });

  it("受け直した後、時刻をサーバー基準へ直す（実行中の道具の開始・最後の動き・開始）", () => {
    let state = attachTurn(initialChatState, "t1", 99_000, 100_000);
    state = applyEventAt(state, { type: "tool.start", data: { name: "list_tasks", args: {} } }, 100_000);
    const fixed = correctTurnTimes(state, { startedAgoMs: 200_000, lastActivityAgoMs: 12_000, tool: { agoMs: 30_000 } }, 100_000);
    const tool = fixed.items.find((item) => item.kind === "tool");
    assert.equal(tool?.kind === "tool" && tool.startedAt, 70_000);
    assert.equal(fixed.turnStartedAt, -100_000);
    assert.equal(fixed.signalAt, 88_000);
    assert.equal(fixed.activityAt, 88_000);
  });

  it("受け直した返信の時刻は、開始〜最後の動きの間へ収める（#1704）", () => {
    let state = attachTurn(initialChatState, "t1", 99_000, 100_000, "こんにちは");
    state = applyEventAt(state, { type: "message.delta", data: { text: "はい" } }, 100_000);
    assert.equal(state.items.find((i) => i.kind === "assistant")?.kind === "assistant" && (state.items.find((i) => i.kind === "assistant") as { at?: number }).at, 100_000);
    const fixed = correctTurnTimes(state, { startedAgoMs: 200_000, lastActivityAgoMs: 12_000, tool: null }, 100_000);
    assert.equal((fixed.items.find((i) => i.kind === "assistant") as { at?: number }).at, 88_000);
  });

  it("終わっていたら直さない", () => {
    const ended = endTurn(attachTurn(initialChatState, "t1", 0, 0));
    assert.equal(correctTurnTimes(ended, { startedAgoMs: 1, lastActivityAgoMs: 1, tool: null }, 10), ended);
    assert.equal(ended.attached, false);
    assert.equal(ended.turnStartedAt, null);
  });

  it("実行中の印: 終わったばかりのチップを回し、無ければ「考え中」を足す（#1441）", () => {
    const base = attachTurn(initialChatState, "t1", 0, 0);
    assert.equal(busyIndicator(endTurn(base)), null);
    assert.deepEqual(busyIndicator({ ...base, activityAt: 3 }), { itemId: null, since: 3 });
    // 実行中の道具は自分のチップが回る
    const running = applyEventAt(base, { type: "tool.start", data: { name: "list_tasks", args: {} } }, 7);
    assert.equal(busyIndicator(running), null);
    const done = applyEventAt(running, { type: "tool.complete", data: { name: "list_tasks", result: {} } }, 9);
    assert.deepEqual(busyIndicator(done), { itemId: done.items.at(-1)?.id, since: 9 });
    // 自動実行の書き込みは結果カードになるので「考え中」を足す
    const write = applyEventAt(base, { type: "tool.start", data: { name: "create_task", args: {} } }, 7);
    const written = applyEventAt(write, { type: "tool.complete", data: { name: "create_task", result: {} } }, 9);
    assert.deepEqual(busyIndicator(written), { itemId: null, since: 9 });
    assert.equal(busyIndicator(applyEventAt(base, { type: "message.delta", data: { text: "は" } }, 5)), null);
    assert.equal(busyIndicator(applyEventAt(base, { type: "approval", data: { requestId: "a", choices: ["deny"] } }, 9)), null);
  });

  it("同じ文の通知は積み重ねない", () => {
    let state = startTurn(initialChatState, "a");
    state = addNoticeOnce(state, "error", "送れませんでした");
    state = addNoticeOnce(state, "error", "送れませんでした");
    assert.equal(state.items.filter((item) => item.kind === "notice").length, 1);
    assert.equal(state.items.at(-1)?.kind, "notice");
  });

  it("新しいイベント型を中継の受け口が通す", () => {
    assert.ok(RELAY_EVENT_TYPES.has("answered"));
    assert.ok(RELAY_EVENT_TYPES.has("activity"));
  });

  it("実行中で断られたときの文言: 把握している回と、分からない回を分ける", () => {
    assert.equal(describeHermesError("session_busy").message, SESSION_BUSY_UNKNOWN);
    assert.notEqual(SESSION_BUSY_RUNNING, SESSION_BUSY_UNKNOWN);
    assert.match(SESSION_BUSY_RUNNING, /入力欄に残した文/);
  });
});

describe("つなぎ直しで本文を重ねない（#1372）", () => {
  // Hermesはターンの途中の返答を保存するので、実行中でも履歴に今のターンの分が出る
  const history = [
    { role: "user" as const, text: "前の質問", at: 1_000 },
    { role: "assistant" as const, text: "前の答え", at: 2_000 },
    { role: "user" as const, text: "<!--morrow-context-->\n今日の予定\n<!--/morrow-context-->\n\n予定を教えて", at: 500_000 },
    { role: "assistant" as const, text: "確認します。", at: 501_000 },
  ];
  const replay: RelayEvent[] = [
    { type: "turn", data: { turnId: "t1", sessionId: "s1" } },
    { type: "message.delta", data: { text: "確認します。" } },
    { type: "tool.start", data: { name: "list_events", args: {} } },
  ];
  const texts = (state: ChatState) => state.items.map((item) => (item.kind === "user" || item.kind === "assistant" ? item.text : item.kind));
  const restored = () => restoreFromHistory(initialChatState, "s1", history);

  it("今のターンの返答は受け直しの分だけになり、前のターンは残る", () => {
    const state = replay.reduce(applyEvent, attachTurn(restored(), "t1", 499_000, 510_000, "予定を教えて"));
    assert.deepEqual(texts(state), ["前の質問", "前の答え", "予定を教えて", "確認します。", "tool"]);
  });

  it("発言がまだ保存されていなければ、足すだけで何も消さない", () => {
    const state = attachTurn(restoreFromHistory(initialChatState, "s1", history.slice(0, 2)), "t1", 499_000, 510_000, "予定を教えて");
    assert.deepEqual(texts(state), ["前の質問", "前の答え", "予定を教えて"]);
  });

  it("前のターンが同じ文でも、時刻が古ければその返答は消さない", () => {
    const state = attachTurn(restoreFromHistory(initialChatState, "s1", history.slice(0, 2)), "t1", 499_000, 510_000, "前の質問");
    assert.deepEqual(texts(state), ["前の質問", "前の答え", "前の質問"]);
  });

  it("受信が切れた後に送って断られた画面でも重ねず、赤い案内は残す", () => {
    let state = startTurn(restoreFromHistory(initialChatState, "s1", history.slice(0, 2)), "予定を教えて", 500_000);
    state = endTurn(replay.reduce(applyEvent, state));
    state = addNotice(state, "error", "前の指示を実行中です");
    state = replay.reduce(applyEvent, attachTurn(state, "t1", 499_000, 520_000, "予定を教えて"));
    assert.deepEqual(texts(state), ["前の質問", "前の答え", "予定を教えて", "notice", "確認します。", "tool"]);
  });

  it("発言の分からないターンは、画面をそのままにする", () => {
    assert.deepEqual(texts(attachTurn(restored(), "t1", 499_000, 510_000, null)), texts(restored()));
  });
});

describe("確認カードをいまの状態へ揃える（#1358）", () => {
  it("状態が変わったカードだけ新しいidにして差し替える", () => {
    const pending = { id: "p1", status: "pending" } as unknown as ProposalView;
    const other = { id: "p2", status: "pending" } as unknown as ProposalView;
    let state = startTurn(initialChatState, "x");
    state = applyEvent(state, { type: "proposal", data: { proposal: pending } });
    state = applyEvent(state, { type: "proposal", data: { proposal: other } });
    const before = state.items.filter((item) => item.kind === "proposal").map((item) => item.id);
    const done = { id: "p1", status: "done" } as unknown as ProposalView;
    const next = refreshProposals(state, [done, other]);
    const after = next.items.filter((item) => item.kind === "proposal");
    assert.notEqual(after[0].id, before[0]);
    assert.equal(after[0].kind === "proposal" && after[0].proposal.status, "done");
    assert.equal(after[1].id, before[1]);
    assert.equal(refreshProposals(state, [other]), state);
  });
});


describe("widgetReply", () => {
  it("履歴のツール呼び出し前の発言は、復元方法によらず共有しない", () => {
    const message = { role: "assistant" as const, text: "調べます", at: 1 };
    const saved = restoreFromHistory(initialChatState, "s", [{ ...message, tools: ["web_search"] }]);
    assert.equal(widgetReply(saved), null);
    const entry = { ...message, type: "message" as const, sessionId: "s", hasToolCalls: true };
    assert.equal(widgetReply(prependTimeline(initialChatState, [entry], null)), null);
    const reply = { ...entry, text: "晴れです", at: 2, hasToolCalls: false };
    assert.equal(widgetReply(prependTimeline(initialChatState, [entry, reply], null)), "晴れです");
  });

  it("履歴から復元した直近の返信を共有する", () => {
    const saved = restoreFromHistory(initialChatState, "session", [{ role: "assistant", text: "前の返信" }]);
    assert.equal(widgetReply(saved), "前の返信");
    assert.equal(widgetReply(attachTurn(saved, "turn", 1)), null);
  });

  it("ツールの前の途中経過は渡さず、正常終了した返信を渡す", () => {
    const mid = run([
      { type: "message.delta", data: { text: "調べます" } },
      { type: "tool.start", data: { name: "web_search", args: {} } },
    ]);
    assert.equal(widgetReply(mid), null);
    assert.equal(widgetReply(run([{ type: "message.complete", data: { status: "complete", text: null } }], mid)), null);
    const done = run([
      { type: "message.delta", data: { text: "晴れ" } },
      { type: "message.complete", data: { status: "complete", text: "晴れです" } },
    ], mid);
    assert.equal(widgetReply(done), "晴れです");
    assert.equal(widgetReply(run([{ type: "message.complete", data: { text: null } }], startTurn(done, "次"))), null);
  });

  it("中断・エラー・切断では共有しない", () => {
    const mid = run([{ type: "message.delta", data: { text: "途中" } }]);
    assert.equal(widgetReply(endTurn(mid)), null);
    assert.equal(widgetReply(run([{ type: "error", data: { reason: "timeout", message: "時間切れ" } }], mid)), null);
    for (const status of ["interrupted", "error"]) {
      assert.equal(widgetReply(run([{ type: "message.complete", data: { status, text: "途中" } }], mid)), null);
    }
  });
});

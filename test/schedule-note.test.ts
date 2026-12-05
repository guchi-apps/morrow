import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildToolArgs, normalizeProposal, parseProposalEvent, proposalView } from "../src/lib/hermes/proposal-core.ts";
import { isAutoWriteTool, resultSummary, toolLabel } from "../src/lib/hermes/tool-labels.ts";
import { appendedNote, containsNote, diffNoteLines, parseNoteRead, parseNoteWrite } from "../src/lib/note/core.ts";

// 応答の形は guchi-apps/aide の `src/mcp/tools/notes.ts`・YoteiFlowの `GET /api/internal/travels/[id]`（2026-12-05に確認。aide#974）
describe("メモの応答の読み取り", () => {
  it("移動は travel.note、予定は note を読む", () => {
    assert.deepEqual(parseNoteRead("travel", { ok: true, travel: { id: "t1", title: "高槻駅 → 東京駅", note: "改札は中央口" }, googleExport: { exported: false } }), {
      ok: true,
      title: "高槻駅 → 東京駅",
      note: "改札は中央口",
    });
    assert.deepEqual(parseNoteRead("travel", { ok: true, travel: { title: "t", note: null } }), { ok: true, title: "t", note: "" });
    assert.deepEqual(parseNoteRead("event", { ok: true, id: "e1", title: "会食", note: "a\r\nb" }), { ok: true, title: "会食", note: "a\nb" });
  });

  it("失敗と形の違う応答は「メモが無い」と取り違えない", () => {
    assert.deepEqual(parseNoteRead("travel", { ok: false, kind: "not_found", reason: "HTTP 404" }), { ok: false, reason: "HTTP 404" });
    assert.equal(parseNoteRead("travel", { ok: true }).ok, false);
    assert.equal(parseNoteRead("event", { ok: true, title: "会食" }).ok, false);
  });

  it("書き込みは成功・失敗・分からないに分ける", () => {
    assert.deepEqual(parseNoteWrite({ ok: true, id: "t1", note: "a\nb", previousNote: "a" }), { status: "done", note: "a\nb" });
    assert.deepEqual(parseNoteWrite({ ok: false, kind: "invalid", reason: "note_too_long" }), { status: "failed", reason: "note_too_long" });
    assert.equal(parseNoteWrite({ ok: false, kind: "result_unknown", reason: "時間切れ", executed: "unknown" }).status, "unknown");
    assert.equal(parseNoteWrite({}).status, "unknown");
  });
});

describe("追記と差分", () => {
  it("行のまとまりとしてすでにあれば二重に足さない", () => {
    assert.equal(containsNote("改札\n13号車\n2番A席", "13号車\n2番A席"), true);
    assert.equal(containsNote("13号車 2番A席", "13号車"), false);
    assert.equal(appendedNote("", "a"), "a");
    assert.equal(appendedNote("a", "b"), "a\nb");
  });

  it("消える行と増える行を分ける", () => {
    assert.deepEqual(diffNoteLines("改札\n13号車", "13号車\n2番A席"), [
      { text: "改札", type: "del" },
      { text: "13号車", type: "keep" },
      { text: "2番A席", type: "add" },
    ]);
    assert.deepEqual(diffNoteLines("", "a"), [{ text: "a", type: "add" }]);
  });
});

describe("チャットの道具", () => {
  it("追記は自動の書き込み、置き換えは自動にしない", () => {
    assert.equal(isAutoWriteTool("mcp_aide_append_travel_note"), true);
    assert.equal(isAutoWriteTool("append_event_note"), true);
    assert.equal(isAutoWriteTool("replace_travel_note"), false);
    assert.equal(isAutoWriteTool("replace_event_note"), false);
    assert.equal(toolLabel("mcp_aide_get_event_note"), "予定のメモの確認");
  });

  it("追記の結果は前後のメモを持つ", () => {
    assert.deepEqual(resultSummary({ result: JSON.stringify({ ok: true, id: "t1", note: "a\nb", previousNote: "a" }) })?.memo, { before: "a", after: "a\nb" });
  });

  it("置き換えは提案として受け、改行を残す", () => {
    const parsed = parseProposalEvent("morrow_propose_action", { tool: "replace_travel_note", args: { travelId: "t1", text: "13号車\n2番A席" } });
    assert.deepEqual(parsed?.missing, []);
    assert.deepEqual(buildToolArgs("replace_travel_note", parsed!.args.values), { ok: true, args: { travelId: "t1", text: "13号車\n2番A席" } });
  });

  it("長すぎる本文は切らずに読めない扱いにする", () => {
    assert.deepEqual(normalizeProposal("replace_travel_note", { travelId: "t1", text: "あ".repeat(2001) })?.missing, ["text"]);
    assert.deepEqual(normalizeProposal("replace_event_note", { eventId: "e1", calendarId: "c1", text: "あ".repeat(2001) })?.missing, []);
  });

  it("今のメモを読めていない提案は実行できない", () => {
    const row = { id: "p1", tool: "replace_travel_note", status: "pending", expiresAt: new Date(Date.now() + 60_000), outcome: null };
    const values = { travelId: "t1", text: "a" };
    assert.equal(proposalView({ ...row, args: { values, summary: "", preview: null, previewFailed: false } })?.canExecute, false);
    assert.equal(proposalView({ ...row, args: { values, summary: "", preview: null, previewFailed: false, noteTarget: { title: "t", note: "a\nb" } } })?.canExecute, true);
  });
});

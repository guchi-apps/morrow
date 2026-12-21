import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseAnalyzeReply, sanitizeLinkSuggestions } from "@/lib/mail/analyze-core";
import { parseTaskCandidates } from "@/lib/mail/link-core";
import { summarizeSuggestion } from "@/lib/mail/flow-summary";
import { nextTaskDateValue, taskDateTarget } from "@/lib/mail/task-date";
import { pendingMailAction } from "@/lib/pending/pending-core";

/** 受け取りタスクの日付を到着予定日へ合わせる（#1584）。 */

const reply = (date: string, extra: unknown[] = [], recommended = "link", targetId = "t1") =>
  JSON.stringify({
    summary: "発送のお知らせ",
    points: [],
    recommended,
    suggestions: [{ kind: "reschedule", reason: "到着は13日", confidence: 0.9, fields: { targetId, date, title: "でたらめ" } }, ...extra],
  });
const tasks = (row: Record<string, unknown>) => parseTaskCandidates({ tasks: [{ id: "t1", title: "タッチペンを受け取る", ...row }] });
const parse = (text: string, row: Record<string, unknown>) => parseAnalyzeReply(sanitizeLinkSuggestions(text, tasks(row)))!.suggest;

describe("変える項目と値", () => {
  it("予定日があれば予定日、期限だけなら期限、どちらも無ければ予定日", () => {
    assert.deepEqual(taskDateTarget({ due: "2026-12-20", planned: "2026-12-17" }), { field: "planned", from: "2026-12-17" });
    assert.deepEqual(taskDateTarget({ due: "2026-12-17", planned: null }), { field: "due", from: "2026-12-17" });
    assert.deepEqual(taskDateTarget({}), { field: "planned", from: null });
  });
  it("時刻があれば残して日付だけ差し替える", () => {
    assert.equal(nextTaskDateValue("2026-12-17T15:00:00+09:00", "2026-12-13"), "2026-12-13T15:00:00+09:00");
    assert.equal(nextTaskDateValue("2026-12-17", "2026-12-13"), "2026-12-13");
    assert.equal(nextTaskDateValue(null, "2026-12-13"), "2026-12-13");
  });
});

describe("分析の返答の突き合わせ", () => {
  it("項目・今の値・題名は候補の値にする", () => {
    const [first] = parse(reply("2026-12-13"), { planned: "2026-12-17" }).suggestions;
    assert.equal(first?.kind, "reschedule");
    assert.deepEqual(first?.fields, { targetId: "t1", title: "タッチペンを受け取る", date: "2026-12-13", field: "planned", from: "2026-12-17" });
  });
  it("同じ日付・候補に無いタスク・壊れた日付は出さない", () => {
    assert.equal(parse(reply("2026-12-17"), { planned: "2026-12-17" }).suggestions.length, 0);
    assert.equal(parse(reply("2026-12-13", [], "reschedule", "zzz"), { planned: "2026-12-17" }).suggestions.length, 0);
    assert.equal(parse(reply("13日"), { planned: "2026-12-17" }).suggestions.length, 0);
  });
  it("同じタスクへの紐づけより日付の変更をおすすめにする", () => {
    const link = { kind: "link", reason: "同じ用件", confidence: 0.9, fields: { kind: "task", targetId: "t1" } };
    assert.equal(parse(reply("2026-12-13", [link]), { due: "2026-12-17" }).recommended, "reschedule");
  });
  it("控えの1行と、確認待ちに載る名前", () => {
    const suggest = parse(reply("2026-12-13"), { planned: "2026-12-17" });
    assert.equal(summarizeSuggestion(suggest.suggestions[0]!), "タッチペンを受け取る / 予定日を12/13に変更");
    assert.deepEqual(pendingMailAction({ suggest, withdrawal: null }, "2026-12-12"), { labels: ["タスクの日付を変更"], todos: ["「タッチペンを受け取る」の予定日を12/13に変える"], more: 0 });
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { completeTaskKey, dismissalKeys, isDismissalKey, isOpenProposal, pendingMailAction, pendingMailTitle, pendingTotal, proposalFailureNote, todayTasks } from "../src/lib/pending/pending-core.ts";
import { parseTaskSnapshot } from "../src/lib/mail/tracking-task.ts";

const TODAY = "2026-12-05";
const task = (id: string, due: string | null, planned: string | null = null) => ({ id, title: `タスク${id}`, due, planned });

describe("今日やる（#1421）", () => {
  it("期限が今日か過ぎているものと、期限なしで予定日が今日か過ぎているものだけを古い順に出す", () => {
    const responses = [
      { tasks: [task("today", TODAY), task("late", "2026-12-02"), task("future", "2026-12-06")] },
      { tasks: [task("planned", null, TODAY), task("oldPlan", null, "2026-12-01"), task("nextPlan", null, "2026-12-06")] },
      { tasks: [task("none", null)] },
    ];
    assert.deepEqual(
      todayTasks(responses, TODAY).map((t) => [t.id, t.overdue]),
      [["oldPlan", false], ["late", true], ["today", false], ["planned", false]],
    );
  });

  it("期限があるタスクは期限で決める（予定日が今日でも期限が先なら出さない）", () => {
    assert.deepEqual(todayTasks([{ tasks: [task("a", "2026-12-20", TODAY)] }], TODAY), []);
  });

  it("添える一言と、日時の形の期限", () => {
    const rows = todayTasks(
      [{ tasks: [task("a", "2026-12-02"), task("b", `${TODAY}T15:00:00+09:00`), task("c", null, TODAY)] }],
      TODAY,
    );
    assert.equal(rows[0].note, "期限 12月2日(水)（3日超過）");
    assert.equal(rows[1].note, "今日が期限");
    assert.equal(rows[2].note, "予定日 今日");
  });

  it("同じタスクが複数の応答に出ても1件", () => {
    assert.equal(todayTasks([{ tasks: [task("a", TODAY)] }, { tasks: [task("a", TODAY, TODAY)] }], TODAY).length, 1);
  });
});

describe("件数と完了", () => {
  it("取れなかった種類は0と混ぜない", () => {
    assert.equal(pendingTotal([0, 0, 0]), 0);
    assert.equal(pendingTotal([2, null, 1]), 3);
    assert.equal(pendingTotal([0, null]), null);
    assert.equal(pendingTotal([null]), null);
  });

  it("確認待ちの提案の状態", () => {
    assert.deepEqual(["pending", "executing", "unknown", "done", "canceled", "expired"].filter(isOpenProposal), ["pending", "executing", "unknown"]);
  });

  it("冪等キーは版を含み、空白の無いASCIIで191字まで", () => {
    assert.equal(completeTaskKey("t1", "v2"), "morrow-complete:t1:v2");
    assert.match(completeTaskKey("a b\nあ", "v"), /^[!-~]{1,191}$/);
    assert.equal(completeTaskKey("x".repeat(300), "v").length, 191);
  });

  it("`complete_task` の失敗の応答は完了済みと読まない（isError は立たない）", () => {
    assert.equal(parseTaskSnapshot({ ok: false, kind: "conflict", reason: "version mismatch" }), null);
  });
});

describe("メールで対応する（#1422）", () => {
  const analysis = (recommended: string | null, suggestions: { kind: string; fields?: unknown }[], withdrawal: { amount: number; date: string | null } | null = null) => ({
    suggest: { recommended, suggestions: suggestions.map((s) => ({ kind: s.kind, fields: s.fields ?? {} })) },
    withdrawal,
  });

  it("サブスク・追跡だけのメールは載せない", () => {
    assert.equal(pendingMailAction(analysis("tracking", [{ kind: "tracking" }, { kind: "subscription" }]), TODAY), null);
    assert.equal(pendingMailAction(analysis(null, []), TODAY), null);
  });

  it("タスク・予定・家計簿・紐づけを、おすすめを先頭に重ねず並べる", () => {
    const action = pendingMailAction(analysis("payment", [{ kind: "task" }, { kind: "task" }, { kind: "tracking" }, { kind: "payment" }, { kind: "link" }]), TODAY);
    assert.deepEqual(action?.labels, ["家計簿へ取り込む", "タスクにする", "予定・タスクに紐づける"]);
  });

  it("日が過ぎた予定は数えない（タスクは期限を過ぎても残す）", () => {
    assert.equal(pendingMailAction(analysis("event", [{ kind: "event", fields: { date: "2026-12-04" } }]), TODAY), null);
    assert.deepEqual(pendingMailAction(analysis("event", [{ kind: "event", fields: { date: TODAY } }]), TODAY)?.labels, ["予定にする"]);
    assert.deepEqual(pendingMailAction(analysis("task", [{ kind: "task", fields: { due: "2026-12-01" } }]), TODAY)?.labels, ["タスクにする"]);
  });

  it("引き落としは日が過ぎるまで出す", () => {
    assert.deepEqual(pendingMailAction(analysis(null, [], { amount: 5000, date: "2026-12-10" }), TODAY)?.labels, ["引き落とし 12/10"]);
    assert.deepEqual(pendingMailAction(analysis(null, [], { amount: 5000, date: null }), TODAY)?.labels, ["引き落とし前の確認"]);
    assert.equal(pendingMailAction(analysis(null, [], { amount: 5000, date: "2026-12-04" }), TODAY), null);
  });

  it("「やること」は提案1件ごとに作り、載せきれない分は件数にする", () => {
    const action = pendingMailAction(
      analysis("task", [
        { kind: "payment", fields: { place: "架空電力", amount: 7842 } },
        { kind: "task", fields: { title: "荷物を受け取る", due: "2026-12-08" } },
        { kind: "task", fields: { title: "二つ目を受け取る" } },
      ]),
      TODAY,
    );
    assert.deepEqual(action?.todos, ["荷物を受け取る（期限 12/8）", "二つ目を受け取る"]);
    assert.equal(action?.more, 1);
    assert.deepEqual(pendingMailAction(analysis(null, [], { amount: 5000, date: "2026-12-10" }), TODAY)?.todos, ["12/10の引き落とし 5,000円に備えて残高を確認する"]);
  });

  it("外国語の件名だけ日本語訳を見出しにする", () => {
    assert.deepEqual(pendingMailTitle("Your build has issues", "ビルドに問題があります"), { title: "ビルドに問題があります", originalSubject: "Your build has issues" });
    assert.deepEqual(pendingMailTitle("ご請求のお知らせ", "請求の通知"), { title: "ご請求のお知らせ", originalSubject: null });
    assert.deepEqual(pendingMailTitle("Your build has issues", null), { title: "Your build has issues", originalSubject: null });
    assert.deepEqual(pendingMailTitle("", null), { title: "（件名なし）", originalSubject: null });
  });
});

describe("確認待ちの印（#1422）", () => {
  it("決まった種類の鍵だけを受け付ける", () => {
    assert.equal(isDismissalKey(dismissalKeys.mail("18c2a~acct2")), true);
    assert.equal(isDismissalKey(dismissalKeys.schedule("s1", new Date("2026-12-05T00:00:00Z"))), true);
    assert.equal(isDismissalKey(dismissalKeys.proposal("p1")), true);
    assert.equal(isDismissalKey(dismissalKeys.action("a1")), true);
    for (const value of ["mail:", "other:x", "mail:a b", "mail:\n", `mail:${"a".repeat(400)}`, 1, null]) {
      assert.equal(isDismissalKey(value), false, String(value));
    }
  });

  it("定期実行の鍵は最後の実行ごとに変わる（確認した後の次の失敗を隠さない）", () => {
    assert.notEqual(dismissalKeys.schedule("s1", new Date(1)), dismissalKeys.schedule("s1", new Date(2)));
  });
});

describe("うまくいかなかった（#1422）", () => {
  it("失敗と、結果不明のままの期限切れだけを出す", () => {
    assert.equal(proposalFailureNote("failed", "error"), "失敗しました");
    assert.equal(proposalFailureNote("expired", "unknown_expired"), "結果が分からないまま期限が切れました");
    assert.equal(proposalFailureNote("expired", null), null);
    assert.equal(proposalFailureNote("done", "imported"), null);
    assert.equal(proposalFailureNote("unknown", "unknown"), null);
  });
});

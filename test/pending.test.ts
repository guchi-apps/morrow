import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { completeTaskKey, isOpenProposal, pendingTotal, todayTasks } from "../src/lib/pending/pending-core.ts";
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
    assert.equal(rows[0].note, "期限 12月2日(水)・3日超過");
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

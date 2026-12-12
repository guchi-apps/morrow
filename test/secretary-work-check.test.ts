import assert from "node:assert/strict";
import { test } from "node:test";

import { parseEventBody } from "@/lib/secretary/events-core";
import {
  DEFAULT_YOTEIFLOW_ORIGIN,
  composeWorkAlert,
  describeItem,
  parsePendingWork,
  workAlertKey,
  yoteiflowOrigin,
} from "@/lib/secretary/work-check-core";

/**
 * 出張・年休の申請漏れの確認（#1556・#1577）。応答の実例は YoteiFlowの `docs/internal-api.md`
 * 「`GET /api/internal/work/pending`」と、AIDEの道具の説明（2026-12-12に確認）に合わせてある。
 * 実物の呼び出しは、手元の接続に `work:read` が無く未実施（`docs/external-tool-contracts.md`）。値はダミー。
 */

const now = new Date("2026-12-11T12:00:00Z");
const record = {
  id: "1f2e3d4c-0000-0000-0000-000000000000",
  kind: "business_trip",
  startDate: "2026-12-01",
  endDate: "2026-12-02",
  todos: ["pre_apply", "post_register"],
  path: "/work?month=2026-12",
};
const leave = { ...record, id: "leave_1", kind: "annual_leave", startDate: "2026-12-15", endDate: "2026-12-15", todos: ["pre_apply"] };
const response = (records: unknown[]) => ({ ok: true, timeZone: "Asia/Tokyo", today: "2026-12-12", records });

test("仕事の開始だけが合図になる（睡眠・その他は違う）", () => {
  const base = { source: "yoteiflow", type: "activity.started", eventId: "a:1", occurredAt: "2026-12-11T11:00:00Z" };
  assert.equal(parseEventBody({ ...base, ref: { kind: "work" } }, now)?.isWork, true);
  assert.equal(parseEventBody({ ...base, ref: { kind: "sleep" } }, now)?.isWork, false);
  assert.equal(parseEventBody(base, now)?.isWork, false);
});

test("実際の応答を読み、未了の2種類がどちらも残る", () => {
  assert.deepEqual(parsePendingWork(response([record, leave])), [record, leave]);
  assert.deepEqual(parsePendingWork(response([{ ...record, todos: ["post_register"] }]))?.[0].todos, ["post_register"]);
});

test("壊れた要素だけ落とし、知らない手続きは無視する", () => {
  const items = parsePendingWork(
    response([
      { ...record, todos: ["x", "pre_apply", "pre_apply"] },
      { ...record, id: "bad id" },
      { ...record, id: "w2", todos: ["x"] },
      { ...record, id: "w3", path: "//evil.example/" },
      { ...record, id: "w4", kind: "other" },
    ]),
  );
  assert.deepEqual(items?.map((item) => [item.id, item.todos]), [[record.id, ["pre_apply"]]]);
});

test("要素があるのに1件も読めない応答は、未了なしではなく取得失敗", () => {
  assert.equal(parsePendingWork(response([{ ...record, todos: undefined, todo: "advance" }])), null);
  assert.equal(parsePendingWork(response(["x", null])), null);
});

test("空の一覧は「未了なし」、形が違う応答は取得失敗（null）で区別する", () => {
  assert.deepEqual(parsePendingWork(response([])), []);
  assert.equal(parsePendingWork(null), null);
  assert.equal(parsePendingWork({}), null);
  assert.equal(parsePendingWork([]), null);
  assert.equal(parsePendingWork({ records: "x" }), null);
  assert.equal(parsePendingWork({ ok: false, kind: "upstream", reason: "x", next: "y" }), null);
  assert.equal(parsePendingWork({ ok: false, records: [] }), null);
});

test("通知の文面は出張と年休を区別し、申請画面へ移れる", () => {
  const [trip, holiday] = parsePendingWork(response([record, leave])) ?? [];
  assert.equal(describeItem(trip), "12/1〜12/2の出張の事前申請と事後登録がまだです");
  assert.equal(describeItem({ ...trip, todos: ["post_register"] }), "12/1〜12/2の出張の事後登録がまだです");
  assert.equal(describeItem(holiday), "12/15の年休の事前申請がまだです");
  const alert = composeWorkAlert([holiday], DEFAULT_YOTEIFLOW_ORIGIN);
  assert.equal(alert?.title, "年休の申請を確認してください");
  assert.equal(alert?.url, `${DEFAULT_YOTEIFLOW_ORIGIN}/work?month=2026-12`);
  assert.equal(composeWorkAlert([trip], DEFAULT_YOTEIFLOW_ORIGIN)?.title, "出張の申請を確認してください");
  const both = composeWorkAlert([trip, holiday], DEFAULT_YOTEIFLOW_ORIGIN);
  assert.equal(both?.title, "出張・年休の申請を確認してください");
  assert.match(both?.body ?? "", /ほか1件/);
  assert.equal(composeWorkAlert([], DEFAULT_YOTEIFLOW_ORIGIN), null);
});

test("重複の鍵は日・記録・未了の種類ごと", () => {
  assert.equal(workAlertKey("2026-12-11", "work_1", "pre_apply"), "work:2026-12-11:work_1:pre_apply");
  assert.notEqual(workAlertKey("2026-12-11", "work_1", "post_register"), workAlertKey("2026-12-11", "work_1", "pre_apply"));
  assert.notEqual(workAlertKey("2026-12-12", "work_1", "pre_apply"), workAlertKey("2026-12-11", "work_1", "pre_apply"));
});

test("YoteiFlowのオリジンはhttpsだけ受ける", () => {
  assert.equal(yoteiflowOrigin(undefined), DEFAULT_YOTEIFLOW_ORIGIN);
  assert.equal(yoteiflowOrigin("http://x.example"), DEFAULT_YOTEIFLOW_ORIGIN);
  assert.equal(yoteiflowOrigin("https://y.example/path"), "https://y.example");
});

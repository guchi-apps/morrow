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
 * 出張の申請漏れの確認（#1556）。応答の形は想定（AIDE#1011・YoteiFlow#1973が未実装）で、実例は
 * `docs/external-tool-contracts.md` の「list_pending_work_records」に合わせてある。
 */

const now = new Date("2026-12-11T12:00:00Z");
const record = { id: "work_1", todo: "advance", startDate: "2026-12-15", endDate: "2026-12-15", path: "/work/work_1" };

test("仕事の開始だけが合図になる（睡眠・その他は違う）", () => {
  const base = { source: "yoteiflow", type: "activity.started", eventId: "a:1", occurredAt: "2026-12-11T11:00:00Z" };
  assert.equal(parseEventBody({ ...base, ref: { kind: "work" } }, now)?.isWork, true);
  assert.equal(parseEventBody({ ...base, ref: { kind: "sleep" } }, now)?.isWork, false);
  assert.equal(parseEventBody(base, now)?.isWork, false);
});

test("未了の記録を読み、壊れた要素だけ落とす", () => {
  const items = parsePendingWork({ records: [record, { ...record, id: "bad id" }, { ...record, id: "w2", todo: "x" }, { ...record, id: "w3", path: "//evil.example/" }] });
  assert.deepEqual(items?.map((item) => item.id), ["work_1"]);
});

test("空の一覧は「未了なし」、形が違う応答は取得失敗（null）で区別する", () => {
  assert.deepEqual(parsePendingWork({ records: [] }), []);
  assert.equal(parsePendingWork(null), null);
  assert.equal(parsePendingWork({}), null);
  assert.equal(parsePendingWork([]), null);
  assert.equal(parsePendingWork({ records: "x" }), null);
});

test("通知の文面は日付と未了の種類だけで、申請画面へ移れる", () => {
  const [item] = parsePendingWork({ records: [record] }) ?? [];
  assert.equal(describeItem(item), "12/15の出張の事前申請がまだです");
  assert.equal(describeItem({ ...item, todo: "after", endDate: "2026-12-17" }), "12/15〜12/17の出張の事後登録がまだです");
  const alert = composeWorkAlert([item], DEFAULT_YOTEIFLOW_ORIGIN);
  assert.equal(alert?.body, "12/15の出張の事前申請がまだです");
  assert.equal(alert?.url, `${DEFAULT_YOTEIFLOW_ORIGIN}/work/work_1`);
  assert.match(composeWorkAlert([item, { ...item, id: "w2" }], DEFAULT_YOTEIFLOW_ORIGIN)?.body ?? "", /ほか1件/);
  assert.equal(composeWorkAlert([], DEFAULT_YOTEIFLOW_ORIGIN), null);
});

test("重複の鍵は日・記録・未了の種類ごと", () => {
  assert.equal(workAlertKey("2026-12-11", { id: "work_1", todo: "advance" }), "work:2026-12-11:work_1:advance");
  assert.notEqual(workAlertKey("2026-12-11", { id: "work_1", todo: "after" }), workAlertKey("2026-12-11", { id: "work_1", todo: "advance" }));
  assert.notEqual(workAlertKey("2026-12-12", { id: "work_1", todo: "advance" }), workAlertKey("2026-12-11", { id: "work_1", todo: "advance" }));
});

test("YoteiFlowのオリジンはhttpsだけ受ける", () => {
  assert.equal(yoteiflowOrigin(undefined), DEFAULT_YOTEIFLOW_ORIGIN);
  assert.equal(yoteiflowOrigin("http://x.example"), DEFAULT_YOTEIFLOW_ORIGIN);
  assert.equal(yoteiflowOrigin("https://y.example/path"), "https://y.example");
});

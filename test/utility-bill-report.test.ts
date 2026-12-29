import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isDismissalKey, dismissalKeys } from "../src/lib/pending/pending-core.ts";
import { billKey, composeBillNotice, isStale, parseReportBody, utilityBillProblem } from "../src/lib/utility-bill/report-core.ts";

const now = new Date("2026-01-10T00:00:00Z");
const bill = { kind: "electricity", billingMonth: "2026-01", amountYen: 1000, usageValue: 100, usageUnit: "kWh" };
const body = { status: "ok", occurredAt: "2026-01-10T00:00:00Z", bills: [bill] };

describe("電気・ガスの取込の報告", () => {
  it("新しい請求が無い回（billsなし）も受ける", () => {
    assert.deepEqual(parseReportBody({ status: "ok", occurredAt: body.occurredAt }, now)?.bills, []);
  });

  it("形の違う本文は受けない", () => {
    for (const broken of [
      { ...body, status: "done" },
      { ...body, occurredAt: "2026-01-11T00:00:00Z" },
      { ...body, bills: [{ ...bill, kind: "water" }] },
      { ...body, bills: [{ ...bill, billingMonth: "2026-13" }] },
      { ...body, bills: [{ ...bill, amountYen: "1000" }] },
      { ...body, bills: Array.from({ length: 7 }, () => bill) },
    ]) {
      assert.equal(parseReportBody(broken, now), null, JSON.stringify(broken));
    }
  });

  it("通知の文面と重複防止の鍵", () => {
    const [parsed] = parseReportBody(body, now)!.bills;
    assert.equal(composeBillNotice(parsed).body, "2026年1月分 1,000円・100kWh");
    assert.equal(composeBillNotice({ ...parsed, usageValue: null, usageUnit: null }).body, "2026年1月分 1,000円");
    assert.equal(billKey(parsed), "utility-bill:electricity:2026-01");
  });

  it("36時間を超えて報告が無ければ止まっているとみなす", () => {
    assert.equal(isStale(new Date(now.getTime() - 36 * 3600_000), now), false);
    assert.equal(isStale(new Date(now.getTime() - 36 * 3600_000 - 1), now), true);
  });

  it("不調の表示: 成功は出さず、続く失敗は同じ印、停止は別の印", () => {
    const lastRunAt = new Date(now.getTime() - 3600_000);
    const failedSince = new Date(now.getTime() - 25 * 3600_000);
    assert.equal(utilityBillProblem({ failed: false, lastRunAt, failedSince: null }, now), null);
    const failed = utilityBillProblem({ failed: true, lastRunAt, failedSince }, now)!;
    assert.equal(failed.id, `failed:${failedSince.getTime()}`);
    const stale = utilityBillProblem({ failed: false, lastRunAt: failedSince, failedSince: null }, new Date(now.getTime() + 24 * 3600_000))!;
    assert.match(stale.id, /^stale:/);
    assert.equal(isDismissalKey(dismissalKeys.utility(failed.id)), true);
  });
});

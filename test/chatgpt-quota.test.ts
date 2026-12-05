import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatResetAt, formatUntil, gaugeValueOf, levelOf, parseChatgptQuota } from "../src/lib/quota/chatgpt-quota-core.ts";

/** 2026-12-05にAIDEの `get_service_quotas` を実物で呼んだ応答（#1444）。 */
const REAL_RESPONSE = {
  checkedAt: "2026-12-05T14:24:37.680Z",
  configured: true,
  ok: false,
  complete: true,
  problems: [{ severity: "warn", source: "quotas", message: "Claude 5時間 の残りが 16%" }],
  unavailable: [],
  note: "ops-dashboard が集約している値をそのまま読んでいる。AIDE側では収集も保存もしていない。",
  aiUsageFetchedAt: "2026-12-05T14:24:10.179Z",
  quotas: [
    { name: "Claude 5時間", remainingPercent: 16, resetsAt: "2026-12-05T16:50:00.743153+00:00", windowSeconds: 18000 },
    { name: "Claude 週間", remainingPercent: 90, resetsAt: "2026-12-07T01:00:00.743173+00:00", windowSeconds: 604800 },
    { name: "ChatGPT 5時間", remainingPercent: 91, resetsAt: "2026-12-05T15:59:24.000Z", windowSeconds: 18000 },
    { name: "ChatGPT 週間", remainingPercent: 81, resetsAt: "2026-12-10T07:44:31.000Z", windowSeconds: 604800 },
    { name: "GitHub Actions 無料枠", remainingPercent: 98, resetsAt: "2027-01-01T00:00:00.000Z", windowSeconds: null },
    { name: "1Password トークン1時間枠（書き込み）", remainingPercent: 100, resetsAt: null, windowSeconds: null },
  ],
};

describe("parseChatgptQuota（#1444）", () => {
  it("実物の応答からChatGPTの2枠だけを、5時間→週間の順で取り出す", () => {
    const quota = parseChatgptQuota(REAL_RESPONSE);
    assert.equal(quota.status, "ok");
    if (quota.status !== "ok") return;
    assert.deepEqual(
      quota.windows.map((w) => [w.key, w.remainingPercent, w.windowSeconds]),
      [
        ["5h", 91, 18000],
        ["week", 81, 604800],
      ],
    );
    assert.equal(quota.fetchedAt, "2026-12-05T14:24:10.179Z");
  });

  it("並びが逆でも5時間→週間", () => {
    const quota = parseChatgptQuota({ quotas: [...REAL_RESPONSE.quotas].reverse() });
    assert.equal(quota.status === "ok" && quota.windows.map((w) => w.key).join(","), "5h,week");
  });

  it("ChatGPTの枠が無ければ失敗（余裕があるとは読ませない）。理由は unavailable から", () => {
    assert.deepEqual(parseChatgptQuota({ quotas: [], unavailable: [{ message: "ops-dashboardに届きません" }] }), {
      status: "failed",
      reason: "ops-dashboardに届きません",
    });
    assert.equal(parseChatgptQuota({ quotas: REAL_RESPONSE.quotas.slice(0, 2) }).status, "failed");
    assert.equal(parseChatgptQuota({ configured: false, quotas: REAL_RESPONSE.quotas }).status, "failed");
    assert.equal(parseChatgptQuota(null).status, "failed");
  });

  it("壊れた値は落とし、範囲外は0〜100に収める", () => {
    const quota = parseChatgptQuota({
      quotas: [
        { name: "ChatGPT 5時間", remainingPercent: "91" },
        { name: "ChatGPT 週間", remainingPercent: 130, resetsAt: "not-a-date", windowSeconds: null },
      ],
    });
    assert.equal(quota.status, "ok");
    if (quota.status !== "ok") return;
    assert.deepEqual(quota.windows, [{ key: "week", remainingPercent: 100, resetsAt: null, windowSeconds: null }]);
  });
});

describe("gaugeValueOf（#1444）", () => {
  const window = { key: "5h" as const, remainingPercent: 91, resetsAt: "2026-12-05T15:59:24.000Z", windowSeconds: 18000 };

  it("使った割合と時間の経過", () => {
    // リセットの1時間前＝5時間枠の80%が経過
    const value = gaugeValueOf(window, Date.parse("2026-12-05T14:59:24.000Z"));
    assert.ok(value);
    assert.equal(value.used, 9);
    assert.equal(value.remaining, 91);
    assert.equal(Math.round(value.elapsed ?? -1), 80);
    assert.equal(value.level, "ok");
  });

  it("リセット時刻を過ぎた枠は描かない（古い値で塗らない）", () => {
    assert.equal(gaugeValueOf(window, Date.parse("2026-12-05T16:00:00.000Z")), null);
    assert.equal(gaugeValueOf(undefined, 0), null);
  });

  it("リセット時刻・枠の長さが分からなければ目盛りは無し", () => {
    assert.equal(gaugeValueOf({ ...window, resetsAt: null }, 0)?.elapsed, null);
    assert.equal(gaugeValueOf({ ...window, windowSeconds: null }, 0)?.elapsed, null);
  });

  it("色分けは残り35%以下で橙、15%以下で赤（AIDEの problems と同じ閾値）", () => {
    assert.equal(levelOf(36), "ok");
    assert.equal(levelOf(35), "warn");
    assert.equal(levelOf(16), "warn");
    assert.equal(levelOf(15), "danger");
    assert.equal(levelOf(0), "danger");
  });
});

describe("リセット時刻の表示（#1444）", () => {
  const now = Date.parse("2026-12-05T14:24:00.000Z"); // 日本時間 23:24
  it("今日なら時刻だけ、別の日は日付と曜日つき（日本時間）", () => {
    assert.equal(formatResetAt("2026-12-05T14:50:00.000Z", now), "23:50");
    assert.equal(formatResetAt("2026-12-05T15:59:24.000Z", now), "12月6日(日) 0:59");
    assert.equal(formatResetAt("2026-12-10T07:44:31.000Z", now), "12月10日(木) 16:44");
  });
  it("残り時間", () => {
    assert.equal(formatUntil("2026-12-05T15:59:24.000Z", now), "あと1時間35分");
    assert.equal(formatUntil("2026-12-05T14:34:00.000Z", now), "あと10分");
    assert.equal(formatUntil("2026-12-10T07:44:31.000Z", now), "あと4日17時間");
    assert.equal(formatUntil("2026-12-05T14:24:20.000Z", now), "まもなく");
  });
});

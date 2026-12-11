import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DAILY_PUSH_LIMIT,
  composeWakeSummary,
  countByKind,
  eventDedupeKey,
  isSleeping,
  jstDayStart,
  parseEventBody,
} from "@/lib/secretary/events-core";

const now = new Date("2026-12-11T12:00:00Z");
const base = { source: "yoteiflow", type: "activity.started", eventId: "act_1:start", occurredAt: "2026-12-11T11:00:00Z", ref: { kind: "sleep", name: "睡眠" } };

test("正しい本文を読める。活動の名前は持ち帰らない", () => {
  const parsed = parseEventBody(base, now);
  assert.ok(parsed);
  assert.equal(parsed.isSleep, true);
  assert.equal(JSON.stringify(parsed).includes("睡眠"), false);
  assert.equal(eventDedupeKey(parsed.source, parsed.eventId), "yoteiflow:act_1:start");
});

test("許可していない種類・送り元・形・未来の時刻は受けない", () => {
  assert.equal(parseEventBody({ ...base, type: "mail.received" }, now), null);
  assert.equal(parseEventBody({ ...base, source: "other" }, now), null);
  assert.equal(parseEventBody({ ...base, eventId: "a b" }, now), null);
  assert.equal(parseEventBody({ ...base, occurredAt: "nope" }, now), null);
  assert.equal(parseEventBody({ ...base, occurredAt: "2026-12-12T00:00:00Z" }, now), null);
  assert.equal(parseEventBody({ ...base, ref: "sleep" }, now), null);
  assert.equal(parseEventBody(null, now), null);
});

const row = (type: string, at: string, isSleep: boolean) => ({ type, occurredAt: new Date(at), isSleep });

test("睡眠の開始から終了までは睡眠中、終了後・睡眠でない活動の開始後は起きている", () => {
  assert.equal(isSleeping([row("activity.started", "2026-12-11T11:00:00Z", true)], now), true);
  assert.equal(isSleeping([row("activity.started", "2026-12-11T10:00:00Z", true), row("activity.stopped", "2026-12-11T11:30:00Z", true)], now), false);
  assert.equal(isSleeping([row("activity.started", "2026-12-11T10:00:00Z", true), row("activity.started", "2026-12-11T11:30:00Z", false)], now), false);
  // 睡眠でない活動の終了は関係ない
  assert.equal(isSleeping([row("activity.started", "2026-12-11T10:00:00Z", true), row("activity.stopped", "2026-12-11T11:30:00Z", false)], now), true);
  assert.equal(isSleeping([], now), false);
});

test("睡眠が12時間を超えたら起きたとみなす", () => {
  assert.equal(isSleeping([row("activity.started", "2026-12-10T23:59:00Z", true)], now), false);
  assert.equal(isSleeping([row("activity.started", "2026-12-11T00:01:00Z", true)], now), true);
});

test("まとめ通知の文面。保留が無ければ作らない", () => {
  assert.equal(composeWakeSummary(new Map()), null);
  const counts = countByKind(["mail-notice", "mail-notice", "hermes-approval", "unknown", null]);
  const summary = composeWakeSummary(counts);
  assert.equal(summary?.body, "寝ている間にメール2件と確認待ち1件がありました。");
  assert.equal(summary?.url, "/");
  assert.equal(composeWakeSummary(countByKind(["mail-notice"]))?.url, "/mail");
});

test("1日の区切りは日本時間の0時", () => {
  assert.equal(jstDayStart(new Date("2026-12-11T20:00:00Z")).toISOString(), "2026-12-11T15:00:00.000Z");
  assert.equal(jstDayStart(new Date("2026-12-11T10:00:00Z")).toISOString(), "2026-12-10T15:00:00.000Z");
  assert.ok(DAILY_PUSH_LIMIT > 0);
});

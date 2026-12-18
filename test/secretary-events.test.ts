import assert from "node:assert/strict";
import { test } from "node:test";

import { splitImportantMails } from "@/lib/mail/triage-core";
import {
  composeWakeSummary,
  currentSleepStart,
  countByKind,
  eventDedupeKey,
  EVENT_SOURCE_TOKENS,
  isSleeping,
  parseEventBody,
  wakeFromStatus,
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

test("共有トークン名は送る側（YoteiFlow）と同じにする（#1601）", () => {
  // guchi-apps/yoteiflow の develop の src/services/morrow/activity-events.ts で確認（2026-12-12）
  assert.equal(EVENT_SOURCE_TOKENS.yoteiflow, "YOTEIFLOW_MORROW_EVENTS_TOKEN");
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
  assert.equal(summary?.url, "/pending");
  assert.equal(composeWakeSummary(countByKind(["mail-notice"]))?.url, "/mail");
});

test("睡眠の開始を取り出す。睡眠中でなければnull", () => {
  assert.equal(currentSleepStart([row("activity.started", "2026-12-11T11:00:00Z", true)], now)?.toISOString(), "2026-12-11T11:00:00.000Z");
  assert.equal(currentSleepStart([row("activity.started", "2026-12-11T11:00:00Z", false)], now), null);
});

test("AIDEの活動状況から起きたかを決める（#1563）", () => {
  const start = new Date("2026-12-11T11:00:00Z");
  assert.equal(wakeFromStatus(null, start), "awake");
  assert.equal(wakeFromStatus({ title: "睡眠", startedAt: "2026-12-11T11:00:00Z" }, start), "asleep");
  assert.equal(wakeFromStatus({ title: "仕事", startedAt: "2026-12-11T11:50:00Z" }, start), "awake");
  // 名前を変えた睡眠かもしれない（開始が近い）→ 判定できない
  assert.equal(wakeFromStatus({ title: "仮眠", startedAt: "2026-12-11T11:02:00Z" }, start), "unknown");
  assert.equal(wakeFromStatus({ title: "仕事", startedAt: "不正" }, start), "unknown");
});

test("重要なメール（カードの高額利用・認証コード）は分けて送る（#1563）", () => {
  const mails = [
    { id: "a", code: null, cardAlert: false },
    { id: "b", code: "123456", cardAlert: false },
    { id: "c", code: null, cardAlert: true },
  ];
  const { important, normal } = splitImportantMails(mails);
  assert.deepEqual(important.map((m) => m.id), ["b", "c"]);
  assert.deepEqual(normal.map((m) => m.id), ["a"]);
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  alarmReplaceLabel,
  alarmUnavailableText,
  alarmWhenLabel,
  existingAlarmAt,
  alarmAfterLabel,
  alarmClockLabel,
  parseAlarmCardEvent,
  readNativeAlarmStatus,
  readNativeScheduleReply,
  resolveAlarmTarget,
  watchAlarmState,
  watchAlarmStateText,
  watchHasStaleArmed,
} from "@/lib/alarm/core";
import { parseActivityCardEvent } from "@/lib/activity/core";
import { applyEvent, initialChatState } from "@/lib/hermes/stream-view";
import { parseProposalEvent } from "@/lib/hermes/proposal-core";

const NAME = "mcp__morrow_propose__morrow_propose_action";
// 2026-12-13 22:30（日本時間）
const NOW = Date.UTC(2026, 11, 13, 13, 30);
const jst = (y: number, m: number, d: number, h: number, min: number) => Date.UTC(y, m - 1, d, h - 9, min);

import { markScheduledAlarm, scheduledAlarmOf, unmarkScheduledAlarm } from "@/lib/alarm/scheduled";

describe("アラームカードの呼び出し（#1646）", () => {
  it("提案の道具の show_alarm_card だけを読み、確認待ちの提案・活動記録カードにはしない", () => {
    const args = { tool: "show_alarm_card", args: { time: "8:00", label: "起床" }, summary: "アラーム" };
    assert.deepEqual(parseAlarmCardEvent(NAME, args), { time: "08:00", date: null, label: "起床" });
    assert.deepEqual(parseAlarmCardEvent(NAME, JSON.stringify({ tool: "show_alarm_card", args: { time: "07:30", date: "2026-12-15" } })), {
      time: "07:30",
      date: "2026-12-15",
      label: null,
    });
    assert.equal(parseProposalEvent(NAME, args), null);
    assert.equal(parseActivityCardEvent(NAME, args), null);
    assert.equal(parseAlarmCardEvent(NAME, { tool: "show_activity_card", args: {} }), null);
    assert.equal(parseAlarmCardEvent("mcp__aide__create_event", args), null);
  });

  it("時刻の指定が無ければ一覧だけのカード（null）", () => {
    assert.deepEqual(parseAlarmCardEvent(NAME, { tool: "show_alarm_card", args: {} }), { time: null, date: null, label: null });
    assert.deepEqual(parseAlarmCardEvent(NAME, { tool: "show_alarm_card" }), { time: null, date: null, label: null });
    assert.deepEqual(resolveAlarmTarget({ time: null, date: null, label: null }, NOW), { ok: false, reason: "no_time" });
  });

  it("読めない時刻・日付は空にする（カードで知らせる）", () => {
    assert.deepEqual(parseAlarmCardEvent(NAME, { tool: "show_alarm_card", args: { time: "25:00", date: "2026-02-30" } }), {
      time: "",
      date: null,
      label: null,
    });
  });

  it("同じターンの同じ時刻は1枚、別の時刻は並べる", () => {
    const a = { type: "alarm_card", data: { time: "08:00", date: null, label: null } } as const;
    const b = { type: "alarm_card", data: { time: "08:10", date: null, label: null } } as const;
    const state = [a, a, b].reduce(applyEvent, initialChatState);
    assert.deepEqual(state.items.map((item) => item.kind), ["alarm_card", "alarm_card"]);
  });
});

describe("鳴らす時刻の解決（#1646）", () => {
  it("日付が無ければ次に来るその時刻（過ぎていれば明日）", () => {
    assert.deepEqual(resolveAlarmTarget({ time: "08:00", date: null, label: null }, NOW), { ok: true, at: jst(2026, 12, 14, 8, 0), label: "起床" });
    assert.deepEqual(resolveAlarmTarget({ time: "23:00", date: null, label: "出発" }, NOW), { ok: true, at: jst(2026, 12, 13, 23, 0), label: "出発" });
  });

  it("日付つきはその日。過去・7日より先は断る", () => {
    assert.equal(resolveAlarmTarget({ time: "06:00", date: "2026-12-16", label: null }, NOW).ok, true);
    assert.deepEqual(resolveAlarmTarget({ time: "06:00", date: "2026-12-13", label: null }, NOW), { ok: false, reason: "past" });
    assert.deepEqual(resolveAlarmTarget({ time: "06:00", date: "2026-12-25", label: null }, NOW), { ok: false, reason: "too_far" });
    assert.deepEqual(resolveAlarmTarget({ time: "", date: null, label: null }, NOW), { ok: false, reason: "no_time" });
  });

  it("見出しは今日・明日・日付で書く", () => {
    assert.equal(alarmWhenLabel(jst(2026, 12, 13, 23, 0), NOW), "今日 23:00");
    assert.equal(alarmWhenLabel(jst(2026, 12, 14, 8, 5), NOW), "明日 8:05");
    assert.equal(alarmWhenLabel(jst(2026, 12, 16, 6, 0), NOW), "12月16日(水) 6:00");
  });
});

describe("殻の口の答え（#1646）", () => {
  it("読めない答え・古い殻は使えない扱い", () => {
    assert.deepEqual(readNativeAlarmStatus(null), {
      available: false,
      authorization: null,
      alarms: [],
      timers: [],
      timersSupported: false, timerActivity: false, watch: null,
    });
    assert.deepEqual(readNativeAlarmStatus({ available: false }), {
      available: false,
      authorization: null,
      alarms: [],
      timers: [],
      timersSupported: false, timerActivity: false, watch: null,
    });
    assert.deepEqual(
      readNativeAlarmStatus({ available: true, authorization: "authorized", alarms: [{ id: "a", at: 1 }, { id: 2 }] }),
      { available: true, authorization: "authorized", alarms: [{ id: "a", at: 1 }], timers: [], timersSupported: false, timerActivity: false, watch: null },
    );
    assert.deepEqual(readNativeScheduleReply({ status: "scheduled", id: "x" }), { status: "scheduled", id: "x" });
    assert.deepEqual(readNativeScheduleReply({ status: "scheduled" }), { status: "failed" });
    assert.deepEqual(readNativeScheduleReply({ status: "denied" }), { status: "denied" });
  });

  it("設定できない理由は、古いアプリ・iOS 26より前・ブラウザで分ける", () => {
    assert.match(alarmUnavailableText(true, true), /iOS 26以降が必要/);
    assert.match(alarmUnavailableText(false, true), /アプリを更新/);
    assert.match(alarmUnavailableText(false, false), /iPhoneアプリ/);
  });

  it("同じ分の予約済みを見つける", () => {
    const at = jst(2026, 12, 14, 8, 0);
    assert.deepEqual(existingAlarmAt([{ id: "a", at: at + 1000 }], at), { id: "a", at: at + 1000 });
    assert.equal(existingAlarmAt([{ id: "a", at: at + 60_000 }], at), null);
  });
});

describe("置き換えのボタンの文言（#1655）", () => {
  it("取り消す対象を書く", () => {
    const at = jst(2026, 12, 14, 8, 0);
    assert.equal(alarmReplaceLabel(1, at, NOW), "明日 8:00と置き換える");
    assert.equal(alarmReplaceLabel(2, at, NOW), "すべて（2件）と置き換える");
  });
});

describe("「明日」の解決（#1660）", () => {
  const tomorrow = (time: string, now: number) => {
    const target = resolveAlarmTarget({ time, date: "tomorrow", label: null }, now);
    return target.ok ? target.at : target.reason;
  };

  it("呼び出しの tomorrow を読む", () => {
    const args = { tool: "show_alarm_card", args: { time: "8:00", date: "tomorrow" } };
    assert.equal(parseAlarmCardEvent(NAME, args)?.date, "tomorrow");
  });

  it("朝や夜に言えば翌日（その時刻がまだ先でも当日にしない）", () => {
    assert.equal(tomorrow("08:00", jst(2026, 12, 14, 7, 0)), jst(2026, 12, 15, 8, 0));
    assert.equal(tomorrow("08:00", jst(2026, 12, 14, 4, 0)), jst(2026, 12, 15, 8, 0));
    assert.equal(tomorrow("08:00", NOW), jst(2026, 12, 14, 8, 0));
  });

  it("0時を過ぎて寝る前の「明日の朝」は当日の朝", () => {
    assert.equal(tomorrow("08:00", jst(2026, 12, 14, 1, 0)), jst(2026, 12, 14, 8, 0));
    assert.equal(tomorrow("08:00", jst(2026, 12, 14, 3, 59)), jst(2026, 12, 14, 8, 0));
  });

  it("深夜でも午後の時刻と、もう過ぎた時刻は翌日", () => {
    assert.equal(tomorrow("15:00", jst(2026, 12, 14, 1, 0)), jst(2026, 12, 15, 15, 0));
    assert.equal(tomorrow("01:00", jst(2026, 12, 14, 2, 0)), jst(2026, 12, 15, 1, 0));
  });
});

describe("0時を過ぎてからの起床（#1655）", () => {
  it("日付を省けば、暦の翌日ではなく直近の朝になる", () => {
    const late = jst(2026, 12, 14, 1, 0);
    assert.deepEqual(resolveAlarmTarget({ time: "08:00", date: null, label: null }, late), { ok: true, at: jst(2026, 12, 14, 8, 0), label: "起床" });
  });
});


describe("Apple Watchへの通知", () => {
  it("通知先をカードへ渡し、既存のiPhoneアラームと区別する", () => {
    const watch = parseAlarmCardEvent(NAME, { tool: "show_alarm_card", args: { time: "14:28", target: "watch" } });
    assert.deepEqual(watch, { time: "14:28", date: null, label: null, target: "watch" });
    assert.equal(resolveAlarmTarget(watch!, NOW).ok, true);
    const phone = parseAlarmCardEvent(NAME, { tool: "show_alarm_card", args: { time: "14:28" } });
    assert.equal(phone?.target, undefined);
  });
});

describe("Apple WatchのMorrowで止めるまで振動（#1756）", () => {
  it("カードの上限は7日のまま（36時間より先は予備の通知だけ）", () => {
    assert.equal(resolveAlarmTarget({ time: "08:00", date: "2026-12-16", label: null, target: "watch" }, NOW).ok, true);
    assert.deepEqual(resolveAlarmTarget({ time: "08:00", date: "2026-12-21", label: null, target: "watch" }, NOW), { ok: false, reason: "too_far" });
  });

  it("殻が返すWatchの状態を読み、古いアプリは null", () => {
    const reply = { available: true, authorization: "authorized", alarms: [], watch: { paired: true, installed: true, armedId: "morrow-watch-alarm-a" } };
    assert.deepEqual(readNativeAlarmStatus(reply).watch, { paired: true, installed: true, armedId: "morrow-watch-alarm-a" });
    assert.deepEqual(readNativeAlarmStatus({ ...reply, watch: { paired: true, installed: false } }).watch, { paired: true, installed: false, armedId: null });
    assert.equal(readNativeAlarmStatus({ ...reply, watch: undefined }).watch, null);
    assert.equal(readNativeAlarmStatus({ ...reply, watch: { paired: "yes" } }).watch, null);
  });

  it("予約ごとの状態: 振動で予約済み・Watchで開く待ち・36時間より先・アプリなし・ペアリングなし", () => {
    const watch = { paired: true, installed: true, armedId: "a" };
    const soon = NOW + 60 * 60 * 1000;
    const far = NOW + 40 * 60 * 60 * 1000;
    assert.equal(watchAlarmState(watch, { id: "a", at: soon }, NOW), "armed");
    assert.equal(watchAlarmState(watch, { id: "b", at: soon }, NOW), "waiting");
    assert.equal(watchAlarmState(watch, { id: "b", at: far }, NOW), "later");
    assert.equal(watchAlarmState({ ...watch, installed: false }, { id: "a", at: soon }, NOW), "no_app");
    assert.equal(watchAlarmState({ ...watch, paired: false }, { id: "a", at: soon }, NOW), "unpaired");
    assert.equal(watchAlarmState(null, { id: "a", at: soon }, NOW), "unknown");
    assert.equal(watchAlarmStateText("unknown"), null);
    assert.match(watchAlarmStateText("waiting") ?? "", /Apple WatchでMorrowを開く/);
    assert.match(watchAlarmStateText("waiting") ?? "", /通知が出たらタップ/);
    assert.match(watchAlarmStateText("later") ?? "", /通知が出たらタップ/);
    assert.match(watchAlarmStateText("later") ?? "", /36時間前/);
  });

  it("カードで取り消した予約がWatchに残っていれば知らせる", () => {
    const watch = { paired: true, installed: true, armedId: "a" };
    assert.equal(watchHasStaleArmed(watch, [{ id: "a" }]), false);
    assert.equal(watchHasStaleArmed(watch, [{ id: "b" }]), true);
    assert.equal(watchHasStaleArmed({ ...watch, armedId: null }, []), false);
    assert.equal(watchHasStaleArmed(null, []), false);
  });
});

describe("Apple Watchへの長さ指定の通知（#1755）", () => {
  const read = (args: Record<string, unknown>) => parseAlarmCardEvent(NAME, { tool: "show_alarm_card", args });

  it("秒数を読み、time・date は使わない", () => {
    assert.deepEqual(read({ seconds: 30, target: "watch", time: "14:00", date: "tomorrow" }), {
      time: null, date: null, label: null, target: "watch", seconds: 30,
    });
    assert.equal(read({ seconds: "120", target: "watch" })?.seconds, 120);
  });

  it("通知先の指定が無ければ秒数を使わない", () => {
    assert.equal(read({ seconds: 180 })?.seconds, undefined);
  });

  it("渡した時刻から数える", () => {
    assert.deepEqual(resolveAlarmTarget(read({ seconds: 30, target: "watch" })!, NOW), { ok: true, at: NOW + 30_000, label: "お知らせ" });
  });

  it("読めない・範囲外の秒数は丸めずに断る", () => {
    for (const seconds of [0, -1, 1.5, "2分", 7 * 86400 + 1]) {
      assert.deepEqual(resolveAlarmTarget(read({ seconds, target: "watch" })!, NOW), { ok: false, reason: "no_seconds" });
    }
    assert.equal(resolveAlarmTarget(read({ seconds: 7 * 86400, target: "watch" })!, NOW).ok, true);
  });

  it("見出しの表記", () => {
    assert.equal(alarmAfterLabel(30), "30秒後");
    assert.equal(alarmAfterLabel(5400), "1時間30分後");
    assert.match(alarmClockLabel(NOW + 30_000, NOW), /^今日 \d{1,2}:\d{2}:30$/);
  });

  it("秒数の違う呼び出しは1枚にまとめない", () => {
    let state = initialChatState;
    for (const seconds of [30, 120, 120]) state = applyEvent(state, { type: "alarm_card", data: read({ seconds, target: "watch" })! });
    assert.equal(state.items.filter((item) => item.kind === "alarm_card").length, 2);
  });

  it("予約した印は端末に覚え、取り消したら外れる", () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
    markScheduledAlarm("card-1", { id: "a", at: NOW }, NOW, storage);
    assert.deepEqual(scheduledAlarmOf("card-1", NOW, storage), { id: "a", at: NOW });
    unmarkScheduledAlarm("a", NOW, storage);
    assert.equal(scheduledAlarmOf("card-1", NOW, storage), null);
  });
});

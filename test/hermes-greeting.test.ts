import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildGreeting, CHIP_MAX, CHIP_TEXTS, firstOpenToday, markGreetedToday, readGreeting, salutation, type GreetingEvent, type GreetingInput } from "@/lib/hermes/greeting-core";
import { mentionsToday } from "@/lib/hermes/today-context-core";
import { mentionsWeather } from "@/lib/weather/chat-context-core";

function event(start: string | null, title: string, extra: Partial<GreetingEvent> = {}): GreetingEvent {
  return { kind: "event", start, end: null, title, outcome: null, record: false, ...extra };
}

function input(overrides: Partial<GreetingInput> = {}): GreetingInput {
  return {
    hour: 8,
    clock: "08:12",
    schedule: { status: "ok", items: [event("10:00", "歯医者"), event("19:00", "夕食")], partial: false },
    tasks: { status: "ok", count: 3, first: "クリーニングを受け取る" },
    rain: { status: "ok", state: "coming", label: "17時ごろから雨", place: "自宅" },
    mails: 2,
    proposals: 1,
    ...overrides,
  };
}

describe("秘書の声かけ（#1546）", () => {
  it("時間帯であいさつを変える", () => {
    assert.equal(salutation(5), "おはようございます");
    assert.equal(salutation(10), "おはようございます");
    assert.equal(salutation(11), "こんにちは");
    assert.equal(salutation(17), "こんにちは");
    assert.equal(salutation(18), "こんばんは");
    assert.equal(salutation(2), "こんばんは");
  });

  it("予定・タスク・雨・対応待ちを一言にまとめる", () => {
    const greeting = buildGreeting(input());
    assert.equal(
      greeting.message,
      "おはようございます。今日は予定が2件、今日やるタスクが3件あります。17時ごろから雨の見込みです。対応が要りそうなメールが2通、承認待ちの提案が1件あります。",
    );
    assert.deepEqual(
      greeting.rows.map((row) => row.kind),
      ["schedule", "tasks", "rain", "pending"],
    );
    assert.deepEqual(greeting.rows[0].lines, ["10:00 歯医者", "19:00 夕食"]);
    assert.equal(greeting.at, "08:12");
  });

  it("終わった予定・活動記録・中止は数えず、残りの件数で言う", () => {
    const greeting = buildGreeting(
      input({
        hour: 15,
        clock: "15:00",
        schedule: {
          status: "ok",
          items: [event("10:00", "歯医者"), event("19:00", "夕食"), event("07:00", "睡眠", { record: true }), event("16:00", "会議", { outcome: "CANCELED" })],
          partial: false,
        },
        tasks: { status: "ok", count: 0, first: null },
        rain: { status: "ok", state: "dry", label: "24時間は雨なし", place: "自宅" },
        mails: 0,
        proposals: 0,
      }),
    );
    assert.equal(greeting.message, "こんにちは。今日の予定は残り1件あります。");
    assert.deepEqual(greeting.rows[0].lines, ["19:00 夕食"]);
    assert.equal(greeting.rows.some((row) => row.kind === "pending"), false);
  });

  it("取得できなかった項目は「無い」と混ぜず、一言にも書かない", () => {
    const greeting = buildGreeting(input({ schedule: { status: "failed" }, tasks: { status: "failed" }, rain: { status: "failed" }, mails: null, proposals: null }));
    assert.equal(greeting.message, "おはようございます。");
    assert.ok(greeting.rows.every((row) => row.failed));
    assert.ok(greeting.rows.every((row) => row.lines[0].includes("取得できませんでした")));
  });

  it("両方取れて何も無いときだけ「ありません」と言う", () => {
    const empty = input({ schedule: { status: "ok", items: [], partial: false }, tasks: { status: "ok", count: 0, first: null }, rain: { status: "none" }, mails: 0, proposals: 0 });
    assert.equal(buildGreeting(empty).message, "おはようございます。今日はこの後の予定も、やることもありません。");
    // タスクが取れなければ「やることもありません」と言わない
    assert.equal(buildGreeting({ ...empty, tasks: { status: "failed" } }).message, "おはようございます。");
  });

  it("未接続・自宅の地点なしは行を出さない", () => {
    const greeting = buildGreeting(input({ schedule: { status: "unconnected" }, tasks: { status: "unconnected" }, rain: { status: "none" } }));
    assert.deepEqual(
      greeting.rows.map((row) => row.kind),
      ["pending"],
    );
  });

  it("チップはいまの状態に合うものを先に、最大4つ", () => {
    assert.deepEqual(buildGreeting(input()).chips, ["今日の予定を詳しく教えて", "今日は傘が要る？", "今日やるタスクを整理して", "明日の予定は？"]);
    const quiet = buildGreeting(input({ schedule: { status: "ok", items: [], partial: false }, tasks: { status: "ok", count: 0, first: null }, rain: { status: "ok", state: "dry", label: "24時間は雨なし", place: "自宅" }, mails: 0, proposals: 0 }));
    assert.equal(quiet.chips.length, 3);
    assert.ok(quiet.chips.length <= CHIP_MAX);
  });

  it("チップは、秘書が道具か添える値で答えられる文だけ（計画レビュー指摘1）", () => {
    for (const text of Object.values(CHIP_TEXTS)) {
      // 買い物リストはHermesがAIDEの道具（list_shopping_items）で答える。それ以外はMorrowが値を添える文
      const answerable = mentionsToday(text) || mentionsWeather(text) || /買い物リスト/.test(text);
      assert.ok(answerable, text);
    }
    // 対応が要りそうなメールは送らない（Morrowの分析にしか無い）
    assert.ok(buildGreeting(input()).chips.every((chip) => !chip.includes("メール")));
  });

  it("予定が多いときは先頭だけ出して残りの件数を添える", () => {
    const items = ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00"].map((start, i) => event(start, `予定${i}`));
    const greeting = buildGreeting(input({ clock: "08:00", schedule: { status: "ok", items, partial: true } }));
    assert.equal(greeting.rows[0].lines.length, 4);
    assert.equal(greeting.rows[0].sub, "ほか2件\u3000一部を取得できませんでした");
  });

  it("画面は形の違う応答を受け付けない", () => {
    assert.equal(readGreeting(null), null);
    assert.equal(readGreeting({ message: "x" }), null);
    const ok = readGreeting({ ...buildGreeting(input()), rows: [{ kind: "unknown", lines: ["x"] }, ...buildGreeting(input()).rows] });
    assert.equal(ok?.rows.length, 4);
  });

  it("その日に初めて開いたかを、利用者ごとに端末へ覚える", () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
    assert.equal(firstOpenToday(storage, "u1", "2026-12-11"), true);
    markGreetedToday(storage, "u1", "2026-12-11");
    assert.equal(firstOpenToday(storage, "u1", "2026-12-11"), false);
    assert.equal(firstOpenToday(storage, "u1", "2026-12-12"), true);
    assert.equal(firstOpenToday(storage, "u2", "2026-12-11"), true);
    // 読めない端末では毎回出す側へ倒す
    assert.equal(firstOpenToday(null, "u1", "2026-12-11"), true);
    map.set("morrow-greeted-day", "{壊れた");
    assert.equal(firstOpenToday(storage, "u1", "2026-12-11"), true);
  });
});

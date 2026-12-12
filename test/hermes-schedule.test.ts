import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { applyEdits, buildToolArgs, HERMES_PROPOSAL_TOOLS, normalizeProposal } from "@/lib/hermes/proposal-core";
import {
  blockedToolOf,
  dateTimeLabel,
  isScheduleDue,
  maskOfDaysText,
  nextRunAt,
  parseDaysText,
  parseTimeText,
  ruleLabel,
  RUN_LOST_TEXT,
  RUN_STALE_MS,
  runKey,
  runStateOf,
  SCHEDULE_TOOL,
} from "@/lib/hermes/schedule-core";

/** 定期実行（#1363）。時刻の判定と、無人の回で通してよい道具を固定する。 */

// 2026-12-04は金曜。18:00 JST = 09:00 UTC
const friday1800 = new Date("2026-12-04T09:00:00Z");
const rule = { daysMask: maskOfDaysText("金"), hour: 18, minute: 0 };

describe("曜日と時刻の読み取り", () => {
  it("言い方の違いを日→土の順の文字列へ揃える", () => {
    assert.equal(parseDaysText(["金"]), "金");
    assert.equal(parseDaysText("毎週金曜日"), "金");
    assert.equal(parseDaysText(["金", "月"]), "月金");
    assert.equal(parseDaysText("平日"), "月火水木金");
    assert.equal(parseDaysText("毎日"), "日月火水木金土");
    assert.equal(parseDaysText("週末"), "日土");
    assert.equal(parseDaysText([1, 5]), "月金");
  });

  it("読めない値は一部だけを採らずに断る", () => {
    for (const value of ["月〜金", "毎月1日", "", [], [7], null, 3]) assert.equal(parseDaysText(value), null, JSON.stringify(value));
  });

  it("時刻は30分刻みだけ", () => {
    assert.equal(parseTimeText("7:30"), "07:30");
    assert.equal(parseTimeText("18:00"), "18:00");
    for (const value of ["18:15", "24:00", "夕方", 18]) assert.equal(parseTimeText(value), null);
  });

  it("表示", () => {
    assert.equal(ruleLabel(maskOfDaysText("金"), 18, 0), "毎週 金 18:00");
    assert.equal(ruleLabel(maskOfDaysText("月火水木金"), 7, 0), "平日 07:00");
    assert.equal(dateTimeLabel(friday1800), "12/4(金) 18:00");
  });
});

describe("実行の判定", () => {
  const before = new Date("2026-12-03T00:00:00Z");

  it("時刻を過ぎて3時間以内だけ", () => {
    const due = (iso: string, armedAt = before) => isScheduleDue({ ...rule, armedAt }, new Date(iso));
    assert.ok(!due("2026-12-04T08:59:00Z"));
    assert.ok(due("2026-12-04T09:14:00Z"));
    assert.ok(due("2026-12-04T12:00:00Z"));
    assert.ok(!due("2026-12-04T12:01:00Z"));
    assert.ok(!due("2026-12-05T09:00:00Z"));
    // 登録・変更より前の時刻の分は実行しない
    assert.ok(!due("2026-12-04T09:20:00Z", new Date("2026-12-04T09:10:00Z")));
  });

  it("二重実行止めの鍵は日付と時刻", () => {
    assert.equal(runKey(rule, friday1800), "2026-12-04 18:00");
  });

  it("次回の日時", () => {
    assert.equal(nextRunAt(rule.daysMask, 18, 0, new Date("2026-12-04T08:00:00Z"))?.toISOString(), friday1800.toISOString());
    assert.equal(nextRunAt(rule.daysMask, 18, 0, friday1800)?.toISOString(), "2026-12-11T09:00:00.000Z");
    assert.equal(nextRunAt(0, 18, 0, friday1800), null);
  });

  it("長く実行中のままの記録は、失敗として扱う", () => {
    const row = { lastStatus: "running", lastRunAt: friday1800, lastError: null };
    assert.equal(runStateOf(row, new Date(friday1800.getTime() + 60_000)).status, "running");
    assert.deepEqual(runStateOf(row, new Date(friday1800.getTime() + RUN_STALE_MS + 1)), { status: "failed", error: RUN_LOST_TEXT });
  });
});

describe("無人の回で通す道具", () => {
  it("読み取りと組み込みの読み取りは通す", () => {
    for (const name of ["mcp__aide__list_events", "mcp_aide_get_weather", "mcp__aide__list_data_sources", "mcp__aide__query_data", "web_search", "tool_describe", "skill_view", "session_search", "mcp__morrow_propose__morrow_propose_action", "clarify"]) {
      assert.equal(blockedToolOf(name, {}), null, name);
    }
  });

  it("書き込み・知らない道具は中断の対象", () => {
    for (const name of ["mcp__aide__create_task", "mcp__aide__control_aircon", "mcp__aide__start_activity", "mcp__aide__delete_event", "terminal", "write_file", "memory", "skill_manage", "mcp__aide__some_new_tool"]) {
      assert.notEqual(blockedToolOf(name, {}), null, name);
    }
    assert.notEqual(blockedToolOf(undefined, {}), null);
  });

  it("中継（tool_call）は呼び先を全部見る", () => {
    assert.equal(blockedToolOf("tool_call", { calls: [{ name: "mcp__aide__list_tasks" }] }), null);
    assert.equal(blockedToolOf("tool_call", JSON.stringify({ calls: [{ name: "mcp__aide__list_tasks" }] })), null);
    assert.notEqual(blockedToolOf("tool_call", { calls: [{ name: "mcp__aide__list_tasks" }, { name: "mcp__aide__create_task" }] }), null);
    for (const args of [{}, { calls: [] }, { calls: [{}] }, "{", null]) assert.notEqual(blockedToolOf("tool_call", args), null, JSON.stringify(args));
  });
});

describe("定期実行の提案", () => {
  const args = { title: "週末のお出かけ提案", prompt: "お出かけ先を3つ提案してください。", days: ["金"], time: "18:00" };

  it("値を読んで、登録の引数にできる", () => {
    const { values } = normalizeProposal(SCHEDULE_TOOL, args)!;
    assert.deepEqual(values, { title: args.title, days: "金", time: "18:00", prompt: args.prompt });
    const built = buildToolArgs(SCHEDULE_TOOL, values);
    assert.equal(built.ok, true);
  });

  it("30分刻みでない時刻は空欄にして、直すまで実行できない", () => {
    const { values } = normalizeProposal(SCHEDULE_TOOL, { ...args, time: "18:10" })!;
    assert.equal(values.time, null);
    assert.equal(buildToolArgs(SCHEDULE_TOOL, values).ok, false);
    assert.equal(applyEdits(SCHEDULE_TOOL, values, { time: "18:30" }).time, "18:30");
  });

  it("AIDEへ呼ぶ道具の表には入れず、SOULに引数名を書く", () => {
    assert.ok(!(HERMES_PROPOSAL_TOOLS as readonly string[]).includes(SCHEDULE_TOOL));
    const soul = readFileSync(new URL("../hermes-bridge/profile/SOUL.md", import.meta.url), "utf8");
    assert.ok(soul.includes(SCHEDULE_TOOL));
    assert.ok(soul.includes("{ title, prompt, days, time }"));
  });
});

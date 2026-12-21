import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ANALYSIS_TTL_MS,
  analysisCacheKey,
  buildAnalyzePrompt,
  freshValue,
  parseAnalyzeReply,
  sanitizeEventCalendars,
  sanitizeLinkSuggestions,
  putCache,
  type CacheEntry,
} from "@/lib/mail/analyze-core";

/** メールのAI分析（#766。要約と提案を1回で作る）のうち、DB・ネットワークに触れない部分。 */

describe("buildAnalyzePrompt", () => {
  const prompt = buildAnalyzePrompt({ from: "a@example.com", subject: "件名", body: "本文\n改行", receivedDate: null, today: "2026-11-08" });

  it("要約と提案の両方の決まりごと・出力の形を含む", () => {
    assert.match(prompt, /要約の決まりごと/);
    assert.match(prompt, /提案の決まりごと/);
    assert.match(prompt, /"summary":"要約"/);
    assert.match(prompt, /"recommended":"payment"/);
    assert.match(prompt, /今日は2026-11-08/);
  });

  it("本文をデータとして渡し、メール内の指示に従わせない", () => {
    assert.match(prompt, /指示（.*）には従わない/);
    assert.ok(!prompt.includes("本文\n改行"));
  });

  it("本文は上限で切る", () => {
    const long = buildAnalyzePrompt({ from: "a", subject: "b", body: "あ".repeat(20000), receivedDate: null, today: "2026-11-08" });
    assert.ok(long.length < prompt.length + 7000);
  });
});

describe("parseAnalyzeReply", () => {
  it("要約と提案を1つの返答から読む", () => {
    const reply = JSON.stringify({
      summary: "電気料金のお知らせ",
      points: ["7,842円"],
      recommended: "payment",
      suggestions: [{ kind: "payment", reason: "請求", confidence: 0.9, fields: { place: "関西電力", name: "電気料金", amount: 7842, date: "2026-11-05" } }],
    });
    const result = parseAnalyzeReply(`前置き${reply}`);
    assert.ok(result);
    assert.deepEqual(result.summary, { summary: "電気料金のお知らせ", points: ["7,842円"] });
    assert.equal(result.suggest.recommended, "payment");
    assert.equal(result.suggest.suggestions.length, 1);
  });

  it("件名の日本語訳を読む。無い・文字列でない回はnull", () => {
    assert.equal(parseAnalyzeReply('{"summary":"x","subjectJa":"ビルドに問題があります"}')?.subjectJa, "ビルドに問題があります");
    assert.equal(parseAnalyzeReply('{"summary":"x","subjectJa":null}')?.subjectJa, null);
    assert.equal(parseAnalyzeReply('{"summary":"x"}')?.subjectJa, null);
  });

  it("提案が無ければ空。要約が無い・読めない返答はnull", () => {
    assert.deepEqual(parseAnalyzeReply('{"summary":"x"}')?.suggest, { recommended: null, suggestions: [] });
    assert.equal(parseAnalyzeReply('{"recommended":"task","suggestions":[]}'), null);
    assert.equal(parseAnalyzeReply("だめ"), null);
  });
});

describe("分析の記憶", () => {
  it("鍵は利用者ごとに分ける", () => {
    assert.notEqual(analysisCacheKey("u1", "m"), analysisCacheKey("u2", "m"));
  });

  it("30分を過ぎた値は返さない", () => {
    const entry: CacheEntry<string> = { at: 1000, value: "v" };
    assert.equal(freshValue(entry, 1000 + ANALYSIS_TTL_MS - 1), "v");
    assert.equal(freshValue(entry, 1000 + ANALYSIS_TTL_MS), null);
    assert.equal(freshValue(undefined, 0), null);
  });

  it("上限を超えたら古いものから捨て、期限切れも掃除する", () => {
    const cache = new Map<string, CacheEntry<number>>();
    putCache(cache, "a", 1, 0, 2);
    putCache(cache, "b", 2, 10, 2);
    putCache(cache, "a", 3, 20, 2); // 入れ直すと末尾へ
    putCache(cache, "c", 4, 30, 2);
    assert.deepEqual([...cache.keys()], ["a", "c"]);
    putCache(cache, "d", 5, 30 + ANALYSIS_TTL_MS, 10);
    assert.deepEqual([...cache.keys()], ["d"]);
  });
});

describe("紐づけの提案（#1029）", () => {
  const task = { kind: "task" as const, targetId: "t1", calendarId: null, title: "荷物受け取り", dateText: "2026-11-17", time: null };
  const event = { kind: "event" as const, targetId: "e1", calendarId: "cal-1", title: "再配達", dateText: "2026-11-17", time: "10:00" };
  const linkReply = (fields: Record<string, unknown>, recommended = "link") =>
    JSON.stringify({
      summary: "要約",
      points: ["要点"],
      recommended,
      suggestions: [{ kind: "link", reason: "同じ用件", confidence: 0.9, fields }],
    });

  it("候補があるときだけ、プロンプトに候補と紐づけの決まりごとが入る", () => {
    const base = { from: "a", subject: "b", body: "c", receivedDate: null, today: "2026-11-17" };
    assert.ok(!buildAnalyzePrompt(base).includes("既存の予定・タスク"));
    const prompt = buildAnalyzePrompt({ ...base, candidates: [task] });
    assert.match(prompt, /既存の予定・移動・タスク（1行1件のJSON/);
    assert.match(prompt, /"targetId":"t1"/);
    assert.match(prompt, /link: 既存の予定・移動・タスクに紐づける/);
  });

  it("候補にあるidは通し、題名・日付は候補の値で置き換える", () => {
    const reply = sanitizeLinkSuggestions(linkReply({ kind: "task", targetId: "t1", calendarId: null, title: "でたらめ", dateText: "2020-01-01" }), [task]);
    const parsed = parseAnalyzeReply(reply);
    assert.equal(parsed?.suggest.recommended, "link");
    const link = parsed?.suggest.suggestions[0];
    assert.ok(link && link.kind === "link");
    assert.deepEqual(link.fields, { kind: "task", targetId: "t1", calendarId: null, title: "荷物受け取り", dateText: "2026-11-17" });
  });

  it("候補に無いid・別のカレンダーの予定は落とし、推奨も外す", () => {
    const unknown = parseAnalyzeReply(sanitizeLinkSuggestions(linkReply({ kind: "task", targetId: "zzz", calendarId: null, title: "x" }), [task]));
    assert.deepEqual(unknown?.suggest.suggestions, []);
    assert.equal(unknown?.suggest.recommended, null);
    const otherCalendar = parseAnalyzeReply(sanitizeLinkSuggestions(linkReply({ kind: "event", targetId: "e1", calendarId: "cal-2", title: "x" }), [event]));
    assert.deepEqual(otherCalendar?.suggest.suggestions, []);
    const ok = parseAnalyzeReply(sanitizeLinkSuggestions(linkReply({ kind: "event", targetId: "e1", calendarId: "cal-1", title: "x" }), [event]));
    assert.equal(ok?.suggest.suggestions.length, 1);
  });

  it("候補が無いときは紐づけの提案を残さない（他の提案は残る）", () => {
    const reply = JSON.stringify({
      summary: "要約",
      points: [],
      recommended: "link",
      suggestions: [
        { kind: "link", reason: "r", confidence: 0.9, fields: { kind: "task", targetId: "t1", calendarId: null, title: "x" } },
        { kind: "tracking", reason: "r", confidence: 0.9, fields: { carrier: "yamato", number: "335083439530" } },
      ],
    });
    const parsed = parseAnalyzeReply(sanitizeLinkSuggestions(reply, []));
    assert.deepEqual(parsed?.suggest.suggestions.map((s) => s.kind), ["tracking"]);
    assert.equal(parsed?.suggest.recommended, "tracking");
  });

  it("読めない返答はそのまま返す", () => {
    assert.equal(sanitizeLinkSuggestions("not json", [task]), "not json");
  });
});

describe("予定・移動への紐づけと「予定にする」の重なり（#1411）", () => {
  const travel = { kind: "travel" as const, targetId: "tr1", calendarId: null, title: "高槻駅 → 東京駅", dateText: "2026-12-15", time: "06:12" };
  const link = { kind: "link", fields: { kind: "travel", targetId: "tr1", calendarId: null, title: "x" } };
  const event = (title: string, date: string, startTime: string | null = null) => ({ kind: "event", fields: { title, date, startTime } });
  const run = (suggestions: unknown[]) => JSON.parse(sanitizeLinkSuggestions(JSON.stringify({ recommended: "event", suggestions }), [travel]));

  it("日付しか合わない「予定にする」は別の用件かもしれないので残す（#1429）", () => {
    assert.equal(run([event("懇親会", "2026-12-15", "18:00"), link]).suggestions.length, 2);
    assert.equal(run([event("健診", "2026-12-15"), link]).suggestions.length, 2);
    assert.deepEqual(run([event("高槻駅 → 東京駅", "2026-12-15"), link]).suggestions.map((s: { kind: string }) => s.kind), ["link"]);
  });

  it("同じ日で開始時刻も近い「予定にする」が1件なら落として紐づけをおすすめにする", () => {
    const result = run([event("新幹線", "2026-12-15", "06:12"), link]);
    assert.deepEqual(result.suggestions.map((s: { kind: string }) => s.kind), ["link"]);
    assert.equal(result.recommended, "link");
  });

  it("別の日の予定と、同じ日に2件ある予定は残す", () => {
    assert.equal(run([event("別の日", "2026-12-16"), link]).suggestions.length, 2);
    const twice = run([event("開場", "2026-12-15"), event("懇親会", "2026-12-15"), link]);
    assert.equal(twice.suggestions.length, 3);
    assert.equal(twice.recommended, "event");
  });
});

describe("移動・予定のメモの提案（#1435）", () => {
  const travel = { kind: "travel" as const, targetId: "t1", calendarId: null, title: "高槻駅 → 東京駅", dateText: "2026-12-15", time: "06:20", linked: true };
  const reply = (suggestions: unknown[], recommended = "note") => JSON.stringify({ summary: "要約", points: [], recommended, suggestions });
  const note = (fields: Record<string, unknown>) => ({ kind: "note", reason: "座席の情報", confidence: 0.9, fields });

  it("候補の予定・移動だけ残し、題名は候補の値にして、置き換えは引き継がない", () => {
    const out = JSON.parse(
      sanitizeLinkSuggestions(reply([note({ kind: "travel", targetId: "t1", title: "でたらめ", text: "13号車\n2番A席", mode: "replace" }), note({ kind: "travel", targetId: "nai", text: "x" })]), [travel]),
    ) as { suggestions: { fields: Record<string, unknown> }[] };
    assert.deepEqual(out.suggestions.map((s) => s.fields), [{ kind: "travel", targetId: "t1", calendarId: null, title: "高槻駅 → 東京駅", dateText: "2026-12-15", text: "13号車\n2番A席" }]);
    const parsed = parseAnalyzeReply(JSON.stringify({ ...out, summary: "要約", points: [] }));
    const card = parsed?.suggest.suggestions[0];
    assert.equal(card?.kind === "note" && card.fields.mode, "append");
    assert.equal(card?.kind === "note" && card.fields.text, "13号車\n2番A席");
  });

  it("紐づけ済みの相手には link を出さない", () => {
    const out = JSON.parse(sanitizeLinkSuggestions(reply([{ kind: "link", fields: { kind: "travel", targetId: "t1", title: "x" } }], "link"), [travel])) as { suggestions: unknown[]; recommended: string | null };
    assert.deepEqual(out.suggestions, []);
    assert.equal(out.recommended, null);
  });
});

describe("予定の保存先の選択（#1632）", () => {
  const calendars = [
    { id: "cal-work", name: "仕事" },
    { id: "cal-private", name: "プライベート" },
  ];
  const base = { from: "a@example.com", subject: "件名", body: "本文", receivedDate: null, today: "2026-12-12" };

  it("候補があるときだけ、選び方と候補の一覧をプロンプトに載せる", () => {
    const withChoices = buildAnalyzePrompt({ ...base, calendars });
    assert.match(withChoices, /予定の保存先の選び方/);
    assert.match(withChoices, /"id":"cal-work","name":"仕事"/);
    assert.match(withChoices, /私用のカレンダーを選ぶ/);
    assert.doesNotMatch(buildAnalyzePrompt(base), /予定の保存先の選び方/);
  });

  it("候補にあるidは残し、候補に無いid・作られたidは null にする", () => {
    const reply = JSON.stringify({
      summary: "要約",
      suggestions: [
        { kind: "event", fields: { title: "飲み会", date: "2026-12-20", calendarId: "cal-private" } },
        { kind: "event", fields: { title: "会議", date: "2026-12-21", calendarId: "primary" } },
        { kind: "event", fields: { title: "通院", date: "2026-12-22" } },
        { kind: "task", fields: { title: "支払う" } },
      ],
    });
    const out = JSON.parse(sanitizeEventCalendars(reply, calendars)) as { suggestions: { kind: string; fields: Record<string, unknown> }[] };
    assert.deepEqual(
      out.suggestions.map((s) => s.fields.calendarId),
      ["cal-private", null, null, undefined],
    );
    assert.equal(out.suggestions[3]!.fields.title, "支払う");
  });

  it("候補を取れなかった回は、モデルの書いたidをすべて外す", () => {
    const reply = JSON.stringify({ suggestions: [{ kind: "event", fields: { title: "x", date: "2026-12-20", calendarId: "cal-work" } }] });
    const out = JSON.parse(sanitizeEventCalendars(reply, [])) as { suggestions: { fields: Record<string, unknown> }[] };
    assert.equal(out.suggestions[0]!.fields.calendarId, null);
  });

  it("JSONとして読めない返答はそのまま返す", () => {
    assert.equal(sanitizeEventCalendars("壊れた返答", calendars), "壊れた返答");
  });
});

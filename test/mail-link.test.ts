import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CANDIDATE_MAX,
  createdIdFrom,
  findCreatedEvent,
  findCreatedTask,
  findTaskTarget,
  linkKey,
  mergeTaskCandidates,
  normalizeLinkTarget,
  findScheduleTarget,
  parseLinkKind,
  mergeCalendarChoices,
  parseCalendarChoices,
  parseEventCandidates,
  parseTravelCandidates,
  mailDatesOf,
  orderCandidatesForPrompt,
  parseTaskCandidates,
  parseTaskRows,
} from "@/lib/mail/link-core";

/** メールと予定・タスクの紐づけ（#834）のうち、DB・ネットワークに触れない部分。 */

describe("normalizeLinkTarget", () => {
  it("予定はid・calendarId・題名が要る", () => {
    const ok = normalizeLinkTarget({ kind: "event", targetId: "ev1", calendarId: "cal1", title: " 訪問\n 13:00 ", dateText: "2026-11-09" });
    assert.deepEqual(ok, { kind: "event", targetId: "ev1", calendarId: "cal1", title: "訪問 13:00", dateText: "2026-11-09" });
    assert.equal(normalizeLinkTarget({ kind: "event", targetId: "ev1", title: "x" }), null);
  });
  it("タスクはcalendarIdを持たない", () => {
    const ok = normalizeLinkTarget({ kind: "task", targetId: "t1", calendarId: "ignored", title: "精算" });
    assert.equal(ok?.calendarId, null);
  });
  it("外から来た不正な値は読まない", () => {
    assert.equal(normalizeLinkTarget(null), null);
    assert.equal(normalizeLinkTarget({ kind: "mail", targetId: "x", title: "x" }), null);
    assert.equal(normalizeLinkTarget({ kind: "task", targetId: "a b", title: "x" }), null);
    assert.equal(normalizeLinkTarget({ kind: "task", targetId: "x".repeat(121), title: "x" }), null);
    assert.equal(normalizeLinkTarget({ kind: "task", targetId: "t", title: "  " }), null);
    assert.equal(normalizeLinkTarget({ kind: "task", targetId: "t", title: "x", dateText: "11/9" })?.dateText, null);
  });
});

const schedule = {
  days: [
    {
      date: "2026-11-09",
      events: [
        { id: "e1", calendarId: "c1", title: "訪問", startTime: "13:00", endTime: "14:00", allDay: false, calendarName: "仕事" },
        { id: "e2", calendarId: "c1", title: "睡眠", startTime: "00:00", endTime: "07:00", calendarName: "活動記録" },
        { id: "e3", calendarId: "c1", title: "中止", startTime: "10:00", endTime: "11:00", outcome: "CANCELED" },
        { title: "idなし", calendarId: "c1" },
      ],
    },
    { date: "2026-11-10", events: [{ id: "e4", calendarId: "c2", title: "終日", allDay: true }] },
  ],
};

describe("parseEventCandidates", () => {
  it("複数日から集め、活動記録・中止・idなしは除く", () => {
    const items = parseEventCandidates(schedule);
    assert.deepEqual(items.map((i) => [i.targetId, i.dateText, i.time]), [["e1", "2026-11-09", "13:00"], ["e4", "2026-11-10", null]]);
  });
  it("未設定・形違いは空", () => {
    assert.deepEqual(parseEventCandidates({ configured: false }), []);
    assert.deepEqual(parseEventCandidates("x"), []);
  });
});

describe("parseTaskCandidates", () => {
  it("tasks / items のどちらでも読み、期限を日付にする", () => {
    const a = parseTaskCandidates({ tasks: [{ taskId: "t1", title: "精算", due: "2026-11-12" }, { id: 7, title: "予定日だけ", planned: "2026-11-13" }, { title: "idなし" }] });
    assert.deepEqual(a.map((t) => [t.targetId, t.dateText]), [["t1", "2026-11-12"], ["7", "2026-11-13"]]);
    assert.equal(parseTaskCandidates({ items: [{ taskId: "t2", title: "x" }] }).length, 1);
  });
});

/**
 * AIDE MCP `list_tasks` の契約（#853。2026-11-09にAIDEの実物を読み取りで呼んで確認）。
 * 入力: `status`（open / completed / skipped）・`limit`（1〜100）・`cursor`・`dateField`・`from`・`to`。
 * 応答: `tasks[].{id, title, due, planned, …}`・`hasMore`・`nextCursor`。
 * `link.ts` の呼び出し引数は #1211 から `dateField` 3通り・`limit: 100`・続きの `cursor`（`external-tool-contracts` が固定する）。
 * `{ status: "open", limit: 60 }` はチャットに添える今日の状態（`today-context.ts`）が使う。
 */
describe("list_tasks の契約（#853）", () => {
  const CALL_ARGS = { status: "open", limit: 60 } as const;
  const RESPONSE = {
    tasks: [
      { id: "task-1", title: "請求書を確認する", due: "2026-11-12", planned: null, status: "open" },
      { id: "task-2", title: "予定日だけのタスク", due: null, planned: "2026-11-13", status: "open" },
      { id: "task-3", title: "日付なし", due: null, planned: null, status: "open" },
    ],
    hasMore: false,
    nextCursor: null,
  };

  it("呼び出し引数は契約の入力の範囲内（statusは列挙値・limitは1〜100）", () => {
    assert.ok(["open", "completed", "skipped"].includes(CALL_ARGS.status));
    assert.ok(CALL_ARGS.limit >= 1 && CALL_ARGS.limit <= 100);
    assert.equal(CALL_ARGS.limit, CANDIDATE_MAX);
  });
  it("実応答の形（tasks[].id・title・due・planned）をそのまま読める", () => {
    const items = parseTaskCandidates(RESPONSE);
    assert.deepEqual(items.map((t) => [t.kind, t.targetId, t.title, t.dateText, t.calendarId]), [
      ["task", "task-1", "請求書を確認する", "2026-11-12", null],
      ["task", "task-2", "予定日だけのタスク", "2026-11-13", null],
      ["task", "task-3", "日付なし", null, null],
    ]);
  });
  it("1回の応答の読み取りは hasMore に依らない（cursorを辿るのは呼び出し側。#1211）", () => {
    const items = parseTaskCandidates({ ...RESPONSE, hasMore: true, nextCursor: "abc" });
    assert.equal(items.length, 3);
  });
});

describe("createdIdFrom", () => {
  it("作成の応答のidを読む", () => {
    assert.deepEqual(createdIdFrom("task", { task: { taskId: "t9" } }), { targetId: "t9", calendarId: null });
    assert.deepEqual(createdIdFrom("event", { event: { id: "e9", calendarId: "c9" } }), { targetId: "e9", calendarId: "c9" });
  });
  it("予定はcalendarIdが無ければ採らない・idが無ければnull", () => {
    assert.equal(createdIdFrom("event", { id: "e9" }), null);
    assert.equal(createdIdFrom("task", { ok: true }), null);
  });
});

describe("findCreatedEvent / findCreatedTask", () => {
  it("題名・時刻が一致する1件だけ採る", () => {
    const day = { days: [{ events: [{ id: "e1", calendarId: "c1", title: "とき313号", startTime: "09:28", endTime: "11:16" }] }] };
    assert.deepEqual(findCreatedEvent(day, { title: "とき313号", startTime: "09:28", endTime: "11:16" }), { targetId: "e1", calendarId: "c1" });
    assert.equal(findCreatedEvent(day, { title: "別", startTime: "09:28", endTime: "11:16" }), null);
  });
  it("同じ題名・時刻が2件あれば決められないのでnull", () => {
    const e = { id: "e", calendarId: "c", title: "A", startTime: "09:00", endTime: "10:00" };
    assert.equal(findCreatedEvent({ days: [{ events: [e, { ...e, id: "f" }] }] }, { title: "A", startTime: "09:00", endTime: "10:00" }), null);
  });
  it("タスクは題名（と期限）の一致する1件", () => {
    const json = { tasks: [{ taskId: "t1", title: "精算", due: "2026-11-12" }, { taskId: "t2", title: "精算", due: "2026-11-20" }] };
    assert.deepEqual(findCreatedTask(json, "精算", "2026-11-12"), { targetId: "t1" });
    assert.equal(findCreatedTask(json, "精算", null), null);
  });
});

describe("表示", () => {
  it("鍵", () => {
    assert.equal(linkKey("event", "e1"), "event:e1");
  });
});

describe("parseCalendarChoices（予定の保存先の候補。#908）", () => {
  it("予定のカレンダーを重複なく集め、活動記録は除く", () => {
    const json = {
      configured: true,
      days: [
        { events: [{ id: "1", title: "a", calendarId: "c1", calendarName: "仕事" }, { id: "2", title: "b", calendarId: "c1", calendarName: "仕事" }] },
        { events: [{ id: "3", title: "c", calendarId: "c2", calendarName: "活動記録" }, { id: "4", title: "d", calendarId: "c3", calendarName: "プライベート" }] },
      ],
    };
    assert.deepEqual(parseCalendarChoices(json), [{ id: "c1", name: "仕事" }, { id: "c3", name: "プライベート" }]);
  });
  it("未設定・読めない応答は空", () => {
    assert.deepEqual(parseCalendarChoices({ configured: false }), []);
    assert.deepEqual(parseCalendarChoices(null), []);
  });
});

describe("findScheduleTarget（#1388。チャットの提案の紐づけ先を引き直す）", () => {
  // 形は2026-12-04に `list_events` の実物で確認。`travels[].id` はAIDE側の対応後に返る（それまではidなし）
  const travel = { title: "高槻駅 → 東京駅", origin: "高槻駅", destination: "東京駅", mode: "PUBLIC_TRANSIT", startTime: "06:12", endTime: "08:57", estimated: true };
  const event = { id: "ev1", calendarId: "cal1", title: "出張", allDay: false, startTime: "09:30", endTime: "17:00", calendarName: "仕事", outcome: null };
  const day = (travels: unknown[], events: unknown[] = [event]) => ({ days: [{ date: "2026-12-15", events, travels }] });
  const query = (kind: "event" | "travel", targetId: string, calendarId: string | null = null) => ({ kind, targetId, calendarId, date: "2026-12-15" });

  it("移動はidで探し、題名と日付を応答から作る", () => {
    const found = findScheduleTarget(day([{ ...travel, id: "tr1" }]), query("travel", "tr1"));
    assert.deepEqual(found, { ok: true, target: { kind: "travel", targetId: "tr1", calendarId: null, title: "高槻駅 → 東京駅", dateText: "2026-12-15" }, time: "06:12" });
  });

  it("移動のidが返らないときは理由を分ける", () => {
    assert.deepEqual(findScheduleTarget(day([travel]), query("travel", "tr1")), { ok: false, reason: "no_travel_id" });
    assert.deepEqual(findScheduleTarget(day([{ ...travel, id: "tr2" }]), query("travel", "tr1")), { ok: false, reason: "not_found" });
  });

  it("予定はカレンダーidが無くても1件なら決まり、複数なら決めない", () => {
    const one = findScheduleTarget(day([]), query("event", "ev1"));
    assert.equal(one.ok && one.target.calendarId, "cal1");
    const two = day([], [event, { ...event, calendarId: "cal2" }]);
    assert.deepEqual(findScheduleTarget(two, query("event", "ev1")), { ok: false, reason: "ambiguous" });
    assert.equal(findScheduleTarget(two, query("event", "ev1", "cal2")).ok, true);
  });

  it("別の日・中止の予定は採らない", () => {
    assert.deepEqual(findScheduleTarget(day([]), { ...query("event", "ev1"), date: "2026-12-16" }), { ok: false, reason: "not_found" });
    assert.deepEqual(findScheduleTarget(day([], [{ ...event, outcome: "CANCELED" }]), query("event", "ev1")), { ok: false, reason: "not_found" });
  });
});

describe("parseLinkKind", () => {
  it("移動の行は移動のまま読み、知らない値は予定にする（#1388）", () => {
    assert.deepEqual(["travel", "task", "event", "x"].map(parseLinkKind), ["travel", "task", "event", "event"]);
  });
});

describe("findTaskTarget", () => {
  it("名指しのタスクは、候補の上限より後ろでも見つかる（#1403）", () => {
    const tasks = Array.from({ length: CANDIDATE_MAX + 20 }, (_, i) => ({ id: `t${i}`, title: `タスク${i}` }));
    assert.equal(mergeTaskCandidates([{ tasks }]).length, CANDIDATE_MAX);
    assert.equal(findTaskTarget([{ tasks: [] }, { tasks }], "t79")?.title, "タスク79");
    assert.equal(findTaskTarget([{ tasks }], "t80"), null);
  });
});

describe("移動の候補と本文の日付（#1411）", () => {
  it("移動はidのあるものだけ候補にする（2026-12-05に実物の list_events で確認した形）", () => {
    const json = {
      configured: true,
      days: [
        {
          date: "2026-12-15",
          events: [],
          travels: [
            { id: "cmx8mszpz001dk1id1b2dbp4y", title: "高槻駅 → 東京駅", origin: "高槻駅", destination: "東京駅", mode: "PUBLIC_TRANSIT", startTime: "06:12", endTime: "08:57", estimated: true },
            { id: null, title: "idなし", startTime: "10:00" },
          ],
        },
      ],
    };
    assert.deepEqual(parseTravelCandidates(json), [{ kind: "travel", targetId: "cmx8mszpz001dk1id1b2dbp4y", calendarId: null, title: "高槻駅 → 東京駅", dateText: "2026-12-15", time: "06:12" }]);
    assert.equal(normalizeLinkTarget({ kind: "travel", targetId: "t1", title: "移動", dateText: "2026-12-15" })?.kind, "travel");
  });

  it("既定の期間（今日の-7〜+6日）の外の日付だけを、今日以降を先に拾う", () => {
    assert.deepEqual(mailDatesOf("乗車日 12月15日（火） 06:34", "2026-12-05"), ["2026-12-15"]);
    assert.deepEqual(mailDatesOf("申込 2026/12/05、利用日 2026-12-20、前回 11/10、出発 1/8", "2026-12-05"), ["2026-12-20", "2027-01-08", "2026-11-10"]);
    assert.deepEqual(mailDatesOf("２０２７年２月３日 と 2027.02.04", "2026-12-05"), ["2027-02-03", "2027-02-04"]);
    assert.deepEqual(mailDatesOf("1/2/3 13月40日 2020年1月1日 https://example.com/12/31/x", "2026-12-05"), []);
  });

  it("上限は6日", () => {
    assert.equal(mailDatesOf(["12/20", "12/21", "12/22", "12/23", "12/24", "12/25", "12/26"].join(" "), "2026-12-05").length, 6);
  });
});

describe("分析に渡す候補の並びと件数（#1429）", () => {
  const candidate = (kind: "task" | "event", targetId: string, dateText: string | null) => ({ kind, targetId, calendarId: null, title: targetId, dateText, time: null });

  it("タスクを先に、予定は今日以降を近い順、過ぎた日は新しい順", () => {
    const ordered = orderCandidatesForPrompt(
      [candidate("event", "old", "2026-12-01"), candidate("event", "yesterday", "2026-12-04"), candidate("event", "later", "2026-12-09"), candidate("event", "today", "2026-12-05"), candidate("task", "task", null)],
      "2026-12-05",
    );
    assert.deepEqual(ordered.map((c) => c.targetId), ["task", "today", "later", "yesterday", "old"]);
  });

  it("上限を指定すれば60件を超える予定も落とさない", () => {
    const json = { days: [{ date: "2026-12-05", events: Array.from({ length: 70 }, (_, i) => ({ id: `e${i}`, calendarId: "c", title: "t" })) }] };
    assert.equal(parseEventCandidates(json).length, 60);
    assert.equal(parseEventCandidates(json, Infinity).length, 70);
  });
});

describe("時刻つきの期限・予定日（#1594）", () => {
  it("日本時間の日付として候補に読む", () => {
    const rows = parseTaskRows({ tasks: [{ id: "a", title: "架空のタスク", due: "2026-12-05T15:00:00+09:00", planned: "2026-12-04T23:30:00Z" }] });
    assert.deepEqual(rows, [{ id: "a", title: "架空のタスク", due: "2026-12-05", planned: "2026-12-05" }]);
  });
});

describe("mergeCalendarChoices（前後2週間ぶんの候補をまとめる。#1632）", () => {
  it("先に見つかった順で、同じidを1つにまとめる", () => {
    assert.deepEqual(
      mergeCalendarChoices([
        [{ id: "c1", name: "仕事" }],
        [{ id: "c2", name: "プライベート" }, { id: "c1", name: "仕事" }],
      ]),
      [{ id: "c1", name: "仕事" }, { id: "c2", name: "プライベート" }],
    );
  });
});

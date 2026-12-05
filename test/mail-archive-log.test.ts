import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ARCHIVE_LOG_DAYS,
  archiveCutoff,
  archiveDayLabel,
  archivePreview,
  groupArchiveByDay,
  mapWithLimit,
  resolveArchivedRow,
} from "../src/lib/mail/archive-log-core.ts";

// 日本時間 2026-11-23 15:00（= UTC 06:00）
const NOW = new Date("2026-11-23T06:00:00Z");
const jst = (iso: string) => new Date(`${iso}+09:00`).getTime();

describe("最近のアーカイブ（#1122）", () => {
  it("日付の見出しは今日・昨日・それ以前で分かれる", () => {
    assert.equal(archiveDayLabel(jst("2026-11-23T09:05:00"), NOW), "今日");
    assert.equal(archiveDayLabel(jst("2026-11-22T21:10:00"), NOW), "昨日（11月22日）");
    assert.equal(archiveDayLabel(jst("2026-11-20T10:00:00"), NOW), "11月20日");
  });

  it("新しい順に並べ、日本時間の同じ日でまとめる", () => {
    const groups = groupArchiveByDay(
      [
        { id: "a", archivedAt: jst("2026-11-22T21:10:00") },
        { id: "b", archivedAt: jst("2026-11-23T14:32:00") },
        { id: "c", archivedAt: jst("2026-11-23T09:05:00") },
        { id: "d", archivedAt: jst("2026-11-20T10:00:00") },
      ],
      NOW,
    );
    assert.deepEqual(
      groups.map((g) => [g.label, g.items.map((i) => i.id)]),
      [
        ["今日", ["b", "c"]],
        ["昨日（11月22日）", ["a"]],
        ["11月20日", ["d"]],
      ],
    );
  });

  it("日本時間の0時をまたぐ境目で日が分かれる", () => {
    const groups = groupArchiveByDay(
      [
        { id: "late", archivedAt: jst("2026-11-22T23:59:00") },
        { id: "early", archivedAt: jst("2026-11-23T00:01:00") },
      ],
      NOW,
    );
    assert.equal(groups.length, 2);
    assert.equal(groups[0].items[0].id, "early");
  });

  it("控えの期限は7日前", () => {
    assert.equal(NOW.getTime() - archiveCutoff(NOW).getTime(), ARCHIVE_LOG_DAYS * 24 * 60 * 60 * 1000);
  });

  it("空でも落ちない", () => {
    assert.deepEqual(groupArchiveByDay([], NOW), []);
  });
});

describe("控えの行の扱い（#1451・#1458）", () => {
  it("見つからないメールは行にせず、通信などの失敗は件数に数える側へ分ける", () => {
    assert.deepEqual(resolveArchivedRow({ messageId: "sub~a.1.5" }, { ok: false, kind: "not_found" }), { kind: "gone" });
    for (const kind of ["unreachable", "mailbox_unauthorized", "failed", "not_owner"] as const) {
      assert.deepEqual(resolveArchivedRow({ messageId: "sub~a.1.5" }, { ok: false, kind }), { kind: "failed" });
    }
  });

  it("受信トレイにあるメールは出さない（Gmailで直接戻した・戻した直後）", () => {
    assert.deepEqual(resolveArchivedRow({ messageId: "main~x" }, { ok: true, id: "main~x", labelIds: ["INBOX", "UNREAD"] }), { kind: "back" });
  });

  it("アーカイブ済みでIDが同じ（Gmail）ならそのまま", () => {
    assert.deepEqual(resolveArchivedRow({ messageId: "main~x" }, { ok: true, id: "main~x", labelIds: [] }), {
      kind: "row",
      id: "main~x",
      movedFrom: null,
    });
  });

  it("IMAPでフォルダを移してIDが変わったら、今のIDで出して古いIDを付け替える", () => {
    assert.deepEqual(resolveArchivedRow({ messageId: "sub~SU5CT1g.1.5" }, { ok: true, id: "sub~QWxs.9.42", labelIds: [] }), {
      kind: "row",
      id: "sub~QWxs.9.42",
      movedFrom: "sub~SU5CT1g.1.5",
    });
  });
});

describe("本文の冒頭（#1458）", () => {
  it("snippetがあればそれを使う", () => {
    assert.equal(archivePreview({ snippet: "冒頭です", text: "本文", html: null }), "冒頭です");
  });

  it("snippetが無ければ本文テキストから作り、区切り線の行は飛ばす", () => {
    assert.equal(archivePreview({ snippet: "", text: "━━━━\r\n-----\r\n\r\nいつもご利用\r\nありがとうございます。", html: null }), "いつもご利用 ありがとうございます。");
  });

  it("HTMLだけならタグ・head・コメントを落とす", () => {
    const html = "<html><head><title>件名</title><style>p{color:red}</style></head><body><!-- 注 --><p>A&amp;B&#12398;お知らせ&#8203;</p></body></html>";
    assert.equal(archivePreview({ snippet: "", text: " ", html }), "A&Bのお知らせ");
  });

  it("長い本文は切り詰め、本文が無ければ空", () => {
    assert.equal(archivePreview({ snippet: "", text: "あ".repeat(500), html: null }).length, 120);
    assert.equal(archivePreview({ snippet: "", text: null, html: null }), "");
  });
});

describe("同時実行を絞る（#1458）", () => {
  it("順番を保ち、同時に走るのは上限まで", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapWithLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 8 - n));
      running--;
      return n * 2;
    });
    assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
    assert.equal(peak, 3);
  });

  it("空でも終わる", async () => {
    assert.deepEqual(await mapWithLimit([], 4, async (n) => n), []);
  });
});

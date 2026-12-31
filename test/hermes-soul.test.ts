import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { PROPOSE_TOOL_NAME } from "../hermes-bridge/propose-mcp.ts";
import { ACTIVITY_CARD_TOOL } from "@/lib/activity/core";
import { ALARM_CARD_TOOL } from "@/lib/alarm/core";
import { HERMES_PROPOSAL_TOOLS } from "@/lib/hermes/proposal-core";
import { SUBSESSION_CARD_TOOL } from "@/lib/subsession/core";

/** Hermesの SOUL.md の正本（#1148）。指示文は保証にならないが、道具の表とずれていないことは固定する。 */
const soul = readFileSync(new URL("../hermes-bridge/profile/SOUL.md", import.meta.url), "utf8");

describe("hermes-bridge/profile/SOUL.md", () => {
  it("提案の道具の名前を挙げている", () => {
    assert.ok(soul.includes(PROPOSE_TOOL_NAME));
  });

  it("提案だけを出す道具の7本をすべて挙げている", () => {
    for (const tool of HERMES_PROPOSAL_TOOLS) {
      assert.ok(soul.includes(tool), `${tool} がSOULに無い`);
    }
  });

  it("メールのアーカイブも提案で出すと書いている（#1320）", () => {
    assert.ok(soul.includes("archive_mail"));
  });

  it("紐づけの提案の引数名を書いている（#1388）", () => {
    for (const key of ["link_mail", "messageId", "kind", "targetId", "calendarId"]) {
      assert.ok(soul.includes(key), `${key} がSOULに無い`);
    }
  });

  it("家計簿の提案の引数名を書いている（#1326。Hermesは道具の定義を見られない）", () => {
    for (const key of ["gmailMessageId", "place", "name", "amount", "date", "line"]) {
      assert.ok(soul.includes(`\`${key}\``), `${key} がSOULに無い`);
    }
  });

  it("実行済みと言わないことと、できないこと（シェル・ファイル・メール送信）を書いている", () => {
    assert.ok(soul.includes("実行済み"));
    for (const word of ["シェル", "ファイル", "メール"]) {
      assert.ok(soul.includes(word), `${word} の記載が無い`);
    }
  });

  it("生活の区切りの一言は、記録せず活動記録カードを出すと書いている（#1466）", () => {
    for (const key of ["おやすみ", "睡眠", ACTIVITY_CARD_TOOL, "suggest", "action"]) {
      assert.ok(soul.includes(key), `${key} がSOULに無い`);
    }
  });

  it("起きる時刻・アラームの一言はアラームカードを出し、設定したとは言わないと書いている（#1646）", () => {
    for (const key of [ALARM_CARD_TOOL, "time", "date", "label", "睡眠モード", "設定した"]) {
      assert.ok(soul.includes(key), `${key} がSOULに無い`);
    }
  });

  it("分けてと頼まれたら断らずに分けた会話のカードを出し、分けた会話の中では出さないと書いている（#1780）", () => {
    for (const key of [SUBSESSION_CARD_TOOL, "サブセッションに分けて", "必ずこのカードを出します", "ここがすでに分けた会話"]) {
      assert.ok(soul.includes(key), `${key} がSOULに無い`);
    }
  });

  it("活動記録の開始に必須の引数を書いている（#1475）", () => {
    const line = soul.split("\n").find((text) => text.startsWith("- 始める:")) ?? "";
    for (const key of ["start_activity", "expectedTitle", "expectedStartedAt", "idempotencyKey", "null"]) {
      assert.ok(line.includes(`\`${key}\``), `${key} が「始める」の行に無い`);
    }
  });

  it("日本語と一人称「わたし」を書いている（口調の文言そのものは固定しない）", () => {
    assert.ok(soul.includes("日本語"));
    assert.ok(soul.includes("わたし"));
  });
});

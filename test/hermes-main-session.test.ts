import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createKeyedLock } from "../src/lib/hermes/keyed-lock.ts";
import { buildPrompt, typedMessages } from "../src/lib/hermes/prompt-attachment.ts";
import { buildWorkNoteContext } from "../src/lib/hermes/work-note-core.ts";

describe("typedMessages（#1572）", () => {
  it("長い注記があっても、利用者が打った文が直近の発言に残る", () => {
    const sent = buildPrompt([`作業メモ: ${"あ".repeat(1200)}`], "明日の会議を15時にして");
    const typed = typedMessages([{ role: "user" as const, text: `${sent}\n[screenshot]` }]);
    assert.deepEqual(typed, [{ role: "user", text: "明日の会議を15時にして" }]);
    assert.ok(buildWorkNoteContext(null, typed)!.includes("明日の会議を15時にして"));
  });
  it("秘書の返答はそのまま。空になった発言は除く", () => {
    assert.deepEqual(
      typedMessages([
        { role: "user" as const, text: buildPrompt(["注記"], "") },
        { role: "assistant" as const, text: "" },
        { role: "assistant" as const, text: "はい" },
      ]),
      [{ role: "assistant", text: "はい" }],
    );
  });
});

describe("createKeyedLock（#1572）", () => {
  it("同じ鍵は順番に、違う鍵は並んで進む", async () => {
    const acquire = createKeyedLock();
    const order: string[] = [];
    const first = await acquire("u1");
    const second = acquire("u1").then((release) => {
      order.push("second");
      release();
    });
    (await acquire("u2"))();
    order.push("other");
    first();
    await second;
    assert.deepEqual(order, ["other", "second"]);
    (await acquire("u1"))();
  });
});

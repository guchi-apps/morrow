import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { secondsFromSpoken } from "@/lib/timer/core";
import { canAutoStart, markCardHandled, markSentHere, parseSpokenAt } from "@/lib/timer/spoken";

function fakeStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
}

describe("発言を送った時刻から数える（#1846）", () => {
  it("経った分を引いて予約し、過ぎていれば始めない", () => {
    assert.equal(secondsFromSpoken(70, 1_000, 9_000), 62);
    assert.equal(secondsFromSpoken(70, 1_000, 71_000), null);
    assert.equal(secondsFromSpoken(70, 1_000, 70_800), 1);
    assert.equal(secondsFromSpoken(70, undefined, 9_000), 70);
    // 別の端末の時計が遅れていても、指定の長さより長くはしない
    assert.equal(secondsFromSpoken(70, 20_000, 9_000), 70);
  });

  it("送信の本文の時刻は正の整数だけ読む", () => {
    assert.equal(parseSpokenAt(1_000), 1_000);
    for (const value of [undefined, null, "1000", 0, -1, 1.5, Number.NaN]) assert.equal(parseSpokenAt(value), null);
  });

  it("自動で始めるのは、送った端末の、まだ扱っていないカードだけ", () => {
    const storage = fakeStorage();
    const request = { cardId: "spoken-card", spokenAt: 5_000 };
    assert.equal(canAutoStart(request, 6_000, storage), false);
    markSentHere(5_000, 5_000, storage);
    assert.equal(canAutoStart(request, 6_000, storage), true);
    assert.equal(canAutoStart({ spokenAt: 5_000 }, 6_000, storage), false);
    markCardHandled("spoken-card", 6_000, storage);
    assert.equal(canAutoStart(request, 7_000, storage), false);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { BADGE_RESEND_MS, badgeGeneration, forgetSentBadge, rememberSentBadge, shouldSendBadge } from "@/lib/push/badge-state";

describe("サーバーから送るバッジの控え（#1729）", () => {
  it("同じ件数は期限まで送り直さず、件数が変われば送る", () => {
    assert.equal(shouldSendBadge("a", 2, 1000), true);
    rememberSentBadge("a", 2, badgeGeneration("a"), 1000);
    assert.equal(shouldSendBadge("a", 2, 1000 + BADGE_RESEND_MS - 1), false);
    assert.equal(shouldSendBadge("a", 2, 1000 + BADGE_RESEND_MS), true);
    assert.equal(shouldSendBadge("a", 3, 1001), true);
  });

  it("控えを消した後は同じ件数でも送る", () => {
    rememberSentBadge("b", 2, badgeGeneration("b"), 1000);
    forgetSentBadge("b");
    assert.equal(shouldSendBadge("b", 2, 1001), true);
  });

  it("数えている間に控えが消えた回は覚えない", () => {
    const generation = badgeGeneration("c");
    forgetSentBadge("c");
    rememberSentBadge("c", 2, generation, 1000);
    assert.equal(shouldSendBadge("c", 2, 1001), true);
  });
});

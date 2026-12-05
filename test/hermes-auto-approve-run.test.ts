import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";

import {
  runAutoRegister,
  type AutoRegisterDeps,
  type AutoRegisterPayload,
  type AutoRegisterState,
  type AutoRegisterUser,
} from "../src/lib/hermes/auto-approve-run.ts";
import type { PendingMemory } from "../src/lib/hermes/memory-core.ts";
import type { PendingSkill } from "../src/lib/hermes/skill-core.ts";

const OWNER = "owner@example.com";
const SKILL_MD = "---\nname: weekly-review\ndescription: 週の振り返りの手順\n---\n\n1. 予定を見る\n";

function memory(id: string, content = "朝の予定は箇条書きで"): PendingMemory {
  return { id, origin: "foreground", createdAt: null, summary: "", complete: true, ops: [{ action: "add", target: "user", content }] };
}

/** 個人情報らしき文字列を含み、確認待ちに回る記憶。 */
const sensitive = (id: string) => memory(id, "電話は 090-1234-5678");

function skill(id: string, action: "create" | "delete" = "create"): PendingSkill {
  return {
    id,
    origin: "foreground",
    createdAt: null,
    summary: "",
    complete: true,
    touchesBundled: false,
    ops: [{ action, name: "weekly-review", ...(action === "create" ? { content: SKILL_MD } : {}) }],
  } as PendingSkill;
}

/** ブリッジ・DB・Pushの代わり。承認した保留は一覧から消え、承認に失敗した保留は残る。 */
function harness() {
  const world = {
    user: { supabaseUserId: "sub", email: OWNER, hermesAutoRegister: true } as AutoRegisterUser | null,
    allowed: true,
    memories: [] as PendingMemory[],
    skills: [] as PendingSkill[],
    approveFails: false,
    disabledKinds: new Set<string>(),
    clientCalls: 0,
    approved: [] as string[],
    sent: [] as AutoRegisterPayload[],
  };
  const state: AutoRegisterState = { notified: new Set(), settled: new Set() };
  const approve = async (kind: "memory" | "skill", id: string) => {
    world.approved.push(`${kind}:${id}`);
    if (world.approveFails) throw new Error("rejected");
    if (kind === "memory") world.memories = world.memories.filter((m) => m.id !== id);
    else world.skills = world.skills.filter((s) => s.id !== id);
  };
  const deps: AutoRegisterDeps = {
    profileOwnerEmail: OWNER,
    findUser: async () => world.user,
    isAllowed: async () => world.allowed,
    client: async () => {
      world.clientCalls += 1;
      return {
        pendingMemories: async () => [...world.memories],
        approveMemory: (id) => approve("memory", id),
        pendingSkills: async () => [...world.skills],
        approveSkill: (id) => approve("skill", id),
      };
    },
    isPushKindEnabled: async (_userId, kind) => !world.disabledKinds.has(kind),
    sendPush: async (_userId, payload) => {
      world.sent.push(payload);
    },
  };
  return {
    world,
    run: () => runAutoRegister("user-1", deps, state),
    tags: () => world.sent.map((p) => p.tag),
  };
}

beforeEach(() => {
  // 承認の失敗・登録の件数のログは、テストの出力に混ぜない
  mock.method(console, "warn", () => {});
  mock.method(console, "info", () => {});
});

describe("自動登録の実行部: 承認を抑える（#1373）", () => {
  it("判定を通った保留は承認する（抑止の確認の対照）", async () => {
    const h = harness();
    h.world.memories = [memory("m1")];
    h.world.skills = [skill("s1")];
    const result = await h.run();
    assert.deepEqual(h.world.approved, ["memory:m1", "skill:s1"]);
    assert.equal(result?.leftMemories, 0);
    assert.equal(result?.leftSkills, 0);
  });

  it("利用者がいない・profileの持ち主でない・利用の許可が無いときは、ブリッジを呼ばず通知もしない", async () => {
    const cases: ((world: ReturnType<typeof harness>["world"]) => void)[] = [
      (w) => (w.user = null),
      (w) => (w.user = { ...w.user!, email: "other@example.com" }),
      (w) => (w.allowed = false),
    ];
    for (const setUp of cases) {
      const h = harness();
      h.world.memories = [memory("m1")];
      h.world.skills = [skill("s1")];
      setUp(h.world);
      assert.equal(await h.run(), null);
      assert.equal(h.world.clientCalls, 0);
      assert.deepEqual(h.world.approved, []);
      assert.deepEqual(h.world.sent, []);
    }
  });

  it("自動登録がオフの間は承認せず、オンに戻すと同じ保留を承認する", async () => {
    const h = harness();
    h.world.user!.hermesAutoRegister = false;
    h.world.memories = [memory("m1")];
    h.world.skills = [skill("s1")];
    const off = await h.run();
    await h.run();
    assert.deepEqual(h.world.approved, []);
    assert.equal(off?.leftMemories, 1);
    assert.equal(off?.leftSkills, 1);

    h.world.user!.hermesAutoRegister = true;
    await h.run();
    assert.deepEqual(h.world.approved, ["memory:m1", "skill:s1"]);
  });

  it("判定で確認待ちに回した保留は承認しない", async () => {
    const h = harness();
    h.world.memories = [sensitive("m1")];
    h.world.skills = [skill("s1", "delete")];
    await h.run();
    await h.run();
    assert.deepEqual(h.world.approved, []);
  });

  it("承認に失敗した保留は、次の回でやり直さない", async () => {
    const h = harness();
    h.world.approveFails = true;
    h.world.memories = [memory("m1")];
    h.world.skills = [skill("s1")];
    const first = await h.run();
    h.world.approveFails = false;
    const second = await h.run();
    assert.deepEqual(h.world.approved, ["memory:m1", "skill:s1"]);
    assert.deepEqual([first?.leftMemories, first?.leftSkills], [1, 1]);
    assert.deepEqual([second?.leftMemories, second?.leftSkills], [1, 1]);
  });
});

describe("自動登録の実行部: 通知の回数（#1373）", () => {
  it("同じ確認待ちは何度処理しても1回だけ知らせ、新しい保留が増えた回はその件数だけ知らせる", async () => {
    const h = harness();
    h.world.memories = [sensitive("m1")];
    h.world.skills = [skill("s1", "delete")];
    await h.run();
    await h.run();
    await h.run();
    assert.deepEqual(h.tags(), ["hermes-memory", "hermes-skill"]);

    h.world.memories.push(sensitive("m2"));
    await h.run();
    await h.run();
    assert.deepEqual(h.tags(), ["hermes-memory", "hermes-skill", "hermes-memory"]);
    assert.match(h.world.sent[2]!.body, /1件/);
  });

  it("承認に失敗して残った保留も、知らせるのは1回だけ", async () => {
    const h = harness();
    h.world.approveFails = true;
    h.world.memories = [memory("m1")];
    await h.run();
    await h.run();
    assert.deepEqual(h.tags(), ["hermes-memory"]);
  });

  it("オフで知らせた保留は、オンに戻して確認待ちに残っても知らせ直さない", async () => {
    const h = harness();
    h.world.user!.hermesAutoRegister = false;
    h.world.memories = [sensitive("m1")];
    await h.run();
    h.world.user!.hermesAutoRegister = true;
    await h.run();
    assert.deepEqual(h.tags(), ["hermes-memory"]);
  });

  it("自動で登録した知らせは種類ごとに1回にまとめ、次の回には送らない", async () => {
    const h = harness();
    h.world.memories = [memory("m1"), memory("m2", "返事は短めが好み")];
    h.world.skills = [skill("s1")];
    await h.run();
    await h.run();
    assert.deepEqual(h.tags(), ["hermes-memory-saved", "hermes-skill-saved"]);
    assert.equal(h.world.sent[0]!.title, "記憶を2件保存しました");
  });

  it("通知の種類がオフなら、その種類は送らない", async () => {
    const h = harness();
    h.world.disabledKinds.add("hermes-memory");
    h.world.memories = [memory("m1"), sensitive("m2")];
    h.world.skills = [skill("s1")];
    await h.run();
    assert.deepEqual(h.tags(), ["hermes-skill-saved"]);
  });
});

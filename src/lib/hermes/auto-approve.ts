import { isStoredUserAllowed } from "@/lib/access/client";
import { db } from "@/lib/db";
import { isPushKindEnabled } from "@/lib/push/kinds-server";
import { sendPushToUser } from "@/lib/push/subscriptions";

import { autoRegisteredNotice, memoryAutoDecision, PAGE_WAIT_MS, settlesWithin, skillAutoDecision } from "./auto-approve-core";
import { hermesClient } from "./client";
import { memoryTitle } from "./memory-core";
import { isProfileOwner } from "./profile-owner-core";
import { skillTitle } from "./skill-core";

/**
 * 記憶・スキルの案の自動登録（#1362）。判定は `auto-approve-core.ts`、設計は `docs/hermes-route.md`「記憶・スキルの自動登録」。
 *
 * profileの `write_approval` は入れたままにし、溜まった保留をMorrowが読み直して、判定を通ったものだけ承認する。
 * 通らなかったものは今までどおり `/memory`・`/skills`（とチャット）の確認カードに残る。起点は
 * ターンの終わり（会話の中の保留）・その90秒後（会話の後の自動見直しの保留）・15分ごとのcron（取りこぼしの保険）。
 * 利用者がオフにした（`User.hermesAutoRegister`）間は承認せず、確認待ちを知らせるだけ。
 */

/** ターンの終わりから、会話の後の自動見直し（Hermesの background_review）を待つ時間。 */
const FOLLOW_UP_DELAY_MS = 90_000;

export interface AutoRegisterResult {
  /** 自動で保存した記憶・登録したスキルの見出し。 */
  memories: string[];
  skills: string[];
  /** 確認カードに残った件数（取れなかった側は null）。 */
  leftMemories: number | null;
  leftSkills: number | null;
}

type Store = {
  running: Map<string, Promise<AutoRegisterResult | null>>;
  /** 確認待ちを知らせ済みの保留id（同じ保留を何度も知らせない。プロセス内。再起動で1回だけ知らせ直す）。 */
  notified: Set<string>;
  /**
   * 判定で確認待ちに回した・承認に失敗した保留id。cronのたびに承認をやり直さない（Hermesが断った保留は消えずに残るため）。
   * 「自動登録がオフ」で回したものは入れない（オンに戻したら判定し直す）。保留は7日で消えるので、プロセス内で持つだけ。
   */
  settled: Set<string>;
  followUps: Map<string, ReturnType<typeof setTimeout>>;
};

const store: Store = ((globalThis as { __hermesAutoRegister?: Store }).__hermesAutoRegister ??= {
  running: new Map(),
  notified: new Set(),
  settled: new Set(),
  followUps: new Map(),
});

/**
 * profileの持ち主について、確認待ちを1回処理する。持ち主でない・利用の許可が確認できないときは何もしない（null）。
 * 同じ利用者で走っている回があれば、その結果を共有する。失敗は投げない（ログだけ）。
 */
export function autoRegisterPending(userId: string): Promise<AutoRegisterResult | null> {
  const running = store.running.get(userId);
  if (running) return running;
  const task = run(userId)
    .catch((error) => {
      console.error("[aide-bot] 記憶・スキルの自動登録に失敗した", error instanceof Error ? error.message : error);
      return null;
    })
    .finally(() => store.running.delete(userId));
  store.running.set(userId, task);
  return task;
}

/**
 * 記憶・スキルの画面用（#1374）: 1回処理し、終わるのを短時間だけ待つ。待ち切れなければ true（処理は裏で続く）。
 * ブリッジが止まっている・承認が多いときに、画面の表示を処理の終わりまで止めないため。
 */
export async function autoRegisterForPage(userId: string): Promise<boolean> {
  return !(await settlesWithin(autoRegisterPending(userId), PAGE_WAIT_MS));
}

/** 走っている回があれば終わりを待つ（新しくは始めない。#1374）。 */
export async function waitForAutoRegister(userId: string): Promise<void> {
  await store.running.get(userId);
}

/** ターンの終わりに呼ぶ: いま1回処理し、会話の後の自動見直しの分のためにもう1回を予約する（待たない）。 */
export async function autoRegisterAfterTurn(userId: string): Promise<void> {
  await autoRegisterPending(userId);
  const previous = store.followUps.get(userId);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(() => {
    store.followUps.delete(userId);
    void autoRegisterPending(userId);
  }, FOLLOW_UP_DELAY_MS);
  timer.unref?.();
  store.followUps.set(userId, timer);
}

/** cron用: 環境変数 `HERMES_PROFILE_OWNER_EMAIL` の利用者について処理する（未設定・未登録なら何もしない）。 */
export async function autoRegisterForProfileOwner(): Promise<AutoRegisterResult | null> {
  const email = (process.env.HERMES_PROFILE_OWNER_EMAIL ?? "").trim();
  if (email === "" || !process.env.HERMES_BRIDGE_URL) return null;
  const user = await db.user.findFirst({ where: { email }, select: { id: true } });
  return user ? autoRegisterPending(user.id) : null;
}

async function run(userId: string): Promise<AutoRegisterResult | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { supabaseUserId: true, email: true, hermesAutoRegister: true },
  });
  if (!user || !isProfileOwner(process.env.HERMES_PROFILE_OWNER_EMAIL, user.email)) return null;
  // cron・90秒後の再実行はセッションを通らない。許可を取り消した利用者の保留は承認も通知もしない（#1375）
  if (!(await isStoredUserAllowed(user))) return null;

  const client = await hermesClient();
  const result: AutoRegisterResult = { memories: [], skills: [], leftMemories: null, leftSkills: null };
  const leftIds: { memory: string[]; skill: string[] } = { memory: [], skill: [] };

  try {
    const pending = await client.pendingMemories();
    for (const memory of pending) {
      const key = `memory:${memory.id}`;
      if (user.hermesAutoRegister && !store.settled.has(key)) {
        const decision = memoryAutoDecision(memory);
        if (decision.auto) {
          try {
            await client.approveMemory(memory.id);
            result.memories.push(memoryTitle(memory));
            continue;
          } catch (error) {
            console.warn("[aide-bot] 記憶の自動承認に失敗した", error instanceof Error ? error.message : error);
          }
        }
        store.settled.add(key);
      }
      leftIds.memory.push(memory.id);
    }
    result.leftMemories = leftIds.memory.length;
  } catch (error) {
    console.warn("[aide-bot] 記憶の確認待ちを取れなかった（自動登録）", error instanceof Error ? error.message : error);
  }

  try {
    // 差分は要らない（判定は操作の中身で行う）。差分を頼むと保留ごとにHermesのセッションができる
    const pending = await client.pendingSkills(undefined, { withDiff: false });
    for (const skill of pending) {
      const key = `skill:${skill.id}`;
      if (user.hermesAutoRegister && !store.settled.has(key)) {
        const decision = skillAutoDecision(skill);
        if (decision.auto) {
          try {
            await client.approveSkill(skill.id);
            result.skills.push(skillTitle(skill));
            continue;
          } catch (error) {
            console.warn("[aide-bot] スキルの自動承認に失敗した", error instanceof Error ? error.message : error);
          }
        }
        store.settled.add(key);
      }
      leftIds.skill.push(skill.id);
    }
    result.leftSkills = leftIds.skill.length;
  } catch (error) {
    console.warn("[aide-bot] スキルの確認待ちを取れなかった（自動登録）", error instanceof Error ? error.message : error);
  }

  if (result.memories.length + result.skills.length > 0) {
    console.info(`[aide-bot] 記憶${result.memories.length}件・スキル${result.skills.length}件を自動で登録した`);
  }
  await notify(userId, result, leftIds);
  return result;
}

async function notify(userId: string, result: AutoRegisterResult, leftIds: { memory: string[]; skill: string[] }): Promise<void> {
  const newMemoryLeft = leftIds.memory.filter((id) => !store.notified.has(`memory:${id}`));
  const newSkillLeft = leftIds.skill.filter((id) => !store.notified.has(`skill:${id}`));
  for (const id of newMemoryLeft) store.notified.add(`memory:${id}`);
  for (const id of newSkillLeft) store.notified.add(`skill:${id}`);

  await send(userId, "hermes-memory", result.memories.length > 0 ? { ...autoRegisteredNotice("memory", result.memories), url: "/memory", tag: "hermes-memory-saved" } : null);
  await send(userId, "hermes-skill", result.skills.length > 0 ? { ...autoRegisteredNotice("skill", result.skills), url: "/skills", tag: "hermes-skill-saved" } : null);
  await send(
    userId,
    "hermes-memory",
    newMemoryLeft.length > 0
      ? {
          title: "記憶の確認待ちがあります",
          body: `Hermesが覚えたい内容が${newMemoryLeft.length}件、確認を待っています。`,
          url: "/memory",
          tag: "hermes-memory",
        }
      : null,
  );
  await send(
    userId,
    "hermes-skill",
    newSkillLeft.length > 0
      ? {
          title: "スキルの確認待ちがあります",
          body: `Hermesが作ったスキル案が${newSkillLeft.length}件、確認を待っています。`,
          url: "/skills",
          tag: "hermes-skill",
        }
      : null,
  );
}

async function send(
  userId: string,
  kind: "hermes-memory" | "hermes-skill",
  payload: { title: string; body: string; url: string; tag: string } | null,
): Promise<void> {
  if (!payload) return;
  try {
    if (!(await isPushKindEnabled(userId, kind))) return;
    await sendPushToUser(userId, payload);
  } catch (error) {
    console.error("[aide-bot] 記憶・スキルの通知を送れなかった", error instanceof Error ? error.message : error);
  }
}

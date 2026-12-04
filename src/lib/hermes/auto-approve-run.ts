/**
 * 記憶・スキルの自動登録の実行部（#1362）。**Prismaにも `@/` にも触れない**——DB・ブリッジ・Pushは `AutoRegisterDeps` で受け取る
 * （承認を抑える条件と通知の回数をテストするため。#1373）。配線は `auto-approve.ts`。
 */

import { autoRegisteredNotice, memoryAutoDecision, skillAutoDecision } from "./auto-approve-core.ts";
import { memoryTitle, type PendingMemory } from "./memory-core.ts";
import { isProfileOwner } from "./profile-owner-core.ts";
import { skillTitle, type PendingSkill } from "./skill-core.ts";

export interface AutoRegisterResult {
  /** 自動で保存した記憶・登録したスキルの見出し。 */
  memories: string[];
  skills: string[];
  /** 確認カードに残った件数（取れなかった側は null）。 */
  leftMemories: number | null;
  leftSkills: number | null;
}

export interface AutoRegisterState {
  /** 確認待ちを知らせ済みの保留id（同じ保留を何度も知らせない。プロセス内。再起動で1回だけ知らせ直す）。 */
  notified: Set<string>;
  /**
   * 判定で確認待ちに回した・承認に失敗した保留id。cronのたびに承認をやり直さない（Hermesが断った保留は消えずに残るため）。
   * 「自動登録がオフ」で回したものは入れない（オンに戻したら判定し直す）。保留は7日で消えるので、プロセス内で持つだけ。
   */
  settled: Set<string>;
}

export interface AutoRegisterUser {
  supabaseUserId: string;
  email: string | null;
  hermesAutoRegister: boolean;
}

export interface AutoRegisterClient {
  pendingMemories(): Promise<PendingMemory[]>;
  approveMemory(id: string): Promise<unknown>;
  pendingSkills(sessionId: undefined, options: { withDiff: boolean }): Promise<PendingSkill[]>;
  approveSkill(id: string): Promise<unknown>;
}

export type AutoRegisterPushKind = "hermes-memory" | "hermes-skill";

export interface AutoRegisterPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface AutoRegisterDeps {
  profileOwnerEmail: string | undefined;
  findUser(userId: string): Promise<AutoRegisterUser | null>;
  isAllowed(user: AutoRegisterUser): Promise<boolean>;
  client(): Promise<AutoRegisterClient>;
  isPushKindEnabled(userId: string, kind: AutoRegisterPushKind): Promise<boolean>;
  sendPush(userId: string, payload: AutoRegisterPayload): Promise<unknown>;
}

/** profileの持ち主の確認待ちを1回処理する。持ち主でない・利用の許可が確認できないときは何もしない（null）。 */
export async function runAutoRegister(
  userId: string,
  deps: AutoRegisterDeps,
  state: AutoRegisterState,
): Promise<AutoRegisterResult | null> {
  const user = await deps.findUser(userId);
  if (!user || !isProfileOwner(deps.profileOwnerEmail, user.email)) return null;
  // cron・90秒後の再実行はセッションを通らない。許可を取り消した利用者の保留は承認も通知もしない（#1375）
  if (!(await deps.isAllowed(user))) return null;

  const client = await deps.client();
  const result: AutoRegisterResult = { memories: [], skills: [], leftMemories: null, leftSkills: null };
  const leftIds: { memory: string[]; skill: string[] } = { memory: [], skill: [] };

  try {
    const pending = await client.pendingMemories();
    for (const memory of pending) {
      const key = `memory:${memory.id}`;
      if (user.hermesAutoRegister && !state.settled.has(key)) {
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
        state.settled.add(key);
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
      if (user.hermesAutoRegister && !state.settled.has(key)) {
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
        state.settled.add(key);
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
  await notify(userId, result, leftIds, deps, state);
  return result;
}

async function notify(
  userId: string,
  result: AutoRegisterResult,
  leftIds: { memory: string[]; skill: string[] },
  deps: AutoRegisterDeps,
  state: AutoRegisterState,
): Promise<void> {
  const newMemoryLeft = leftIds.memory.filter((id) => !state.notified.has(`memory:${id}`));
  const newSkillLeft = leftIds.skill.filter((id) => !state.notified.has(`skill:${id}`));
  for (const id of newMemoryLeft) state.notified.add(`memory:${id}`);
  for (const id of newSkillLeft) state.notified.add(`skill:${id}`);

  await send(deps, userId, "hermes-memory", result.memories.length > 0 ? { ...autoRegisteredNotice("memory", result.memories), url: "/memory", tag: "hermes-memory-saved" } : null);
  await send(deps, userId, "hermes-skill", result.skills.length > 0 ? { ...autoRegisteredNotice("skill", result.skills), url: "/skills", tag: "hermes-skill-saved" } : null);
  await send(
    deps,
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
    deps,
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
  deps: AutoRegisterDeps,
  userId: string,
  kind: AutoRegisterPushKind,
  payload: AutoRegisterPayload | null,
): Promise<void> {
  if (!payload) return;
  try {
    if (!(await deps.isPushKindEnabled(userId, kind))) return;
    await deps.sendPush(userId, payload);
  } catch (error) {
    console.error("[aide-bot] 記憶・スキルの通知を送れなかった", error instanceof Error ? error.message : error);
  }
}

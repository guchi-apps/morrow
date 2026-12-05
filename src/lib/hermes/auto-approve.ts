import { isStoredUserAllowed } from "@/lib/access/client";
import { db } from "@/lib/db";
import { isPushKindEnabled } from "@/lib/push/kinds-server";
import { sendPushToUser } from "@/lib/push/subscriptions";

import { PAGE_WAIT_MS, settlesWithin } from "./auto-approve-core";
import { runAutoRegister, type AutoRegisterDeps, type AutoRegisterResult, type AutoRegisterState } from "./auto-approve-run";
import { hermesClient } from "./client";

export type { AutoRegisterResult };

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

type Store = AutoRegisterState & {
  running: Map<string, Promise<AutoRegisterResult | null>>;
  followUps: Map<string, ReturnType<typeof setTimeout>>;
};

const store: Store = ((globalThis as { __hermesAutoRegister?: Store }).__hermesAutoRegister ??= {
  running: new Map(),
  notified: new Set(),
  settled: new Set(),
  followUps: new Map(),
});

function deps(): AutoRegisterDeps {
  return {
    profileOwnerEmail: process.env.HERMES_PROFILE_OWNER_EMAIL,
    findUser: (userId) =>
      db.user.findUnique({ where: { id: userId }, select: { supabaseUserId: true, email: true, hermesAutoRegister: true } }),
    isAllowed: isStoredUserAllowed,
    client: hermesClient,
    isPushKindEnabled,
    sendPush: sendPushToUser,
  };
}

/**
 * profileの持ち主について、確認待ちを1回処理する。持ち主でない・利用の許可が確認できないときは何もしない（null）。
 * 同じ利用者で走っている回があれば、その結果を共有する。失敗は投げない（ログだけ）。
 */
export function autoRegisterPending(userId: string): Promise<AutoRegisterResult | null> {
  const running = store.running.get(userId);
  if (running) return running;
  const task = runAutoRegister(userId, deps(), store)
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

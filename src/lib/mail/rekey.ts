import { db } from "@/lib/db";
import { rekeyMailDismissal } from "@/lib/pending/dismissal";

/**
 * フォルダを移してIDが変わったメールの控えを、今のIDへ付け替える（#1417）。**サーバー専用。**
 * 紐づけ（`MailLink`）のほか、同じメールの画面・会話で読む控えも一緒に動かす（古いIDのままだと今のIDの画面から消える）。
 * 要約・分析（`MailListSummary`・`MailAnalysisResult`）はアーカイブで消すキャッシュなので動かさない。
 * 付け替え先に同じ鍵の行があるときは、古い行を消す。
 */

/** Prismaの一意制約違反。 */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

type Movable = {
  findMany(args: { where: { userId: string; messageId: string }; select: { id: true } }): PromiseLike<{ id: string }[]>;
  update(args: { where: { id: string }; data: { messageId: string } }): PromiseLike<unknown>;
  delete(args: { where: { id: string } }): PromiseLike<unknown>;
};

async function moveRows(table: Movable, userId: string, from: string, to: string): Promise<void> {
  const rows = await table.findMany({ where: { userId, messageId: from }, select: { id: true } });
  for (const { id } of rows) {
    try {
      await table.update({ where: { id }, data: { messageId: to } });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      await table.delete({ where: { id } });
    }
  }
}

/** 失敗しても本筋（メールを返す）は止めない。次の問い合わせでやり直される。 */
export async function rekeyMessageId(userId: string, from: string, to: string): Promise<void> {
  try {
    const tables = [db.mailFlowRecord, db.mailSubscriptionLink, db.mailFeedback, db.mailTriage, db.mailArchiveLog] as unknown as Movable[];
    for (const table of tables) await moveRows(table, userId, from, to);
    await rekeyMailDismissal(userId, from, to);
    await db.hermesSession.updateMany({ where: { userId, mailMessageId: from }, data: { mailMessageId: to } });
    await db.chatTurnMark.updateMany({ where: { userId, mailMessageId: from }, data: { mailMessageId: to } });
    // 紐づけは最後。途中で失敗しても古いIDが残り、次の問い合わせで続きから付け替える
    await moveRows(db.mailLink as unknown as Movable, userId, from, to);
  } catch (error) {
    console.error("[aide-bot] 移動したメールの控えの付け替えに失敗した", error instanceof Error ? error.name : error);
  }
}

import { NextResponse } from "next/server";

import { decideAccess, isAccessUnavailable } from "@/lib/access/client";
import { hasValidBearer } from "@/lib/bearer-auth";
import { db } from "@/lib/db";
import { getMail, type MailUser } from "@/lib/mail/aide-client";
import { forgetMailBodies } from "@/lib/mail/body-cache";
import { isMailOwner } from "@/lib/mail/contract";
import { fillRfcMessageId } from "@/lib/mail/link";
import { LINK_TARGET_ID_LIMIT } from "@/lib/mail/link-core";
import { collectLinkedMails, LINKED_MAIL_MAX, parseLinkedQuery, type LinkedMail } from "@/lib/mail/linked-core";
import { rekeyMessageId } from "@/lib/mail/rekey";
import { sharedTokenOrEnv } from "@/lib/shared-token";

/**
 * 予定・移動に紐づけたメールをYoteiFlowへ返す（#1417・yoteiflow#1843）。**読み取りだけ。**
 *
 * `GET /api/mail/linked?owner=<利用者のメール>&kind=event|travel&targetId=<id>`
 *
 * - ログインを通さず、`Authorization: Bearer <YOTEIFLOW_MAIL_LINKS_TOKEN>` で守る（ほかの口と共用しない）。未設定は503、不一致は401
 * - `owner` の利用者の紐づけだけを返す。利用を取り消された利用者・該当なし・保存できない長さの `targetId` は空
 * - 利用の許可を確かめられない回は502。503にするとYoteiFlowは「まだ使えない構成」とみなし、紐づけ無しと同じ表示にする
 * - 件名・差出人は応答に載せるだけで、保存もログ出力もしない。紐づけの正は `MailLink` のまま
 */

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const TOKEN_NAME = "YOTEIFLOW_MAIL_LINKS_TOKEN";

function respond(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

const ok = (mails: LinkedMail[]) => respond({ ok: true, mails });

export async function GET(request: Request) {
  const expected = await sharedTokenOrEnv(TOKEN_NAME, process.env.YOTEIFLOW_MAIL_LINKS_TOKEN || undefined);
  if (!expected) return respond({ ok: false, error: "unconfigured" }, 503);
  if (!hasValidBearer(request.headers.get("authorization"), expected)) return respond({ ok: false, error: "unauthorized" }, 401);

  const query = parseLinkedQuery(new URL(request.url).searchParams);
  if (!query) return respond({ ok: false, error: "invalid_request" }, 400);

  if (query.targetId.length > LINK_TARGET_ID_LIMIT) return ok([]);

  try {
    // 照合順序が大文字小文字を区別しなくても、`isMailOwner()` で確かめ直す
    const candidates = await db.user.findMany({ where: { email: query.owner }, select: { id: true, email: true, supabaseUserId: true } });
    const user = candidates.find((row) => isMailOwner(query.owner, row.email));
    if (!user?.email) return ok([]);

    // セッションの無い経路なので、保存済みの利用者で許可を確かめる。確かめられない回を「紐づけなし」にしない
    const access = await decideAccess({ sub: user.supabaseUserId, email: user.email, emailVerified: true });
    if (isAccessUnavailable(access)) return respond({ ok: false, error: "unavailable" }, 502);
    if (!access.allowed) return ok([]);

    const links = await db.mailLink.findMany({
      where: { userId: user.id, kind: query.kind, targetId: query.targetId },
      orderBy: { createdAt: "desc" },
      take: LINKED_MAIL_MAX,
      select: { messageId: true, rfcMessageId: true },
    });

    const mailUser: MailUser = { id: user.id, email: user.email };
    const mails = await collectLinkedMails(links, async (link, signal) => {
      const result = await getMail(mailUser, link.messageId, { rfcMessageId: link.rfcMessageId, signal });
      if (!result.ok) return { ok: false, kind: result.kind };
      const { id, subject, from, receivedAt, rfcMessageId } = result.value.message;
      if (!link.rfcMessageId) await fillRfcMessageId(mailUser.id, link.messageId, rfcMessageId);
      // 別のメールへ付け替えないよう、`Message-ID` が一致するときだけ今のIDへ移す
      const moved = id !== link.messageId && link.rfcMessageId !== null && rfcMessageId === link.rfcMessageId;
      if (moved) {
        await rekeyMessageId(mailUser.id, link.messageId, id);
        forgetMailBodies(mailUser.id, [link.messageId]);
      }
      return { ok: true, id: moved ? id : link.messageId, subject, from, receivedAt };
    });
    return ok(mails);
  } catch (error) {
    console.error("[aide-bot] 紐づけたメールの取得に失敗した", error instanceof Error ? error.name : error);
    return respond({ ok: false, error: "failed" }, 500);
  }
}

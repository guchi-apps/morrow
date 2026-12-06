import { NextResponse } from "next/server";

import { decideAccess, isAccessUnavailable } from "@/lib/access/client";
import { db } from "@/lib/db";
import { verifyWidgetToken } from "@/lib/widget/token";

export const WIDGET_NO_STORE = { "Cache-Control": "no-store" };

/**
 * ウィジェット用トークン（`Authorization: Bearer …`）で呼ばれる口の認証と許可判定（#1482・#1491）。
 * 通れば利用者、通らなければそのまま返す応答。401＝トークン不正・期限切れ・利用者なし／403＝許可されていない／
 * 503＝許可を確認できなかった（拒否ではない。#537）。`/api/*` はmiddlewareが素通しにするので、各口で必ずこれを通す。
 */
export async function authorizeWidgetRequest(request: Request) {
  const bearer = request.headers.get("authorization");
  const token = bearer?.startsWith("Bearer ") ? bearer.slice("Bearer ".length) : "";
  const verified = token ? verifyWidgetToken(token) : null;
  if (!verified) {
    return { response: NextResponse.json({ error: "unauthorized" }, { status: 401, headers: WIDGET_NO_STORE }) } as const;
  }

  const user = await db.user.findUnique({ where: { id: verified.userId } });
  if (!user?.email) {
    return { response: NextResponse.json({ error: "unauthorized" }, { status: 401, headers: WIDGET_NO_STORE }) } as const;
  }
  // 許可の取り消しは毎回ここで効く。「確認できなかった」は拒否と分ける（取り消しと取り違えて控えを消さない）
  const decision = await decideAccess({ sub: user.supabaseUserId, email: user.email, emailVerified: true });
  if (isAccessUnavailable(decision)) {
    return { response: NextResponse.json({ error: "access_unavailable" }, { status: 503, headers: WIDGET_NO_STORE }) } as const;
  }
  if (!decision.allowed) {
    return { response: NextResponse.json({ error: "forbidden" }, { status: 403, headers: WIDGET_NO_STORE }) } as const;
  }
  return { user } as const;
}

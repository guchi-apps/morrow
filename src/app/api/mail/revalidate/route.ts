import { NextResponse, type NextRequest } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { parseAccountFilter } from "@/lib/mail/account-filter";
import { listMailForPage } from "@/lib/mail/aide-client";
import { isMailViewKey } from "@/lib/mail/contract";

/**
 * 古いキャッシュを出した一覧の画面（`/mail`）が、取り直しの完了を待つ口（#1389）。
 * 返すのは終わったかどうかだけで、画面は続けて `router.refresh()` する。持ち主の照合は `listMail()` の中。
 */

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const viewParam = params.get("view");
  const view = isMailViewKey(viewParam) ? viewParam : "inbox";
  const filter = parseAccountFilter(params.get("acct"));
  const result = await listMailForPage(user, { view, labelId: null, filter, q: "", pageToken: null }, { waitFresh: true });
  return NextResponse.json({ ok: result.ok });
}

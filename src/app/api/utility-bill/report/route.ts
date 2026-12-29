import { NextResponse } from "next/server";

import { decideAccess, isAccessUnavailable } from "@/lib/access/client";
import { hasValidBearer } from "@/lib/bearer-auth";
import { db } from "@/lib/db";
import { isProfileOwner } from "@/lib/hermes/profile-owner-core";
import { readJsonObject } from "@/lib/json-body";
import { sharedTokenOrEnv } from "@/lib/shared-token";
import { handleUtilityBillReport } from "@/lib/utility-bill/report";
import { UTILITY_BILL_REPORT_TOKEN, parseReportBody } from "@/lib/utility-bill/report-core";

/**
 * 電気・ガスの請求の自動取込の結果の受け口（#1855）。subpcの定期実行が、実行のたびに叩く。
 * 本文と応答の契約は `docs/utility-bill-report.md`。
 *
 * ログインを通さない公開経路で、認証は共有トークンのBearerだけ（未設定・不一致は401）。
 * 受け取り先は `HERMES_PROFILE_OWNER_EMAIL` の利用者で、許可（#513）も確かめる。
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function respond(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const expected = await sharedTokenOrEnv(UTILITY_BILL_REPORT_TOKEN, process.env[UTILITY_BILL_REPORT_TOKEN] || undefined);
  if (!expected || !hasValidBearer(request.headers.get("authorization"), expected)) {
    return respond({ ok: false, error: "unauthorized" }, 401);
  }

  const raw = await readJsonObject(request);
  const report = raw ? parseReportBody(raw, new Date()) : null;
  if (!report) return respond({ ok: false, error: "invalid_request" }, 400);

  const candidates = await db.user.findMany({ select: { id: true, email: true, supabaseUserId: true } });
  const user = candidates.find((row) => isProfileOwner(process.env.HERMES_PROFILE_OWNER_EMAIL, row.email));
  if (!user?.email) return respond({ ok: false, error: "no_recipient" }, 404);

  const access = await decideAccess({ sub: user.supabaseUserId, email: user.email, emailVerified: true });
  if (isAccessUnavailable(access)) return respond({ ok: false, error: "unavailable" }, 503);
  if (!access.allowed) return respond({ ok: false, error: "forbidden" }, 403);

  try {
    const notified = await handleUtilityBillReport(user.id, report);
    return respond({ ok: true, notified });
  } catch (error) {
    console.error("[aide-bot] 電気・ガスの取込の報告を処理できなかった", error instanceof Error ? error.message : error);
    return respond({ ok: false, error: "failed" }, 502);
  }
}

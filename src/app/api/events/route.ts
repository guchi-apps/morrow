import { NextResponse, after } from "next/server";

import { decideAccess, isAccessUnavailable } from "@/lib/access/client";
import { hasValidBearer } from "@/lib/bearer-auth";
import { db } from "@/lib/db";
import { isProfileOwner } from "@/lib/hermes/profile-owner-core";
import { readJsonObject } from "@/lib/json-body";
import { sendPushImmediately } from "@/lib/push/subscriptions";
import { flushHeld, recordActivityEvent } from "@/lib/secretary/events";
import { checkWorkApplications } from "@/lib/secretary/work-check";
import { EVENT_SOURCE_TOKENS, isEventSource, parseEventBody, type EventSource } from "@/lib/secretary/events-core";
import { sharedTokenOrEnv } from "@/lib/shared-token";

/**
 * 出来事の受け口（#1555）。他アプリ（いまはYoteiFlowの活動記録）の「活動の開始・終了」を受け取る。**記録するだけで書き込みはしない。**
 *
 * `POST /api/events`　本文は `{ source, type, eventId, occurredAt, ref }` だけ。`type` は許可した一覧のみ。
 *
 * - ログインを通さない公開経路。`/api/*` はmiddlewareが素通しにするので、認証はここの `Authorization: Bearer` だけ
 * - **送り元ごとに別の共有トークン**（`EVENT_SOURCE_TOKENS`。issue-deckの共有トークン）。未設定・不一致は401で、
 *   未設定なのか値の違いなのかは返さない。本文の `source` は、通ったトークンの送り元と一致しなければ401
 * - 受け取り先の利用者はHermes profileの持ち主（`HERMES_PROFILE_OWNER_EMAIL`。1人運用の前提）。許可（#513）も確かめ、
 *   確かめられない回は503（送り元が再送できる）、許可されていなければ403
 * - 同じ `source`＋`eventId` は1回分（`duplicate: true`で200）。件名・題名・本文は保存しない（`ref.name` は読み捨てる）
 */

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function respond(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** `Authorization` が通る送り元。どれも通らなければnull。 */
async function authenticatedSource(header: string | null): Promise<EventSource | null> {
  for (const source of Object.keys(EVENT_SOURCE_TOKENS)) {
    if (!isEventSource(source)) continue;
    const name = EVENT_SOURCE_TOKENS[source];
    const expected = await sharedTokenOrEnv(name, process.env[name] || undefined);
    if (expected && hasValidBearer(header, expected)) return source;
  }
  return null;
}

export async function POST(request: Request) {
  const source = await authenticatedSource(request.headers.get("authorization"));
  if (!source) return respond({ ok: false, error: "unauthorized" }, 401);

  const raw = await readJsonObject(request);
  if (!raw) return respond({ ok: false, error: "invalid_request" }, 400);
  if (raw.source !== source) return respond({ ok: false, error: "unauthorized" }, 401);

  const event = parseEventBody(raw, new Date());
  if (!event) return respond({ ok: false, error: "invalid_request" }, 400);

  const candidates = await db.user.findMany({ select: { id: true, email: true, supabaseUserId: true } });
  const user = candidates.find((row) => isProfileOwner(process.env.HERMES_PROFILE_OWNER_EMAIL, row.email));
  if (!user?.email) return respond({ ok: false, error: "no_recipient" }, 404);

  // セッションの無い経路なので、保存済みの利用者で許可を確かめる（#246）
  const access = await decideAccess({ sub: user.supabaseUserId, email: user.email, emailVerified: true });
  if (isAccessUnavailable(access)) return respond({ ok: false, error: "unavailable" }, 503);
  if (!access.allowed) return respond({ ok: false, error: "forbidden" }, 403);

  const result = await recordActivityEvent(user.id, event);

  // 睡眠が終わった（または睡眠でない活動が始まった）なら、保留した通知をまとめて届ける。睡眠中なら何もしない
  after(async () => {
    try {
      await flushHeld(user.id, sendPushImmediately);
    } catch (error) {
      console.error("[aide-bot] 保留した通知のまとめ送信に失敗した", error instanceof Error ? error.message : error);
    }
  });

  // 仕事の開始なら、出張・年休の申請漏れを確かめる（#1556）。再送（重複）では確かめない。見つけたときだけ知らせる
  if (result === "created" && event.isWork && event.type === "activity.started") {
    after(async () => {
      await checkWorkApplications(user.id);
    });
  }

  return respond({ ok: true, duplicate: result === "duplicate" });
}

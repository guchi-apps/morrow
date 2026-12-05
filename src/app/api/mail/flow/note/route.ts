import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth-user";
import { readJsonObject } from "@/lib/json-body";
import { scheduleCandidates } from "@/lib/mail/link";
import { normalizeLinkTarget } from "@/lib/mail/link-core";
import { connectedServerFor } from "@/lib/mcp/direct-call";
import { readScheduleNote } from "@/lib/note/server";

/**
 * メールの提案「メモに残す」（#1435）のシートが読む口。**書き込みは `/api/mail/flow/apply`。**
 * - GET `?date=YYYY-MM-DD`: 書き込み先に選べる予定・移動（前後の期間＋指定の日）
 * - POST `{ kind, targetId, calendarId, title }`: その予定・移動の今のメモ（idをURL・ログに残さないためPOST）
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });

  const date = new URL(request.url).searchParams.get("date");
  const [around, dated] = await Promise.all([
    scheduleCandidates(user.id),
    date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? scheduleCandidates(user.id, date) : Promise.resolve([]),
  ]);
  if (around === null || dated === null) return NextResponse.json({ error: "予定・移動を取得できませんでした。" }, { status: 502 });
  const targets = new Map([...dated, ...around].map((c) => [`${c.kind}\n${c.targetId}`, c]));
  return NextResponse.json({ targets: [...targets.values()].sort((a, b) => (a.dateText ?? "").localeCompare(b.dateText ?? "") || (a.time ?? "").localeCompare(b.time ?? "")) });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "ログインが必要です。" }, { status: 401 });

  const body = await readJsonObject(request);
  const target = normalizeLinkTarget(body);
  if (!target || target.kind === "task") return NextResponse.json({ error: "書き込み先の指定が不正です。" }, { status: 400 });

  const server = await connectedServerFor(user.id, "aide");
  if (!server) return NextResponse.json({ error: "AIDEが接続されていません。設定の接続から繋いでください。" }, { status: 503 });
  const read = await readScheduleNote(server, { kind: target.kind, targetId: target.targetId, calendarId: target.calendarId });
  if (!read.ok) return NextResponse.json({ error: `今のメモを読めませんでした${read.reason ? `（${read.reason}）` : ""}。` }, { status: 502 });
  return NextResponse.json({ note: read.note });
}

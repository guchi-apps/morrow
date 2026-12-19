import { NextResponse } from "next/server";

import { denyUnlessProfileOwner } from "@/lib/hermes/profile-owner";
import { hermesClient } from "@/lib/hermes/client";
import { HermesError } from "@/lib/hermes/client-core";
import { describeHermesError } from "@/lib/hermes/errors";
import { SKILL_NAME_PATTERN } from "@/lib/hermes/skill-core";

/** 登録済みスキルの本文（#1742。読むだけ）と削除（#1154）。同梱スキルの削除はブリッジが断る（`skill_rejected`）。 */

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ name: string }> }) {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;

  const { name } = await context.params;
  if (!SKILL_NAME_PATTERN.test(name)) return NextResponse.json({ error: "スキル名の形が正しくありません。" }, { status: 400 });

  try {
    return NextResponse.json(await (await hermesClient()).installedSkillContent(name), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const kind = error instanceof HermesError ? error.kind : "unreachable";
    console.warn(`[hermes] スキル本文の取得に失敗（${kind}）`, error instanceof Error ? error.message : String(error));
    const failure = describeHermesError(kind);
    return NextResponse.json({ error: failure.message, kind: failure.kind }, { status: failure.status });
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ name: string }> }) {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;

  const { name } = await context.params;
  if (!SKILL_NAME_PATTERN.test(name)) return NextResponse.json({ error: "スキル名の形が正しくありません。" }, { status: 400 });

  try {
    await (await hermesClient()).deleteSkill(name);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const kind = error instanceof HermesError ? error.kind : "unreachable";
    console.warn(`[hermes] スキルの削除に失敗（${kind}）`, error instanceof Error ? error.message : String(error));
    const failure = describeHermesError(kind);
    return NextResponse.json({ error: failure.message, kind: failure.kind }, { status: failure.status });
  }
}

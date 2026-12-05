import { db } from "@/lib/db";
import { currentToolName } from "@/lib/hermes/legacy-tool-names";
import { PROPOSAL_LABELS, isHermesProposalTool } from "@/lib/hermes/proposal-core";
import { runStateOf } from "@/lib/hermes/schedule-core";
import { toolLabel } from "@/lib/hermes/tool-labels";

import { dismissedKeys } from "./dismissal";
import { AUTO_ACTION_FAILURE_DAYS, FAILURE_DAYS, dismissalKeys, proposalFailureNote, type PendingFailure } from "./pending-core";

/**
 * 確認待ちの「うまくいかなかった」（#1422）。**サーバー専用。** Hermes profileの持ち主だけが呼ぶ。
 * 提案の失敗・結果不明のままの期限切れ（`listProposals()` は24時間しか返さないので直接引く）、最後の回が失敗した定期実行
 * （止まった実行中も `runStateOf()` で失敗に数える）、Hermesの自動の書き込みの失敗。「確認した」の印があるものは出さない。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const chatHref = (sessionId: string) => `/chat?session=${encodeURIComponent(sessionId)}`;

export async function loadFailures(userId: string, now = new Date()): Promise<PendingFailure[]> {
  const since = new Date(now.getTime() - FAILURE_DAYS * DAY_MS);
  const [proposals, schedules, actions] = await Promise.all([
    db.hermesProposal.findMany({
      where: { userId, updatedAt: { gt: since }, OR: [{ status: "failed" }, { status: "expired", outcome: "unknown_expired" }] },
      select: { id: true, tool: true, status: true, outcome: true, sessionId: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
      take: 30,
    }),
    db.hermesSchedule.findMany({
      where: { userId, lastRunAt: { gt: since } },
      select: { id: true, title: true, lastStatus: true, lastRunAt: true, lastError: true },
    }),
    db.hermesActionLog.findMany({
      where: { userId, ok: false, createdAt: { gt: new Date(now.getTime() - AUTO_ACTION_FAILURE_DAYS * DAY_MS) } },
      select: { id: true, tool: true, sessionId: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
  ]);

  const items: PendingFailure[] = [];
  for (const row of proposals) {
    const note = proposalFailureNote(row.status, row.outcome);
    if (!note) continue;
    const tool = currentToolName(row.tool);
    const label = isHermesProposalTool(tool) ? PROPOSAL_LABELS[tool] : "提案";
    items.push({ key: dismissalKeys.proposal(row.id), title: `${label}（チャットの提案）`, note, at: row.updatedAt.toISOString(), href: chatHref(row.sessionId), linkLabel: "会話を開く" });
  }
  for (const row of schedules) {
    const state = runStateOf(row, now);
    if (!row.lastRunAt || state.status !== "failed") continue;
    items.push({
      key: dismissalKeys.schedule(row.id, row.lastRunAt),
      title: `定期実行「${row.title}」`,
      // 理由の文は句点で終わるので、括弧で包まずそのまま出す
      note: state.error ?? "失敗しました",
      at: row.lastRunAt.toISOString(),
      href: "/schedules",
      linkLabel: "定期実行を開く",
    });
  }
  for (const row of actions) {
    items.push({ key: dismissalKeys.action(row.id), title: `${toolLabel(row.tool)}（Hermesの自動実行）`, note: "失敗しました", at: row.createdAt.toISOString(), href: chatHref(row.sessionId), linkLabel: "会話を開く" });
  }

  const dismissed = await dismissedKeys(userId, items.map((item) => item.key));
  return items.filter((item) => !dismissed.has(item.key)).sort((a, b) => b.at.localeCompare(a.at));
}

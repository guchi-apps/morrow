import { parseIssueRepos } from "@/lib/hermes/issue-repos-core";
import { callToolJson, connectedServerFor, McpCallError } from "@/lib/mcp/direct-call";

export type IssueRepos = { ok: true; repos: string[] } | { ok: false; reason: string };

const TTL_MS = 10 * 60 * 1000;
/** 利用者ごとの一覧。成功した回だけ覚える。 */
const cache = new Map<string, { repos: string[]; expiresAt: number }>();

/** Issueの起票先の候補（#1311）。AIDEの `get_dev_status`（読み取り）から取る。 */
export async function issueReposFor(userId: string): Promise<IssueRepos> {
  const hit = cache.get(userId);
  if (hit && hit.expiresAt > Date.now()) return { ok: true, repos: hit.repos };
  try {
    const server = await connectedServerFor(userId, "aide");
    if (!server) return { ok: false, reason: "AIDEに接続していません" };
    const repos = parseIssueRepos(await callToolJson(server, "get_dev_status"));
    if (!repos) return { ok: false, reason: "AIDEからリポジトリの一覧が届きませんでした" };
    cache.set(userId, { repos, expiresAt: Date.now() + TTL_MS });
    return { ok: true, repos };
  } catch (error) {
    console.error("[aide-bot] 起票先のリポジトリ一覧を取れなかった", error instanceof Error ? error.message : error);
    return { ok: false, reason: (error instanceof McpCallError && error.reason) || "AIDEの呼び出しに失敗しました" };
  }
}

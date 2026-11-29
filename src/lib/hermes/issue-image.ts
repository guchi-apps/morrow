import type { TurnImage } from "@/lib/hermes/image-core";
import { issueImageArgs, parseIssueImageResponse } from "@/lib/hermes/issue-image-core";
import { callIssueImageUploadToolJson, connectedServerFor, McpCallError } from "@/lib/mcp/direct-call";

export type IssueImageUpload = { ok: true; urls: string[] } | { ok: false; reason: string };

/**
 * 添付画像をIssueDeckへ保存してURLを返す（#1282）。1枚でも失敗したら全体を失敗にする
 * （画像の欠けたIssueを作らせないため。先に保存できた分は残り、IssueDeck側の掃除の対象になる）。
 * 画像の中身・URLはログに残さない。
 */
export async function uploadIssueImages(userId: string, images: readonly TurnImage[]): Promise<IssueImageUpload> {
  try {
    const server = await connectedServerFor(userId, "aide");
    if (!server) return { ok: false, reason: "AIDEに接続していません" };
    const urls: string[] = [];
    for (const image of images) {
      const input = issueImageArgs(image);
      if (!input.ok) return input;
      const uploaded = parseIssueImageResponse(await callIssueImageUploadToolJson(server, input.args));
      if (!uploaded.ok) return uploaded;
      urls.push(uploaded.url);
    }
    return { ok: true, urls };
  } catch (error) {
    console.error("[aide-bot] Issue用の画像を保存できなかった", error instanceof Error ? error.message : error);
    return { ok: false, reason: (error instanceof McpCallError && error.reason) || "AIDEの呼び出しに失敗しました" };
  }
}

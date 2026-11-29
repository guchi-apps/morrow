import { checkImageBase64, decodedLength, type TurnImage } from "@/lib/hermes/image-core";

/**
 * チャットの添付画像を、起案するIssueに貼れるようIssueDeckの画像置き場へ保存する（#1282。純粋）。
 *
 * - Hermesのモデルは画像を読めても中身のデータを道具へ渡せないので、MorrowのサーバーがAIDEの `upload_issue_image` で保存し、
 *   返ったURLを発言の先頭へ添える。Hermesには `upload_issue_image` を持たせないまま
 * - **保存するのは、利用者が送信前に「Issueに貼る」をオンにした回だけ。** 発言の語からは推測しない（消せない外部への保存のため）
 */

/** 1枚の上限（デコード後のバイト数）。AIDEのMCPの受け口は本文1MBまでで、base64にして収まる大きさ。端末の縮小の目標でもある。 */
export const ISSUE_UPLOAD_MAX_BYTES = 750_000;

/** AIDE `upload_issue_image` の引数。種類は申告ではなく中身の署名で決める。送れない画像は理由を返す。 */
export function issueImageArgs(image: TurnImage): { ok: true; args: { dataBase64: string; mimeType: string } } | { ok: false; reason: string } {
  const checked = checkImageBase64(image.data);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  if (decodedLength(image.data) > ISSUE_UPLOAD_MAX_BYTES) {
    return { ok: false, reason: "画像が大きすぎます。アプリを開き直してから、画像を添付し直してください。" };
  }
  return { ok: true, args: { dataBase64: image.data, mimeType: `image/${checked.type}` } };
}

/** IssueDeckの画像URL。Markdownへそのまま入れるので、この形だけを通す。 */
const ISSUE_IMAGE_URL = /^https:\/\/[A-Za-z0-9.-]+\/api\/issues\/images\/[A-Za-z0-9-]+\.(?:png|jpg|gif|webp)$/;

/** 応答を読む。`uploaded` 以外（`error`・`not_configured` は `isError` が立たないことがある）は失敗として理由を返す。 */
export function parseIssueImageResponse(response: Record<string, unknown>): { ok: true; url: string } | { ok: false; reason: string } {
  const { status, url, reason } = response;
  if (status === "uploaded" && typeof url === "string" && ISSUE_IMAGE_URL.test(url)) return { ok: true, url };
  return { ok: false, reason: typeof reason === "string" && reason !== "" ? reason.slice(0, 200) : "応答を読み取れませんでした。" };
}

/** 発言の先頭へ添える文（`buildPrompt()` の区切りの中。履歴の復元では落ちる）。 */
export function issueImagePrompt(urls: readonly string[]): string {
  return [
    "利用者がこの添付画像をIssueに貼ると指定したので、MorrowがIssueDeckの画像置き場へ保存しました。",
    "この画像についてIssueの起案を提案するとき（morrow_propose_action の tool: create_issue）は、args.body の末尾に次の行を、URLを一字も変えずに入れてください。",
    "起票を頼まれていないのに提案しないでください。",
    ...urls.map((url, index) => `![添付画像${index + 1}](${url})`),
  ].join("\n");
}

export function issueImageNotice(count: number): string {
  return `添付画像${count}枚をIssueDeckへ保存しました（Issueに貼ります）`;
}

export function issueImageFailure(reason: string): string {
  return `画像をIssueDeckへ保存できなかったため、送信を止めました（${reason}）。「Issueに貼る」をオフにすると、画像を貼らずに送れます。`;
}

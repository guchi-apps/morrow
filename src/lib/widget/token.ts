import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/**
 * iOSウィジェット（#1482）が天気を取るためのトークン。
 *
 * ウィジェットは本体アプリと別のプロセスで動き、WKWebViewのCookie（Supabaseのセッション）を使えない。
 * そこでアプリがログイン中に `POST /api/widget/token` で受け取り、キーチェーンの共有グループへ置く。
 * **このトークンで呼べるのは `POST /api/widget/weather`（天気の取得）と `GET /api/widget/places`（登録地点の名前の一覧。#1491）と `GET /api/widget/news`（注目のニュースの見出し。#1527）だけ**（会話・メール・台帳には触れない）。
 *
 * - 状態はDBに持たない（署名つきの `v1.<本文>.<署名>`）。期限は30日で、アプリを開くたびに発行し直す。
 *   個別の失効はできないが、許可の取り消しは天気の取得のたびの判定（`decideAccess()`）で効き、ログアウトでは端末から消す
 * - 署名の鍵は `VAPID_PRIVATE_KEY` から用途専用にHKDFで導く（`native-auth/cipher.ts` と同じ理由で、新しいシークレットを増やさない）。
 *   **未設定なら発行も検証も閉じる**（「未設定なら誰でも通れる」にしない）
 */

const INFO = "morrow-widget-token-v1";
const PREFIX = "v1";
export const WIDGET_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function getKey(): Buffer | null {
  const secret = process.env.VAPID_PRIVATE_KEY;
  if (!secret) return null;
  return Buffer.from(hkdfSync("sha256", secret, "", INFO, 32));
}

/** トークンを発行・検証できる設定か */
export function isWidgetTokenConfigured(): boolean {
  return getKey() !== null;
}

const sign = (key: Buffer, body: string) => createHmac("sha256", key).update(body).digest("base64url");

/** 発行する。鍵が無ければnull */
export function issueWidgetToken(userId: string, now: number = Date.now()): { token: string; expiresAt: number } | null {
  const key = getKey();
  if (!key) return null;
  const expiresAt = now + WIDGET_TOKEN_TTL_MS;
  const body = Buffer.from(JSON.stringify({ u: userId, e: expiresAt })).toString("base64url");
  return { token: `${PREFIX}.${body}.${sign(key, `${PREFIX}.${body}`)}`, expiresAt };
}

/**
 * 利用者の印。ウィジェットが前回の値（控え）を使ってよいか——いまのトークンと同じ利用者のものか——を見るために、
 * 発行の応答と天気の応答の両方へ載せる。利用者のidそのものは出さない（鍵から導く短い値）。
 */
export function widgetOwnerStamp(userId: string): string | null {
  const key = getKey();
  if (!key) return null;
  return createHmac("sha256", key).update(`owner:${userId}`).digest("hex").slice(0, 16);
}

/** 検証する。形・署名・期限のどれかが違う、または鍵が無ければnull */
export function verifyWidgetToken(token: string, now: number = Date.now()): { userId: string } | null {
  const key = getKey();
  if (!key) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) return null;
  const [, body, signature] = parts;

  const expected = Buffer.from(sign(key, `${PREFIX}.${body}`));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;

  try {
    const payload: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf-8"));
    if (typeof payload !== "object" || payload === null) return null;
    const { u, e } = payload as { u?: unknown; e?: unknown };
    if (typeof u !== "string" || u === "" || typeof e !== "number" || !(e > now)) return null;
    return { userId: u };
  } catch {
    return null;
  }
}

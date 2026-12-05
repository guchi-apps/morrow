import { callToolJson, connectedServerFor } from "@/lib/mcp/direct-call";
import { createTtlCache } from "@/lib/ttl-cache";
import { parseChatgptQuota, type ChatgptQuota } from "@/lib/quota/chatgpt-quota-core";

/**
 * ChatGPTサブスクの残り枠をAIDEの `get_service_quotas`（読み取り・scope不要）から取る（#1444）。
 * **モデルは通さない**（`direct-call.ts`）。値はops-dashboardの集約で、Morrowは保存しない。
 *
 * - プロセス内で成功2分・失敗1分覚える（チャット画面は開いたとき・ターンの終わり・戻ったとき・5分ごとに引く）
 * - 同じ利用者の取得が重なったら1本にまとめる
 * - 例外は外へ出さず `failed` にする。未接続は覚えない（繋いだ直後に出したいので）
 */

const OK_TTL_MS = 2 * 60 * 1000;
const FAILED_TTL_MS = 60 * 1000;

const okCache = createTtlCache<ChatgptQuota>(OK_TTL_MS);
const failedCache = createTtlCache<ChatgptQuota>(FAILED_TTL_MS);
const inFlight = new Map<string, Promise<ChatgptQuota>>();

async function load(userId: string): Promise<ChatgptQuota> {
  try {
    const server = await connectedServerFor(userId, "aide");
    if (!server) return { status: "unconnected" };
    return parseChatgptQuota(await callToolJson(server, "get_service_quotas"));
  } catch (error) {
    console.warn("[aide-bot] ChatGPTの残枠を取得できなかった", error instanceof Error ? error.message : error);
    return { status: "failed", reason: "AIDEから残枠を取得できませんでした" };
  }
}

export function chatgptQuota(userId: string): Promise<ChatgptQuota> {
  const hit = okCache.get(userId) ?? failedCache.get(userId);
  if (hit) return Promise.resolve(hit);
  const running = inFlight.get(userId);
  if (running) return running;

  const saveOk = okCache.begin(userId);
  const saveFailed = failedCache.begin(userId);
  const promise = load(userId)
    .then((value) => {
      if (value.status === "ok") saveOk(value);
      else if (value.status === "failed") saveFailed(value);
      return value;
    })
    .finally(() => inFlight.delete(userId));
  inFlight.set(userId, promise);
  return promise;
}

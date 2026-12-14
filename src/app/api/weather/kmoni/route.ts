import { denyUnlessProfileOwner } from "@/lib/hermes/profile-owner";
import type { KmoniFrame } from "@/lib/weather/kmoni-core";
import { kmoniStatic, subscribeKmoni } from "@/lib/weather/kmoni";

/**
 * 強震モニタ（防災科研）の画像を1秒ごとに流すSSE（#1664）。天気画面の地震の欄が開いて見えている間だけ繋ぐ。
 *
 * - **Hermes profileの持ち主だけ**（ログインできる利用者はStatusHubで増やせるため、ログイン必須だけでは本人に絞れない）
 * - 1秒ごとのAPI呼び出しはmiddlewareのSupabaseの往復が毎回かかるので、1本の接続で流す。最長5分で閉じ、画面が繋ぎ直す
 * - イベント: `static`（地図と凡例。最初に1回）・`frame`（`KmoniFrame`。取れなかった回は `ok: false`）
 */

export const dynamic = "force-dynamic";
const STREAM_MS = 5 * 60 * 1000;
export const maxDuration = 330;

export async function GET(request: Request) {
  const denied = await denyUnlessProfileOwner();
  if (denied) return denied;

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };
      let unsubscribe = () => {};
      const timeout = setTimeout(() => cleanup(), STREAM_MS);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timeout);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // 閉じ済み
        }
      };
      request.signal.addEventListener("abort", () => cleanup());

      // 閉じたあとすぐ繋ぎ直さないよう、再接続の間隔を伝える
      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      try {
        send("static", await kmoniStatic());
      } catch (error) {
        send("frame", { ok: false, error: error instanceof Error ? error.message : String(error) } satisfies KmoniFrame);
        cleanup();
        return;
      }
      if (!closed) unsubscribe = subscribeKmoni((frame) => send("frame", frame));
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

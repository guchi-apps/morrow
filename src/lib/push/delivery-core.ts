/**
 * Web PushとAPNsの送信結果の合成（#1717）。DB・通信に触れない純粋な部分。
 */

/** 1つの経路の結果。`failed` は送ろうとして届かなかった端末の数（失効して消した端末・送る端末が無い回は含めない） */
export type Delivery = { delivered: number; failed: number };

/** 全端末への配信が失敗した。再試行したい送信（`throwOnTotalFailure`）にだけ投げる */
export class PushDeliveryError extends Error {
  constructor(failed: number) {
    super(`通知をどの端末へも届けられませんでした（失敗 ${failed} 件）`);
    this.name = "PushDeliveryError";
  }
}

/**
 * 届いた件数を返す。**1台でも届いていれば投げない**（再試行すると届いた端末へ同じ通知が重なる）。
 * 1台も届かず、経路が例外を投げていればその例外を投げる。
 * `throwOnTotalFailure` を付けた送信は、経路が握った送信失敗だけの回も投げる。
 */
export function combineDeliveries(results: PromiseSettledResult<Delivery>[], options: { throwOnTotalFailure?: boolean } = {}): number {
  let delivered = 0;
  let failed = 0;
  let thrown: { reason: unknown } | null = null;
  for (const result of results) {
    if (result.status === "fulfilled") {
      delivered += result.value.delivered;
      failed += result.value.failed;
    } else {
      thrown ??= { reason: result.reason };
    }
  }
  if (delivered > 0) return delivered;
  if (thrown) throw thrown.reason;
  if (options.throwOnTotalFailure && failed > 0) throw new PushDeliveryError(failed);
  return 0;
}

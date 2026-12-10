/**
 * ニュースの詳細の指定 `#a=<id>`（#1269・#1527）の読み書き。
 *
 * `s` は詳細の履歴が何段目か。1段目（一覧のすぐ上）は書かない。詳細を開いたまま次の記事をウィジェットで
 * 押した回だけ2段目以降になる。戻る操作と「進む」操作は、移動の前後の段数でしか見分けられない（#1536）。
 */
export type TopicHash = { id: string; step: number };

export function parseTopicHash(hash: string): TopicHash | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const id = params.get("a");
  if (!id) return null;
  const step = Number(params.get("s"));
  return { id, step: Number.isInteger(step) && step > 1 ? step : 1 };
}

export function topicHash(id: string, step = 1): string {
  return `#a=${encodeURIComponent(id)}${step > 1 ? `&s=${step}` : ""}`;
}

/** 戻る操作で、下に残った前の記事の詳細へ着いたか。一覧へ着いた回と「進む」は偽。 */
export function isBackToPreviousTopic(from: TopicHash | null, to: TopicHash | null): boolean {
  return from !== null && to !== null && to.step < from.step;
}

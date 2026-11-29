/**
 * 話題の画面の時系列（#418）。**Prismaに触れない純粋な関数だけ**（境目は `test/topic-timeline.test.ts` が固定する）。
 *
 * 並びと「取り込み回」の区切りは `createdAt`（初めて取り込んだ時刻）で作る。`fetchedAt` は仕入れ直しで
 * 進むので、見ていない回の区切りに既読の記事が混ざる。未読は `createdAt > seenAt`。
 */

/** 隣り合う記事の取り込み時刻がこの間隔以内なら、同じ回の仕入れとみなす（行ごとのinsertでずれるぶん。仕入れは最短30分間隔）。 */
export const BATCH_GAP_MS = 2 * 60 * 1000;

export type TimelineRowInput = { id: string; createdAt: Date };

/** 取り込み回ひとつ。画面は回ごとの見出しを上端に固定する（#1290）ので、記事は回の中に持つ。 */
export type TimelineBatch<T extends TimelineRowInput> = {
  key: string;
  /** その回でいちばん古い取り込み時刻。 */
  startedAt: Date;
  rows: { row: T; unread: boolean }[];
};

/** 新しい順（同時刻は `id` で固定）に並べ、取り込み回ごとにまとめる。 */
export function buildTimeline<T extends TimelineRowInput>(rows: readonly T[], seenAt: Date | null): TimelineBatch<T>[] {
  const sorted = [...rows].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  // 回の切り分け。新しい順に見て、前の記事との差が間隔を超えたところで新しい回にする。
  const batches: T[][] = [];
  for (const row of sorted) {
    const current = batches[batches.length - 1];
    const previous = current?.[current.length - 1];
    if (current && previous && previous.createdAt.getTime() - row.createdAt.getTime() <= BATCH_GAP_MS) {
      current.push(row);
    } else {
      batches.push([row]);
    }
  }

  const isUnread = (row: T) => seenAt !== null && row.createdAt.getTime() > seenAt.getTime();
  return batches.map((batch) => {
    const oldest = batch[batch.length - 1];
    return {
      key: `batch-${oldest.id}`,
      startedAt: oldest.createdAt,
      rows: batch.map((row) => ({ row, unread: isUnread(row) })),
    };
  });
}

/** 未読（新着）の件数。 */
export function unreadCount(rows: readonly TimelineRowInput[], seenAt: Date | null): number {
  if (seenAt === null) return 0;
  return rows.filter((row) => row.createdAt.getTime() > seenAt.getTime()).length;
}

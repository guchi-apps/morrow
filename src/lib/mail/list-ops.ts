/**
 * 整理操作を、持っている一覧の行へ反映する（#1389。純粋。サーバーのキャッシュと画面の控えで共有する）。
 * 反映できるのは行の中身を直せば済む操作だけ。受信トレイへ戻す・ゴミ箱などは行の増減が分からないので扱わない（捨てて取り直す）。
 */

export type MailListOp = "read" | "unread" | "archive";

export function isMailListOp(action: string): action is MailListOp {
  return action === "read" || action === "unread" || action === "archive";
}

type Row = { id: string; unread: boolean; labelIds: string[] };

function isRow(value: unknown): value is Row {
  const row = value as Partial<Row> | null;
  return typeof row === "object" && row !== null && typeof row.id === "string" && Array.isArray(row.labelIds);
}

/**
 * 行は作り直す（元の行は他の呼び出し側と共有している）。未読ビューは、既読・アーカイブした行を外す。
 * AIDEの未読ビューは `INBOX` かつ `UNREAD`（受信トレイの未読）なので、どちらが外れても行は出ない
 * （根拠は `docs/external-tool-contracts.md`「AIDEのメールAPIの一覧の表示」）。
 */
export function applyMailListOp<T>(rows: T[], view: string, op: MailListOp, ids: ReadonlySet<string>): T[] {
  return rows.flatMap((item) => {
    if (!isRow(item) || !ids.has(item.id)) return [item];
    if ((op === "read" || op === "archive") && view === "unread") return [];
    if (op === "archive") return [{ ...item, labelIds: item.labelIds.filter((label) => label !== "INBOX") }];
    const labelIds = item.labelIds.filter((label) => label !== "UNREAD");
    if (op === "unread") labelIds.push("UNREAD");
    return [{ ...item, unread: op === "unread", labelIds }];
  });
}

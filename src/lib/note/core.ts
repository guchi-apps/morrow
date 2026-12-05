/**
 * 移動・予定のメモ（#1435・guchi-apps/aide#974）のうち、DB・ネットワークに触れない部分。`test/schedule-note.test.ts` が固定する。
 * メールの提案・チャットの確認カードの両方（クライアントを含む）から読むので、依存を持たない。
 */

export type NoteKind = "travel" | "event";
export type NoteMode = "append" | "replace";

/** AIDEが受ける長さ。追記は結合した後の長さがこれを超えると断られる。 */
export const NOTE_LIMITS: Record<NoteKind, number> = { travel: 2000, event: 8000 };

export const NOTE_KIND_LABELS: Record<NoteKind, string> = { travel: "移動", event: "予定" };

/** 改行は残し、ほかの制御文字を落として前後を詰める。文字列でなければ空。 */
export function cleanNote(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .trim();
}

/** 追記した後のメモ（AIDEは改行1つでつなぐ。長さの確認と画面の下見に使う）。 */
export function appendedNote(current: string, addition: string): string {
  return current === "" ? addition : `${current}\n${addition}`;
}

/** 追記しようとする文が、行のまとまりとしてすでに入っているか（追記は冪等でないので二重に足さない）。 */
export function containsNote(current: string, addition: string): boolean {
  const text = cleanNote(addition);
  return text !== "" && `\n${cleanNote(current)}\n`.includes(`\n${text}\n`);
}

export type NoteLine = { text: string; type: "keep" | "del" | "add" };

/** 行単位の差分（最長共通部分列）。確認カードで消える行・増える行を見せる。 */
export function diffNoteLines(before: string, after: string): NoteLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  // 長すぎる入力は全部の入れ替えとして出す（行数の積の表を作らない）
  if (a.length * b.length > 250_000) return [...a.map((text) => ({ text, type: "del" as const })), ...b.map((text) => ({ text, type: "add" as const }))];
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const out: NoteLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ text: a[i]!, type: "keep" });
      i += 1;
      j += 1;
    } else if (i < a.length && (j >= b.length || table[i + 1]![j]! >= table[i]![j + 1]!)) {
      out.push({ text: a[i]!, type: "del" });
      i += 1;
    } else {
      out.push({ text: b[j]!, type: "add" });
      j += 1;
    }
  }
  return out;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function reasonOf(json: Record<string, unknown> | null): string | null {
  const reason = typeof json?.reason === "string" ? json.reason.replace(/\s+/g, " ").trim() : "";
  return reason === "" ? null : reason.slice(0, 120);
}

export type NoteRead = { ok: true; title: string; note: string } | { ok: false; reason: string | null };

/**
 * 読み取り（移動は `get_travel`、予定は `get_event_note`）の応答を読む。失敗は `isError` ではなく `{ok:false}` で返る。
 * メモの欄が読めない回は失敗にする（「メモが無い」と取り違えて置き換えない）。
 */
export function parseNoteRead(kind: NoteKind, json: unknown): NoteRead {
  const top = record(json);
  const body = kind === "travel" ? record(top?.travel) : top;
  if (!top || top.ok !== true || !body || !(typeof body.note === "string" || body.note === null)) return { ok: false, reason: reasonOf(top) };
  const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return { ok: true, title, note: cleanNote(body.note) };
}

export type NoteWrite =
  | { status: "done"; note: string }
  | { status: "failed"; reason: string | null }
  /** 保存されたか分からない。そのまま呼び直さず、読み直して確かめる。 */
  | { status: "unknown" };

/** 追記・置き換え（`append_*_note`・`replace_*_note`）の応答を読む。形が読めない回は「分からない」。 */
export function parseNoteWrite(json: unknown): NoteWrite {
  const top = record(json);
  if (!top) return { status: "unknown" };
  if (top.ok === true && typeof top.note === "string") return { status: "done", note: cleanNote(top.note) };
  if (top.ok === false) {
    if (top.executed === "unknown" || top.kind === "result_unknown") return { status: "unknown" };
    return { status: "failed", reason: reasonOf(top) };
  }
  return { status: "unknown" };
}

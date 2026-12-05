import type { ConnectedServer } from "@/lib/mcp/connections";
import { callToolJson, McpCallError } from "@/lib/mcp/direct-call";
import { MISSING_SCOPE_REASON } from "@/lib/mcp/tool-error";
import { parseNoteRead, type NoteKind, type NoteRead } from "@/lib/note/core";

/** 移動・予定のメモの読み取り（#1435）。**サーバー専用。** メモは予約番号などを含むのでログへ出さない。 */

export type NoteTargetRef = { kind: NoteKind; targetId: string; calendarId: string | null };

export async function readScheduleNote(server: ConnectedServer, target: NoteTargetRef): Promise<NoteRead> {
  try {
    const json =
      target.kind === "travel"
        ? await callToolJson(server, "get_travel", { travelId: target.targetId })
        : await callToolJson(server, "get_event_note", { eventId: target.targetId, calendarId: target.calendarId });
    return parseNoteRead(target.kind, json);
  } catch (error) {
    console.error("[aide-bot] メモを読めなかった", error instanceof Error ? error.name : error);
    // 接続の許可（scope）不足は待っても直らないので、繋ぎ直しを案内する
    return { ok: false, reason: error instanceof McpCallError && error.reason === MISSING_SCOPE_REASON ? MISSING_SCOPE_REASON : null };
  }
}

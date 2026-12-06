/**
 * チャットの活動記録カード（#1466）のうち、DB・ネットワークに触れない部分。`test/activity-card.test.ts` が固定する。
 * クライアントのカードからもimportするので、Prisma・AIDEの呼び出しを持ち込まない。
 *
 * Hermesは就寝などの一言に `morrow_propose_action` の `tool: "show_activity_card"` でカードを呼ぶだけで、
 * 開始・終了は利用者がボタンを押したときにMorrowのサーバーがAIDEを呼ぶ。**確認待ちの提案ではない**
 * （保存・通知・件数のどれにも入れない）。
 */

export const ACTIVITY_CARD_TOOL = "show_activity_card";

/** Hermesが添える手掛かり。`suggest` は先頭に出す項目名、`action` は発言がどちらの向きか。 */
export type ActivityCardRequest = { suggest: string | null; action: "start" | "stop" };

export type RunningActivity = { title: string; startedAt: string; startedAtLocal: string | null };
export type ActivityPreset = { id: string; name: string };
export type ActivityStatus = { running: RunningActivity | null; presets: ActivityPreset[] };

const NAME_LIMIT = 100;
const IDEMPOTENCY_KEY = /^\S{8,191}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const flat = value.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  return flat === "" ? null : flat.slice(0, NAME_LIMIT);
}

/** ストリームの `tool.start` がカードの呼び出しなら読む。それ以外（ふつうの提案を含む）は null。 */
export function parseActivityCardEvent(name: unknown, rawArgs: unknown): ActivityCardRequest | null {
  if (typeof name !== "string" || !/(^|_)morrow_propose_action$/.test(name)) return null;
  const top = asRecord(rawArgs);
  if (!top || top.tool !== ACTIVITY_CARD_TOOL) return null;
  const args = asRecord(top.args) ?? {};
  return { suggest: text(args.suggest), action: args.action === "stop" ? "stop" : "start" };
}

/** `get_activity_status` の応答（`docs/external-tool-contracts.md`）。形が違えば null（「記録していない」と混ぜない）。 */
export function parseActivityStatus(response: unknown): ActivityStatus | null {
  const record = asRecord(response);
  if (!record || record.ok !== true || !("running" in record) || !Array.isArray(record.presets)) return null;
  let running: RunningActivity | null = null;
  if (record.running !== null) {
    const raw = asRecord(record.running);
    const title = raw && typeof raw.title === "string" ? raw.title : "";
    const startedAt = raw && typeof raw.startedAt === "string" ? raw.startedAt : "";
    if (!raw || title === "" || startedAt === "") return null;
    // `title`・`startedAt` は停止・切り替えの照合にそのまま渡すので、整形しない
    running = { title, startedAt, startedAtLocal: typeof raw.startedAtLocal === "string" ? raw.startedAtLocal : null };
  }
  const presets = record.presets.flatMap((item) => {
    const preset = asRecord(item);
    const name = preset ? text(preset.name) : null;
    return preset && typeof preset.id === "string" && preset.id !== "" && name ? [{ id: preset.id, name }] : [];
  });
  return { running, presets };
}

/** 手掛かりに合う登録済みの項目。同じ名前を優先し、無ければ片方がもう片方を含むもの（「お風呂」と「風呂」）。 */
export function matchPreset(suggest: string | null, presets: ActivityPreset[]): ActivityPreset | null {
  if (!suggest) return null;
  return (
    presets.find((preset) => preset.name === suggest) ??
    presets.find((preset) => preset.name.includes(suggest) || suggest.includes(preset.name)) ??
    null
  );
}

export type ActivityActionInput =
  | { action: "start"; presetId: string; expected: { title: string; startedAt: string } | null; key: string }
  | { action: "stop"; expected: { title: string; startedAt: string } };

/** 画面から来た操作。`expected` はカードが見せていた記録中の項目（無ければ null）。 */
export function parseActivityAction(body: Record<string, unknown> | null): ActivityActionInput | null {
  if (!body) return null;
  const limited = (v: unknown) => (typeof v === "string" && v !== "" && v.length <= 200 ? v : null);
  let expected: { title: string; startedAt: string } | null = null;
  if (body.expected !== null) {
    const raw = typeof body.expected === "object" ? asRecord(body.expected) : null;
    const title = limited(raw?.title);
    const startedAt = limited(raw?.startedAt);
    if (!title || !startedAt) return null;
    expected = { title, startedAt };
  }
  if (body.action === "stop") return expected ? { action: "stop", expected } : null;
  if (body.action !== "start") return null;
  const presetId = limited(body.presetId);
  const key = typeof body.key === "string" && IDEMPOTENCY_KEY.test(body.key) ? body.key : null;
  return presetId && key ? { action: "start", presetId, expected, key } : null;
}

/** `start_activity` の引数。何も記録していない回は expected を両方 null で渡す。 */
export function startArgs(input: Extract<ActivityActionInput, { action: "start" }>) {
  return {
    presetId: input.presetId,
    expectedTitle: input.expected?.title ?? null,
    expectedStartedAt: input.expected?.startedAt ?? null,
    idempotencyKey: input.key,
  };
}

export function stopArgs(input: Extract<ActivityActionInput, { action: "stop" }>) {
  return { expectedTitle: input.expected.title, expectedStartedAt: input.expected.startedAt };
}

/** `unknown` は結果が分からない回。「失敗した」と言わない。 */
export type ActivityOutcome = { ok: true; message: string } | { ok: false; message: string; unknown: boolean };

export const ACTIVITY_UNKNOWN = "結果を確認できませんでした。いまの記録を確かめてください。";

/** 書き込みの応答。失敗は `isError` ではなく `{ok:false, kind}` で返る。形が違えば結果不明にする。 */
export function readActivityOutcome(action: "start" | "stop", response: unknown): ActivityOutcome {
  const record = asRecord(response);
  if (record?.ok === true) {
    if (action === "stop") return { ok: true, message: "記録を終了して保存しました。" };
    const title = text(asRecord(record.running)?.title);
    const target = title ? `「${title}」` : "この項目";
    if (record.status === "already_running") return { ok: true, message: `${target}はすでに記録中のため、何も変えていません。` };
    return { ok: true, message: record.saved ? `それまでの記録を保存して、${target}の記録を始めました。` : `${target}の記録を始めました。` };
  }
  if (record?.ok !== false) return { ok: false, message: ACTIVITY_UNKNOWN, unknown: true };
  if (record.kind === "result_unknown") return { ok: false, message: ACTIVITY_UNKNOWN, unknown: true };
  if (record.kind === "conflict") return { ok: false, message: "記録の状態が変わっていたため、何も変えていません。いまの状態を確かめてください。", unknown: false };
  if (record.kind === "unauthorized" || record.kind === "forbidden") {
    return { ok: false, message: "接続にこの操作の許可がありません。設定の接続から繋ぎ直してください。", unknown: false };
  }
  return { ok: false, message: "操作できませんでした。", unknown: false };
}

/** 開始からの経過（「38分」「7時間5分」）。読めなければ null。 */
export function elapsedLabel(startedAt: string, now: number): string | null {
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return null;
  const minutes = Math.max(0, Math.floor((now - started) / 60_000));
  if (minutes === 0) return "たった今";
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? `${minutes}分` : `${hours}時間${minutes % 60}分`;
}

import type { HermesErrorKind } from "./client-core.ts";

/**
 * Hermesブリッジの失敗を、画面に出す状態と文言へ読み替える（#794。純粋）。
 * 「届かない」「Hermesが落ちている」「設定の不一致」「会話が無い」「混んでいる」を混ぜない（#214）。
 */

export type ChatConnection = "unknown" | "ok" | "unreachable" | "hermes_down" | "misconfigured";

export type ChatFailure = {
  /** 画面の接続状態。会話の失敗（無い・混んでいる）は接続状態を変えない（null）。 */
  connection: ChatConnection | null;
  status: number;
  message: string;
  /** 画面が使う種類。 */
  kind: HermesErrorKind | "rate_limited" | "invalid";
};

export function describeHermesError(kind: HermesErrorKind): ChatFailure {
  switch (kind) {
    case "unreachable":
      return { connection: "unreachable", status: 502, kind, message: "Hermesに届きません（DeskMiniが止まっている可能性があります）。" };
    case "hermes_down":
      return { connection: "hermes_down", status: 503, kind, message: "Hermesが応答しません。" };
    case "rejected":
    case "not_configured":
      return { connection: "misconfigured", status: 503, kind, message: "接続の設定に問題があります。" };
    case "no_session":
      return { connection: null, status: 404, kind, message: "続きの会話が見つかりません。新しい会話を始めてください。" };
    case "session_busy":
      // ブリッジ側だけが実行中と答えた（Morrowは把握していない）。Morrowの再起動ではブリッジが切断でターンを中断するので、
      // 残っているのは中断の処理の途中のことが多い（#1358）。Morrowが把握している回は `SESSION_BUSY_RUNNING` を使う
      return { connection: null, status: 409, kind, message: SESSION_BUSY_UNKNOWN };
    case "bridge_busy":
      return { connection: null, status: 429, kind, message: "Hermesが混み合っています。少し待ってからもう一度送ってください。" };
    case "turn_not_found":
      return { connection: null, status: 404, kind, message: "実行中の指示が見つかりません（すでに終わった可能性があります）。" };
    case "skill_not_found":
      return { connection: null, status: 404, kind, message: "スキルが見つかりません（すでに処理された可能性があります）。" };
    case "skill_rejected":
      return { connection: null, status: 409, kind, message: "Hermesがこの操作を受け付けませんでした。" };
    case "memory_not_found":
      return { connection: null, status: 404, kind, message: "記憶が見つかりません（すでに処理された・変わった可能性があります）。" };
    case "memory_rejected":
      return { connection: null, status: 409, kind, message: "Hermesがこの操作を受け付けませんでした。" };
    case "login_rejected":
      // 貼り付けたURLが違う・期限切れ（#1240）。Hermes自体は動いている
      return {
        connection: null,
        status: 400,
        kind,
        message: "貼り付けたURLを受け付けられませんでした。ログインからやり直してください（URLは開いたログインの直後のものに限ります）。",
      };
    case "login_failed":
      return { connection: null, status: 409, kind, message: "AIDEへのログインを完了できませんでした。もう一度ログインからやり直してください。" };
    case "bad_request":
      return { connection: null, status: 400, kind, message: "指示の形が正しくありません。" };
    case "feature_disabled":
      // チャットなど他の機能は動くので、接続状態は変えない（#1225）
      return {
        connection: null,
        status: 503,
        kind,
        message: "DeskMiniのHermesブリッジでスキル・記憶の機能が設定されていません（ブリッジの環境に MORROW_HERMES_HOME が必要です）。",
      };
    case "bridge_outdated":
      // 接続そのものは生きている（他の機能は動く）ので、接続状態は変えない
      return { connection: null, status: 502, kind, message: "DeskMiniのHermesブリッジが古く、この機能に対応していません（ブリッジの更新が必要です）。" };
    default:
      return { connection: "unreachable", status: 502, kind, message: "Hermesの応答を読めませんでした。" };
  }
}

/** 実行中のターンがあって送れなかった（Morrowが把握している回。画面はそのターンへつなぎ直す。#1358）。 */
export const SESSION_BUSY_RUNNING = "送れませんでした: 前の指示がまだ実行中です。終わったら、入力欄に残した文を送れます。";
/** 実行中と断られたが、Morrowからは進み具合が分からない回（#1358）。 */
export const SESSION_BUSY_UNKNOWN =
  "送れませんでした: 前の指示を止める処理の途中の可能性があります。少し待って送り直してください（長くても30分で解放されます）。";

export const RATE_LIMITED: ChatFailure = {
  connection: null,
  status: 429,
  kind: "rate_limited",
  message: "続けて送れません。少し待ってからもう一度送ってください。",
};

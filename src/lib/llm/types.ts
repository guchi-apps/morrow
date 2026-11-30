/**
 * LLM呼び出しの、提供元に依らない型と失敗の扱い（#1302）。**純粋なモジュール。**
 * 提供元ごとのアダプターはこの形へ均して返し、呼び出し側は提供元の形を知らない。
 */

/** リモートMCPサーバー1つぶん（#131）。 */
export type LlmMcpServer = {
  /** 英小文字・数字・ハイフンだけ（`McpConnection.slug` がその形で作られている）。 */
  name: string;
  url: string;
  accessToken: string;
  /** モデルに見せない道具の名前（#78の書き込みの道具）。 */
  disabledTools: string[];
  /** 設定すると、ここに挙げた道具だけをモデルに見せる許可リスト（#366）。 */
  enabledTools?: string[];
};

/** 道具の呼び出し1回ぶんの出来事（#131）。 */
export type LlmToolCallEvent = {
  /** 始まりと終わりを突き合わせる鍵。 */
  id: string;
  /** `LlmMcpServer.name`。 */
  server: string;
  tool: string;
  /** モデルが渡した引数。 */
  arguments: unknown;
  status: "started" | "completed" | "failed";
  /** 接続先が返した内容（テキストを連結）。始まりの時点・失敗の回は`null`。 */
  resultText: string | null;
  /** 失敗の理由。成功の回は`null`。 */
  errorMessage: string | null;
};

/**
 * 1回の呼び出しで使ったトークン数（#133）。**`ApiUsage` の列と同じ意味に均す。**
 * `inputTokens` はキャッシュに載らなかった残りだけで、提供元がキャッシュ込みの総量を返すなら
 * アダプター側で引く（引かないと入力ぶんを二重に数える）。
 */
export type LlmUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
};

export type LlmResult = {
  /** 受け取れた返答の全文（届いた順に連結したもの）。中断・失敗のときは空文字。 */
  text: string;
  /** 利用者へ返す本文（#131）。道具を呼んだ回は、最後の道具より後ろに届いた本文だけ。 */
  reply: string;
  /**
   * 届いた返答を1件ずつ持ったもの（#144）。ウェブ検索を付けると前置きが先に別の1件で届くので、
   * 形を決めて読み取る経路は最後の1件だけを読む。
   */
  messages: string[];
  /** 呼び出し側が渡した`signal`が中断されて終わった。 */
  interrupted: boolean;
  /** 利用者へ出す文言。中断のときは`null`。 */
  errorMessage: string | null;
  /** 消費量が分からない回（中断・起動失敗）は`null`。推定で埋めない（#51）。 */
  usage: LlmUsage | null;
};

/** 呼び出し1回ぶんの依頼。提供元が持たない能力（`webSearch` など）を指定されたアダプターは失敗を返す。 */
export type LlmRequest = {
  model: string;
  prompt: string;
  signal: AbortSignal;
  /** ウェブ検索をさせる（#144）。 */
  webSearch?: boolean;
  mcpServers?: LlmMcpServer[];
  onToolCall?: (event: LlmToolCallEvent) => void;
};

/**
 * 上限時間の打ち切りと失敗を例外にする（#229）。
 *
 * **利用者からの割り込みが無い経路**向け。そこでは `interrupted` が立つのは `AbortSignal.timeout()` に
 * 掛かった回だけなので「上限に掛かった」として扱う。`label` は文言の主語（ログにそのまま出る）。
 */
export function throwIfLlmFailed(result: LlmResult, label: string, timeoutMs: number): void {
  if (result.interrupted) {
    throw new Error(`${label}が${timeoutMs / 1000}秒で返らなかった`);
  }
  if (result.errorMessage) {
    throw new Error(result.errorMessage);
  }
}

/**
 * Issueの起票先リポジトリを選ぶための、DB・ネットワークに触れない部分（#1311）。
 * クライアントからもimportする。`test/hermes-issue-repos.test.ts` が固定する。
 */

const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * AIDEの `get_dev_status` の応答からリポジトリ名を読む（応答の並び＝pushの新しい順のまま）。
 * 未設定・形が違う・1件も読めないときは null（「リポジトリが無い」とは扱わない）。
 */
export function parseIssueRepos(json: unknown): string[] | null {
  if (typeof json !== "object" || json === null) return null;
  const { configured, repos } = json as { configured?: unknown; repos?: unknown };
  if (configured === false || !Array.isArray(repos)) return null;
  const names = repos
    .map((repo) => (typeof repo === "object" && repo !== null ? (repo as { name?: unknown }).name : null))
    .filter((name): name is string => typeof name === "string" && REPO_NAME_RE.test(name) && !/^\.+$/.test(name));
  return names.length > 0 ? [...new Set(names)] : null;
}

const REPO_QUESTION_RE = /(どの|どちらの|どこの).{0,8}リポジトリ|リポジトリ名|リポジトリは(どれ|どちら|どこ|何)|リポジトリを(教え|指定|選)|which repo/i;

/**
 * Hermesの質問（`clarify`）が起票先のリポジトリを聞いているか。選択肢の無い質問だけが対象。
 * 文面からの推定なので、画面は「その他（入力する）」で自由に答えられる形を必ず残す。
 */
export function isRepoQuestion(question: { question: string; choices: readonly string[] | null }): boolean {
  return question.choices === null && REPO_QUESTION_RE.test(question.question);
}

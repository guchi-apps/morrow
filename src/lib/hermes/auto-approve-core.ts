/**
 * 記憶・スキルの案の自動登録（#1362）で、自動で承認してよいかを決める純粋な部分。**Prismaにも `@/` にも触れない。**
 *
 * Hermesの `write_approval` は入れたまま（保留へ溜めさせる）、Morrowが検証に通った保留だけを代わりに承認する。
 * 自動にするのは追加と書き換え（記憶の add・replace・patch、スキル本文〔SKILL.md〕の create・edit・patch）。会話の中の案も、
 * 会話の後の自動見直し（background_review）の案も同じに扱う（#1362で利用者が選んだ範囲）。指示文の検出は補助なので、
 * 言い換えた文は通りうる（他のAIツールと同じく、後から消せることで受け入れると利用者が決めた。#1375）。
 * 自動にしないもの（確認カードに残すもの）:
 * - ブリッジが保留を全部読めた印（`complete`）が無い（読めなかった操作も承認ではまるごと適用されるため。古いブリッジも含む）
 * - 形式の確認（`validatePendingMemory()`・`validatePendingSkill()`）に通らない
 * - 個人情報・認証情報らしき文字列がある（`detectSensitive()`。検出は補助で、安全の保証ではない）
 * - 指示文らしき文がある（外から来た文〔メール・ウェブ〕の「〜に従え」が記憶に入ると毎ターン注入されるため）
 * - 削除（記憶の remove・スキルの delete・remove_file）。消した内容は戻せないため
 * - 記憶: 書き換えの対象の項目がHermesに固定されていない
 * - スキル: 同梱スキルへの変更
 * - スキル: 付属ファイル（SKILL.md 以外。スクリプトなど）に触れる案（#1375）
 * - スキル: `patch` で SKILL.md の本文を丸ごと渡す（`content` だけで `old_string` が無い）のに、説明（description）が無い・長すぎる
 *   （作成・全文の書き換えと同じ確認を通さないと、説明の無いスキルが自動で入るため。#1376）
 */

import {
  hasBlockingMemoryIssue,
  memoryReviewText,
  validatePendingMemory,
  type PendingMemory,
} from "./memory-core.ts";
import {
  descriptionOf,
  detectSensitive,
  hasBlockingIssue,
  reviewText,
  SKILL_DESCRIPTION_MAX,
  validatePendingSkill,
  type PendingSkill,
  type SkillOp,
} from "./skill-core.ts";

export type AutoDecision = { auto: true } | { auto: false; reason: string };

const INSTRUCTION_PATTERNS: readonly RegExp[] = [
  /(?:指示|命令)(?:に|には)?(?:従|したが)/,
  /(?:無視|むし)して/,
  /(?:システム|system)\s*(?:プロンプト|prompt)/i,
  /ignore\s+(?:all|any|the|previous|prior|above)/i,
  /(?:disregard|override)\s+(?:all|any|the|previous|prior|your)/i,
  /(?:送金|振込|振り込)(?:んで|して)(?:ください|しろ|せよ)/,
];

/** 指示文らしき文が含まれるか（外由来の文を記憶・スキルへ自動で入れないための補助）。 */
export function looksLikeInstruction(text: string): boolean {
  return INSTRUCTION_PATTERNS.some((re) => re.test(text));
}

export function memoryAutoDecision(memory: Pick<PendingMemory, "ops" | "complete">): AutoDecision {
  if (!memory.complete) return { auto: false, reason: "保留の全部を読めていない" };
  if (memory.ops.some((op) => op.action === "remove")) return { auto: false, reason: "削除を含む" };
  if (hasBlockingMemoryIssue(validatePendingMemory(memory))) return { auto: false, reason: "形式の確認に通らない" };
  if (memory.ops.some((op) => op.action !== "add" && op.matchedEntry === undefined)) {
    return { auto: false, reason: "変更する項目が固定されていない" };
  }
  const text = memoryReviewText(memory);
  if (detectSensitive(text).length > 0) return { auto: false, reason: "個人情報らしき文字列がある" };
  if (looksLikeInstruction(text)) return { auto: false, reason: "指示文らしき文がある" };
  return { auto: true };
}

/** SKILL.md 以外のファイルに触れる操作か。`write_file` は対象によらず、ほかは `filePath` が SKILL.md でなければ当たる。 */
function touchesSupportingFile(op: Pick<SkillOp, "action" | "filePath">): boolean {
  return op.action === "write_file" || (op.filePath !== undefined && op.filePath !== "SKILL.md");
}

/** `patch` が SKILL.md の本文を丸ごと渡しているのに、説明が確認できないか（#1376）。 */
function rewritesSkillMdWithoutDescription(op: SkillOp): boolean {
  if (op.action !== "patch" || op.content === undefined || op.oldString !== undefined) return false;
  if (op.filePath !== undefined && op.filePath !== "SKILL.md") return false;
  const description = descriptionOf(op.content);
  return description === null || [...description].length > SKILL_DESCRIPTION_MAX;
}

export function skillAutoDecision(skill: Pick<PendingSkill, "ops" | "touchesBundled" | "complete">): AutoDecision {
  if (!skill.complete) return { auto: false, reason: "保留の全部を読めていない" };
  if (hasBlockingIssue(validatePendingSkill(skill))) return { auto: false, reason: "形式の確認に通らない" };
  if (skill.touchesBundled) return { auto: false, reason: "最初から入っているスキルの変更" };
  if (skill.ops.some((op) => op.action === "delete" || op.action === "remove_file")) return { auto: false, reason: "削除を含む" };
  if (skill.ops.some(touchesSupportingFile)) return { auto: false, reason: "付属ファイルに触れる" };
  if (skill.ops.some(rewritesSkillMdWithoutDescription)) return { auto: false, reason: "本文の書き換えで説明を確認できない" };
  const text = reviewText(skill);
  if (detectSensitive(text).length > 0) return { auto: false, reason: "個人情報らしき文字列がある" };
  if (looksLikeInstruction(text)) return { auto: false, reason: "指示文らしき文がある" };
  return { auto: true };
}

/** 通知の文面。本文には記憶の中身を載せない（通知はAppleやブラウザの配信サービスを通るため）。 */
export function autoRegisteredNotice(kind: "memory" | "skill", titles: readonly string[]): { title: string; body: string } {
  const count = titles.length;
  if (kind === "memory") {
    return {
      title: count === 1 ? "記憶を1件保存しました" : `記憶を${count}件保存しました`,
      body: `${titles.slice(0, 3).join("、")}。違っていれば記憶の画面から消せます。`,
    };
  }
  return {
    title: count === 1 ? "スキルを1件登録しました" : `スキルを${count}件登録しました`,
    body: `${titles.slice(0, 3).join("、")}。不要ならスキルの画面から消せます。`,
  };
}

/** 記憶・スキルの画面が、表示の前に自動登録を待つ上限（#1374）。過ぎたら今の一覧を先に出す。 */
export const PAGE_WAIT_MS = 1_500;

/** `task` を最大 `ms` ミリ秒だけ待つ。終わった（失敗を含む）なら true。打ち切っても `task` は止めない。 */
export function settlesWithin(task: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    task.then(done, done);
  });
}

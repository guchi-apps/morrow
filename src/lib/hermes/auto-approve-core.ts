/**
 * 記憶・スキルの案の自動登録（#1362）で、自動で承認してよいかを決める純粋な部分。**Prismaにも `@/` にも触れない。**
 *
 * Hermesの `write_approval` は入れたまま（保留へ溜めさせる）、Morrowが検証に通った保留だけを代わりに承認する。
 * 自動にしないもの（確認カードに残すもの）:
 * - 形式の確認（`validatePendingMemory()`・`validatePendingSkill()`）に通らない
 * - 個人情報・認証情報らしき文字列がある（`detectSensitive()`。検出は補助で、安全の保証ではない）
 * - 指示文らしき文がある（外から来た文〔メール・ウェブ〕の「〜に従え」が記憶に入ると毎ターン注入されるため）
 * - 記憶: 変更・削除の対象の項目がHermesに固定されていない
 * - スキル: 同梱スキルへの変更・スキルやファイルの削除
 */

import {
  hasBlockingMemoryIssue,
  memoryReviewText,
  validatePendingMemory,
  type PendingMemory,
} from "./memory-core.ts";
import { detectSensitive, hasBlockingIssue, reviewText, validatePendingSkill, type PendingSkill } from "./skill-core.ts";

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

export function memoryAutoDecision(memory: Pick<PendingMemory, "ops">): AutoDecision {
  if (hasBlockingMemoryIssue(validatePendingMemory(memory))) return { auto: false, reason: "形式の確認に通らない" };
  if (memory.ops.some((op) => op.action !== "add" && op.matchedEntry === undefined)) {
    return { auto: false, reason: "変更する項目が固定されていない" };
  }
  const text = memoryReviewText(memory);
  if (detectSensitive(text).length > 0) return { auto: false, reason: "個人情報らしき文字列がある" };
  if (looksLikeInstruction(text)) return { auto: false, reason: "指示文らしき文がある" };
  return { auto: true };
}

export function skillAutoDecision(skill: Pick<PendingSkill, "ops" | "touchesBundled">): AutoDecision {
  if (hasBlockingIssue(validatePendingSkill(skill))) return { auto: false, reason: "形式の確認に通らない" };
  if (skill.touchesBundled) return { auto: false, reason: "同梱スキルの変更" };
  if (skill.ops.some((op) => op.action === "delete" || op.action === "remove_file")) return { auto: false, reason: "削除を含む" };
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
      body: `${titles.slice(0, 3).join("・")}。違っていれば記憶の画面から消せます。`,
    };
  }
  return {
    title: count === 1 ? "スキルを1件登録しました" : `スキルを${count}件登録しました`,
    body: `${titles.slice(0, 3).join("・")}。不要ならスキルの画面から消せます。`,
  };
}

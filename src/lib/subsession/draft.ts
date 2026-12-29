/**
 * 確認カードを押してから分けた会話を始めるまでの控え（#1749）。本文をURLに載せないよう、端末の sessionStorage にだけ持ち、
 * 取り出した時点で消す。
 */

import { readSubsession, type SubsessionCardRequest } from "./core";

export type SubsessionDraft = SubsessionCardRequest & { text: string };

const KEY = "morrow-subsession-draft";

export function saveSubsessionDraft(draft: SubsessionDraft): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // 保存できない端末では、開いた画面で書いてもらう
  }
}

export function peekSubsessionDraft(): SubsessionDraft | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { text?: unknown };
    const request = readSubsession(value);
    return request && typeof value.text === "string" ? { ...request, text: value.text } : null;
  } catch {
    return null;
  }
}

export function clearSubsessionDraft(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // 消せなくても次の保存で上書きする
  }
}

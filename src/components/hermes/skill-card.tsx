"use client";

import { AlertTriangle, BookOpen, ChevronRight, Loader2, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { AutoRegisterSwitch } from "@/components/hermes/auto-register-switch";
import { ChatReviewHeading, ReviewScreenLink, type ChatReviewProps } from "@/components/hermes/review-card-frame";
import { SkillContentSheet } from "@/components/hermes/skill-content-sheet";
import { Highlighted, IssueList, ReviewActions, SensitiveWarning } from "@/components/hermes/review-parts";
import { reviewWording } from "@/lib/hermes/review-list";
import {
  detectSensitive,
  hasBlockingIssue,
  reviewText,
  skillTitle,
  validatePendingSkill,
  type InstalledSkill,
  type PendingSkill,
  type SkillOp,
} from "@/lib/hermes/skill-core";

const ACTION_LABELS: Record<SkillOp["action"], string> = {
  create: "新規作成",
  edit: "全文の書き換え",
  patch: "一部の修正",
  write_file: "ファイルの追加・上書き",
  remove_file: "ファイルの削除",
  delete: "スキルの削除",
};

/**
 * Hermesが出した差分。一覧では取らず、開くたびにその1件だけ読む（#1368。差分1件につきHermesのセッションが1つできる）。
 * 開くたびに読み直すのは、同じスキルへの別の案を承認すると差分が変わるため。
 */
function SkillDiff({ id, initial }: { id: string; initial: string | null }) {
  const [diff, setDiff] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/hermes/skills/pending/${id}`, { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as { diff?: string; error?: string } | null;
      if (response.ok && typeof data?.diff === "string") setDiff(data.diff);
      else {
        setDiff(null);
        setError(data?.error ?? "差分を取得できませんでした。");
      }
    } catch {
      setDiff(null);
      setError("通信できませんでした。");
    } finally {
      setLoading(false);
    }
  }

  return (
    <details
      className="text-xs"
      onToggle={(event) => {
        if (event.currentTarget.open) void load();
      }}
    >
      <summary className="cursor-pointer text-muted">Hermesが出した差分（全文）</summary>
      {loading && (
        <p role="status" className="mt-1 flex items-center gap-1.5 text-muted">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          差分を読み込んでいます
        </p>
      )}
      {error && (
        <p role="alert" className="mt-1 text-red-500">
          {error}（閉じて開き直すと取り直します）
        </p>
      )}
      {diff !== null && (
        <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-background px-3 py-2">{diff || "差分はありません。"}</pre>
      )}
    </details>
  );
}

/** 確認待ち1件のカード。`chat` を渡すとチャット用の見出しになり、押した結果をその場に出す（#1354）。 */
export function PendingCard({ skill, chat }: { skill: PendingSkill; chat?: ChatReviewProps }) {
  const issues = validatePendingSkill(skill);
  const blocked = hasBlockingIssue(issues);
  const hits = detectSensitive(reviewText(skill));
  const resolved = chat?.resolved ?? null;
  const wording = reviewWording("skill", skill.ops.every((op) => op.action === "create"), resolved);

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4" aria-label={`確認待ち: ${skillTitle(skill)}`}>
      <header className="flex flex-col gap-1">
        {chat ? (
          <ChatReviewHeading wording={wording} resolved={resolved} icon={<BookOpen className="size-4" aria-hidden="true" />} />
        ) : (
          <h4 className="text-sm font-semibold">{skillTitle(skill)}</h4>
        )}
        <p className="text-xs text-muted">
          {skill.origin === "background_review" ? "Hermesが会話の後で自動で見直して作った案" : "会話の中でHermesが作った案"}
          {skill.createdAt ? `・${new Date(skill.createdAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}` : ""}
        </p>
        {skill.summary && <p className="text-xs text-muted">{skill.summary}</p>}
      </header>

      {!resolved && skill.touchesBundled && (
        <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-2 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          同梱スキルの変更です。差分を必ず確かめてください。
        </p>
      )}

      {!resolved && <IssueList issues={issues} />}

      {!resolved && <SensitiveWarning hits={hits} />}

      {skill.ops.map((op, index) => (
        <div key={index} className="flex flex-col gap-1">
          <p className="text-xs font-medium">
            {ACTION_LABELS[op.action]}: {op.name}
            {op.filePath ? ` / ${op.filePath}` : ""}
          </p>
          {(op.content !== undefined || op.newString !== undefined) && (
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-background px-3 py-2 text-xs">
              <Highlighted text={op.content ?? op.newString ?? ""} hits={hits} />
            </pre>
          )}
        </div>
      ))}

      {/* 結果を出した後は保留が消えて取れないので、読み込み済み（古いブリッジが一覧に付けた分）だけ残す */}
      {(!resolved || skill.diff) && <SkillDiff id={skill.id} initial={skill.diff} />}

      {resolved ? (
        <div className="flex flex-wrap gap-2">
          {wording.note && <p className="text-xs text-muted">{wording.note}</p>}
          <ReviewScreenLink href="/skills" label="スキルの画面で見る" />
        </div>
      ) : (
        <ReviewActions
          endpoint={`/api/hermes/skills/pending/${skill.id}`}
          blocked={blocked}
          approveLabel={chat ? wording.approveLabel : "承認して登録"}
          {...(chat
            ? { rejectLabel: wording.rejectLabel, onDone: chat.onDone, onGone: chat.onGone, trailing: <ReviewScreenLink href="/skills" label="スキルの画面で見る" /> }
            : {})}
        />
      )}
    </section>
  );
}

function InstalledRow({ skill }: { skill: InstalledSkill }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function remove() {
    if (!window.confirm(`スキル「${skill.name}」を削除します。元に戻せません。`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/hermes/skills/installed/${encodeURIComponent(skill.name)}`, { method: "DELETE" });
      if (response.ok) {
        router.refresh();
        return;
      }
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      setMessage(data?.error ?? "削除できませんでした。");
    } catch {
      setMessage("通信できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          className="flex w-full items-center gap-2 rounded-lg text-left hover:bg-rail-active"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{skill.name}</span>
            {skill.description && <span className="block text-xs text-muted">{skill.description}</span>}
          </span>
          <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
        </button>
        {message && (
          <p role="alert" className="text-xs text-red-500">
            {message}
          </p>
        )}
        {open && <SkillContentSheet skill={skill} onClose={() => setOpen(false)} />}
      </div>
      {!skill.bundled && (
        <button
          type="button"
          onClick={() => void remove()}
          disabled={busy}
          aria-label={`${skill.name}を削除`}
          className="shrink-0 rounded-lg p-2 text-muted hover:bg-rail-active disabled:opacity-40"
        >
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Trash2 className="size-4" aria-hidden="true" />}
        </button>
      )}
    </li>
  );
}

/** スキルの画面（#1154）。承認待ちのカードと、登録済みの一覧（Hermesが作ったものだけ削除できる）。 */
export function SkillsView({
  pending,
  installed,
  error,
  autoRegister,
}: {
  pending: PendingSkill[];
  installed: InstalledSkill[];
  error: string | null;
  autoRegister: boolean;
}) {
  const mine = installed.filter((skill) => !skill.bundled);
  const bundledCount = installed.length - mine.length;
  return (
    <>
      <div>
        <h2 className="text-lg font-medium">スキル</h2>
        <p className="mt-1 text-xs text-muted">
          Hermesが「次からも使える手順」として作ったスキルです。自動で登録する設定なら確認に通る案はそのまま登録し、それ以外は確認待ちに残ります。不要なものは下の一覧から消せます。
        </p>
      </div>

      <AutoRegisterSwitch initialEnabled={autoRegister} />

      {error && (
        <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-500">
          取得できませんでした: {error}
        </p>
      )}

      {!error && (
        <>
          <section className="flex flex-col gap-3" aria-label="確認待ち">
            <h3 className="text-sm font-semibold">確認待ち（{pending.length}件）</h3>
            {pending.length === 0 && <p className="text-xs text-muted">確認待ちのスキル案はありません。7日以上放置した案は自動で消えます。</p>}
            {pending.map((skill) => (
              <PendingCard key={skill.id} skill={skill} />
            ))}
          </section>

          <section aria-label="登録済み">
            <h3 className="text-sm font-semibold">登録済み（Hermesが作ったもの {mine.length}件）</h3>
            {mine.length > 0 && <p className="mt-1 text-xs text-muted">名前を押すと本文を読めます。</p>}
            {mine.length === 0 ? (
              <p className="mt-1 text-xs text-muted">まだありません。</p>
            ) : (
              <ul className="mt-1 divide-y divide-border">
                {mine.map((skill) => (
                  <InstalledRow key={skill.name} skill={skill} />
                ))}
              </ul>
            )}
            {bundledCount > 0 && <p className="mt-2 text-xs text-muted">Hermes同梱のスキル {bundledCount}件は削除できません。</p>}
          </section>
        </>
      )}
    </>
  );
}

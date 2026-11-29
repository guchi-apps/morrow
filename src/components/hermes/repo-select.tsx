"use client";

import { useEffect, useState } from "react";

/**
 * Issueの起票先を選ぶセレクター（#1311）。端末標準の `<select>`。一覧に無い名前は「その他（入力する）」で手入力する。
 * 一覧が取れないときは、理由を添えて文字入力にする（起案そのものは止めない）。
 */

const OTHER = "__other__";

type List = { state: "loading" } | { state: "ok"; repos: string[] } | { state: "failed"; reason: string };

function useIssueRepos(): List {
  const [list, setList] = useState<List>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    void (async () => {
      let next: List;
      try {
        const response = await fetch("/api/hermes/issue-repos");
        const data = (await response.json().catch(() => null)) as { repos?: string[]; error?: string } | null;
        next =
          response.ok && Array.isArray(data?.repos)
            ? { state: "ok", repos: data.repos }
            : { state: "failed", reason: data?.error ?? "取得できませんでした" };
      } catch {
        next = { state: "failed", reason: "通信できませんでした" };
      }
      if (alive) setList(next);
    })();
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

type Props = {
  label: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** 読み取れなかった（「要確認」）欄の見た目にする。 */
  warn?: boolean;
};

export function RepoSelect({ label, value, onChange, disabled, warn }: Props) {
  const list = useIssueRepos();
  const [typing, setTyping] = useState(false);
  // 一覧に無い名前（Hermesの提案など）は、消さずに手入力の欄へ出す
  const other = typing || (list.state === "ok" && value !== "" && !list.repos.includes(value));
  const box = `w-full min-w-0 rounded-md border px-2 py-1.5 text-base disabled:opacity-45 ${warn ? "border-amber-500 bg-amber-50 dark:bg-amber-950" : "border-border bg-background"}`;

  const input = (
    <input
      aria-label={`${label}の名前`}
      className={box}
      value={value}
      disabled={disabled}
      maxLength={100}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      placeholder="リポジトリ名を入力"
      onChange={(event) => {
        setTyping(true);
        onChange(event.target.value);
      }}
    />
  );

  if (list.state === "failed") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-1">
        {input}
        <p className="text-xs text-red-700 dark:text-red-400">一覧を取得できませんでした（{list.reason.replace(/。$/, "")}）。名前を入力してください。</p>
      </div>
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <select
        aria-label={label}
        className={box}
        disabled={disabled || list.state === "loading"}
        value={list.state === "loading" ? "" : other ? OTHER : value}
        onChange={(event) => {
          const picked = event.target.value;
          setTyping(picked === OTHER);
          onChange(picked === OTHER ? "" : picked);
        }}
      >
        <option value="" disabled>
          {list.state === "loading" ? value || "一覧を読み込み中…" : "リポジトリを選ぶ"}
        </option>
        {list.state === "ok" &&
          list.repos.map((repo) => (
            <option key={repo} value={repo}>
              {repo}
            </option>
          ))}
        {list.state === "ok" && <option value={OTHER}>その他（入力する）</option>}
      </select>
      {other && input}
    </div>
  );
}

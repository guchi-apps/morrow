"use client";

import { RemoteSelect } from "@/components/hermes/field-inputs";

/**
 * Issueの起票先を選ぶセレクター（#1311）。端末標準の `<select>`。一覧に無い名前は「その他（入力する）」で手入力する。
 * 一覧が取れないときは、理由を添えて文字入力にする（起案そのものは止めない）。
 */

type Props = {
  label: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** 読み取れなかった（「要確認」）欄の見た目にする。 */
  warn?: boolean;
};

export function RepoSelect(props: Props) {
  return <RemoteSelect {...props} url="/api/hermes/issue-repos" field="repos" placeholder="リポジトリを選ぶ" inputPlaceholder="リポジトリ名を入力" />;
}

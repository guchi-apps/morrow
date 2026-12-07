"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";

import { parseAccountFilter } from "@/lib/mail/account-filter";
import { hideArchived, onlyInbox, readArchived } from "@/lib/mail/archived-memory";
import { MAIL_PAGE_VIEWS, isMailViewKey } from "@/lib/mail/contract";
import type { MailListRow } from "@/lib/mail/list-rows";
import { readListSnapshot, type ListSnapshot } from "@/lib/mail/list-snapshot";

import { readArchivingMap } from "./archive-sender";
import { MailUpdatingLine } from "./mail-list-freshness";
import { MailRows } from "./mail-rows";
import { MailSearch } from "./mail-search";
import { MAIL_LIST_STICKY_CLASS, MailListSkeleton } from "./mail-skeleton";

type Target = { view: string; account: string | null; snapshot: ListSnapshot<MailListRow> };

/**
 * 一覧を取得している間の表示（#1389）。直前に出した同じ一覧（表示・アカウントが一致し、検索していない）があれば
 * それを出し、無ければ従来のスケルトン。`/mail/<id>` へ移る待ちもこの区画を通るので、一覧の画面だけを対象にする。
 */
export function MailListPlaceholder() {
  const pathname = usePathname();
  const params = useSearchParams();
  // 出し始めた時点の控えで固定する
  const [target] = useState<Target | null>(() => {
    if (typeof window === "undefined" || pathname !== "/mail" || params.get("q")) return null;
    const viewParam = params.get("view");
    // 「最近のアーカイブ」は一覧の形が違うので対象外
    if (viewParam === "archived") return null;
    const view = isMailViewKey(viewParam) ? viewParam : "inbox";
    const filter = parseAccountFilter(params.get("acct") ?? undefined);
    const account = filter.kind === "keys" ? filter.keys.join(",") : null;
    const snapshot = readListSnapshot<MailListRow>(view, account);
    if (!snapshot) return null;
    // 控えの上でアーカイブした行はINBOXが外れているので、受信トレイでは落とす
    const kept = view === "inbox" ? onlyInbox(snapshot.rows) : snapshot.rows;
    const rows = hideArchived(kept, { ...readArchived(), ...readArchivingMap() }, view === "inbox");
    return rows.length > 0 ? { view, account, snapshot: { ...snapshot, rows } } : null;
  });

  return target ? <MailListPreview {...target} /> : <MailListSkeleton />;
}

function MailListPreview({ view, account, snapshot }: Target) {
  const hrefOf = (key: string) => {
    const query = new URLSearchParams();
    if (key !== "inbox") query.set("view", key);
    if (account) query.set("acct", account);
    return `/mail${query.size > 0 ? `?${query}` : ""}`;
  };
  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface">
      <div className="mx-auto flex w-full max-w-[900px] flex-col">
        <MailSearch
          initialQuery=""
          view={view}
          account={account}
          inTrash={view === "trash"}
          // 届いた画面に置き換わると入力が消えるので、取得中は打てないようにする
          searchDisabled
          nowMs={snapshot.nowMs}
          stickyClassName={MAIL_LIST_STICKY_CLASS}
          tabs={MAIL_PAGE_VIEWS.map((item) => ({ key: item.key, label: item.label, href: hrefOf(item.key) }))}
          top={<MailUpdatingLine />}
        >
          <MailRows
            preview
            messages={snapshot.rows}
            initialNextToken={null}
            listQuery={{ view, acct: account, q: "" }}
            inTrash={view === "trash"}
            nowMs={snapshot.nowMs}
            back={hrefOf(view)}
            inboxView={view === "inbox"}
          />
        </MailSearch>
      </div>
    </div>
  );
}

import { after } from "next/server";
import { redirect } from "next/navigation";

import { MailAccountMenu } from "@/components/mail/mail-account-menu";
import { MailCheckButton } from "@/components/mail/mail-check-button";
import { MailCriteriaDialog } from "@/components/mail/mail-criteria-dialog";
import { MailCriteriaForm } from "@/components/mail/mail-criteria-form";
import { MailListFreshness, MailListKeeper } from "@/components/mail/mail-list-freshness";
import { MailLearnedRules } from "@/components/mail/mail-learned-rules";
import { ArchivedList, type ArchivedGroup } from "@/components/mail/archived-list";
import { MailRows } from "@/components/mail/mail-rows";
import { MailSearch } from "@/components/mail/mail-search";
import { MAIL_LIST_STICKY_CLASS } from "@/components/mail/mail-skeleton";
import { getCurrentUser } from "@/lib/auth-user";
import { jstDayKey, jstTimeLabel } from "@/lib/day-key";
import { getMail, getMailCached, listMailForPage, prefetchMailBodies } from "@/lib/mail/aide-client";
import { forgetArchivedLog, recentArchived } from "@/lib/mail/archive-log";
import {
  ARCHIVE_FETCH_CONCURRENCY,
  archivePreview,
  groupArchiveByDay,
  mapWithLimit,
  resolveArchivedRow,
} from "@/lib/mail/archive-log-core";
import { rekeyMessageId } from "@/lib/mail/rekey";
import {
  MAIL_FAILURE_MESSAGES,
  MAIL_PAGE_VIEWS,
  isMailPageViewKey,
  type MailListPage,
  type MailPageViewKey,
} from "@/lib/mail/contract";
import {
  KNOWN_ACCOUNT_NAMES,
  accountParamOf,
  mergeAccounts,
  parseAccountFilter,
  selectedAccountKeys,
  singleAccountKey,
  toggleAccountKey,
} from "@/lib/mail/account-filter";
import { onlyInbox } from "@/lib/mail/archived-memory";
import { deleteAnalyses } from "@/lib/mail/analysis-store";
import { deleteListSummaries } from "@/lib/mail/list-summary";
import { decorateMailRows } from "@/lib/mail/list-rows";
import { DEFAULT_MAIL_CRITERIA } from "@/lib/mail/triage-core";
import { normalizeLearnedRules } from "@/lib/mail/learn-core";
import { PullIndicator, PullToRefresh } from "@/components/mail/pull-to-refresh";

// メールは開くたびにAIDEから取る（Morrowは保存しない）。
export const dynamic = "force-dynamic";

export const metadata = { title: "メール" };

type Props = {
  searchParams: Promise<{ view?: string; acct?: string; q?: string }>;
};

/**
 * メールの一覧（#683）。中身はAIDEの `/api/mail/messages` から取り、**持ち主本人のときだけ**出す
 * （照合は `listMail()`。一致しなければ中身を捨てて `not_owner`）。
 *
 * 一部のアカウントが読めなかった回（`partial`）は赤い帯で知らせ、「メールが無い」とは読ませない。
 */
export default async function MailPage({ searchParams }: Props) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const query = await searchParams;
  const view: MailPageViewKey = isMailPageViewKey(query.view) ? query.view : "inbox";
  const archivedView = view === "archived";
  const filter = parseAccountFilter(query.acct);
  // URLへ載せる選択（既定のときは付けない）。表示切替・検索・ページ送りで引き継ぐ
  const account = filter.kind === "keys" ? filter.keys.join(",") : null;
  // 検索語（#998）。検索は画面（`MailSearch`）が `/api/mail/search` から段階ごとに取り、この下の一覧だけを差し替える。
  // サーバーが描くのは常に検索していない一覧（×で即座に戻すため。本文から戻ったときは画面が検索を取り直す）
  const q = (query.q ?? "").trim().slice(0, 200);

  const now = new Date();
  // 「最近のアーカイブ」（#1122）はAIDEの一覧ではなくMorrowの控えから作る。アカウントの絞り込み・検索は持たない
  const emptyPage: MailListPage = {
    owner: "",
    supportsLabels: false,
    partial: false,
    failedAccounts: [],
    accounts: null,
    labels: [],
    messages: [],
    nextPageToken: null,
    resultSizeEstimate: 0,
  };
  const result = view === "archived"
    ? ({ ok: true, value: emptyPage } as const)
    : await listMailForPage(user, { view, labelId: null, filter, q: "", pageToken: null });
  const archived = archivedView ? await archivedGroupsFor(user, now) : { groups: [], failed: 0 };
  // 受信トレイでは、INBOXラベルの無い（アーカイブ済みの）メールを出さない（#795）
  const inboxView = view === "inbox";
  // INBOXの無いメール（アーカイブ・ゴミ箱）の要約は消す（#851。Gmail側の直接操作の取りこぼしを拾う）
  if (result.ok) {
    const outside = result.value.messages.filter((m) => !m.labelIds.includes("INBOX")).map((m) => m.id);
    if (outside.length > 0) {
      after(() => deleteListSummaries(user.id, outside).catch(() => undefined));
      after(() => deleteAnalyses(user.id, outside).catch(() => undefined));
    }
  }
  if (result.ok && inboxView) result.value.messages = onlyInbox(result.value.messages);
  // 1ページ目だけを取って出す。続きは画面のスクロールで `/api/mail/list` から足す（#887）。
  // 一覧の要約は受信トレイ表示のときだけ。無い分は裏で作り、画面が取り直す
  // 開く待ちを縮めるため、初回ページの先頭の未読5通の本文を裏で持っておく（#1185。続きのページでは先読みしない）
  if (result.ok && inboxView) {
    const ids = result.value.messages.filter((m) => m.unread).slice(0, 5).map((m) => m.id);
    if (ids.length > 0) after(() => prefetchMailBodies(user, ids).catch(() => undefined));
  }
  const rows = result.ok ? await decorateMailRows(user, result.value.messages, inboxView) : [];

  // アカウントのチップ（#711・#829）。AIDEが `accounts` を返せばそれ、無ければ絞る前の全行から推定した一覧。
  // 1アカウントだけ取った回は他のアカウントが分からないので、既知の鍵（メイン・サブ・フォーマル）を足して、押して戻せるようにする
  const accounts = (() => {
    if (!result.ok) return [];
    const base = result.value.accounts ?? [];
    const extra = singleAccountKey(filter) ? [...(filter.kind === "keys" ? filter.keys : []), ...Object.keys(KNOWN_ACCOUNT_NAMES)] : filter.kind === "keys" ? filter.keys : [];
    return base.length > 0 || extra.length > 0 ? mergeAccounts(base, extra) : base;
  })();
  const allKeys = accounts.map((item) => item.key);
  const selected = selectedAccountKeys(filter, allKeys);
  const showAccounts = result.ok && accounts.length > 1;
  /** チップを押した後のURL。表示と検索語は引き継ぎ、ページ位置は捨てる。最後の1つを外す操作は今の選択のまま。 */
  const accountHref = (key: string) => {
    const params = new URLSearchParams();
    if (view !== "inbox") params.set("view", view);
    const acct = accountParamOf(toggleAccountKey(selected, allKeys, key), allKeys);
    if (acct) params.set("acct", acct);
    return `/mail${params.size > 0 ? `?${params}` : ""}`;
  };
  const viewHref = (key: MailPageViewKey) => {
    const params = new URLSearchParams();
    if (key !== "inbox") params.set("view", key);
    if (account) params.set("acct", account);
    return `/mail${params.size > 0 ? `?${params}` : ""}`;
  };

  const self = new URLSearchParams();
  if (view !== "inbox") self.set("view", view);
  if (account) self.set("acct", account);
  const back = `/mail${self.size > 0 ? `?${self}` : ""}`;

  // メールに付けた印から学んだ傾向（#833）
  const learnedRules = normalizeLearnedRules(user.mailLearnedRules, jstDayKey(now));

  const checkedAt = user.mailCheckedAt;

  return (
    <PullToRefresh className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface">
      <div className="mx-auto flex w-full max-w-[900px] flex-col">
        {/* ヘッダー右上のアイコン（いま確認 → アカウント → お知らせする基準。並びは order で固定）。中身はポータルで置き場へ入る */}
        {showAccounts && result.ok && (
          <MailAccountMenu
            items={accounts.map((item) => ({ key: item.key, name: item.name, on: selected.includes(item.key), href: accountHref(item.key) }))}
            failedNames={result.value.failedAccounts}
          />
        )}
        <MailCriteriaDialog learnedCount={learnedRules.length} custom={Boolean(user.mailCriteria)}>
          <MailCriteriaForm initial={user.mailCriteria} defaultCriteria={DEFAULT_MAIL_CRITERIA} />
          <MailLearnedRules initial={learnedRules} />
        </MailCriteriaDialog>

        {/* 本文から戻った瞬間に出すための控え（#1389。ブラウザのメモリだけ） */}
        {!archivedView && (
          <MailListKeeper
            view={view}
            account={account}
            rows={result.ok && !result.value.partial && rows.length > 0 ? rows : null}
            nowMs={now.getTime()}
          />
        )}

        {/* 表示切替と検索は上に固定し、その下の一覧だけを流す（#997）。検索すると一覧だけが結果に変わる（#998） */}
        <MailSearch
          key={`${view}\u0000${account ?? ""}`}
          initialQuery={q}
          view={view}
          account={account}
          inTrash={view === "trash"}
          searchable={!archivedView}
          nowMs={now.getTime()}
          stickyClassName={MAIL_LIST_STICKY_CLASS}
          tabs={MAIL_PAGE_VIEWS.map((item) => ({ key: item.key, label: item.label, href: viewHref(item.key) }))}
          top={
            // 古いキャッシュを出した回は、取り直しが終わるまで「更新しています」に替わる（#1389）
            <MailListFreshness stale={result.ok && Boolean(result.value.stale)} renderedAt={now.getTime()} view={view} account={account}>
              <p className="whitespace-nowrap text-right text-[0.625rem] leading-snug text-muted sm:text-[0.6875rem]">
                {checkedAt ? `${jstTimeLabel(checkedAt)}確認（15分ごとに確認）` : "まだ新着を確認していません"}
              </p>
            </MailListFreshness>
          }
          // 「いま確認」のボタンはヘッダーへ。結果のメッセージだけがここ（固定部分の下）に出る
          below={
            <>
              <MailCheckButton className="mx-4 mt-2 md:mx-7" />
              <PullIndicator />
            </>
          }
        >
        {!result.ok ? (
          <p role="alert" className="border-b border-danger/30 bg-danger-surface px-4 py-2.5 text-xs leading-relaxed text-danger md:px-7">
            {MAIL_FAILURE_MESSAGES[result.kind]}
          </p>
        ) : (
          <>
            {result.value.partial && (
              <p role="alert" className="border-b border-danger/30 bg-danger-surface px-4 py-2.5 text-xs leading-relaxed text-danger md:px-7">
                {result.value.failedAccounts.length > 0
                  ? `一部のアカウント（${result.value.failedAccounts.join("、")}）を取得できませんでした。`
                  : "一部のアカウントを取得できませんでした。"}
                一覧に欠けがあります。時間をおいて読み込み直してください。
              </p>
            )}
            {archivedView ? (
              archived.groups.length === 0 && archived.failed === 0 ? (
                <p className="flat-sec text-xs leading-relaxed text-muted">
                  最近（7日以内）にMorrowでアーカイブしたメールはありません。アーカイブすると、ここからアーカイブした順に見返して受信トレイへ戻せます。
                </p>
              ) : (
                <ArchivedList groups={archived.groups} failed={archived.failed} back={back} />
              )
            ) : rows.length === 0 && !result.value.nextPageToken ? (
              <p className="flat-sec text-xs text-muted">
                {result.value.partial ? "取得できたアカウントには、表示するメールがありません。" : "メールはありません。"}
              </p>
            ) : (
              <MailRows
                key={back}
                messages={rows}
                initialNextToken={result.value.nextPageToken}
                listQuery={{ view, acct: account, q: "" }}
                inTrash={view === "trash"}
                nowMs={now.getTime()}
                back={back}
                inboxView={inboxView}
              />
            )}
            {result.value.resultSizeEstimate > 0 && <p className="px-4 py-3 text-xs text-muted md:px-7">約{result.value.resultSizeEstimate}通</p>}
          </>
        )}
        </MailSearch>
      </div>
    </PullToRefresh>
  );
}

const archivedTime = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });

/**
 * 最近のアーカイブ（#1122）の行を作る。控えは新しい順で、件名・差出人・本文の冒頭は1通ずつAIDEから取る。
 * 取れなかったメールは行にせず、通信などの失敗だけ件数を返す（#1458）。
 * 本文は短期キャッシュ（`getMailCached()`。持ち主は返すたびに照合）から取る——戻すたびの取り直しで30通を引き直さない（#1451）。
 * IMAPのアカウントはアーカイブでIDが変わるので、IDで引けなければ控えた `Message-ID` で探し直し、控えを今のIDへ付け替える。
 * もう受信トレイにあるメールは出さず、控えを消す。
 */
async function archivedGroupsFor(
  user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>,
  now: Date,
): Promise<{ groups: ArchivedGroup[]; failed: number }> {
  const entries = await recentArchived(user.id, now).catch(() => []);
  let failed = 0;
  const loaded = await mapWithLimit(entries, ARCHIVE_FETCH_CONCURRENCY, async (entry) => {
    let mail = await getMailCached(user, entry.messageId).catch(() => null);
    if (mail && !mail.ok && mail.kind === "not_found" && entry.rfcMessageId) {
      mail = await getMail(user, entry.messageId, { rfcMessageId: entry.rfcMessageId }).catch(() => null);
    }
    const message = mail?.ok ? mail.value.message : null;
    const resolved = resolveArchivedRow(
      entry,
      message ? { ok: true, id: message.id, labelIds: message.labelIds } : { ok: false, kind: mail && !mail.ok ? mail.kind : "failed" },
    );
    if (resolved.kind === "back") {
      after(() => forgetArchivedLog(user.id, [entry.messageId]).catch(() => undefined));
      return null;
    }
    if (resolved.kind === "failed") failed++;
    if (resolved.kind !== "row" || !message) return null;
    if (resolved.movedFrom) await rekeyMessageId(user.id, resolved.movedFrom, resolved.id);
    return {
      id: resolved.id,
      archivedAt: entry.archivedAt,
      timeLabel: archivedTime.format(new Date(entry.archivedAt)),
      from: message.from,
      subject: message.subject || "（件名なし）",
      preview: archivePreview(message),
    };
  });
  const groups = groupArchiveByDay(
    loaded.filter((row) => row !== null),
    now,
  );
  return { groups, failed };
}

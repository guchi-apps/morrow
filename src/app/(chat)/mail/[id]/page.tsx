import { redirect } from "next/navigation";
import { after } from "next/server";

import { MailAccountChip } from "@/components/mail/mail-account-chip";
import { MailFeedback } from "@/components/mail/mail-feedback";
import { findUnsubscribeLink } from "@/lib/mail/unsubscribe-core";
import { MailBackLink } from "@/components/mail/mail-back-link";
import { MailAnalysis } from "@/components/mail/mail-analysis";
import { MailAttachments } from "@/components/mail/mail-attachments";
import { MailBody } from "@/components/mail/mail-body";
import { MailFlowRecords } from "@/components/mail/mail-flow-records";
import { MailLinks } from "@/components/mail/mail-links";
import { MailDetailActions } from "@/components/mail/mail-detail-actions";
import { mailFullTime } from "@/components/mail/mail-format";
import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { jstTimeLabel } from "@/lib/day-key";
import { getMailCached } from "@/lib/mail/aide-client";
import { safeMailBack } from "@/lib/mail/back-path";
import { MAIL_ACTIONS_SLOT_ID, MAIL_COMPOSER_SLOT_ID } from "@/lib/mail/composer-slot";
import { listedAttachments } from "@/lib/mail/body-images";
import { MAIL_FAILURE_MESSAGES, isMailMessageId, mailAccountKeyOf } from "@/lib/mail/contract";
import { flowRowStates } from "@/lib/mail/flow-record-core";
import { flowRecordsFor } from "@/lib/mail/flow-record";
import { fillRfcMessageId, linksForMessage } from "@/lib/mail/link";
import { mailTriageFor } from "@/lib/mail/triage";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export const metadata = { title: "メール" };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ back?: string }>;
};

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
}

/**
 * メールの本文（#683）。AIDEの `/api/mail/messages/<id>` から取り、**持ち主本人のときだけ**出す（`getMail()`）。
 * 通知から開いたときもここへ来る（1通なら `/mail/<id>`）。
 */
export default async function MailMessagePage({ params, searchParams }: Props) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const [{ id: rawId }, query] = await Promise.all([params, searchParams]);
  const id = safeDecode(rawId);
  const back = safeMailBack(query.back);

  // 本文と判定は同時に取る（#699。以前は本文→一覧→判定の順に1本ずつ待っていた）。
  // 判定はDBだけなので、本文が取れなかった回に引いても害は無い。
  const [result, triage, feedback, flowRecords, mailLinks] = await Promise.all([
    isMailMessageId(id) ? getMailCached(user, id) : Promise.resolve({ ok: false, kind: "not_found", message: null } as const),
    mailTriageFor(user.id, id),
    // 押した印（#833）。メッセージIDと向きだけ
    db.mailFeedback.findUnique({ where: { userId_messageId: { userId: user.id, messageId: id } }, select: { notify: true, archive: true } }),
    flowRecordsFor(user.id, id),
    linksForMessage(user.id, id),
  ]);
  const flowStates = flowRowStates(flowRecords);
  // `Message-ID` の控えが無い古い紐づけを埋める（#1417）
  if (result.ok && mailLinks.length > 0) {
    const { rfcMessageId } = result.value.message;
    after(() => fillRfcMessageId(user.id, id, rfcMessageId));
  }

  return (
    <div className="mail-detail relative flex min-h-0 flex-1 flex-col">
      <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface">
        {/* 上端に固定するバー（#987）。取得できたときは操作つき（MailDetailActions）、できなければ戻るだけ */}
        {result.ok ? (
          <MailDetailActions
            id={result.value.message.id}
            unread={result.value.message.unread}
            inInbox={result.value.message.labelIds.includes("INBOX")}
            inTrash={result.value.message.labelIds.includes("TRASH")}
            back={back}
          />
        ) : (
          <MailBackLink href={back} />
        )}
        <div className="mx-auto flex w-full max-w-[900px] flex-col">
          {!result.ok ? (
            <>
              <p role="alert" className="border-b border-danger/30 bg-danger-surface px-4 py-2.5 text-xs leading-relaxed text-danger md:px-7">
                {MAIL_FAILURE_MESSAGES[result.kind]}
              </p>
              {/* 本文を引けないメールでも紐づけは解除できる（#1417。本人の行だけ） */}
              {mailLinks.length > 0 && <MailLinks key={mailLinks.map((l) => l.id).join(",")} id={id} links={mailLinks} canAdd={false} />}
            </>
          ) : (
            (() => {
              const { message } = result.value;
              return (
                <>
                  {/* 開いた時点で要約と提案を自動で取る（#766）。メールが変わったら作り直す */}
                  <MailAnalysis
                    key={message.id}
                    id={message.id}
                    // 「登録済み」の印の材料（#750の控え）。サブスクの「一覧を開いた」は登録の確認にならないので含めない。確認待ちも含めない
                    registeredKinds={flowStates.registeredKinds}
                    registeredKeys={flowStates.registeredKeys}
                    // 家計簿の確認待ち・取り込み済みは、確定したか分からない。「登録済み」にしない（#821）
                    receiptState={flowStates.receiptState}
                    // 紐づけ済みの対象。紐づけの提案を「紐づけ済み」（#1029）、同じ日の「予定にする」を「登録済み」にする（#1411）
                    links={mailLinks.map(({ kind, targetId, title, dateText }) => ({ kind, targetId, title, dateText }))}
                    // このメールについてHermesのチャットで頼む入口（#1284）。共有profileの持ち主だけ（#1181）
                    chatEnabled={isHermesProfileOwner(user)}
                    // チャットへ移る間も添付カードを出せるように（#1356）
                    header={{ subject: message.subject, from: message.from }}
                  />

                  {/* 紐づけた予定・タスク（#834）。メールから作った直後はrefreshで入れ替わるので、一覧の中身をkeyにする */}
                  <MailLinks key={mailLinks.map((l) => l.id).join(",")} id={message.id} links={mailLinks} />

                  <MailFlowRecords records={flowRecords.map((r) => ({ ...r, createdAt: flowTimeLabel(r.createdAt) }))} />

                  {/* 判定の結果と、学習の印（#833）。知らせなかったメールにも出して「これは知らせて」を押せるようにする */}
                  <div
                    className={
                      "border-b border-border px-4 py-3 text-xs leading-relaxed md:px-7 " + (triage?.needed ? "bg-accent-surface" : "bg-background")
                    }
                  >
                    {triage?.needed ? (
                      <p>
                        <b className="text-accent">
                          {triage.notifiedAt ? `お知らせ済み（${jstTimeLabel(triage.notifiedAt)}）` : "必要と判定（通知は届けられませんでした）"}
                        </b>
                        {triage.reason && <>　{triage.reason}</>}
                      </p>
                    ) : (
                      <p>
                        <b className="text-muted">お知らせしていません</b>
                        <span className="text-muted">{triage ? "（不要と判定）" : "（新着の判定の対象外）"}</span>
                      </p>
                    )}
                    <MailFeedback
                      key={message.id}
                      id={message.id}
                      initial={feedback ? (feedback.notify ? "notify" : feedback.archive ? "archive" : "silent") : null}
                      unsubscribeUrl={findUnsubscribeLink(message.html, message.text)}
                    />
                  </div>

                  <div className="flat-band" />
                  <article className="border-b border-border">
                    <header className="flex flex-col gap-2 px-4 py-4 md:px-7">
                      <h2 className="text-[1.0625rem] font-bold leading-snug">{message.subject || "（件名なし）"}</h2>
                      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                        <dt className="text-muted">差出人</dt>
                        <dd className="break-all">{message.from}</dd>
                        {message.to && (
                          <>
                            <dt className="text-muted">宛先</dt>
                            <dd className="break-all">{message.to}</dd>
                          </>
                        )}
                        {message.cc && (
                          <>
                            <dt className="text-muted">Cc</dt>
                            <dd className="break-all">{message.cc}</dd>
                          </>
                        )}
                        <dt className="text-muted">日時</dt>
                        <dd>{mailFullTime(message.receivedAt)}</dd>
                        {message.account && (
                          <>
                            <dt className="text-muted">アカウント</dt>
                            <dd>
                              <MailAccountChip accountKey={mailAccountKeyOf(message.id) ?? message.account} name={message.account} />
                            </dd>
                          </>
                        )}
                      </dl>
                    </header>
                    <div className="border-t border-border">
                      <MailBody html={message.html} text={message.text} messageId={message.id} attachments={message.attachments} />
                    </div>
                    <MailAttachments messageId={message.id} attachments={listedAttachments(message.html, message.attachments)} />
                  </article>
                </>
              );
            })()
          )}
        </div>
      </div>
      {/* チャットで頼む入力欄の置き場（#1341）。中身は `MailChat` が入れる */}
      <div id={MAIL_COMPOSER_SLOT_ID} className="mail-composer-slot" />
      {/* 入力欄の上のボタンの置き場（#1545）。中身は `MailDetailActions` が入れる。入力欄を使っている間は隠すので、置き場より後ろに置く */}
      <div id={MAIL_ACTIONS_SLOT_ID} className="mail-actions-slot" />
    </div>
  );
}

/** 登録日時（日本時間）。「11/8 14:32」の形。 */
function flowTimeLabel(at: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

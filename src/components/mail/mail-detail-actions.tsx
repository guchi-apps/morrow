"use client";

import { useRouter } from "next/navigation";
import { Archive, Inbox, Mail, MailOpen } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { MAIL_ACTIONS_SLOT_ID } from "@/lib/mail/composer-slot";

import { MailBackLink } from "./mail-back-link";
import { MailNotice } from "./mail-notice";
import { useMailAction } from "./use-mail-action";

const subscribeNothing = () => () => {};
const findSlot = () => document.getElementById(MAIL_ACTIONS_SLOT_ID);

type Props = {
  id: string;
  unread: boolean;
  inInbox: boolean;
  inTrash: boolean;
  back: string;
};

/**
 * 本文の画面の操作（#683・#717）。既読／未読とアーカイブ（アーカイブ済みなら受信トレイへ戻す）だけ。
 * 開いた時点で未読なら自動で既読にする（#835）。ボタンは画面下の入力欄のすぐ上に、押した結果を文字で書いて並べる（#1545。以前は上端のバーのアイコン）。
 * 右下の送信と重ならないよう左寄せで、入力欄にフォーカスがある間は隠す（`globals.css` の `.mail-actions-slot`）。上端のバーは「戻る」だけ。
 * アーカイブ済みなら右のボタンは「受信トレイに戻す」。ゴミ箱のメールは既読／未読だけ。
 * スター・ラベル・ゴミ箱は使わないので出さない（一覧からの操作も#1319で廃止。サーバー側の操作そのものは契約として残してある）。
 */
export function MailDetailActions({ id, unread, inInbox, inTrash, back }: Props) {
  const router = useRouter();
  const { apply, archiveRow, pending, notice } = useMailAction();
  const slot = useSyncExternalStore(subscribeNothing, findSlot, () => null);

  // アーカイブは完了を待たずに一覧へ戻し、裏で流す（#1023）。一覧では記憶（archived-memory）で隠す
  function archiveAndLeave() {
    void archiveRow(id, false, true);
    router.push(back);
  }

  // 開いたら自動で既読にする（#835）。開いたメールごとに1回だけ。あとで「未読に戻す」を押しても
  // 再び既読にしない（refの印はこの画面を開いている間だけ持つ）。失敗は赤字で知らせ、再試行はしない
  const autoRead = useRef<string | null>(null);
  useEffect(() => {
    if (!unread || autoRead.current === id) return;
    autoRead.current = id;
    void apply("read", [id], null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const button =
    "pointer-events-auto flex h-[46px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-sm font-bold disabled:opacity-50";
  const secondary = `chat-composer w-[136px] ${button}`;
  const primary = `w-[164px] border border-accent bg-accent text-on-accent shadow-lg transition-colors hover:bg-accent/90 ${button}`;
  const icon = "size-[18px]";

  return (
    <>
      <MailBackLink href={back} archived={!inInbox && !inTrash} />
      {slot &&
        createPortal(
          // 位置と幅は入力欄（`ChatComposer`）に揃える
          <div className="mail-actions mobile-tab-pad-form pointer-events-none absolute inset-x-0 bottom-0 z-10 px-3 lg:px-7">
            <div className="mx-auto flex max-w-[760px] flex-col gap-2">
              {notice && (
                <div className="pointer-events-auto">
                  <MailNotice notice={notice} />
                </div>
              )}
              <div className="flex gap-2.5">
                <button type="button" disabled={pending} onClick={() => apply(unread ? "read" : "unread", [id])} className={secondary}>
                  {unread ? <MailOpen className={icon} aria-hidden="true" /> : <Mail className={icon} aria-hidden="true" />}
                  {unread ? "既読にする" : "未読にする"}
                </button>
                {inInbox ? (
                  <button type="button" disabled={pending} onClick={archiveAndLeave} className={primary}>
                    <Archive className={icon} aria-hidden="true" />
                    アーカイブ
                  </button>
                ) : (
                  !inTrash && (
                    <button type="button" disabled={pending} onClick={() => apply("inbox", [id])} className={primary}>
                      <Inbox className={icon} aria-hidden="true" />
                      受信トレイに戻す
                    </button>
                  )
                )}
              </div>
            </div>
          </div>,
          slot,
        )}
    </>
  );
}

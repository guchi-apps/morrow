"use client";

import { createPortal } from "react-dom";

import { useHeaderSlot } from "@/components/chat/header-actions";

import { useArchivingCount } from "./use-mail-action";

/**
 * アーカイブの結果待ちを、ヘッダー右上の回る輪と残り通数で出す（#1635）。押せない表示だけで、一覧の行は使わない。
 * 並びは `order` で先頭（「いま確認」の左）に固定する。
 */
export function ArchivingIndicator() {
  const count = useArchivingCount();
  const slot = useHeaderSlot();
  if (!slot || count === 0) return null;

  const label = `アーカイブ中（残り${count}通）`;
  return createPortal(
    <span role="status" aria-label={label} title={label} className="relative -order-1 grid size-[34px] place-items-center">
      <span aria-hidden="true" className="absolute inset-[5px] animate-spin rounded-full border-2 border-border border-t-emerald-500" />
      <span aria-hidden="true" className="text-[0.6875rem] font-bold tabular-nums">
        {count}
      </span>
    </span>,
    slot,
  );
}

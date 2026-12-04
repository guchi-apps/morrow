import { Suspense } from "react";

import { MailListPlaceholder } from "@/components/mail/mail-list-preview";
import { MailListSkeleton } from "@/components/mail/mail-skeleton";

/**
 * 一覧を取得している間（本文から戻ったとき・絞り込みを変えたとき）の表示。
 * 直前の一覧があればそれを出し（#1389）、無ければスケルトン（#699）。
 */
export default function MailListLoading() {
  return (
    <Suspense fallback={<MailListSkeleton />}>
      <MailListPlaceholder />
    </Suspense>
  );
}

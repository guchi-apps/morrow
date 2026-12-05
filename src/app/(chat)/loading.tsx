import { CardSkeleton, PageSkeleton } from "@/components/ui/page-skeleton";

/** 確認待ちの取得中（#881）。メニューを押した直後に、枠はそのまま本文だけ骨組みにする。 */
export default function PendingLoading() {
  return (
    <PageSkeleton flat label="確認待ちを読み込んでいます">
      <CardSkeleton flat title="w-[26%]" lines={["w-[72%]", "w-[58%]", "w-[66%]"]} />
      <CardSkeleton flat title="w-[30%]" lines={["w-[76%]", "w-[52%]"]} />
    </PageSkeleton>
  );
}

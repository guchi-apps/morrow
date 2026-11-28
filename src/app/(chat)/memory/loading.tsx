import { CardSkeleton, PageSkeleton } from "@/components/ui/page-skeleton";

/** 記憶の取得中（#1244）。Hermesへの問い合わせを待つ間も、共通のタブは残る。 */
export default function MemoryLoading() {
  return (
    <PageSkeleton label="記憶を読み込んでいます">
      <CardSkeleton title="w-[30%]" lines={["w-[70%]", "w-[52%]"]} />
      <CardSkeleton title="w-[36%]" lines={["w-[60%]"]} />
    </PageSkeleton>
  );
}

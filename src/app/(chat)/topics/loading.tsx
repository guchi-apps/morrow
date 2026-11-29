import { Bar, PageSkeleton } from "@/components/ui/page-skeleton";

/** ニュースの取得中（#881）。 */
export default function TopicsLoading() {
  return (
    <PageSkeleton flat label="ニュースを読み込んでいます">
      <div className="flat-sec flex gap-1.5" aria-hidden="true">
        <Bar className="h-7 w-16 rounded-full" />
        <Bar className="h-7 w-20 rounded-full" />
        <Bar className="h-7 w-14 rounded-full" />
      </div>
      <ul aria-hidden="true">
        {["w-[88%]", "w-[76%]", "w-[92%]", "w-[70%]", "w-[84%]"].map((width, index) => (
          <li key={index} className="flex gap-3 border-b border-border px-4 py-4 md:px-7">
            <Bar className="size-10 shrink-0 rounded-xl" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Bar className={`h-4 ${width}`} />
              <Bar className="h-3 w-[55%]" />
              <Bar className="aspect-[1.91/1] w-full rounded-xl" />
            </div>
          </li>
        ))}
      </ul>
    </PageSkeleton>
  );
}

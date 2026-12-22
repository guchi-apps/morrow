"use client";

import { createContext, type ReactNode, useContext, useState } from "react";

import { Bar, LoadingLabel } from "@/components/ui/page-skeleton";

/**
 * 天気の地点を切り替えている間の状態（#1818）。`/weather` のクエリだけの遷移では `loading.tsx` が出ず、
 * 届くまで前の市町村の内容が残るので、切り替え先の名前を持って表示を差し替える。null＝切り替えていない
 */
const NameContext = createContext<string | null>(null);
const SetContext = createContext<(name: string | null) => void>(() => {});

export function PlaceSwitchingProvider({ children }: { children: ReactNode }) {
  const [name, setName] = useState<string | null>(null);
  return (
    <SetContext value={setName}>
      <NameContext value={name}>{children}</NameContext>
    </SetContext>
  );
}

export const useSwitchingPlace = () => useContext(NameContext);
export const useSetSwitchingPlace = () => useContext(SetContext);

/**
 * 切り替え中は中身をスケルトンに差し替える。中身は外さずに隠す——切り替えを始めた雨雲レーダーが
 * 外れると、代表地点の取得が取り消される。
 */
export function PlaceSwitchingContent({ children }: { children: ReactNode }) {
  const name = useSwitchingPlace();
  return (
    <>
      {name !== null && <PlaceSkeleton name={name} />}
      <div className={name === null ? "contents" : "hidden"}>{children}</div>
    </>
  );
}

function PlaceSkeleton({ name }: { name: string }) {
  return (
    // iOSの殻が取得中の画面を控えないようにする（#1433）
    <div data-snapshot-pending className="flex flex-col gap-3">
      <LoadingLabel>{name}の天気を読み込んでいます</LoadingLabel>
      <h3 className="text-base font-bold">{name}</h3>
      <Bar className="h-3 w-[62%]" />
      <Bar className="h-3 w-[34%]" />
      <div className="flex items-center gap-4" aria-hidden="true">
        <Bar className="size-14" />
        <div className="flex flex-col gap-2">
          <Bar className="h-6 w-32" />
          <Bar className="h-3 w-24" />
        </div>
      </div>
      <Bar className="h-5 w-48" />
      <div className="flex gap-1.5 overflow-hidden" aria-hidden="true">
        {Array.from({ length: 16 }, (_, i) => (
          <div key={i} className="flex min-w-11 flex-col items-center gap-3">
            <Bar className="h-2.5 w-7" />
            <Bar className="size-6" />
            <Bar className="h-4 w-8" />
            <Bar className="h-2.5 w-6" />
          </div>
        ))}
      </div>
      <Bar className="aspect-[4/3] w-full max-w-[512px] self-center" />
    </div>
  );
}

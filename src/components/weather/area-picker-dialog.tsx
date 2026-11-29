"use client";

import { Check, ChevronRight, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";

import { cn } from "@/lib/utils";
import {
  AREAS,
  isRegisteredMunicipality,
  municipalitiesOf,
  prefecturesOf,
  registeredByPref,
  registeredInArea,
  type MuniEntry,
  type RegisteredSpot,
} from "@/lib/weather/area-picker";

/**
 * 天気ページの「エリアから選ぶ」（#1079・#1310）。天気画面を残したままモーダルで エリア → 都道府県 → 市町村 と絞る。
 * 中身は開いている間だけ描くので、開くたびに最新の登録済み表示を取り直し、開閉は閉じた状態から始まる。
 */
export function AreaPickerButton() {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="rounded-[9px] border border-border bg-surface px-3 py-2 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        エリアから選ぶ
      </button>
      <dialog
        ref={ref}
        aria-label="エリアから選ぶ"
        onClose={() => setOpen(false)}
        onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
        className="fixed inset-x-0 bottom-[var(--keyboard-inset)] top-auto m-0 mx-auto h-[min(85dvh,calc(var(--app-height)-1rem))] max-h-[min(85dvh,calc(var(--app-height)-1rem))] w-full max-w-[560px] overflow-hidden rounded-t-[18px] border border-border bg-surface p-0 text-foreground backdrop:bg-black/55 md:inset-y-0 md:my-auto md:h-[min(640px,80dvh)] md:rounded-[18px]"
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div className="flex flex-col">
              <h2 className="text-[0.9375rem] font-bold">エリアから選ぶ</h2>
              <span className="text-[0.6875rem] text-muted">市町村を押すとその地点の天気を開きます</span>
            </div>
            <button type="button" onClick={() => ref.current?.close()} aria-label="閉じる" className="rounded-md px-2 py-1 text-lg leading-none text-muted hover:bg-rail-active">
              ✕
            </button>
          </div>
          {open && <AreaList onDone={() => setOpen(false)} />}
        </div>
      </dialog>
    </>
  );
}

type Data = { entries: MuniEntry[]; registered: RegisteredSpot[] };

function AreaList({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const [data, setData] = useState<Data | "error" | null>(null);
  const [areaId, setAreaId] = useState<string | null>(null);
  const [prefCode, setPrefCode] = useState<number | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [navigating, startTransition] = useTransition();
  const moved = useRef(false);
  // 閉じた後に届いた解決結果では画面を移さない
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    fetch("/api/weather/areas", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const body = (await response.json()) as Data;
        if (alive.current) setData(body);
      })
      .catch(() => {
        if (alive.current) setData("error");
      });
    return () => {
      alive.current = false;
    };
  }, []);

  // 移り先の画面が出てから閉じる（先に閉じると、予報の取得中に何も起きていないように見える）
  useEffect(() => {
    if (moved.current && !navigating) onDone();
  }, [navigating, onDone]);

  async function choose(entry: MuniEntry) {
    if (resolving !== null) return;
    setResolving(entry.name);
    setFailed(null);
    try {
      const query = new URLSearchParams({ pref: String(entry.prefCode), city: entry.name });
      const response = await fetch(`/api/weather/areas?${query.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const { href } = (await response.json()) as { href: string };
      if (!alive.current) return;
      moved.current = true;
      startTransition(() => router.push(href));
    } catch {
      if (!alive.current) return;
      setFailed(entry.name);
      setResolving(null);
    }
  }

  if (data === null) {
    return (
      <p role="status" className="flex items-center gap-2 px-4 py-4 text-[0.8125rem] text-muted">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        市町村の一覧を読み込んでいます…
      </p>
    );
  }
  if (data === "error") {
    return (
      <p role="status" className="m-4 rounded-[10px] bg-danger-surface px-3 py-2 text-[0.8125rem] text-danger">
        市町村の一覧を取得できませんでした。時間をおいてやり直してください。
      </p>
    );
  }

  const counts = registeredByPref(data.registered);

  return (
    <>
      {failed && (
        <p role="alert" className="mx-4 mt-3 rounded-[10px] bg-danger-surface px-3 py-2 text-[0.8125rem] text-danger">
          「{failed}」の地点を見つけられませんでした。閉じて、市町村名で検索してください。
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-[calc(1.25rem+var(--app-bottom-inset))]">
        {AREAS.map((area) => {
          const areaOpen = areaId === area.id;
          return (
            <div key={area.id}>
              <PickerRow
                onClick={() => {
                  setAreaId(areaOpen ? null : area.id);
                  setPrefCode(null);
                }}
                open={areaOpen}
                count={registeredInArea(area, counts)}
                depth={0}
              >
                {area.label}
              </PickerRow>
              {areaOpen &&
                prefecturesOf(area, data.entries).map((pref) => {
                  const prefOpen = prefCode === pref.code;
                  return (
                    <div key={pref.code}>
                      <PickerRow onClick={() => setPrefCode(prefOpen ? null : pref.code)} open={prefOpen} count={counts.get(pref.code) ?? 0} depth={1}>
                        {pref.name}
                      </PickerRow>
                      {prefOpen &&
                        municipalitiesOf(pref.code, data.entries).map((item) => (
                          <PickerCity
                            key={item.name}
                            onClick={() => void choose(item)}
                            registered={isRegisteredMunicipality(item, data.registered)}
                            busy={resolving === item.name}
                            disabled={resolving !== null}
                          >
                            {item.name}
                          </PickerCity>
                        ))}
                    </div>
                  );
                })}
            </div>
          );
        })}
      </div>
    </>
  );
}

/** エリア・都道府県の1行（#1096）。右端は登録済みの件数（0件は出さない）と開閉の矢印。 */
function PickerRow({ onClick, open, count, depth, children }: { onClick: () => void; open: boolean; count: number; depth: 0 | 1; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      className={cn(
        "flex w-full items-center gap-2 border-b border-border py-3 pr-1.5 text-left text-sm hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
        depth === 0 ? "pl-1.5" : "pl-5",
        open && "font-bold",
      )}
    >
      <span className="min-w-0 flex-1">{children}</span>
      {count > 0 && <span className="text-xs font-normal text-muted">{count}件登録</span>}
      <ChevronRight className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")} aria-hidden="true" />
    </button>
  );
}

function PickerCity({ onClick, registered, busy, disabled, children }: { onClick: () => void; registered: boolean; busy: boolean; disabled: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-busy={busy}
      className={cn(
        "flex w-full items-center gap-2 border-b border-border py-2.5 pl-9 pr-1.5 text-left text-[0.8125rem] hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
        (registered || busy) && "bg-rail-active",
      )}
    >
      <span className="min-w-0 flex-1">{children}</span>
      {registered && (
        <span role="img" aria-label="登録済み" title="登録済み" className="inline-flex text-accent">
          <Check className="size-4" aria-hidden="true" />
        </span>
      )}
      {busy ? (
        <LoaderCircle className="size-4 shrink-0 animate-spin text-muted" aria-label="開いています" />
      ) : (
        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
      )}
    </button>
  );
}

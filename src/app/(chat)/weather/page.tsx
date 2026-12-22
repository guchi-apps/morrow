import { Check, MapPin } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { RainRadar } from "@/components/dashboard/rain-radar";
import { AutoLocate } from "@/components/weather/auto-locate";
import { PlaceActions } from "@/components/weather/place-actions";
import { PlaceSwitchingContent, PlaceSwitchingProvider } from "@/components/weather/place-switching";
import { PlacesAccordion } from "@/components/weather/places-accordion";
import { WeatherHeader } from "@/components/weather/weather-header";
import { DaySummaryPanel } from "@/components/weather/day-summary";
import { HourlyStrip, WeatherIcon } from "@/components/weather/hourly-strip";
import { QuakeLink } from "@/components/quake/quake-link";
import { QuakePanel } from "@/components/weather/quake-panel";
import { WarningPanel } from "@/components/weather/warning-panel";
import { getCurrentUser } from "@/lib/auth-user";
import { addDays, DAY_RANGE, dayDiff } from "@/lib/dashboard/day-offset";
import { dashboardHomePlace } from "@/lib/dashboard/places";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";
import { dayLabel, jstDayKey, jstTimeLabel } from "@/lib/day-key";
import { cn } from "@/lib/utils";
import { municipalityAt, searchMunicipalities } from "@/lib/weather/geocode";
import { OPEN_METEO_ATTRIBUTION, forecastAt } from "@/lib/weather/open-meteo";
import { summarizeDay, type DaySummary } from "@/lib/weather/day-summary";
import { placeDayFrom, type PlaceDay } from "@/lib/weather/place-day";
import { HERE_NAME, MAX_WEATHER_PLACES, findRegisteredPlace, withoutHomeDuplicates, hereFromQuery, hereHref, placeFromQuery, shouldAutoLocate, weatherHref, type WeatherPlaceInput } from "@/lib/weather/place-input";
import { listWeatherPlaces } from "@/lib/weather/places-store";
import { describeWeatherCode, roundCoordinate, type Forecast } from "@/lib/weather/rain-check";

// 予報は時間とともに変わるので、ビルド時の値を配らない。
export const dynamic = "force-dynamic";

export const metadata = { title: "天気" };

type Query = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
// 選んだ地点はURL経由で小数2桁に丸まっている一方、自宅はAIDEの生の座標のまま来る（#754）。
// 厳密一致だと自宅だけ一致せず、一覧の強調・「自宅」表示が外れるので、丸めてから比べる。
const sameSpot = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) =>
  roundCoordinate(a.latitude) === roundCoordinate(b.latitude) && roundCoordinate(a.longitude) === roundCoordinate(b.longitude);
/** 現在地を示すピン。文字の代わりに出すので、読み上げ用の名前を付ける（#1067） */
const HerePin = ({ className }: { className?: string }) => (
  <span role="img" aria-label="現在地" title="現在地" className={cn("inline-flex text-accent", className)}>
    <MapPin className="size-3.5" aria-hidden="true" />
  </span>
);
const temp = (value: number | null) => (value === null ? "—" : `${Math.round(value)}℃`);

/**
 * 天気ページ（#695）。登録した地点（自宅は常に先頭）の一覧と地名検索、地点を選ぶとその日の0〜23時の
 * 気温・天気・降水確率・雨量。
 *
 * 検索（`?q=`）は国土地理院の市町村の候補を並べるだけで、押すと詳細（登録していない地点も開ける）。登録は詳細のボタンから。
 * 日付は `?d=`（今日から `DAY_RANGE` 日先まで。昨日以前は出さない）。範囲外・読めない値は今日へ丸める。
 */
export default async function WeatherPage({ searchParams }: { searchParams: Promise<Query> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const query = await searchParams;
  const now = new Date();
  const today = jstDayKey(now);
  const requestedDay = first(query.d);
  const diff = requestedDay ? dayDiff(today, requestedDay) : 0;
  const offset = diff === null ? 0 : Math.max(0, Math.min(DAY_RANGE, diff));
  const date = addDays(today, offset);
  const q = (first(query.q) ?? "").trim().slice(0, 40);

  const [home, allStored] = await Promise.all([dashboardHomePlace(user.id, now), listWeatherPlaces(user.id)]);
  // 自宅と同じ場所の登録地点は別行にしない（#1504）。登録件数の表示だけは allStored を使う
  const stored = withoutHomeDuplicates(allStored, home);
  // 現在地（#882）。座標はブラウザが取ってURLへ載せたもので、市町村名だけサーバーで引く（引けなくても予報は出す）
  const hereSpot = hereFromQuery(query);
  const hereName = hereSpot ? await municipalityAt(hereSpot).catch(() => null) : null;
  const selected = hereSpot ? { ...hereSpot, name: hereName ?? HERE_NAME } : placeFromQuery(query);
  const isHere = hereSpot !== null;

  // 検索の候補と、一覧の各地点の予報（日別の最高・最低）。どれも失敗しても画面は出す。
  const [search, forecasts] = await Promise.all([
    q
      ? searchMunicipalities(q).then(
          (found) => ({ ok: true as const, found }),
          () => ({ ok: false as const }),
        )
      : null,
    Promise.all(
      [...(home ? [home] : []), ...stored, ...(selected ? [selected] : [])].map(async (place) => {
        try {
          return [`${place.latitude},${place.longitude}`, await forecastAt(place)] as const;
        } catch {
          return [`${place.latitude},${place.longitude}`, null] as const;
        }
      }),
    ).then((entries) => new Map<string, Forecast | null>(entries)),
  ]);

  // 現在地が自宅・登録地点と同じ場所なら、別行にせずその行へまとめる（#1067）。GPSとAIDEの座標は約1kmずれうるので、
  // 丸め座標の一致に加え、同名（現在地の市町村名が引けた場合のみ）で近接する地点も同じ場所とみなす（findRegisteredPlace）。
  const hereMergedWith =
    selected && isHere
      ? (findRegisteredPlace(selected, [...(home ? [{ ...home, id: "home" }] : []), ...stored])?.id ?? null)
      : null;
  const entries: { place: WeatherPlaceInput; home: boolean; id: string; here: boolean }[] = [
    ...(selected && isHere && hereMergedWith === null ? [{ place: selected, home: false, id: "here", here: true }] : []),
    ...(home ? [{ place: home, home: true, id: "home", here: hereMergedWith === "home" }] : []),
    ...stored.map((place) => ({ place, home: false, id: place.id, here: hereMergedWith === place.id })),
  ];
  const keyOf = (place: { latitude: number; longitude: number }) => `${place.latitude},${place.longitude}`;
  const isHome = !isHere && selected && home ? sameSpot(selected, home) || findRegisteredPlace(selected, [home]) !== null : false;
  const registeredPlace = selected && !isHome && !isHere ? findRegisteredPlace(selected, stored) : null;
  const registered = registeredPlace !== null;

  // 狭い画面で閉じたアコーディオンに出す選択中の地点（#1418）
  const selectedEntry = selected ? entries.find((entry) => (entry.here ? isHere : entry.home ? isHome : registeredPlace?.id === entry.id)) : undefined;
  const currentPlace = selectedEntry?.place ?? selected;
  const currentDaily = currentPlace ? (forecasts.get(keyOf(currentPlace))?.daily.find((day) => day.date === date) ?? null) : null;
  const currentLabel = currentPlace ? (
    <>
      <WeatherIcon code={currentDaily?.code ?? null} className="size-3.5 shrink-0 font-normal text-topic" />
      {(isHere || selectedEntry?.here) && <HerePin className="shrink-0" />}
      {!(isHere && currentPlace.name === HERE_NAME) && <span className="truncate">{currentPlace.name}</span>}
      {currentDaily && <span className="shrink-0 text-xs font-normal tabular-nums text-muted">{`${temp(currentDaily.max)} / ${temp(currentDaily.min)}`}</span>}
    </>
  ) : (
    <span className="font-normal text-muted">{entries.length === 0 ? "まだありません" : "未選択"}</span>
  );

  // 今日から DAY_RANGE 日先までを1本の帯に連結する（#869。日付をまたいで左右スクロールで続けて見られる。昨日以前は出さない。#1492）
  const days = Array.from({ length: DAY_RANGE + 1 }, (_, i) => addDays(today, i));
  let detail: { cells: PlaceDay["cells"]; byDate: Map<string, PlaceDay> } | null = null;
  const selectedForecast = selected ? (forecasts.get(keyOf(selected)) ?? null) : null;
  if (selected && selectedForecast) {
    const byDate = new Map(days.map((day) => [day, placeDayFrom(selectedForecast, selected, day, isHome || hereMergedWith === "home" ? "home" : "away")] as const));
    detail = { cells: [...byDate.values()].flatMap((d) => d.cells), byDate };
  }
  const nowIndex = Number(jstTimeLabel(now).slice(0, 2));
  // 日付のラベル。最上段に出す（天気・最高/最低は上部の DaySummaryPanel が出す。#1078）
  const dateBands = detail ? Object.fromEntries([...detail.byDate.keys()].map((day) => [day, dayLabel(day)])) : null;
  // `?d=` で今日以外の日を指定して開いたときは、その日の0時から見せる
  const focusIndex = offset === 0 ? undefined : (days.indexOf(date) as number) * 24;
  const dayName = (day: string) => (day === today ? "今日" : day === addDays(today, 1) ? "明日" : "");
  const summaries: Record<string, DaySummary> = {};
  if (detail && selectedForecast) {
    for (const day of days) {
      const previous = addDays(day, -1);
      summaries[day] = summarizeDay(
        detail.byDate.get(day)?.daily ?? null,
        selectedForecast.daily.find((point) => point.date === previous) ?? null,
        { date: day, label: `${dayName(day)} ${dayLabel(day)}`.trim(), condition: describeWeatherCode(detail.byDate.get(day)?.daily?.code ?? null) },
      );
    }
  }

  return (
    <div data-weather-scroll className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface">
      <div className="mx-auto flex w-full max-w-[1000px] flex-col">
        {/* 取得時刻と🔍（検索・エリアから選ぶ）はヘッダーへ出す（#1418） */}
        <WeatherHeader time={jstTimeLabel(now)} q={q} />

        {search && (
          <section aria-label="検索結果" className="flat-sec flex flex-col gap-1">
            <h3 className="text-xs font-bold tracking-[0.06em] text-muted">「{q}」の検索結果</h3>
            {!search.ok ? (
              <p role="status" className="rounded-[10px] bg-danger-surface px-3 py-2 text-[0.8125rem] text-danger">
                検索できませんでした。時間をおいてやり直してください。
              </p>
            ) : search.found.length === 0 ? (
              <p className="text-[0.8125rem] text-muted">市町村が見つかりませんでした。「三条」「多賀城市」のように市町村名で探してください。</p>
            ) : (
              <ul>
                {search.found.map((item) => (
                  <li key={`${item.latitude},${item.longitude}`} className="border-b border-border last:border-b-0">
                    <Link
                      href={weatherHref({ name: item.name, latitude: item.latitude, longitude: item.longitude })}
                      className="flex items-baseline justify-between gap-2 py-2 text-[0.8125rem] hover:underline"
                    >
                      <b>{item.name}</b>
                      <span className="text-xs text-muted">{item.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <PlaceSwitchingProvider>
          <div className="grid lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
            <PlacesAccordion
              // 選択中の地点が変わったら閉じた状態で作り直す（クエリだけの遷移では開閉の状態が残るため。#1418）
              key={selected ? `${isHere ? "here:" : ""}${keyOf(selected)}` : "none"}
              current={currentLabel}
              registeredCount={allStored.length}
              max={MAX_WEATHER_PLACES}
              defaultOpen={entries.length === 0 || (!selected && !shouldAutoLocate(query))}
            >
              {entries.length === 0 && (
                <p className="px-1 text-[0.8125rem] text-muted">まだありません。右上の🔍から市町村を探して、登録してください。</p>
              )}
              <ul className="flex flex-col">
                {entries.map(({ place, home: isHomeEntry, id, here: isHereEntry }) => {
                  const daily = forecasts.get(keyOf(place))?.daily.find((day) => day.date === date) ?? null;
                  const on = selected
                    ? isHereEntry
                      ? isHere
                      : isHomeEntry
                        ? isHome
                        : registeredPlace?.id === id
                    : false;
                  return (
                    <li key={id}>
                      <Link
                        href={isHereEntry ? hereHref(id === "here" ? place : { latitude: hereSpot!.latitude, longitude: hereSpot!.longitude }, date === today ? undefined : date) : weatherHref(place, date === today ? undefined : date)}
                        aria-current={on ? "page" : undefined}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded-lg px-2 py-2 text-[0.8125rem] transition-colors hover:bg-rail-active focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
                          on && "bg-rail-active font-bold outline-1 outline-foreground/45 -outline-offset-1 group-data-[switching]/places:bg-transparent group-data-[switching]/places:font-normal group-data-[switching]/places:outline-0",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          {on && <Check className="size-3.5 shrink-0 group-data-[switching]/places:hidden" aria-hidden="true" />}
                          <WeatherIcon code={daily?.code ?? null} className="size-3.5 shrink-0 text-topic" />
                          {isHereEntry && <HerePin className="shrink-0" />}
                          {!(id === "here" && place.name === HERE_NAME) && <span className="truncate">{place.name}</span>}
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-muted">
                          {daily ? `${temp(daily.max)} / ${temp(daily.min)}` : "—"}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              {!home && (
                <p className="px-1 pt-1 text-[0.6875rem] text-muted">自宅の地点はAIDEから届くと、ここの先頭に出ます。</p>
              )}
            </PlacesAccordion>

            <section aria-label="1日の天気" className="flat-sec flex min-w-0 flex-col gap-2.5 max-lg:border-t-8 max-lg:border-t-background">
              <PlaceSwitchingContent>
                {!selected ? (
                  shouldAutoLocate(query) ? (
                    <AutoLocate date={offset === 0 ? undefined : date} />
                  ) : (
                    <p className="text-[0.8125rem] text-muted">「登録した地点」から地点を選ぶと、その場所の0〜23時の天気が出ます。右上の🔍から市町村を探すこともできます。</p>
                  )
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="flex items-baseline gap-2 text-base font-bold">
                        {selected.name}
                        {isHere && <HerePin />}
                      </h3>
                      {!isHome && !isHere && (
                        <PlaceActions
                          name={registeredPlace?.name ?? selected.name}
                          latitude={registeredPlace?.latitude ?? selected.latitude}
                          longitude={registeredPlace?.longitude ?? selected.longitude}
                          registered={registered}
                        />
                      )}
                    </div>

                    {/* 注意報・警報（#1464）。予報の描画を待たせないよう後から流し込み、予報が取れなかった回でも出す */}
                    <Suspense key={keyOf(selected)} fallback={<p className="text-xs text-muted">注意報・警報を確認中…</p>}>
                      <WarningPanel point={selected} />
                    </Suspense>

                    {/* 地震（#1664）。持ち主は「地震」の画面（#1703）へのリンクと津波の帯だけ。それ以外の利用者は従来の欄（強震モニタは出さない） */}
                    <Suspense key={`quake:${keyOf(selected)}`} fallback={<p className="text-xs text-muted">地震情報を確認中…</p>}>
                      {isHermesProfileOwner(user) ? <QuakeLink now={now.getTime()} /> : <QuakePanel point={selected} showKmoni={false} now={now.getTime()} />}
                    </Suspense>

                    {!detail ? (
                      <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-danger-surface px-3 py-2.5 text-[0.8125rem] leading-relaxed text-danger">
                        <span>この地点の天気を取得できませんでした。時間をおいてもう一度取得してください。</span>
                        {/* 現在地は位置から取り直す（素の /weather）。素の <a> で開き直し、予報も取り直させる（#1087） */}
                        <a
                          href={isHere ? (offset === 0 ? "/weather" : `/weather?d=${date}`) : weatherHref(selected, offset === 0 ? undefined : date)}
                          className="shrink-0 rounded-[9px] border border-danger/40 bg-surface px-3 py-1 text-xs font-bold text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                        >
                          もう一度取得
                        </a>
                      </div>
                    ) : (
                      <>
                        <DaySummaryPanel summaries={summaries} days={days} initialDate={date} resetKey={`${keyOf(selected)}:${date}`}>
                          <HourlyStrip
                            cells={detail.cells}
                            nowIndex={nowIndex}
                            resetKey={`${keyOf(selected)}:${date}`}
                            dateBands={dateBands ?? undefined}
                            focusIndex={focusIndex}
                          />
                        </DaySummaryPanel>
                        <p className="text-[0.6875rem] text-muted">
                          {OPEN_METEO_ATTRIBUTION}
                        </p>
                        <RainRadar key={keyOf(selected)} latitude={selected.latitude} longitude={selected.longitude} centerLabel={selected.name} />
                      </>
                    )}
                  </>
                )}
              </PlaceSwitchingContent>
            </section>
          </div>
        </PlaceSwitchingProvider>
      </div>
    </div>
  );
}

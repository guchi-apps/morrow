import { redirect } from "next/navigation";

import { KmoniView } from "@/components/weather/kmoni-view";
import { ExternalLink, IntensityBadge, QuakeRow, depthLabel } from "@/components/weather/quake-panel";
import { QuakePointsCard, type QuakePointRow } from "@/components/quake/quake-points-card";
import { QuakeRefresher } from "@/components/quake/quake-refresher";
import { jstTimeLabel } from "@/lib/day-key";
import { db } from "@/lib/db";
import { profileOwnerUser } from "@/lib/hermes/profile-owner";
import { alertPoints, quakeSourceStatus } from "@/lib/quake/alert";
import { placeNames, predictedPoints } from "@/lib/quake/core";
import { quakeSettingView } from "@/lib/quake/settings";
import { dashboardHomePlace } from "@/lib/dashboard/places";
import { KMONI_PAGE, KMONI_TERMS_PAGE } from "@/lib/weather/kmoni-core";
import { intensityLabel, intensityRank, majorQuakes, type Intensity, type LocalQuake, type Quake } from "@/lib/weather/quake-core";
import { JMA_QUAKE_PAGE, JMA_TSUNAMI_PAGE, currentTsunami, quakesAt, recentQuakes } from "@/lib/weather/quakes";

export const dynamic = "force-dynamic";

/**
 * 地震の画面（#1703）。強震モニタ（リアルタイム）・緊急地震速報の帯・通知する地点・地点の揺れ・全国の大きな地震・津波。
 * **Hermes profileの持ち主だけ**（強震モニタは私的使用の扱い。#1664。それ以外の利用者は天気画面の地震欄を使う）。
 */
export default async function QuakePage() {
  const user = await profileOwnerUser();
  if (!user) redirect("/weather");

  const now = new Date().getTime();
  const [setting, places, home, points, tsunami] = await Promise.all([
    quakeSettingView(user.id, now),
    db.weatherPlace.findMany({ where: { userId: user.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    dashboardHomePlace(user.id, new Date(now)).catch(() => null),
    alertPoints(user.id, now),
    currentTsunami(now),
  ]);

  const source = quakeSourceStatus(now);
  const predicted = source.eew ? predictedPoints(source.eew, points) : [];

  const rows: QuakePointRow[] = [
    { key: "home", name: "自宅", note: home ? home.name : "自宅の地点を取得できません（AIDEの接続を確認してください）", enabled: setting.notifyHome, disabled: !home },
    ...places.map((place) => ({ key: place.id, name: place.name, note: "天気の登録地点", enabled: place.quakeNotify })),
    {
      key: "current",
      name: "現在地",
      note: setting.current
        ? `${setting.current.name}（${jstTimeLabel(setting.current.at)}にアプリを開いた場所。約1km単位、24時間で消去）`
        : "アプリを開いたとき位置の許可があれば、その場所を使います（約1km単位、24時間で消去）",
      enabled: setting.notifyCurrent,
    },
  ];

  // 地点ごとの24時間以内の揺れを、地震ごとにまとめる（強い震度の地点を代表にする）
  const perPoint = await Promise.all(points.map(async (point) => ({ point, result: await quakesAt(point, now) })));
  const byEid = new Map<string, { item: LocalQuake; labels: string[] }>();
  for (const { point, result } of perPoint) {
    if (result.status !== "ok") continue;
    for (const item of result.local) {
      const found = byEid.get(item.quake.eid);
      if (!found) byEid.set(item.quake.eid, { item, labels: [point.label] });
      else {
        found.labels.push(point.label);
        if (intensityRank(item.intensity) > intensityRank(found.item.intensity)) found.item = item;
      }
    }
  }
  const local = [...byEid.values()].sort((a, b) => b.item.quake.occurredAt - a.item.quake.occurredAt);
  const listFailed = perPoint.some(({ result }) => result.status === "error");
  let major: Quake[] = [];
  let majorFailed = false;
  try {
    major = majorQuakes(await recentQuakes(), now);
  } catch {
    majorFailed = true;
  }

  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto bg-surface">
      <QuakeRefresher />

      {source.eew && (
        <div role="alert" className="border-b border-danger/30 bg-danger-surface px-4 py-3 text-danger md:px-7">
          <div className="flex flex-wrap items-center gap-2">
            <b className="rounded-md bg-warn-warning px-2 py-0.5 text-[0.6875rem] text-white">緊急地震速報から推定</b>
            <b>{predicted.length > 0 ? "揺れそうです" : "緊急地震速報が出ています"}</b>
          </div>
          {predicted.length > 0 ? (
            <p className="mt-1 text-xl font-extrabold">
              {placeNames(predicted)}で震度{intensityLabel(predicted[0].intensity)}くらい
            </p>
          ) : (
            <p className="mt-1 text-sm">登録した地点では震度1に届かない推定です。</p>
          )}
          <p className="mt-0.5 text-[0.6875rem]">
            {source.eew.epicenter}<span className="ml-2">M{source.eew.magnitude}</span><span className="ml-2">深さ約{source.eew.depthKm}km</span><span className="ml-2">{jstTimeLabel(new Date(source.eew.announcedAt))}発表</span><br />推定は公式の予報ではなく、実際とずれることがあります。
          </p>
        </div>
      )}
      {!source.eew && source.enabled && !source.eewOk && (
        <div role="status" className="border-b border-border bg-danger-surface px-4 py-2 text-[0.8125rem] text-danger md:px-7">
          緊急地震速報を取得できていません。気象庁の震度情報での通知は続きます。
        </div>
      )}
      {!source.enabled && (
        <p className="border-b border-border px-4 py-2 text-[0.6875rem] text-muted md:px-7">緊急地震速報の取得は止まっています。</p>
      )}

      {tsunami.status === "ok" && tsunami.tsunami && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-danger/30 bg-danger-surface px-4 py-2 text-[0.8125rem] text-danger md:px-7">
          <b className="text-sm">{tsunami.tsunami.label}</b>
          <span>
            {tsunami.tsunami.areas[0]}
            {tsunami.tsunami.areaCount > 1 && `ほか${tsunami.tsunami.areaCount - 1}区域`}に発表中
          </span>
          <ExternalLink href={JMA_TSUNAMI_PAGE} className="ml-auto">
            気象庁で確認
          </ExternalLink>
        </div>
      )}

      <div className="lg:grid lg:grid-cols-[minmax(0,460px)_minmax(0,1fr)]">
        <section aria-label="強震モニタ" className="flat-sec">
          <KmoniView />
          <p className="mt-1 text-[0.6875rem] text-muted">
            出典: 防災科学技術研究所　<ExternalLink href={KMONI_TERMS_PAGE}>利用条件</ExternalLink>　<ExternalLink href={KMONI_PAGE}>強震モニタ</ExternalLink>
          </p>
        </section>

        <div className="min-w-0">
          <QuakePointsCard rows={rows} />

          <section aria-label="あなたの地点の揺れ" className="flat-sec">
            <h2 className="mb-1 flex items-center gap-2 text-[0.8125rem] font-bold">
              あなたの地点の揺れ <span className="text-[0.6875rem] font-normal text-muted">24時間</span>
            </h2>
            {listFailed ? (
              <p className="text-xs text-danger">地震情報を取得できませんでした。<ExternalLink href={JMA_QUAKE_PAGE}>気象庁で確認</ExternalLink></p>
            ) : points.length === 0 ? (
              <p className="text-xs text-muted">通知する地点がありません。上の切り替えで選んでください。</p>
            ) : local.length === 0 ? (
              <p className="text-xs text-muted">24時間以内に、通知する地点で揺れは観測されていません。</p>
            ) : (
              <ul>
                {local.slice(0, 8).map(({ item, labels }) => (
                  <QuakeRow
                    key={item.quake.eid}
                    quake={item.quake}
                    now={now}
                    badge={<IntensityBadge intensity={item.intensity as Intensity} caption={item.preliminary ? "県内" : labels[0]} />}
                    meta={[
                      labels.join("、"),
                      item.preliminary ? "震度速報（市町村別は未発表）" : null,
                      depthLabel(item.quake.depthKm),
                      item.quake.maxIntensity ? `最大震度${intensityLabel(item.quake.maxIntensity)}` : null,
                    ]}
                  />
                ))}
              </ul>
            )}
          </section>

          <section aria-label="全国の大きな地震" className="flat-sec">
            <h2 className="mb-1 flex items-center gap-2 text-[0.8125rem] font-bold">
              全国の大きな地震 <span className="text-[0.6875rem] font-normal text-muted">24時間以内の震度5弱以上</span>
            </h2>
            {majorFailed ? (
              <p className="text-xs text-danger">取得できませんでした。</p>
            ) : major.length === 0 ? (
              <p className="text-xs text-muted">24時間以内に、震度5弱以上の地震はありません。</p>
            ) : (
              <ul>
                {major.map((quake) => (
                  <QuakeRow key={quake.eid} quake={quake} now={now} badge={<IntensityBadge intensity={quake.maxIntensity!} caption="最大" />} meta={[depthLabel(quake.depthKm)]} />
                ))}
              </ul>
            )}
            <p className="mt-2 text-[0.6875rem] text-muted">
              気象庁の地震情報より　<ExternalLink href={JMA_QUAKE_PAGE}>気象庁で詳しく見る</ExternalLink>
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}

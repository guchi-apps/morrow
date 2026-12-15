import { db } from "@/lib/db";
import { municipalityOf } from "@/lib/weather/geocode";
import { isValidCoordinates, roundCoordinate } from "@/lib/weather/rain-check";

/** 地震の通知の設定と最後の現在地の保存（#1703）。サーバー専用 */

export type QuakeSettingView = {
  notifyHome: boolean;
  notifyCurrent: boolean;
  current: { name: string; at: Date } | null;
};

const CURRENT_VALID_MS = 24 * 60 * 60 * 1000;

export async function quakeSettingView(userId: string, now = Date.now()): Promise<QuakeSettingView> {
  const row = await db.quakeSetting.findUnique({ where: { userId } });
  const valid = row?.currentAt && row.currentLatitude != null && now - row.currentAt.getTime() <= CURRENT_VALID_MS;
  return {
    notifyHome: row?.notifyHome ?? true,
    notifyCurrent: row?.notifyCurrent ?? true,
    current: valid && row?.currentAt ? { name: row.currentName ?? "現在地", at: row.currentAt } : null,
  };
}

/** 最後の現在地を保存する（約1km単位に丸める。1件だけ・上書き）。市町村が引けなくても保存する（予測は座標で判定できる） */
export async function saveCurrentLocation(userId: string, latitude: number, longitude: number): Promise<boolean> {
  if (!isValidCoordinates(latitude, longitude)) return false;
  const point = { latitude: roundCoordinate(latitude), longitude: roundCoordinate(longitude) };
  const municipality = await municipalityOf(point).catch(() => null);
  const data = {
    currentLatitude: point.latitude,
    currentLongitude: point.longitude,
    currentMunicipalityCode: municipality?.code ?? null,
    currentName: municipality?.name.slice(0, 40) ?? null,
    currentAt: new Date(),
  };
  await db.quakeSetting.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return true;
}

export async function clearCurrentLocation(userId: string): Promise<void> {
  await db.quakeSetting.updateMany({ where: { userId }, data: { currentLatitude: null, currentLongitude: null, currentMunicipalityCode: null, currentName: null, currentAt: null } });
}

/** 24時間を過ぎた最後の現在地と、7日を過ぎた通知の控えを消す（`/api/mail/cron` の末尾から） */
export async function pruneQuakeData(now = Date.now()): Promise<void> {
  await db.quakeSetting.updateMany({
    where: { currentAt: { lt: new Date(now - CURRENT_VALID_MS) } },
    data: { currentLatitude: null, currentLongitude: null, currentMunicipalityCode: null, currentName: null, currentAt: null },
  });
  await db.quakeAlert.deleteMany({ where: { createdAt: { lt: new Date(now - 7 * 24 * 60 * 60 * 1000) } } });
}

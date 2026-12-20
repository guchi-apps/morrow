/**
 * iOSウィジェット（#1482）の、トークンと天気の組み立て。
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { Forecast, HourlyPoint } from "../src/lib/weather/rain-check.ts";
import { issueWidgetToken, verifyWidgetToken, widgetOwnerStamp, WIDGET_TOKEN_TTL_MS } from "../src/lib/widget/token.ts";
import { buildWidgetWeather, rainOutlook, shortWarningName, toWidgetWarnings } from "../src/lib/widget/weather-core.ts";
import { parsePlaceSelection, placeOptionId } from "../src/lib/widget/place-select.ts";
import { buildWidgetNews, type WidgetNewsSource } from "../src/lib/widget/news-core.ts";

const secret = process.env.VAPID_PRIVATE_KEY;
beforeEach(() => {
  process.env.VAPID_PRIVATE_KEY = "test-secret";
});
afterEach(() => {
  if (secret === undefined) delete process.env.VAPID_PRIVATE_KEY;
  else process.env.VAPID_PRIVATE_KEY = secret;
});

describe("ウィジェット用トークン", () => {
  it("発行したものを検証でき、利用者のidが戻る", () => {
    const issued = issueWidgetToken("user-1", 1_000);
    assert.ok(issued);
    assert.equal(issued.expiresAt, 1_000 + WIDGET_TOKEN_TTL_MS);
    assert.deepEqual(verifyWidgetToken(issued.token, 2_000), { userId: "user-1" });
  });

  it("期限を過ぎたら通らない", () => {
    const issued = issueWidgetToken("user-1", 1_000)!;
    assert.equal(verifyWidgetToken(issued.token, 1_000 + WIDGET_TOKEN_TTL_MS), null);
  });

  it("本文・署名の書き換えと、形の違う値は通らない", () => {
    const [prefix, body, signature] = issueWidgetToken("user-1")!.token.split(".");
    const other = Buffer.from(JSON.stringify({ u: "user-2", e: Date.now() + 1e9 })).toString("base64url");
    assert.equal(verifyWidgetToken(`${prefix}.${other}.${signature}`), null);
    assert.equal(verifyWidgetToken(`${prefix}.${body}.x${signature}`), null);
    assert.equal(verifyWidgetToken(`${prefix}.${body}`), null);
    assert.equal(verifyWidgetToken(""), null);
    assert.equal(verifyWidgetToken("v2.a.b"), null);
  });

  it("別の秘密で発行したものは通らない", () => {
    const issued = issueWidgetToken("user-1")!;
    process.env.VAPID_PRIVATE_KEY = "other-secret";
    assert.equal(verifyWidgetToken(issued.token), null);
  });

  it("秘密が未設定なら、発行も検証も印も閉じる", () => {
    const issued = issueWidgetToken("user-1")!;
    delete process.env.VAPID_PRIVATE_KEY;
    assert.equal(issueWidgetToken("user-1"), null);
    assert.equal(verifyWidgetToken(issued.token), null);
    assert.equal(widgetOwnerStamp("user-1"), null);
  });

  it("利用者の印は利用者ごとに違い、idそのものは含まない", () => {
    const a = widgetOwnerStamp("user-1")!;
    assert.notEqual(a, widgetOwnerStamp("user-2"));
    assert.equal(a, widgetOwnerStamp("user-1"));
    assert.ok(!a.includes("user-1"));
  });
});

const point = (time: string, over: Partial<HourlyPoint> = {}): HourlyPoint => ({
  time,
  code: 3,
  temperature: 18,
  pop: 10,
  precipitation: 0,
  windSpeed: 1,
  windDirection: 0,
  ...over,
});

const hours = (date: string, from: number, count: number, over: (hour: number) => Partial<HourlyPoint> = () => ({})): HourlyPoint[] =>
  Array.from({ length: count }, (_, i) => {
    const hour = from + i;
    return point(`${date}T${String(hour % 24).padStart(2, "0")}:00`, over(hour));
  });

describe("雨の見通し", () => {
  const forecast = (over: (hour: number) => Partial<HourlyPoint>): Forecast => ({ hourly: hours("2026-12-06", 0, 24, over), daily: [] });

  it("先に雨があれば「◯時ごろから雨」", () => {
    const result = rainOutlook(forecast((h) => (h >= 17 ? { precipitation: 1 } : {})), "2026-12-06T14:00");
    assert.deepEqual(result, { state: "coming", label: "17時ごろから雨", short: "17時〜" });
  });

  it("24時間より先の雨は見通しに入れない", () => {
    const rows = (rainFrom: number): Forecast => ({
      hourly: [
        ...hours("2026-12-06", 14, 10),
        ...hours("2026-12-07", 0, 24, (h) => (h >= rainFrom ? { precipitation: 1 } : {})),
        ...hours("2026-12-08", 0, 6),
      ],
      daily: [],
    });
    const dry = rainOutlook(rows(15), "2026-12-06T14:00");
    assert.deepEqual(dry, { state: "dry", label: "24時間は雨なし", short: "雨なし" });
    assert.deepEqual(rainOutlook(rows(14), "2026-12-06T14:00"), { state: "coming", label: "明日14時ごろから雨", short: "翌14時〜" });
  });

  it("いま雨なら、やむ時間", () => {
    const result = rainOutlook(forecast((h) => (h >= 14 && h < 16 ? { precipitation: 0.5, pop: 20 } : {})), "2026-12-06T14:00");
    assert.deepEqual(result, { state: "raining", label: "16時ごろやむ", short: "〜16時" });
  });

  it("降水確率が高いだけで降水量が0なら、雨とみなさない", () => {
    assert.equal(rainOutlook(forecast(() => ({ pop: 90, precipitation: 0 })), "2026-12-06T14:00")?.state, "dry");
  });

  it("翌日にまたがるときは「明日」を付ける", () => {
    const rows: Forecast = { hourly: [...hours("2026-12-06", 20, 4), ...hours("2026-12-07", 0, 6, (h) => (h >= 1 ? { precipitation: 1 } : {}))], daily: [] };
    assert.equal(rainOutlook(rows, "2026-12-06T20:00")?.label, "明日1時ごろから雨");
  });

  it("今の時間が予報に無ければ出さない", () => {
    assert.equal(rainOutlook({ hourly: hours("2026-12-06", 0, 5), daily: [] }, "2026-12-06T14:00"), null);
  });
});

describe("雨の見通しの短い表記（#1796）", () => {
  const rainUntil = (stopHour: number): Forecast => ({
    hourly: [
      ...hours("2026-12-06", 0, 24, () => ({ precipitation: 1 })),
      ...hours("2026-12-07", 0, 24, (h) => (h < stopHour ? { precipitation: 1 } : {})),
    ],
    daily: [],
  });

  test("翌日にやむなら「翌」を付け、やむ時刻が無ければ「雨」", () => {
    assert.equal(rainOutlook(rainUntil(3), "2026-12-06T14:00")?.short, "〜翌3時");
    assert.equal(rainOutlook(rainUntil(24), "2026-12-06T14:00")?.short, "雨");
  });
});

describe("警報の短い名前", () => {
  it("区分を落として要素だけにする", () => {
    assert.equal(shortWarningName("レベル3 大雨警報"), "大雨");
    assert.equal(shortWarningName("レベル2 大雨注意報"), "大雨");
    assert.equal(shortWarningName("雷注意報"), "雷");
    assert.equal(shortWarningName("暴風特別警報"), "暴風");
    assert.equal(shortWarningName("レベル4 氾濫危険警報"), "氾濫");
    assert.equal(shortWarningName("警報"), "警報");
  });

  it("区分は色の出ないロック画面のために文字でも持つ", () => {
    const result = toWidgetWarnings([
      { name: "レベル3 大雨警報", level: 3, partial: null },
      { name: "雷注意報", level: 2, partial: "一部" },
    ]);
    assert.deepEqual(result, {
      status: "ok",
      items: [
        { name: "大雨", level: 3, levelWord: "警報" },
        { name: "雷", level: 2, levelWord: "注意報" },
      ],
    });
  });
});

describe("ウィジェットの応答", () => {
  // 2026-12-06 14:30 JST = 05:30 UTC
  const now = Date.UTC(2026, 11, 6, 5, 30);
  const forecast: Forecast = {
    hourly: hours("2026-12-06", 0, 24, (h) => (h >= 17 ? { pop: 80, precipitation: 0.8, code: 61 } : {})),
    daily: [{ date: "2026-12-06", code: 3, max: 19, min: 11, pop: 70 }],
  };
  const base = { owner: "abc", place: { name: "高槻市", kind: "here" as const, latitude: 34.85, longitude: 135.62 }, forecast, now, warnings: { status: "ok" as const, items: [] } };

  it("今の値・今日の最高/最低・次の時間からの並びを返す", () => {
    const weather = buildWidgetWeather({ ...base, fetchedAt: now - 60_000 })!;
    assert.equal(weather.now.temperature, 18);
    assert.equal(weather.now.text, "くもり");
    assert.deepEqual(weather.today, { max: 19, min: 11, pop: 70 });
    assert.equal(weather.hourly[0].hour, 15);
    assert.equal(weather.hourly.length, 9);
    assert.equal(weather.rain?.label, "17時ごろから雨");
    assert.equal(weather.stale, false);
    assert.equal(weather.forecastAt, new Date(now - 60_000).toISOString());
    assert.deepEqual(weather.place, { name: "高槻市", kind: "here", latitude: 34.85, longitude: 135.62 });
  });

  it("予報が古ければ、取得時刻はその古い時刻のままで stale になる", () => {
    const weather = buildWidgetWeather({ ...base, fetchedAt: now - 3 * 60 * 60 * 1000 })!;
    assert.equal(weather.stale, true);
    assert.equal(weather.forecastAt, new Date(now - 3 * 60 * 60 * 1000).toISOString());
  });

  it("今の時間の予報が無ければ作らない", () => {
    assert.equal(buildWidgetWeather({ ...base, forecast: { hourly: hours("2026-12-05", 0, 24), daily: [] }, fetchedAt: now }), null);
  });
});

describe("ウィジェットの地点の選択（#1491）", () => {
  it("現在地は位置を丸めて受け、位置が無ければ null の位置（自宅へ落とす）", () => {
    assert.deepEqual(parsePlaceSelection({ place: "here", latitude: 34.85123, longitude: 135.61789 }), {
      kind: "here",
      point: { latitude: 34.85, longitude: 135.62 },
    });
    assert.deepEqual(parsePlaceSelection({ place: "here" }), { kind: "here", point: null });
  });

  it("自宅は位置が付いていても自宅", () => {
    assert.deepEqual(parsePlaceSelection({ place: "home", latitude: 34.8, longitude: 135.6 }), { kind: "home" });
  });

  it("登録地点はidを取り出し、一覧のidと往復できる", () => {
    assert.deepEqual(parsePlaceSelection({ place: placeOptionId("cmx123abc") }), { kind: "place", id: "cmx123abc" });
  });

  it("place の無い本文は #1482 の形として読む（更新前のウィジェット）", () => {
    assert.deepEqual(parsePlaceSelection({ latitude: 34.8, longitude: 135.6 }), { kind: "here", point: { latitude: 34.8, longitude: 135.6 } });
    assert.deepEqual(parsePlaceSelection({}), { kind: "home" });
    assert.deepEqual(parsePlaceSelection(null), { kind: "home" });
  });

  it("読めない選択は null", () => {
    assert.equal(parsePlaceSelection({ place: "office" }), null);
    assert.equal(parsePlaceSelection({ place: 1 }), null);
    assert.equal(parsePlaceSelection({ place: "place:" }), null);
    assert.equal(parsePlaceSelection({ place: "place:../x" }), null);
    assert.equal(parsePlaceSelection({ place: `place:${"a".repeat(65)}` }), null);
  });
});

describe("ウィジェット用トークンで呼べる口（#1491）", () => {
  // Prismaを引くのでrouteはimportできない。ソースを読み、各口が最初に共通の認証・許可判定を通すことを固定する
  // （places だけ判定が漏れると、許可を取り消した後も登録地点の名前が引ける）
  const dir = new URL("../src/app/api/widget/", import.meta.url);
  const routes = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

  it("トークンで呼ぶ口は天気・地点の一覧・ニュース・権限確認だけ", () => {
    assert.deepEqual(routes.filter((name) => name !== "token").sort(), ["access", "news", "places", "weather"]);
  });

  for (const name of ["access", "news", "places", "weather"]) {
    it(`${name} は本文を読む前に authorizeWidgetRequest() を通し、拒否ならそのまま返す`, () => {
      const source = readFileSync(new URL(`${name}/route.ts`, dir), "utf-8");
      const auth = source.indexOf("await authorizeWidgetRequest(request)");
      assert.ok(auth > 0);
      assert.match(source, /if \("response" in auth\) return auth\.response;/);
      for (const later of ["readJsonObject(", "listWeatherPlaces(", "widgetNews(auth", "db."]) {
        const at = source.indexOf(later);
        if (at >= 0) assert.ok(at > auth, `${later} が認証より前にある`);
      }
    });
  }
});

describe("注目のニュースの選び方（#1527）", () => {
  const categories = [{ id: "life", label: "暮らしに関わること", short: "暮らし", scope: "", enabled: true }];
  const topic = (id: string, title: string, importance: number, minutes: number): WidgetNewsSource => ({
    id,
    category: "life",
    title,
    summary: title,
    sourceName: `媒体${id}`,
    importance,
    createdAt: new Date(minutes * 60_000),
  });

  it("重要度、報じた社数、新しさの順に3件を返す", () => {
    const items = buildWidgetNews(
      [
        topic("new", "新しい図書館が駅前に開館した", 1, 50),
        topic("single", "電気料金の補助を来月から再開する方針", 2, 10),
        topic("multi-a", "首都圏の鉄道があす始発から運転を見合わせる", 2, 5),
        topic("multi-b", "首都圏の鉄道があす始発から運転を見合わせる見通し", 0, 4),
        topic("urgent", "大型の台風が週末に関東へ接近する", 3, 1),
      ],
      categories,
    );
    assert.deepEqual(
      items.map((item) => [item.id, item.outlets]),
      [["urgent", 1], ["multi-a", 2], ["single", 1]],
    );
    assert.deepEqual(items[0], {
      id: "urgent",
      title: "大型の台風が週末に関東へ接近する",
      category: "暮らし",
      source: "媒体urgent",
      outlets: 1,
    });
  });

  it("重要度はまとまりの中の最大値を使う。代表は先に渡した記事", () => {
    const items = buildWidgetNews(
      [
        topic("other", "新しい図書館が駅前に開館した", 2, 9),
        topic("primary", "首都圏の鉄道があす始発から運転を見合わせる", 0, 8),
        topic("older", "首都圏の鉄道があす始発から運転を見合わせる見通し", 3, 1),
      ],
      categories,
    );
    assert.equal(items[0].id, "primary");
  });

  it("記事が無ければ空", () => {
    assert.deepEqual(buildWidgetNews([], categories), []);
  });
});

import { CHIP_TEXTS } from "./greeting-core.ts";
import type { ChatItem, ChatState } from "./stream-view.ts";
import { knownToolKey } from "./tool-labels.ts";

/**
 * 秘書の返答ごとの「次に頼めそうなこと」のチップ（#1548。純粋。`test/hermes-next-chips.test.ts` が固定する）。
 *
 * **Morrowが決まった文の表から選ぶ**（Hermes・SOULには何も足さない。Hermesへの入力は変わらない）。
 * 根拠は、そのターンで成功した道具の名前と、道具で話題が決まらない回は送った発言の明示の語（予定・タスク・天気など）。
 * Morrowが添えた注記（今日の状態・天気）は根拠にしない——今日の状態は同じ会話で30分に1回しか付かず、
 * どちらもキーワードだけで付く（「今日は疲れた」「寒いね」にも付く）ため（計画レビューG1）。
 *
 * 出さない回: 実行中・終わり方が `complete` でない（error・中断・切断）・返答の本文が無い・道具の失敗や結果不明・
 * 確認カード／承認／質問／活動記録カードが出た回・赤い知らせのある回・話題が決まらない回（雑談）。
 */

export const NEXT_CHIP_MAX = 3;

/** チップの文。足すときは、秘書が道具か添える値で答えられる文か（テスト）を確かめる。 */
export const NEXT_CHIP_TEXTS = {
  ...CHIP_TEXTS,
  tomorrowWeather: "明日の天気は？",
  garbage: "明日のごみ出しは？",
  mailSummary: "このメールの要点をまとめて",
} as const;

type Topic = "schedule" | "tasks" | "weather" | "shopping" | "garbage" | "mail";

const TOPIC_CHIPS: Record<Topic, readonly string[]> = {
  schedule: [NEXT_CHIP_TEXTS.tomorrow, NEXT_CHIP_TEXTS.week, NEXT_CHIP_TEXTS.todayTasks],
  tasks: [NEXT_CHIP_TEXTS.todayTasks, NEXT_CHIP_TEXTS.todaySchedule, NEXT_CHIP_TEXTS.tomorrow],
  weather: [NEXT_CHIP_TEXTS.tomorrowWeather, NEXT_CHIP_TEXTS.umbrella, NEXT_CHIP_TEXTS.todaySchedule],
  shopping: [NEXT_CHIP_TEXTS.shopping],
  garbage: [NEXT_CHIP_TEXTS.garbage],
  mail: [NEXT_CHIP_TEXTS.mailSummary],
};

/** 道具（`knownToolKey()` の名前）→話題。表に無い道具（Hermes組み込み・残高など）は話題を決めない。 */
const TOOL_TOPICS: Record<string, Topic> = {
  list_events: "schedule",
  create_event: "schedule",
  update_event: "schedule",
  get_event_note: "schedule",
  append_event_note: "schedule",
  get_travel: "schedule",
  create_travel: "schedule",
  append_travel_note: "schedule",
  list_tasks: "tasks",
  get_task: "tasks",
  create_task: "tasks",
  update_task: "tasks",
  complete_task: "tasks",
  reopen_task: "tasks",
  skip_task: "tasks",
  unskip_task: "tasks",
  get_weather: "weather",
  list_shopping_items: "shopping",
  add_shopping_item: "shopping",
  mark_shopping_item_purchased: "shopping",
  update_shopping_item: "shopping",
  get_garbage_collection: "garbage",
  get_mail: "mail",
};

/**
 * 道具の無い回の、発言の明示の語→話題。**時を指すだけの語（今日・明日）や「寒い」では決めない**（雑談に出さない）。
 * 予定・タスクは添えた値で、天気は添えた予報で答えられる話題だけ。
 */
const TEXT_TOPICS: ReadonlyArray<[RegExp, Topic]> = [
  [/予定|スケジュール|schedule/i, "schedule"],
  [/タスク|やること|todo|task/i, "tasks"],
  [/天気|気温|降水|雨|傘|予報|weather/i, "weather"],
  [/買い物/, "shopping"],
  [/ごみ|ゴミ/, "garbage"],
];

export type NextChips = {
  /** チップを置く秘書の返答（最後の吹き出し）。 */
  anchorId: number;
  chips: string[];
};

function normalize(text: string): string {
  return text.replace(/[\s？?。！!]/g, "");
}

export function nextChipsOf(state: ChatState): NextChips | null {
  if (state.running || state.turnEnd !== "complete") return null;
  let userIndex = -1;
  for (let i = state.items.length - 1; i >= 0; i -= 1) {
    if (state.items[i].kind === "user") {
      userIndex = i;
      break;
    }
  }
  const user = state.items[userIndex];
  if (user?.kind !== "user") return null;
  const turn: ChatItem[] = state.items.slice(userIndex + 1);

  let anchor: ChatItem | null = null;
  const topics: Topic[] = [];
  for (const item of turn) {
    switch (item.kind) {
      case "assistant":
        if (item.text.trim() !== "") anchor = item;
        break;
      case "tool": {
        if (item.status !== "done") return null;
        const topic = TOOL_TOPICS[knownToolKey(item.name) ?? ""];
        if (topic && !topics.includes(topic)) topics.push(topic);
        break;
      }
      case "notice":
        if (item.tone === "error") return null;
        break;
      case "usage":
        break;
      // 確認カード・承認・質問・活動記録カードが出た回は、そちらへの操作を先に促す
      default:
        return null;
    }
  }
  if (!anchor) return null;
  if (topics.length === 0) {
    for (const [pattern, topic] of TEXT_TOPICS) if (pattern.test(user.text) && !topics.includes(topic)) topics.push(topic);
  }

  const asked = normalize(user.text);
  const chips: string[] = [];
  // 話題が複数なら、各話題の先頭から順に1つずつ取る（最初の話題だけで埋めない）
  const depth = Math.max(0, ...topics.map((topic) => TOPIC_CHIPS[topic].length));
  for (let rank = 0; rank < depth; rank += 1) {
    for (const topic of topics) {
      const chip = TOPIC_CHIPS[topic][rank];
      if (chip === undefined || chips.length >= NEXT_CHIP_MAX) continue;
      if (chips.includes(chip) || normalize(chip) === asked) continue;
      chips.push(chip);
    }
  }
  return chips.length > 0 ? { anchorId: anchor.id, chips } : null;
}

/** 定期実行の画面へ渡す形（#1363）。クライアントからもimportする。 */
export type ScheduleView = {
  id: string;
  title: string;
  prompt: string;
  /** 日→土の順の曜日（「月金」）。 */
  days: string;
  /** 「HH:MM」。 */
  time: string;
  enabled: boolean;
  /** 「毎週 金 18:00」。 */
  rule: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: "running" | "done" | "failed" | null;
  lastError: string | null;
  lastSessionId: string | null;
};

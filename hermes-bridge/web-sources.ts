import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { parseWebSources, type WebSource } from "../src/lib/web-task/core.ts";

/**
 * 段階1の公式ページの一覧（#1594）。**どのページを読むかは利用者の生活圏が分かるので、リポジトリに置かない。**
 * 書き方は `worker/web-sources.example.json`。呼ぶたびに読むので、書き換えに再起動は要らない。
 */
export function webSourcesPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.MORROW_WEB_SOURCES_FILE || join(homedir(), ".config/morrow-hermes/web-sources.json");
}

/** ファイルが無い・読めない・形が違うときは空（一覧の読み取りは「一覧に無い」で失敗する）。 */
export function loadWebSources(path: string = webSourcesPath()): WebSource[] {
  try {
    return parseWebSources(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("[morrow-hermes-bridge] 公式ページの一覧を読めなかった", error instanceof Error ? error.name : "unknown");
    }
    return [];
  }
}

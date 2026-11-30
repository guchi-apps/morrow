import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isRepoQuestion, parseIssueRepos } from "@/lib/hermes/issue-repos-core";

describe("get_dev_status の契約（#1311。2026-11-29に実呼び出しで確認した形）", () => {
  const response = {
    configured: true,
    org: "guchi-apps",
    repos: [
      { name: "aide", url: "https://github.com/guchi-apps/aide", pushedAt: "2026-11-29T14:42:56Z" },
      { name: "morrow", url: "https://github.com/guchi-apps/morrow", pushedAt: "2026-11-29T14:40:29Z" },
    ],
  };

  it("応答の並びのまま名前を読む", () => {
    assert.deepEqual(parseIssueRepos(response), ["aide", "morrow"]);
  });

  it("未設定・空・形違いは null（リポジトリが無いとは扱わない）", () => {
    assert.equal(parseIssueRepos({ configured: false, repos: [] }), null);
    assert.equal(parseIssueRepos({ configured: true, repos: [] }), null);
    assert.equal(parseIssueRepos({ ok: false }), null);
    assert.equal(parseIssueRepos(null), null);
  });

  it("リポジトリ名にならない値は落とす", () => {
    assert.deepEqual(parseIssueRepos({ repos: [{ name: "a/b" }, { name: ".." }, {}, null, { name: "docs" }] }), ["docs"]);
  });
});

describe("起票先を聞く質問の判定（#1311）", () => {
  const ask = (question: string, choices: string[] | null = null) => isRepoQuestion({ question, choices });

  it("起票先を聞く文はセレクターにする", () => {
    assert.ok(ask("どのリポジトリに起票しますか？ owner を除いたリポジトリ名を教えてください。"));
    assert.ok(ask("起票先のリポジトリはどれですか？"));
  });

  it("選択肢のある質問と、ほかの質問は対象外", () => {
    assert.equal(ask("どのリポジトリですか？", ["morrow", "aide"]), false);
    assert.equal(ask("Issueの本文に何を書きますか？"), false);
    assert.equal(ask("morrowリポジトリのどの画面の話ですか？"), false);
  });
});

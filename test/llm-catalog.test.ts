import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { CHAT_MODELS, DEFAULT_MODELS } from "@/lib/chat-model";
import { MODEL_CATALOG, MODEL_IDS, isModelId, modelDefinition } from "@/lib/llm/catalog";
import { LLM_RUNNERS, runLlm } from "@/lib/llm/runners";

test("選べるモデルと既定値・提供元・並びは変わらない（#1302）", () => {
  assert.deepEqual(
    CHAT_MODELS.map((model) => model.id),
    ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna"],
  );
  assert.deepEqual(DEFAULT_MODELS, { topic: "gpt-6-luna", mail: "gpt-6-luna", mail_suggest: "gpt-6-sol" });
});

test("選べるモデルは呼び出し経路のある提供元だけ", () => {
  for (const model of CHAT_MODELS) assert.ok(LLM_RUNNERS[modelDefinition(model.id).provider], model.id);
});

test("代わりに試すモデルは一覧にあり、同じ提供元", () => {
  for (const id of MODEL_IDS) {
    const { provider, fallback } = modelDefinition(id);
    if (!fallback) continue;
    assert.ok(isModelId(fallback), fallback);
    assert.equal(MODEL_CATALOG[fallback].provider, provider);
  }
});

test("呼び出し経路の無い提供元は、別の提供元へ回さず失敗する", async () => {
  await assert.rejects(
    runLlm({ model: "claude-opus-5-5", prompt: "x", signal: new AbortController().signal }),
    /呼び出し経路がありません/,
  );
});

test("提供元のアダプターを直接importするのは runners だけ", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && /from "(@\/lib\/codex|\.{1,2}\/codex)"/.test(readFileSync(path, "utf8"))) {
        offenders.push(path);
      }
    }
  };
  walk("src");
  assert.deepEqual(offenders, [join("src", "lib", "llm", "runners.ts")]);
});

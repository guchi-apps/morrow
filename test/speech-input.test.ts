import assert from "node:assert/strict";
import test from "node:test";

import {
  joinTranscript,
  readNativeSpeechEvent,
  readNativeStartReply,
  speechErrorMessage,
  transcriptOf,
  webSpeechErrorOf,
} from "../src/lib/speech-input-core.ts";

test("殻の開始の返事を読む（#1313）", () => {
  assert.deepEqual(readNativeStartReply({ status: "started", id: 3 }), { ok: true, id: 3 });
  assert.deepEqual(readNativeStartReply({ status: "denied", id: 0 }), { ok: false, error: "denied" });
  assert.deepEqual(readNativeStartReply({ status: "unavailable" }), { ok: false, error: "unavailable" });
  assert.deepEqual(readNativeStartReply({ status: "failed", id: 0 }), { ok: false, error: "failed" });
  // 番号の無い開始・形の読めない値は失敗
  assert.deepEqual(readNativeStartReply({ status: "started", id: 0 }), { ok: false, error: "failed" });
  assert.deepEqual(readNativeStartReply({ status: "started" }), { ok: false, error: "failed" });
  assert.deepEqual(readNativeStartReply(null), { ok: false, error: "failed" });
  assert.deepEqual(readNativeStartReply("started"), { ok: false, error: "failed" });
});

test("殻のイベントは同じ回のものだけ読む", () => {
  assert.deepEqual(readNativeSpeechEvent({ id: 2, type: "text", text: "明日の" }, 2), { type: "text", text: "明日の" });
  assert.equal(readNativeSpeechEvent({ id: 1, type: "text", text: "前の回" }, 2), null);
  assert.equal(readNativeSpeechEvent({ id: 2, type: "text" }, 2), null);
  assert.deepEqual(readNativeSpeechEvent({ id: 2, type: "end" }, 2), { type: "end" });
  assert.deepEqual(readNativeSpeechEvent({ id: 2, type: "end", error: "no_speech" }, 2), { type: "end", error: "no_speech" });
  assert.deepEqual(readNativeSpeechEvent({ id: 2, type: "end", error: "failed" }, 2), { type: "end", error: "failed" });
  // 知らない理由は知らせない
  assert.deepEqual(readNativeSpeechEvent({ id: 2, type: "end", error: "other" }, 2), { type: "end" });
  assert.equal(readNativeSpeechEvent({ id: 2, type: "other" }, 2), null);
  assert.equal(readNativeSpeechEvent(undefined, 2), null);
});

test("Web Speech APIのエラーを読み替える", () => {
  assert.equal(webSpeechErrorOf("aborted"), null);
  assert.equal(webSpeechErrorOf("not-allowed"), "denied");
  assert.equal(webSpeechErrorOf("service-not-allowed"), "denied");
  assert.equal(webSpeechErrorOf("no-speech"), "no_speech");
  assert.equal(webSpeechErrorOf("language-not-supported"), "unavailable");
  assert.equal(webSpeechErrorOf("network"), "failed");
  assert.equal(webSpeechErrorOf(undefined), "failed");
});

test("Web Speech APIの結果から全文を作る", () => {
  assert.equal(transcriptOf([[{ transcript: "明日の" }], [{ transcript: "予定" }]]), "明日の予定");
  assert.equal(transcriptOf([]), "");
});

test("聞き取った文字を入力欄の末尾へ足す", () => {
  assert.equal(joinTranscript("", "明日の予定"), "明日の予定");
  assert.equal(joinTranscript("打ち合わせを", "16時に変更"), "打ち合わせを16時に変更");
  assert.equal(joinTranscript("メモ\n", " 牛乳 "), "メモ\n牛乳");
  assert.equal(joinTranscript("iPhone", "15"), "iPhone 15");
  assert.equal(joinTranscript("予定は", "OK"), "予定はOK");
  // 何も聞き取れていなければ今の文字のまま
  assert.equal(joinTranscript("そのまま", "  "), "そのまま");
});

test("エラーの一言は殻とブラウザで案内先を変える", () => {
  assert.match(speechErrorMessage("denied", true), /設定アプリ/);
  assert.match(speechErrorMessage("denied", false), /ブラウザ/);
  assert.equal(speechErrorMessage("no_speech", true), "聞き取れませんでした");
});

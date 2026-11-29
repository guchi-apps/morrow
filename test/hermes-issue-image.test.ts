import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ISSUE_UPLOAD_MAX_BYTES,
  issueImageArgs,
  issueImagePrompt,
  parseIssueImageResponse,
} from "@/lib/hermes/issue-image-core";

const jpeg = (bytes: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(bytes - 3)]).toString("base64");
const URL = "https://issuedeck.example.com/api/issues/images/0b6f2f0e-1111-4222-8333-444455556666.jpg";

describe("Issueに貼る画像（#1282）", () => {
  it("上限ちょうどの引数は、AIDEの受け口（本文1MB）に収まる", () => {
    const input = issueImageArgs({ data: jpeg(ISSUE_UPLOAD_MAX_BYTES) });
    assert.ok(input.ok);
    assert.equal(input.args.mimeType, "image/jpeg");
    const body = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "upload_issue_image", arguments: input.args } });
    assert.ok(Buffer.byteLength(body) <= 1024 * 1024);
  });

  it("上限を超える画像・画像でない中身は送らない", () => {
    assert.equal(issueImageArgs({ data: jpeg(ISSUE_UPLOAD_MAX_BYTES + 1) }).ok, false);
    assert.equal(issueImageArgs({ data: Buffer.from("plain text!!").toString("base64") }).ok, false);
  });

  it("uploaded の応答だけからURLを読む", () => {
    assert.deepEqual(parseIssueImageResponse({ status: "uploaded", url: URL, filename: "x.jpg" }), { ok: true, url: URL });
    assert.deepEqual(parseIssueImageResponse({ status: "not_configured", reason: "未設定です" }), { ok: false, reason: "未設定です" });
    assert.equal(parseIssueImageResponse({ status: "dry_run" }).ok, false);
    // Markdownへそのまま入れるので、形の違うURLは通さない
    for (const url of ["http://x.example.com/api/issues/images/a.jpg", `${URL}) [x](https://evil.example.com`, "https://x.example.com/a.jpg"]) {
      assert.equal(parseIssueImageResponse({ status: "uploaded", url }).ok, false, url);
    }
  });

  it("発言へ添える文に、貼る行と勝手に起票しない決まりが入る", () => {
    const prompt = issueImagePrompt([URL]);
    assert.ok(prompt.includes(`![添付画像1](${URL})`));
    assert.ok(prompt.includes("頼まれていないのに提案しない"));
    assert.ok(prompt.includes("morrow_propose_action"));
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAnalyzePrompt, parseAnalyzeReply, sanitizeImportantLinks } from "@/lib/mail/analyze-core";
import { linkifyHtml, mailLinkCandidates, resolveLinkPicks, validLinkPicks } from "@/lib/mail/body-links";

const A = (href: string, text = href) => `<a href="${href}" target="_blank" rel="noopener noreferrer nofollow">${text}</a>`;

test("HTML本文の文字のままのURLだけをリンクにする", () => {
  assert.equal(linkifyHtml("<p>詳しくは https://example.com/a です</p>"), `<p>詳しくは ${A("https://example.com/a")} です</p>`);
  // もともとのリンク・属性・style・コメントは変えない
  for (const html of [
    '<a href="https://example.com/">https://example.com/</a>',
    '<a href="x"><b>https://example.com/</b></a>',
    '<img src="https://example.com/i.png" alt="a > https://example.com/">',
    "<style>body{background:url(https://example.com/b.png)}</style>",
    "<!-- https://example.com/ -->",
    "<p>javascript:alert(1)</p>",
  ]) {
    assert.equal(linkifyHtml(html), html);
  }
});

test("HTMLの文字参照でURLが壊れない", () => {
  assert.equal(linkifyHtml("https://example.com/?a=1&amp;b=2&nbsp;次"), `${A("https://example.com/?a=1&amp;b=2")}&nbsp;次`);
  assert.equal(linkifyHtml("https://example.com/?q=x&amp;"), A("https://example.com/?q=x&amp;"));
  assert.equal(linkifyHtml("&lt;https://example.com/&gt;"), `&lt;${A("https://example.com/")}&gt;`);
});

test("候補はHTMLのリンクの文言と、テキストの直前の行を手掛かりにする", () => {
  const html = '<p><a href="https://example.com/reset?t=1&amp;u=2">パスワードを再設定</a></p><a href="mailto:a@example.com">連絡</a>';
  assert.deepEqual(mailLinkCandidates(html, null), [
    { ref: "u1", url: "https://example.com/reset?t=1&u=2", host: "example.com", path: "/reset", text: "パスワードを再設定" },
  ]);
  const text = "下のURLで手続きしてください\n━━━━\n\nhttps://id.example.com/return?q=secret\n";
  assert.deepEqual(mailLinkCandidates(null, text), [
    { ref: "u1", url: "https://id.example.com/return?q=secret", host: "id.example.com", path: "/return", text: "下のURLで手続きしてください" },
  ]);
});

test("プロンプトの候補にはクエリを載せず、候補が無ければ節ごと出さない", () => {
  const input = { from: "a", subject: "b", body: "c", receivedDate: null, today: "2026-11-29" };
  const links = mailLinkCandidates('<a href="https://example.com/p?key=SECRET">手続き</a>', null);
  const prompt = buildAnalyzePrompt({ ...input, links });
  assert.match(prompt, /"to":"example\.com\/p"/);
  assert.doesNotMatch(prompt, /SECRET/);
  assert.doesNotMatch(buildAnalyzePrompt(input), /本文のリンク/);
});

test("保存する返答はURLを持たず、本文から引き直す", () => {
  const candidates = mailLinkCandidates(null, "手続き\nhttps://example.com/p?key=SECRET");
  const reply = JSON.stringify({
    summary: "要約",
    points: [],
    links: [{ ref: "u1", label: "手続きする https://evil.example/", url: "https://evil.example/" }, { ref: "u9", label: "無い番号" }],
  });
  const saved = sanitizeImportantLinks(reply, candidates);
  assert.doesNotMatch(saved, /https?:|SECRET/);
  const picks = parseAnalyzeReply(saved)!.links;
  assert.deepEqual(picks, [{ ref: "u1", host: "example.com", label: "手続きする" }]);
  assert.deepEqual(resolveLinkPicks(picks, candidates), [{ url: "https://example.com/p?key=SECRET", host: "example.com", label: "手続きする" }]);
  // 番号の指す先が変わっていたら出さない
  assert.deepEqual(resolveLinkPicks(picks, mailLinkCandidates(null, "https://other.example/")), []);
});

test("選べるのは3件まで。linksの無い以前の返答は空", () => {
  const candidates = mailLinkCandidates(null, [1, 2, 3, 4, 5].map((n) => `https://example.com/${n}`).join("\n"));
  assert.equal(validLinkPicks(candidates.map((c) => ({ ref: c.ref, label: "x" })), candidates).length, 3);
  assert.deepEqual(parseAnalyzeReply('{"summary":"要約","points":[]}')!.links, []);
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { widgetText } from "../src/lib/hermes/widget-text.ts";

const plain = (value: string) => widgetText(value).text;

describe("widgetText", () => {
  it("見出し・太字・箇条書き・斜体・コードの記号を取り除く", () => {
    const source = "### 天気\n\n**今日**は*雨*です。\n- `傘`を持つ\n* 本を返す\n1. 電球";
    assert.equal(plain(source), "天気\n今日は雨です。\n・傘を持つ\n・本を返す\n1. 電球");
  });

  it("太字と見出しだけを区間の印に残す", () => {
    assert.deepEqual(widgetText("## 予定\n- **10:00** 歯医者").segments, [
      { text: "予定", bold: true },
      { text: "\n・", bold: false },
      { text: "10:00", bold: true },
      { text: " 歯医者", bold: false },
    ]);
  });

  it("記号で終わる太字も組にし、組にならない ** は消す", () => {
    assert.equal(plain("**図書館（本館）**です。**"), "図書館（本館）です。");
  });

  it("リンクは名前だけ、画像は代わりの文にする", () => {
    assert.equal(plain("[件名](/mail/abc) と [資料](https://example.com/a_(b)) ![図](https://example.com/x.png)"), "件名 と 資料 図");
  });

  it("URL・識別子・コードの中の記号は残す", () => {
    assert.equal(plain("https://example.com/a_b_c と snake_case_name と `a**b**`"), "https://example.com/a_b_c と snake_case_name と a**b**");
  });

  it("URLの中のエスケープやコードも元に戻し、内部の目印を残さない", () => {
    assert.equal(plain("https://example.com/a\\_b と https://example.com/`x` です"), "https://example.com/a_b と https://example.com/x です");
    assert.equal(plain("<https://example.com/a\\_b>"), "https://example.com/a_b");
  });

  it("表は1行ずつにし、罫線・区切り線・コードの囲みは落とす", () => {
    const source = "| 項目 | 時刻 |\n|---|:---:|\n| 歯医者 | 10:00 |\n\n---\n```sh\nls -a\n```\n> 引用";
    assert.equal(plain(source), "項目　時刻\n歯医者　10:00\nls -a\n引用");
  });

  it("チェックの印と打ち消し線、エスケープを扱う", () => {
    assert.equal(plain("- [x] 済み\n- [ ] ~~未定~~\n\\*そのまま\\*"), "・✓済み\n・未定\n*そのまま*");
    assert.equal(plain("06:46~07:09"), "06:46~07:09");
  });
});

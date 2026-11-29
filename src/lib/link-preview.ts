/**
 * 記事ページを読んで共有用の画像と紹介文を取る（#1269）。**サーバー専用。**
 *
 * 読むURLは外から来る値なので、次を守る（判定は `link-preview-core.ts`）:
 * - httpsのみ。転送は自分で辿り、行き先も毎回同じ判定にかける
 * - 名前解決の結果がすべて公開アドレスのときだけ、**その解決結果へそのまま接続する**
 *   （`lookup` を差し替える。確認の後で別のアドレスを返される形を塞ぐ）
 * - 時間（全体で `TIMEOUT_MS`）と大きさ（`MAX_BYTES`）に上限
 * - Cookieなどは送らない。失敗はすべて「取れなかった」で、仕入れは止めない
 */

import { lookup } from "node:dns";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { createBrotliDecompress, createUnzip } from "node:zlib";

import { decodeHtml, extractPreview, isPublicAddress, previewTarget, type LinkPreview } from "@/lib/link-preview-core";

const TIMEOUT_MS = 6000;
/** `<head>` が入れば足りる。超えた分は読まない。 */
const MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

const EMPTY: LinkPreview = { imageUrl: null, excerpt: null };

const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    if (addresses.length === 0 || addresses.some((item) => !isPublicAddress(item.address))) {
      return callback(new Error("blocked address"), "", 4);
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

function get(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        agent: false,
        lookup: publicLookup,
        signal,
        headers: { "User-Agent": "MorrowLinkPreview/1.0", Accept: "text/html", "Accept-Encoding": "gzip, br" },
      },
      resolve,
    );
    req.on("error", reject);
    req.end();
  });
}

function readBody(response: IncomingMessage): Promise<Buffer> {
  const encoding = response.headers["content-encoding"];
  const stream =
    encoding === "br"
      ? response.pipe(createBrotliDecompress())
      : encoding === "gzip" || encoding === "deflate"
        ? response.pipe(createUnzip())
        : response;

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = () => {
      resolve(Buffer.concat(chunks).subarray(0, MAX_BYTES));
      response.destroy();
    };
    stream.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= MAX_BYTES) done();
    });
    stream.on("end", done);
    stream.on("error", reject);
    response.on("error", reject);
    response.on("aborted", () => reject(new Error("aborted")));
  });
}

/** 1件ぶん。取れなければ両方null。**例外は出さない。** */
export async function fetchLinkPreview(pageUrl: string): Promise<LinkPreview> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = previewTarget(pageUrl);
  try {
    for (let hop = 0; url && hop <= MAX_REDIRECTS; hop++) {
      const response = await get(url, signal);
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if (status >= 300 && status < 400 && location) {
        response.destroy();
        url = previewTarget(new URL(location, url).toString());
        continue;
      }
      const contentType = response.headers["content-type"] ?? "";
      if (status !== 200 || !/html/i.test(contentType)) {
        response.destroy();
        return EMPTY;
      }
      return extractPreview(decodeHtml(await readBody(response), contentType), url.toString());
    }
    return EMPTY;
  } catch {
    return EMPTY;
  }
}

import { spawn, type ChildProcess } from "node:child_process";
import { lookup } from "node:dns/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

import { isPublicAddress, previewTarget } from "../src/lib/link-preview-core.ts";
import { PAGE_TEXT_MAX, type WebTaskFailureCode } from "../src/lib/web-task/core.ts";

/**
 * ページの表示文字を読む（#1574。`docs/hermes-worker.md`「ページの取得」）。**モデルは使わない。**
 *
 * - 端末内のChromeを使い捨てのプロファイルで起こし、CDP（パイプ。待受ポートを開かない）で操作する
 * - **すべての通信（転送・部品を含む）はこのファイルの中継を通す。** 中継はhttps（CONNECTの443番）だけを受け、
 *   名前解決の結果がすべて公開アドレスのときに、**解決したアドレスへそのまま接続する**。ループバック・LAN・tailnetと、
 *   このホストと同じネットワークのアドレス（グローバルIPv6を含む）は断る
 * - 最上位の移動が許可したホストから外れたら中止する
 * - **サンドボックスを外さない**（`--no-sandbox` を付けない）。起動できなければ失敗にする
 */

export type FetchPageResult =
  | { kind: "ok"; text: string; url: string }
  | { kind: "redirect"; url: string }
  | { kind: "failed"; reason: WebTaskFailureCode };

export type FetchPage = (input: { url: string; hosts: readonly string[] }) => Promise<FetchPageResult>;

const PAGE_TIMEOUT_MS = 30_000;
const LOAD_WAIT_MS = 15_000;
/** 読み込み後、スクリプトが画面を書き終えるのを待つ時間。 */
const SETTLE_MS = 2_000;
/** 1回の読み取りで中継する量の上限。 */
const MAX_PROXY_BYTES = 30 * 1024 * 1024;

// ---- 行き先の判定 ----

/** このホストが属するネットワーク。IPv6は /128 で配られていても /64（同じ家の中）まで広げて断る。 */
export function ownNetworks(interfaces = networkInterfaces()): BlockList {
  const list = new BlockList();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      const prefix = Number(entry.cidr?.split("/")[1]);
      if (entry.family === "IPv4") list.addSubnet(entry.address, Number.isInteger(prefix) ? prefix : 32, "ipv4");
      // グローバル（2000::/3）だけ足す。`::1/64` などを足すと、IPv4射影（::ffff:0:0/96）越しにすべてのIPv4が一致する。
      // ほかの範囲は `isPublicAddress()` が断る
      else if (/^[23]/.test(entry.address)) list.addSubnet(entry.address, Number.isInteger(prefix) ? Math.min(prefix, 64) : 64, "ipv6");
    }
  }
  return list;
}

export function isAllowedAddress(address: string, own: BlockList): boolean {
  const family = isIP(address);
  return family !== 0 && isPublicAddress(address) && !own.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** `CONNECT host:443` の行き先。https（443番）のDNS名だけ。 */
export function connectTarget(authority: string): string | null {
  const match = /^([A-Za-z0-9.-]+):443$/.exec(authority);
  return match && previewTarget(`https://${match[1]}/`) ? match[1] : null;
}

/** 最上位の移動を許すか。 */
export function isAllowedNavigation(value: string, hosts: readonly string[]): boolean {
  const url = previewTarget(value);
  return url !== null && hosts.includes(url.hostname);
}

export type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;

const resolveAll: Resolve = (host) => lookup(host, { all: true });

/** 公開のhttpsだけを通す中継。平文のHTTPと、公開でない行き先は403。 */
export function createGuardProxy(options: { resolve?: Resolve; own?: BlockList } = {}): { server: Server; close: () => void } {
  const resolve = options.resolve ?? resolveAll;
  const own = options.own ?? ownNetworks();
  const sockets = new Set<Socket>();
  let transferred = 0;

  const server = createServer((_req, res) => {
    res.writeHead(403);
    res.end();
  });

  server.on("connect", (req, client: Socket, head: Buffer) => {
    sockets.add(client);
    client.on("error", () => client.destroy());
    client.on("close", () => sockets.delete(client));
    const refuse = (status: string) => client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    const host = connectTarget(req.url ?? "");
    if (!host) return void refuse("403 Forbidden");

    resolve(host)
      .then((addresses) => {
        if (addresses.length === 0 || !addresses.every((item) => isAllowedAddress(item.address, own))) return refuse("403 Forbidden");
        // IPv4を先に使う
        const target = addresses.find((item) => item.family === 4) ?? addresses[0];
        const upstream = connect({ host: target.address, port: 443 }, () => {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) upstream.write(head);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        sockets.add(upstream);
        upstream.on("data", (chunk: Buffer) => {
          transferred += chunk.length;
          if (transferred > MAX_PROXY_BYTES) {
            upstream.destroy();
            client.destroy();
          }
        });
        upstream.on("error", () => client.destroy());
        upstream.on("close", () => {
          sockets.delete(upstream);
          client.end();
        });
        client.on("close", () => upstream.destroy());
      })
      .catch(() => refuse("502 Bad Gateway"));
  });

  return {
    server,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

// ---- Chrome ----

export function chromeArgs(profileDir: string, proxyPort: number): string[] {
  return [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profileDir}`,
    `--proxy-server=http://127.0.0.1:${proxyPort}`,
    // 既定ではループバックが中継を通らない。通して断る
    "--proxy-bypass-list=<-loopback>",
    "--disable-quic",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--dns-prefetch-disable",
    "--disable-features=DnsOverHttps,MediaRouter,OptimizationHints,Translate",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-sync",
    "--no-default-browser-check",
    "--no-first-run",
    "--password-store=basic",
    "--use-mock-keychain",
    "--mute-audio",
    "--disable-gpu",
    "about:blank",
  ];
}

type CdpMessage = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string }; sessionId?: string };

function cdpClient(child: ChildProcess) {
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const pending = new Map<number, { resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  const listeners = new Set<(message: CdpMessage) => void>();
  let nextId = 0;
  let buffer = "";
  let closed = false;

  const fail = () => {
    if (closed) return;
    closed = true;
    for (const waiting of pending.values()) waiting.reject(new Error("Chromeとの接続が切れた"));
    pending.clear();
  };

  input.on("error", fail);
  output.on("error", fail);
  output.on("close", fail);
  child.on("error", fail);
  child.on("exit", fail);
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message: CdpMessage;
      try {
        message = JSON.parse(raw) as CdpMessage;
      } catch {
        continue;
      }
      if (message.id !== undefined) {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) waiting?.reject(new Error(message.error.message ?? "CDPのエラー"));
        else waiting?.resolve(message.result ?? {});
      } else for (const listener of listeners) listener(message);
    }
  });

  return {
    send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
      if (closed) return Promise.reject(new Error("Chromeとの接続が切れた"));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        input.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
      });
    },
    on(listener: (message: CdpMessage) => void) {
      listeners.add(listener);
    },
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createPageFetcher(options: { chrome?: string } = {}): FetchPage {
  const chrome = options.chrome || "google-chrome-stable";

  return async ({ url, hosts }) => {
    if (!isAllowedNavigation(url, hosts)) return { kind: "failed", reason: "blocked" };
    const profileDir = await mkdtemp(join(tmpdir(), "morrow-web-"));
    const proxy = createGuardProxy();
    let child: ChildProcess | undefined;
    let timer: NodeJS.Timeout | undefined;
    const kill = () => {
      // 自分が起こしたプロセスグループだけを止める（子プロセスを残さない）
      if (child?.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // 終了済み
        }
      }
    };
    try {
      await new Promise<void>((resolve, reject) => {
        proxy.server.once("error", reject);
        proxy.server.listen(0, "127.0.0.1", resolve);
      });
      const address = proxy.server.address();
      if (typeof address !== "object" || !address) return { kind: "failed", reason: "no_browser" };
      child = spawn(chrome, chromeArgs(profileDir, address.port), {
        detached: true,
        stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
        // ブリッジの環境変数（トークン）を渡さない
        env: { PATH: process.env.PATH ?? "", HOME: profileDir, LANG: "ja_JP.UTF-8" } as unknown as NodeJS.ProcessEnv,
      });

      const deadline = new Promise<FetchPageResult>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "failed", reason: "timeout" }), PAGE_TIMEOUT_MS);
      });
      return await Promise.race([deadline, readPage(cdpClient(child), url, hosts)]);
    } catch {
      return { kind: "failed", reason: "no_browser" };
    } finally {
      if (timer) clearTimeout(timer);
      kill();
      proxy.close();
      await rm(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
    }
  };
}

async function readPage(cdp: ReturnType<typeof cdpClient>, url: string, hosts: readonly string[]): Promise<FetchPageResult> {
  // ここで失敗するのは起動できない回（サンドボックスを含む）
  await cdp.send("Browser.getVersion");
  await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" });
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
  const tree = (await cdp.send("Page.getFrameTree", {}, sessionId)) as { frameTree: { frame: { id: string } } };
  const mainFrame = tree.frameTree.frame.id;

  let blockedUrl: string | null = null;
  let status: number | null = null;
  let loaded: () => void = () => {};
  const load = new Promise<void>((resolve) => {
    loaded = resolve;
  });

  cdp.on((message) => {
    if (message.sessionId !== sessionId) return;
    const params = message.params ?? {};
    if (message.method === "Fetch.requestPaused") {
      const target = (params.request as { url?: string } | undefined)?.url ?? "";
      const requestId = params.requestId;
      if (params.frameId === mainFrame && !isAllowedNavigation(target, hosts)) {
        blockedUrl ??= target;
        void cdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" }, sessionId).catch(() => {});
        loaded();
      } else void cdp.send("Fetch.continueRequest", { requestId }, sessionId).catch(() => {});
    } else if (message.method === "Network.responseReceived" && params.type === "Document" && params.frameId === mainFrame) {
      status = (params.response as { status?: number } | undefined)?.status ?? null;
    } else if (message.method === "Page.loadEventFired") loaded();
    else if (message.method === "Page.javascriptDialogOpening") {
      void cdp.send("Page.handleJavaScriptDialog", { accept: false }, sessionId).catch(() => {});
    }
  });

  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Network.enable", {}, sessionId);
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] }, sessionId);
  const navigation = (await cdp.send("Page.navigate", { url }, sessionId)) as { errorText?: string };

  const blocked = (): FetchPageResult | null => {
    if (blockedUrl === null) return null;
    // https・DNS名の行き先は確認し直せる。それ以外は断るだけ
    return previewTarget(blockedUrl) ? { kind: "redirect", url: blockedUrl } : { kind: "failed", reason: "blocked" };
  };

  if (navigation.errorText && blockedUrl === null) return { kind: "failed", reason: "page_unreachable" };
  await Promise.race([load, sleep(LOAD_WAIT_MS)]);
  await sleep(SETTLE_MS);
  const stopped = blocked();
  if (stopped) return stopped;
  if (status !== null && status >= 400) return { kind: "failed", reason: "http_error" };

  const evaluated = (await cdp.send(
    "Runtime.evaluate",
    { expression: `JSON.stringify({ url: location.href, text: (document.body ? document.body.innerText : "").slice(0, ${PAGE_TEXT_MAX}) })`, returnByValue: true },
    sessionId,
  )) as { result?: { value?: string } };
  const page = JSON.parse(evaluated.result?.value ?? "{}") as { url?: string; text?: string };
  const late = blocked();
  if (late) return late;
  // 読んだ画面が許可したホストのものであることを最後にもう一度確かめる
  if (typeof page.url !== "string" || !isAllowedNavigation(page.url, hosts)) return { kind: "failed", reason: "blocked" };
  if (typeof page.text !== "string" || page.text.trim() === "") return { kind: "failed", reason: "empty_page" };
  return { kind: "ok", text: page.text, url: page.url };
}

import { ChevronDown, CircleAlert, CircleCheck, Plug } from "lucide-react";

import type { ConnectionView } from "@/lib/mcp/connections";
import { MCP_PRESETS, findPreset } from "@/lib/mcp/presets";
import { cn } from "@/lib/utils";

/**
 * 接続の一覧と、新しく繋ぐための導線（#46）。
 *
 * **クライアントJSに依存させない。** 操作はどれもフォームのPOSTで、「繋ぐ」は相手の
 * 認可画面への302そのもの。ハイドレーション前に押しても成立するようにしてある
 * （ログイン・ログアウトと同じ考え方）。
 */

type Props = {
  connections: ConnectionView[];
  error?: string;
  connected?: string;
};

export function ConnectionList({ connections, error, connected }: Props) {
  // 一度でも繋いだサービスは上のカードの「繋ぎ直す」から扱うので、下には出さない（#1641）。
  const addedUrls = new Set(connections.map((c) => c.url));

  return (
    // 見出しは`h3`から始める。設定の画面（#71）では「返答のモデル」と並ぶ節の1つになった。
    <section className="flex flex-col gap-5">
      <header>
        <h3 className="text-sm font-medium">接続</h3>
        <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-muted">
          外部サービスと繋ぐと、確認待ちのタスクや天気にそのデータを使えます。
        </p>
      </header>

      {connected && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-xl border border-accent/30 bg-accent-surface px-4 py-2.5 text-sm"
        >
          <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
          {connected} に繋がりました。
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-surface px-4 py-2.5 text-sm text-danger"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}

      <div className="flex flex-col gap-2.5">
        <h4 className="text-[0.6875rem] font-bold tracking-[0.1em] text-muted">繋いでいるもの</h4>

        {connections.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-5 text-sm text-muted">
            まだ何も繋いでいません。下から選んで繋いでください。
          </p>
        ) : (
          connections.map((connection) => (
            <div key={connection.id} className="rounded-xl border border-border bg-surface px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <b className="truncate text-sm font-medium">{connection.label}</b>
                  <StatusBadge connection={connection} />
                </div>

                {/* スマホでは名前の下に3つを横いっぱいに並べる。 */}
                <div className="flex basis-full items-center gap-1.5 sm:basis-auto">
                  <ReconnectButton connection={connection} />
                  <ActionButton
                    action={connection.enabled ? "disable" : "enable"}
                    id={connection.id}
                    label={connection.enabled ? "使わない" : "使う"}
                  />
                  <ActionButton action="delete" id={connection.id} label="削除" danger />
                </div>
              </div>

              <ToolList url={connection.url} />
            </div>
          ))
        )}
      </div>

      <div className="flex flex-col gap-2.5">
        <h4 className="text-[0.6875rem] font-bold tracking-[0.1em] text-muted">新しく繋ぐ</h4>

        {MCP_PRESETS.filter((preset) => !addedUrls.has(preset.url)).map((preset) => (
          <form
            key={preset.id}
            action="/api/connections"
            method="post"
            className="flex flex-wrap items-center gap-x-3 gap-y-2.5 rounded-xl border border-border bg-surface px-4 py-3"
          >
            <input type="hidden" name="action" value="connect" />
            <input type="hidden" name="url" value={preset.url} />
            <input type="hidden" name="label" value={preset.label} />

            <div className="min-w-0 flex-1">
              <b className="block text-sm font-medium">{preset.label}</b>
              <span className="mt-0.5 block text-[0.6875rem] leading-relaxed text-muted">
                {preset.description}
              </span>
            </div>

            <button
              type="submit"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-accent-foreground transition-opacity hover:opacity-90"
            >
              <Plug className="size-3.5" aria-hidden="true" />
              繋ぐ
            </button>
          </form>
        ))}

        <form
          action="/api/connections"
          method="post"
          className="flex flex-col gap-2.5 rounded-xl border border-border bg-surface px-4 py-3"
        >
          <input type="hidden" name="action" value="connect" />

          <label className="text-sm font-medium" htmlFor="mcp-url">
            その他のMCPサーバー
          </label>
          <p className="text-[0.6875rem] leading-relaxed text-muted">
            公開されているリモートMCPサーバーのURLを入れて繋げます。
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <input
              id="mcp-url"
              name="url"
              type="url"
              required
              placeholder="https://example.com/mcp"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent"
            />
            <input
              name="label"
              type="text"
              maxLength={60}
              placeholder="表示名（省略可）"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent md:max-w-[12rem]"
            />
            <button
              type="submit"
              className="shrink-0 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-accent-foreground transition-opacity hover:opacity-90"
            >
              繋ぐ
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}

/**
 * その接続のツール一覧（#167・#1641）。`<details>` なのでJSなしで開閉できる。
 *
 * **プリセットに無い接続（利用者が自分でURLを入れて繋いだもの）では何も出さない。**
 * 把握していないものを並べると、繋げば何でも聞けるように読める。
 */
function ToolList({ url }: { url: string }) {
  const preset = findPreset(url);
  if (!preset || preset.tools.length === 0) return null;

  const count = preset.tools.reduce((sum, { items }) => sum + items.length, 0);

  return (
    <details className="group mt-3 border-t border-border">
      <summary className="-mb-1.5 flex cursor-pointer list-none items-center justify-between pt-2.5 pb-1.5 text-xs text-muted [&::-webkit-details-marker]:hidden">
        ツール一覧（{count}）
        <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>

      <div className="flex flex-col gap-2.5 pt-3">
        {preset.tools.map(({ group, items }) => (
          <div key={group} className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-2.5">
            <p className="shrink-0 pt-0.5 text-[0.6875rem] text-muted sm:w-24">{group}</p>
            <ul className="flex min-w-0 flex-wrap gap-1.5">
              {items.map((item) => (
                <li key={item} className="rounded-full border border-border bg-background px-2.5 py-0.5 text-xs">
                  {item}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

/** 同じURL・表示名で認可をやり直す。失敗しても今の接続は残る（#453）。 */
function ReconnectButton({ connection }: { connection: ConnectionView }) {
  return (
    <form action="/api/connections" method="post" className="flex-1 sm:flex-none">
      <input type="hidden" name="action" value="connect" />
      <input type="hidden" name="url" value={connection.url} />
      <input type="hidden" name="label" value={connection.label} />
      <button
        type="submit"
        className="w-full whitespace-nowrap rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs transition-colors hover:bg-rail-active"
      >
        繋ぎ直す
      </button>
    </form>
  );
}

function StatusBadge({ connection }: { connection: ConnectionView }) {
  const [text, tone] = !connection.connected
    ? ["未接続", "text-danger"]
    : connection.enabled
      ? ["使用中", "text-muted"]
      : ["休止中", "text-muted"];

  return <span className={cn("shrink-0 text-[0.6875rem]", tone)}>{text}</span>;
}

function ActionButton({
  action,
  id,
  label,
  danger,
}: {
  action: string;
  id: string;
  label: string;
  danger?: boolean;
}) {
  return (
    <form action="/api/connections" method="post" className="flex-1 sm:flex-none">
      <input type="hidden" name="action" value={action} />
      <input type="hidden" name="id" value={id} />
      <button
        type="submit"
        className={cn(
          "w-full whitespace-nowrap rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-muted transition-colors hover:bg-rail-active",
          danger && "text-danger",
        )}
      >
        {label}
      </button>
    </form>
  );
}

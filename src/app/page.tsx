import { redirect } from "next/navigation";

import { getCurrentUser } from "@/lib/auth-user";
import { isHermesProfileOwner } from "@/lib/hermes/profile-owner";

/**
 * 起動の入口（`/`。#1730）。PWAの `start_url`・iOSの殻・ログイン直後はここへ来るので、チャットを最初に出す。
 * チャットを使えるのはHermes profileの持ち主だけなので、それ以外は確認待ちへ送る。
 */
export default async function HomePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  redirect(isHermesProfileOwner(user) ? "/chat" : "/pending");
}

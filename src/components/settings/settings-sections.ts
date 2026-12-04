/** 設定の5画面（#1244）。左メニューの「設定」の選択状態・見出し・タブが同じ表を見る。 */
const SECTIONS = [
  { href: "/settings", label: "一般", hermesOnly: false },
  { href: "/models", label: "モデル", hermesOnly: false },
  // スキル・記憶・定期実行はHermes profileの持ち主だけ（#1181）。
  { href: "/skills", label: "スキル", hermesOnly: true },
  { href: "/memory", label: "記憶", hermesOnly: true },
  { href: "/schedules", label: "定期実行", hermesOnly: true },
] as const;

export function settingsTabsFor(showHermesProfile: boolean) {
  return SECTIONS.filter((section) => showHermesProfile || !section.hermesOnly);
}

export function isSettingsPath(pathname: string): boolean {
  return SECTIONS.some((section) => section.href === pathname);
}

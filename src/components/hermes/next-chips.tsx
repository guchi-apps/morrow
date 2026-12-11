"use client";

/**
 * 秘書の返答の下に出す「次に頼めそうなこと」のチップ（#1548）。選び方は `nextChipsOf()`（`next-chips-core.ts`）。
 * 見た目は声かけのチップ（#1546。`secretary-greeting.tsx`）と揃える。押すとその文で送る。
 */
export function NextChips({ chips, disabled, onAsk }: { chips: readonly string[]; disabled: boolean; onAsk: (text: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="次に頼めそうなこと">
      {chips.map((chip) => (
        <button
          key={chip}
          type="button"
          disabled={disabled}
          onClick={() => onAsk(chip)}
          className="rounded-full border border-border bg-background px-3 py-1 text-[12.5px] text-foreground hover:bg-rail-active disabled:opacity-50"
        >
          {chip}
        </button>
      ))}
    </div>
  );
}

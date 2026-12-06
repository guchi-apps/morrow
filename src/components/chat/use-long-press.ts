"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

/** 長押しが成立するまでの時間。`globals.css` の押下中の表示（0.15秒待って0.35秒でたまる）と合わせる。 */
export const LONG_PRESS_MS = 500;
/** これ以上指が動いたら取り消す（px）。 */
const MOVE_TOLERANCE = 10;

/**
 * リンクの長押し（#1478）。返す `handlers` をリンクへ渡す。短く押せば今まで通りの移動で、
 * 長押しが成立した回は指を離したときのクリックを打ち消す（`next/link` は `preventDefault` されたクリックでは移動しない）。
 */
export function useLongPress(onLongPress: () => void) {
  const [pressing, setPressing] = useState(false);
  const timerRef = useRef<number | null>(null);
  const originRef = useRef({ x: 0, y: 0 });
  const firedRef = useRef(false);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    setPressing(false);
  }, []);

  useEffect(() => cancel, [cancel]);

  const handlers = {
    onPointerDown: (event: PointerEvent) => {
      firedRef.current = false;
      if (!event.isPrimary || event.button !== 0) return;
      cancel();
      originRef.current = { x: event.clientX, y: event.clientY };
      setPressing(true);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        firedRef.current = true;
        setPressing(false);
        onLongPress();
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event: PointerEvent) => {
      if (timerRef.current === null) return;
      const { x, y } = originRef.current;
      if (Math.hypot(event.clientX - x, event.clientY - y) > MOVE_TOLERANCE) cancel();
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onClick: (event: MouseEvent) => {
      // キーボードでの決定（detailが0）は打ち消さない
      if (firedRef.current && event.detail !== 0) event.preventDefault();
      firedRef.current = false;
    },
    // 長押しで出るメニュー（Android）を抑える。右クリックはそのまま
    onContextMenu: (event: MouseEvent) => {
      if (timerRef.current !== null || firedRef.current) event.preventDefault();
    },
  };

  return { pressing, handlers };
}

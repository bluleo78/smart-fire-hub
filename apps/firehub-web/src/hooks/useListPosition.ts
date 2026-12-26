/**
 * 「뒤로」 돌아온 목록의 자리를 되살리는 훅 (WD-2060).
 */
import { useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { readListPosition, saveListPosition } from '@/lib/list-position';

/**
 * 지금 기록 칸의 목록 키 — 「뒤로」 오면 같고, 다른 화면·탭에서 새로 들어오면 달라 처음부터 보인다.
 * @param listId 한 화면의 목록들을 가르는 이름
 */
export function useListPositionKey(listId: string): string {
  return `${useLocation().key}:${listId}`;
}

/**
 * 표 상자의 스크롤 위치를 스크롤할 때마다 저장하고, 같은 기록 칸으로 돌아오면 되살린다.
 * 떠날 때 한 번 읽지 않는 것은 그때 값을 믿을 수 없기 때문이다 — 행이 준 뒤면 브라우저가 이미 위치를 줄였고,
 * 본문이 숨었거나 표가 빠진 뒤면 0 으로 읽힌다.
 *
 * @param ref 스크롤하는 표 상자
 * @param key useListPositionKey 의 값
 * @param ready 이 기록 칸의 행이 그려졌는지 — 자리표시 행이면 거짓. 그 전에는 상자가 짧아 되살려도 줄어든다
 */
export function useListScrollRestoration(
  ref: React.RefObject<HTMLElement | null>,
  key: string,
  ready: boolean,
): void {
  /** 이미 되살린 기록 칸 — 「더 보기」로 ready 가 꺼졌다 켜져도 사용자가 옮긴 위치를 되돌리지 않는다 */
  const restoredKeyRef = useRef<string | null>(null);

  // 페인트 전에 옮겨야 맨 위가 한 프레임 보이지 않는다
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !ready) return;

    const save = () => {
      // 본문이 숨은 동안(AI 전체 화면, WD-1786)은 scrollTop 이 0 으로 읽히므로 저장하지 않는다
      if (!el.closest('[hidden]')) saveListPosition(key, { scrollTop: el.scrollTop });
    };

    const saved = restoredKeyRef.current === key ? undefined : readListPosition(key)?.scrollTop;
    restoredKeyRef.current = key;
    if (saved !== undefined) el.scrollTop = saved;
    else save(); // ready 가 꺼진 동안 옮긴 위치, 또는 처음 온 칸이 이어받은 위치

    el.addEventListener('scroll', save, { passive: true });
    return () => el.removeEventListener('scroll', save);
  }, [ref, key, ready]);
}

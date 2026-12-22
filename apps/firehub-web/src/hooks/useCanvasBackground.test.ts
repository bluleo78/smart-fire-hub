/**
 * useCanvasBackground 단위 테스트 (#507).
 *
 * 무엇: `--background` CSS 변수 계산값을 Cytoscape 호환 `rgb()`로 변환해 읽어오고,
 *       documentElement의 class가 바뀌면(다크/라이트 전환 · 테마 컬러 전환 모두 class 변경으로
 *       구현돼 있다) 값을 다시 읽는지 검증한다.
 * 왜:   테마 컬러(indigo/ocean/sunset)마다 `--background`가 다른데, 캔버스(cytoscape) 스타일시트가
 *       리터럴 색을 고정으로 쓰던 것이 원인이었다. 이 훅이 최신값을 못 따라가면 수정 자체가 무의미해진다.
 *       **회귀(#507 크로스체크)**: 원시 `oklch(...)` 문자열을 그대로 반환하면 Cytoscape 색상 파서가
 *       이를 이해하지 못해 파싱 실패로 폴백된다 — 이 훅은 반드시 `rgb()`로 변환된 값을 반환해야 한다.
 *       기대 rgb 값은 각 oklch 좌표를 OKLab→선형 sRGB 변환식으로 직접 계산해 얻었다
 *       (`oklch(0.13 0.015 280)` → `rgb(6, 7, 13)`, `oklch(0.12 0.015 210)` → `rgb(1, 7, 8)`).
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { toCytoscapeColor, useCanvasBackground } from './useCanvasBackground';

describe('useCanvasBackground', () => {
  const root = document.documentElement;

  beforeEach(() => {
    root.style.setProperty('--background', 'oklch(0.13 0.015 280)');
  });

  afterEach(() => {
    root.style.removeProperty('--background');
    root.className = '';
  });

  it('초기 렌더에서 현재 --background 계산값을 rgb()로 변환해 반환한다', () => {
    const { result } = renderHook(() => useCanvasBackground());
    expect(result.current).toBe('rgb(6, 7, 13)');
  });

  it('documentElement class가 바뀌면(테마 컬러 전환) 최신 --background를 rgb()로 변환해 갱신한다', async () => {
    const { result } = renderHook(() => useCanvasBackground());
    expect(result.current).toBe('rgb(6, 7, 13)');

    // 실제 테마 컬러 전환(useThemeColor)이 하는 일과 동일 — class를 바꾸고, 그 결과로
    // --background 계산값이 바뀌었다고 가정한다(jsdom은 실제 CSS cascade를 계산하지 않으므로
    // class 변경과 함께 변수 값도 함께 세팅해 MutationObserver 트리거만 검증한다).
    act(() => {
      root.style.setProperty('--background', 'oklch(0.12 0.015 210)');
      root.classList.add('theme-ocean');
    });

    // MutationObserver 콜백은 마이크로태스크로 큐잉되므로 한 틱 기다린다.
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current).toBe('rgb(1, 7, 8)');
  });

  it('oklch가 아닌 값(이미 호환 형식)은 변환 없이 그대로 통과시킨다', () => {
    root.style.setProperty('--background', '#121110');
    const { result } = renderHook(() => useCanvasBackground());
    expect(result.current).toBe('#121110');
  });

  // WD-1703: 운영 빌드 CSS 압축기가 다시 쓴 `oklch(97.5% .003 264)` 도 rgb 로 바꿔야 한다.
  it('압축된 oklch(퍼센트 L, 앞자리 0 생략) --background 를 rgb()로 변환한다', () => {
    root.style.setProperty('--background', 'oklch(97.5% .003 264)');
    const { result } = renderHook(() => useCanvasBackground());
    expect(result.current).toBe('rgb(246, 247, 249)');
  });
});

describe('toCytoscapeColor', () => {
  it('압축 표기(97.5%, .003)와 일반 표기가 같은 rgb 가 된다', () => {
    expect(toCytoscapeColor('oklch(97.5% .003 264)')).toBe('rgb(246, 247, 249)');
    expect(toCytoscapeColor('oklch(0.975 0.003 264)')).toBe('rgb(246, 247, 249)');
  });

  it('대문자·여분 공백·각도 단위(deg·turn·rad·grad)·음수 색상각을 읽는다', () => {
    expect(toCytoscapeColor('OKLCH( 0.13  0.015  280deg )')).toBe('rgb(6, 7, 13)');
    expect(toCytoscapeColor('oklch(0.13 0.015 -80)')).toBe('rgb(6, 7, 13)');
    // 280° = 0.7777…turn = 4.8869…rad = 311.11…grad
    expect(toCytoscapeColor('oklch(0.13 0.015 .77778turn)')).toBe('rgb(6, 7, 13)');
    expect(toCytoscapeColor('oklch(0.13 0.015 4.88692rad)')).toBe('rgb(6, 7, 13)');
    expect(toCytoscapeColor('oklch(0.13 0.015 311.111grad)')).toBe('rgb(6, 7, 13)');
  });

  it('범위 밖 L·음수 C 는 CSS 처럼 자른다', () => {
    expect(toCytoscapeColor('oklch(0.9 -0.05 200)')).toBe(toCytoscapeColor('oklch(0.9 0 200)'));
    expect(toCytoscapeColor('oklch(150% 0 0)')).toBe('rgb(255, 255, 255)');
  });

  it('none 은 0, 채도 퍼센트는 100% = 0.4 로 읽는다', () => {
    expect(toCytoscapeColor('oklch(97.5% none none)')).toBe('rgb(247, 247, 247)');
    expect(toCytoscapeColor('oklch(0.13 3.75% 280)')).toBe('rgb(6, 7, 13)');
  });

  it('알파는 버리되 매칭은 실패하지 않는다', () => {
    expect(toCytoscapeColor('oklch(0.13 0.015 280 / 0.5)')).toBe('rgb(6, 7, 13)');
    expect(toCytoscapeColor('oklch(0.13 0.015 280 / 50%)')).toBe('rgb(6, 7, 13)');
  });

  it('cytoscape 가 아는 형식은 그대로 통과시킨다', () => {
    expect(toCytoscapeColor('#121110')).toBe('#121110');
    expect(toCytoscapeColor('rgb(1, 2, 3)')).toBe('rgb(1, 2, 3)');
    expect(toCytoscapeColor('rgba(1,2,3,0.5)')).toBe('rgba(1,2,3,0.5)');
    expect(toCytoscapeColor('#abc')).toBe('#abc');
    expect(toCytoscapeColor('hsl(0, 0%, 100%)')).toBe('hsl(0, 0%, 100%)');
  });

  it('못 읽는 값과 빈 값은 빈 문자열(폴백)이다', () => {
    expect(toCytoscapeColor('color-mix(in oklch, red, blue)')).toBe('');
    expect(toCytoscapeColor('lab(50% 0 0)')).toBe('');
    expect(toCytoscapeColor('oklch(abc)')).toBe('');
    // 공백 구분 rgb/hsl 은 cytoscape 가 못 읽는다(검정 렌더)
    expect(toCytoscapeColor('hsl(0 0% 100%)')).toBe('');
    expect(toCytoscapeColor('rgb(1 2 3)')).toBe('');
    // 항별 단위 위반
    expect(toCytoscapeColor('oklch(0.5deg 0.1 20)')).toBe('');
    expect(toCytoscapeColor('oklch(0.5 0.1 50%)')).toBe('');
    // 비색 값
    expect(toCytoscapeColor('var(--x)')).toBe('');
    expect(toCytoscapeColor('inherit')).toBe('');
    // cytoscape 파서보다 느슨한 형식 — 넘기면 검정으로 렌더된다
    expect(toCytoscapeColor('#f6f7f9ff')).toBe('');
    expect(toCytoscapeColor('#fffa')).toBe('');
    expect(toCytoscapeColor('rgb( 246, 247, 249 )')).toBe('');
    expect(toCytoscapeColor('rgba(1,2,3,50%)')).toBe('');
    expect(toCytoscapeColor('hsl(220deg, 10%, 97%)')).toBe('');
    // 색 이름은 cytoscape 표와 맞추지 않고 폴백으로 보낸다
    expect(toCytoscapeColor('white')).toBe('');
    expect(toCytoscapeColor('Canvas')).toBe('');
    expect(toCytoscapeColor('')).toBe('');
  });
});

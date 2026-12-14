/**
 * MapView 시험 (WD-1436 기타 탭) — dataset-map-tab.spec.ts 의 「밝은/어두운 스타일 URL」 2건(#180·#258)을 옮겼다.
 * 지도 생성 때 테마에 맞는 스타일 URL(밝음 /styles/liberty, 어두움 /styles/dark)을 쓰는지 본다.
 * 왜 maplibre 를 가짜로 바꾸나: happy-dom 에는 WebGL 이 없다. Map 생성자에 넘어간 style 값이 선택 결과라 그것만 잡으면 된다 —
 * 실제 스타일 요청이 네트워크로 나가는지는 브라우저가 하는 일이라 이 시험의 몫이 아니다(진짜 지도는 E2E @wiring 이 한 번 띄운다).
 */
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const created = vi.hoisted(() => ({ styles: [] as string[], theme: 'light' as string }));

vi.mock('maplibre-gl', () => {
  class FakeMap {
    constructor(opts: { style: string }) {
      created.styles.push(opts.style);
    }
    addControl() {}
    on() {}
    remove() {}
    resize() {}
    isStyleLoaded() {
      return true;
    }
    setStyle() {}
  }
  class FakeNav {}
  return { default: { Map: FakeMap, NavigationControl: FakeNav } };
});
vi.mock('maplibre-gl/dist/maplibre-gl.css', () => ({}));
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: created.theme }) }));

import { MapView } from './MapView';

beforeEach(() => {
  created.styles.length = 0;
  // happy-dom 에는 ResizeObserver 가 없다 — MapView 가 크기 변화를 지켜보려고 만든다
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
});

describe('MapView 스타일 선택', () => {
  it('라이트 모드에서 LIGHT_STYLE URL(/styles/liberty)로 지도를 만들고 dark 는 쓰지 않는다 (#258·#180)', () => {
    created.theme = 'light';
    const { container } = render(<MapView />);
    expect(container.querySelector('[data-map-style]')).toHaveAttribute('data-map-style', 'light');
    expect(created.styles).toEqual(['https://tiles.openfreemap.org/styles/liberty']);
  });

  it('다크 모드에서 DARK_STYLE URL(/styles/dark)로 지도를 만들고 liberty 는 쓰지 않는다 (#258·#180)', () => {
    created.theme = 'dark';
    const { container } = render(<MapView />);
    expect(container.querySelector('[data-map-style]')).toHaveAttribute('data-map-style', 'dark');
    expect(created.styles).toEqual(['https://tiles.openfreemap.org/styles/dark']);
    // 핵심 회귀: DARK_STYLE ≠ LIGHT_STYLE
    expect(created.styles.some((u) => u.includes('/styles/liberty'))).toBe(false);
  });
});

import { act, render } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { DetailPageTitle, PageTitleOverride, PageTitleSync } from './PageTitleSync';

/**
 * PageTitleSync / PageTitleOverride / DetailPageTitle 단위 테스트 (WD-1553).
 * 경로 이동에 따라 탭 제목이 따라가고, 덮어쓰기가 경로 제목보다 우선하며 언마운트 시 복귀하는지 확인한다.
 */

/** 테스트에서 라우터 밖으로 navigate 를 꺼내 쓰기 위한 탈출구 */
let navigateRef: ReturnType<typeof useNavigate> | null = null;
function NavigateCapture() {
  const navigate = useNavigate();
  // 렌더 중 외부 변수 대입은 lint 위반이라 effect 에서 꺼낸다
  useEffect(() => {
    navigateRef = navigate;
  }, [navigate]);
  return null;
}

function Harness({
  path,
  override,
  name,
  mounted = true,
}: {
  path: string;
  override?: string;
  name?: string | null;
  mounted?: boolean;
}) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <NavigateCapture />
      <PageTitleSync />
      {override && <PageTitleOverride label={override} />}
      {name !== undefined && mounted && <DetailPageTitle name={name} />}
    </MemoryRouter>
  );
}

const BRAND = '운영자 콘솔 · Smart Fire Hub';

describe('PageTitleSync', () => {
  it('경로 기반 제목을 쓰고, 경로가 바뀌면 따라간다', () => {
    render(<Harness path="/tenants" />);
    expect(document.title).toBe(`테넌트 · ${BRAND}`);

    act(() => navigateRef?.('/accounts'));
    expect(document.title).toBe(`계정 · ${BRAND}`);
  });

  it('로그인 전 공개 화면(/signup)도 덮고, 이동하면 따라간다', () => {
    render(<Harness path="/signup" />);
    expect(document.title).toBe(`첫 운영자 계정 · ${BRAND}`);

    act(() => navigateRef?.('/tenants'));
    expect(document.title).toBe(`테넌트 · ${BRAND}`);
  });

  it('없는 경로는 404 제목', () => {
    render(<Harness path="/nope" />);
    expect(document.title).toBe(`페이지를 찾을 수 없음 · ${BRAND}`);
  });

  it('덮어쓰기가 마운트돼 있으면 경로 이름보다 우선하고 언마운트되면 복귀한다', () => {
    const { rerender } = render(<Harness path="/tenants" override="접근 권한 없음" />);
    expect(document.title).toBe(`접근 권한 없음 · ${BRAND}`);

    act(() => navigateRef?.('/accounts'));
    expect(document.title).toBe(`접근 권한 없음 · ${BRAND}`);

    rerender(<Harness path="/tenants" />);
    expect(document.title).toBe(`계정 · ${BRAND}`);
  });
});

describe('DetailPageTitle', () => {
  it('이름이 있으면 「이름 · 섹션 · 브랜드」', () => {
    render(<Harness path="/tenants/7" name="Acme" />);
    expect(document.title).toBe(`Acme · 테넌트 · ${BRAND}`);
  });

  it('이름이 공백뿐이면 섹션 제목에 머문다', () => {
    render(<Harness path="/tenants/7" name="  " />);
    expect(document.title).toBe(`테넌트 · ${BRAND}`);
  });

  it('404 경로에서는 이름을 붙이지 않는다', () => {
    render(<Harness path="/nope/1" name="Acme" />);
    expect(document.title).toBe(`페이지를 찾을 수 없음 · ${BRAND}`);
  });

  it('언마운트되면 섹션 제목으로 돌아간다', () => {
    const { rerender } = render(<Harness path="/tenants/7" name="Acme" />);
    rerender(<Harness path="/tenants/7" name="Acme" mounted={false} />);
    expect(document.title).toBe(`테넌트 · ${BRAND}`);
  });
});

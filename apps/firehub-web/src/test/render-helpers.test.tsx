/**
 * renderScreen·renderPage 자기 시험(WD-1429) — 도구가 MSW·라우터·인증 컨텍스트를 제대로 엮는지 본다.
 */
import { useQuery } from '@tanstack/react-query';
import { act, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { client } from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';
import { renderScreen } from '@/test/renderScreen';

/** GET /ping 결과를 그리고 /next 링크를 두는 시험용 화면 */
function PingScreen() {
  const { data } = useQuery({
    queryKey: ['ping'],
    queryFn: async () => (await client.get<{ msg: string }>('/ping')).data,
  });
  return (
    <div>
      <span>{data?.msg}</span>
      <Link to="/next">다음</Link>
    </div>
  );
}

function WhoAmI() {
  return <span>{useAuth().user?.name}</span>;
}

describe('renderScreen', () => {
  it('MSW 응답을 그리고 링크 이동이 location() 에 반영된다', async () => {
    const { user, location } = renderScreen(<PingScreen />, {
      handlers: [http.get('/api/v1/ping', () => HttpResponse.json({ msg: 'pong' }))],
    });
    expect(await screen.findByText('pong')).toBeVisible();
    await user.click(screen.getByRole('link', { name: '다음' }));
    expect(location()).toBe('/next');
  });

  it('auth 덮어쓰기가 useAuth().user 에 반영된다', () => {
    renderScreen(<WhoAmI />, {
      auth: { user: { id: 9, username: 'zed', name: '덮어쓴이름', email: 'z@x.com' } as never },
    });
    expect(screen.getByText('덮어쓴이름')).toBeVisible();
  });

  it('navigate 직후 렌더 전에도 location() 이 새 주소를 돌려준다 (WD-1659)', async () => {
    // 렌더 밖에서 navigate 를 부를 수 있게 꺼내 둔다
    const nav: { go?: (to: string) => void } = {};
    function NavGrabber() {
      const navigate = useNavigate();
      // 렌더 중 바깥 변수를 바꾸면 react-hooks 규칙에 걸려 effect 로 꺼낸다 —
      // renderScreen 의 render 가 act 안이라 돌아온 뒤에는 이 effect 가 이미 돌아 nav.go 가 채워져 있다
      useEffect(() => {
        nav.go = navigate;
      }, [navigate]);
      return <span>준비</span>;
    }
    const { location } = renderScreen(<NavGrabber />, { path: '/start' });
    expect(screen.getByText('준비')).toBeVisible();
    // act 밖에서 부르면 React 렌더·effect 는 아직 돌지 않는다 — 주소만 바뀐 순간을 본다
    nav.go!('/after?page=2');
    expect(location()).toBe('/after?page=2');
    // 미뤄 둔 렌더를 끝까지 흘려보내 다음 시험에 새지 않게 — 새 주소로 다시 그려진 뒤에도 화면이 남는지 본다
    expect(await screen.findByText('준비')).toBeVisible();
  });
});

describe('renderScreen 의 toastDuration (WD-1799)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 토스트를 띄우고 가짜 시계로 10초(기본 표시 시간 약 4초의 두 배 넘게)를 흘려보낸 뒤 남은 토스트 */
  function toastAfterTenSeconds(opts?: { toastDuration?: number }) {
    vi.useFakeTimers();
    renderScreen(<span>화면</span>, opts);
    act(() => {
      toast('알림');
      // sonner 는 다음 틱에 토스트를 그린다
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByText('알림')).toBeInTheDocument();
    // 표시 시간이 끝나면 닫힘 상태를 그린 뒤 다시 타이머로 지우므로 두 번에 나눠 흘려보낸다
    act(() => vi.advanceTimersByTime(9_000));
    act(() => vi.advanceTimersByTime(1_000));
    return screen.queryByText('알림');
  }

  it('안 주면 앱처럼 토스트가 저절로 사라진다', () => {
    expect(toastAfterTenSeconds()).not.toBeInTheDocument();
  });

  it('Infinity 를 주면 저절로 사라지지 않는다', () => {
    expect(toastAfterTenSeconds({ toastDuration: Infinity })).toBeInTheDocument();
  });
});

/** 알림(토스트) 영역의 접근 가능한 이름 — sonner 기본값은 영어 「Notifications alt+T」다. 앱과 시험용 화면이 같은 한국어 이름을 쓰는지 본다. */
describe('알림(토스트) 영역 이름 (WD-1884)', () => {
  it('앱의 알림 영역 이름은 한국어다', async () => {
    renderPage('/');
    expect(await screen.findByRole('region', { name: /^알림 / }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
  });

  it('시험용 화면(renderScreen)도 앱과 같은 이름을 쓰고, 토스트는 그 영역 안에 뜬다', async () => {
    renderScreen(<div />);
    act(() => {
      toast('저장했습니다');
    });
    const region = await screen.findByRole('region', { name: /^알림 / });
    expect(await within(region).findByText('저장했습니다')).toBeInTheDocument();
  });
});

describe('renderPage', () => {
  it('세션 표식으로 부팅해 사이드바 홈 링크를 그린다', async () => {
    renderPage('/');
    expect(await screen.findByRole('link', { name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeVisible();
  });

  it('permissions 가 비면 /admin/settings 는 접근 불가 안내를 그린다', async () => {
    renderPage('/admin/settings', { permissions: [] });
    expect(await screen.findByTestId('screen-forbidden', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeVisible();
  });
});

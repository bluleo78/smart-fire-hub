/**
 * renderScreen·renderPage 자기 시험(WD-1429) — 도구가 MSW·라우터·인증 컨텍스트를 제대로 엮는지 본다.
 */
import { useQuery } from '@tanstack/react-query';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Link } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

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

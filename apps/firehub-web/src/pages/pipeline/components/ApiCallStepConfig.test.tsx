/**
 * ApiCallStepConfig — 연결 모드 「추가 경로」 필수 표시·테스트 호출 문구 회귀 테스트 (WD-1465)
 *
 * 서버·실행기는 연결 모드의 path 를 필수로 본다. 칸이 필수로 보이지 않거나 저장·테스트 호출 문구가 어긋나면
 * 어느 칸을 채울지 알 수 없으므로, 칸 표시(별표·aria-required·placeholder)와 테스트 호출 토스트를 함께 잰다.
 */
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';
import type { ApiConnectionSelectable } from '@/types/api-connection';

import { API_PATH_REQUIRED_MESSAGE } from '../hooks/stepColumnValidation';
import ApiCallStepConfig from './ApiCallStepConfig';

const connection: ApiConnectionSelectable = {
  id: 7,
  name: '화재 API',
  authType: 'NONE',
  baseUrl: 'https://api.example.com',
};

/** 연결 모드(apiConnectionId 설정)로 그린다 — 연결 목록(selectable)만 MSW 로 응답한다 */
function renderSaved(opts: { path?: string; readOnly?: boolean } = {}) {
  return renderScreen(
    <ApiCallStepConfig
      apiConfig={{ path: opts.path ?? '' }}
      apiConnectionId={connection.id}
      onChange={() => {}}
      onConnectionChange={() => {}}
      readOnly={opts.readOnly ?? false}
    />,
    {
      handlers: [http.get('/api/v1/api-connections/selectable', () => HttpResponse.json([connection]))],
    },
  );
}

describe('ApiCallStepConfig 연결 모드 추가 경로 (WD-1465)', () => {
  it('추가 경로 칸은 필수로 표시된다 — 별표(aria-hidden)·aria-required·「선택」 없는 placeholder', async () => {
    renderSaved();

    const input = await screen.findByRole('textbox', { name: /추가 경로/ });
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(input).toHaveAttribute('placeholder', '/v1/data');
    // 별표는 라벨 안에 있고 스크린리더에는 숨긴다
    const label = document.querySelector(`label[for="${input.id}"]`) as HTMLElement;
    expect(label.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(label.textContent).toContain('*');
  });

  it('읽기 전용이면 aria-required 를 알리지 않는다', async () => {
    renderSaved({ readOnly: true });

    const input = await screen.findByRole('textbox', { name: /추가 경로/ });
    expect(input).not.toHaveAttribute('aria-required');
  });

  it.each([
    ['빈 경로', ''],
    ['공백뿐인 경로', '   '],
  ])('테스트 호출 때 %s 면 저장 검증과 같은 문구의 토스트로 막는다', async (_name, path) => {
    // 미리보기 API 핸들러가 없다 — 호출이 나가면 처리하지 않은 요청으로 실패한다
    const { user } = renderSaved({ path });

    await screen.findByRole('textbox', { name: /추가 경로/ });
    await user.click(screen.getByRole('button', { name: /테스트 호출/ }));

    expect(await screen.findByText(API_PATH_REQUIRED_MESSAGE)).toBeInTheDocument();
  });
});

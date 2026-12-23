/**
 * ApiCallStepConfig — 연결 모드 「추가 경로」 필수 표시·테스트 호출 문구 회귀 테스트 (WD-1465)
 *
 * 서버·실행기는 연결 모드의 path 를 필수로 본다. 칸이 필수로 보이지 않거나 저장·테스트 호출 문구가 어긋나면
 * 어느 칸을 채울지 알 수 없으므로, 칸 표시(별표·aria-required·placeholder)와 테스트 호출 토스트를 함께 잰다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, type HttpHandler, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { COMPOSING_ESCAPES, expectKeptOnComposingEscape } from '@/test/ime';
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

/**
 * 연결 모드(apiConnectionId 설정)로 그린다 — 연결 목록(selectable)을 MSW 로 응답한다.
 * @param opts.extraHandlers 시험이 더 얹는 핸들러(미리보기 호출 횟수를 세는 것 등)
 */
function renderSaved(opts: { path?: string; readOnly?: boolean; extraHandlers?: HttpHandler[]; extraConfig?: Record<string, unknown> } = {}) {
  return renderScreen(
    <ApiCallStepConfig
      apiConfig={{ path: opts.path ?? '', ...opts.extraConfig }}
      apiConnectionId={connection.id}
      onChange={() => {}}
      onConnectionChange={() => {}}
      readOnly={opts.readOnly ?? false}
      // WD-1464 가 필수로 만든 출력 자동 생성 여부 — 이 시험은 연결 모드 표시만 보므로 지정 출력(false)으로 둔다
      autoOutput={false}
    />,
    {
      handlers: [
        http.get('/api/v1/api-connections/selectable', () => HttpResponse.json([connection])),
        ...(opts.extraHandlers ?? []),
      ],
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
    // 미리보기 요청이 나갔는지 직접 센다 — 핸들러를 두지 않으면 처리하지 않은 요청이 되어 앱 코드의 catch 에 삼켜진 채 지나갈 수 있어,
    // 「요청 없이 막았다」를 호출 횟수 0 으로 단언한다
    let previewCalls = 0;
    const { user } = renderSaved({
      path,
      extraHandlers: [
        http.post('/api/v1/pipelines/api-call/preview', () => {
          previewCalls += 1;
          return HttpResponse.json({ success: true, rawJson: null, rows: [], columns: [], totalExtractedRows: 0, errorMessage: null });
        }),
      ],
    });

    await screen.findByRole('textbox', { name: /추가 경로/ });
    await user.click(screen.getByRole('button', { name: /테스트 호출/ }));

    expect(await screen.findByText(API_PATH_REQUIRED_MESSAGE)).toBeInTheDocument();
    expect(previewCalls).toBe(0);
  });
});

describe('ApiCallStepConfig 테스트 호출이 스텝 응답 크기 한도를 보낸다 (WD-1572)', () => {
  /** 미리보기 요청 본문을 모아 둔다 — 서버가 실행과 같은 한도를 쓰려면 편집기가 스텝 한도를 알려야 한다 */
  async function clickPreview(extraConfig?: Record<string, unknown>) {
    const bodies: Record<string, unknown>[] = [];
    const { user } = renderSaved({
      path: '/todos',
      extraConfig,
      extraHandlers: [
        http.post('/api/v1/pipelines/api-call/preview', async ({ request }) => {
          bodies.push((await request.json()) as Record<string, unknown>);
          return HttpResponse.json({ success: true, rawJson: null, rows: [], columns: [], totalExtractedRows: 0, errorMessage: null });
        }),
      ],
    });
    await screen.findByRole('textbox', { name: /추가 경로/ });
    await user.click(screen.getByRole('button', { name: /테스트 호출/ }));
    await vi.waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    return bodies[0];
  }

  it('스텝에 저장된 maxResponseSizeMb 를 요청 본문에 싣는다', async () => {
    const body = await clickPreview({ maxResponseSizeMb: 25 });
    expect(body.maxResponseSizeMb).toBe(25);
  });

  it('값이 없으면 키를 넣지 않는다(서버 기본 한도 사용)', async () => {
    const body = await clickPreview();
    expect(body).not.toHaveProperty('maxResponseSizeMb');
  });
});

interface MappingRow {
  sourceField: string;
  targetColumn: string;
}

/**
 * 자동 채움 매핑을 깔고 출력 정책(autoOutput)을 마음대로 바꿔 보는 시험용 부모 —
 * 실제 편집기처럼 onChange 받은 설정을 되돌려 받는다(WD-1464 리뷰 후속 2).
 */
function MappingHarness({
  autoOutput,
  mappings,
  onChange,
}: {
  autoOutput: boolean;
  mappings: MappingRow[];
  onChange: (config: Record<string, unknown>) => void;
}) {
  const [currentAutoOutput, setAutoOutput] = useState(autoOutput);
  const [config, setConfig] = useState<Record<string, unknown>>({
    path: '/todos',
    fieldMappings: mappings,
  });
  return (
    <>
      <button
        type="button"
        onClick={() => setAutoOutput((value) => !value)}
      >
        출력 정책 바꾸기
      </button>
      {/* 사용자 편집을 흉내 낸다 — 설정을 직접 바꿔 리렌더를 유발(실제로는 컴포넌트 onChange 를 탄다) */}
      <button
        type="button"
        onClick={() =>
          setConfig((current) => ({
            ...current,
            fieldMappings: [{ sourceField: 'id', targetColumn: 'id_1' }],
          }))
        }
      >
        매핑 고치기
      </button>
      <ApiCallStepConfig
        apiConfig={config}
        apiConnectionId={connection.id}
        onChange={(next) => {
          onChange(next);
          setConfig(next);
        }}
        onConnectionChange={() => {}}
        readOnly={false}
        autoOutput={currentAutoOutput}
      />
    </>
  );
}

// WD-1464 리뷰 후속 2 — 자동 채움이 만든 대상 컬럼은 출력 정책(autoOutput)이 바뀌면 다시 계산된다
describe('ApiCallStepConfig 출력 정책 변경에 따른 자동 채움 재계산 (WD-1464 리뷰 후속)', () => {
  /** 자동 채움 결과(지정 출력 정책)를 그대로 깔아 둔 매핑 — autoOutput=false 일 때 자동 채움이 만든 값 */
  const autoFilled: MappingRow[] = [
    { sourceField: 'userId', targetColumn: 'user_id' },
    { sourceField: 'id', targetColumn: 'id' },
  ];

  it('지정 출력에서 자동 채움한 매핑은 자동 생성 출력을 고르면 예약어 회피 접미사(id_1)를 다시 넣는다', async () => {
    const changes: Record<string, unknown>[] = [];
    const { user } = renderScreen(
      <MappingHarness autoOutput={false} mappings={autoFilled} onChange={(next) => changes.push(next)} />,
      {
        handlers: [
          http.get('/api/v1/api-connections/selectable', () => HttpResponse.json([connection])),
        ],
      },
    );

    // autoOutput 이 바뀌는 순간(지정 출력 → 자동 생성) 접미사가 다시 붙어야 한다
    await user.click(await screen.findByRole('button', { name: '출력 정책 바꾸기' }));

    expect(changes).toHaveLength(1);
    expect((changes[0].fieldMappings as MappingRow[])).toEqual([
      { sourceField: 'userId', targetColumn: 'user_id' },
      { sourceField: 'id', targetColumn: 'id_1' },
    ]);
  });

  it('자동 생성 출력에서 자동 채움한 매핑(id → id_1)은 지정 출력을 고르면 접미사 없이 다시 나온다', async () => {
    const changes: Record<string, unknown>[] = [];
    const { user } = renderScreen(
      <MappingHarness
        autoOutput
        mappings={[
          { sourceField: 'userId', targetColumn: 'user_id' },
          { sourceField: 'id', targetColumn: 'id_1' },
        ]}
        onChange={(next) => changes.push(next)}
      />,
      {
        handlers: [
          http.get('/api/v1/api-connections/selectable', () => HttpResponse.json([connection])),
        ],
      },
    );

    await user.click(await screen.findByRole('button', { name: '출력 정책 바꾸기' }));

    expect(changes).toHaveLength(1);
    expect(changes[0].fieldMappings).toEqual([
      { sourceField: 'userId', targetColumn: 'user_id' },
      { sourceField: 'id', targetColumn: 'id' },
    ]);
  });

  it('사용자가 직접 고친 매핑은 출력 정책이 바뀌어도 건드리지 않는다', async () => {
    const changes: Record<string, unknown>[] = [];
    const { user } = renderScreen(
      <MappingHarness
        autoOutput
        mappings={[{ sourceField: 'id', targetColumn: 'my_custom_col' }]}
        onChange={(next) => changes.push(next)}
      />,
      {
        handlers: [
          http.get('/api/v1/api-connections/selectable', () => HttpResponse.json([connection])),
        ],
      },
    );

    await user.click(await screen.findByRole('button', { name: '출력 정책 바꾸기' }));

    expect(changes).toHaveLength(0);
  });

  it('출력 정책이 바뀌지 않았다면 값만 바뀌어도 되돌리지 않는다 — 정책 전환 순간에만 계산한다', async () => {
    // 지정 출력(autoOutput=false)에서 자동 채움 값 id 를 사용자가 반대 정책의 결과(id_1)로 고친 경우 —
    // 값 가드만으로는「자동 채움 결과」로 보고 덮어쓰기 쉽다. 정책이 실제로 바뀔 때만 계산해야 한다(리뷰 Important 1)
    const changes: Record<string, unknown>[] = [];
    const { user } = renderScreen(
      <MappingHarness
        autoOutput={false}
        mappings={[{ sourceField: 'id', targetColumn: 'id' }]}
        onChange={(next) => changes.push(next)}
      />,
      {
        handlers: [
          http.get('/api/v1/api-connections/selectable', () => HttpResponse.json([connection])),
        ],
      },
    );

    await user.click(await screen.findByRole('button', { name: '매핑 고치기' }));

    expect(changes).toHaveLength(0);
  });

  it('소스가 빈 행(새로 추가한 행)이 있어도 나머지 미수정 행은 재계산한다', async () => {
    const changes: Record<string, unknown>[] = [];
    const { user } = renderScreen(
      <MappingHarness
        autoOutput={false}
        mappings={[
          { sourceField: 'userId', targetColumn: 'user_id' },
          { sourceField: 'id', targetColumn: 'id' },
          { sourceField: '', targetColumn: '' },
        ]}
        onChange={(next) => changes.push(next)}
      />,
      {
        handlers: [
          http.get('/api/v1/api-connections/selectable', () => HttpResponse.json([connection])),
        ],
      },
    );

    await user.click(await screen.findByRole('button', { name: '출력 정책 바꾸기' }));

    expect(changes).toHaveLength(1);
    expect(changes[0].fieldMappings).toEqual([
      { sourceField: 'userId', targetColumn: 'user_id' },
      { sourceField: 'id', targetColumn: 'id_1' },
      { sourceField: '', targetColumn: '' },
    ]);
  });

  it('한 행을 고쳐도 다른 미수정 행은 재계산하고 고친 행은 그대로 둔다(행 단위)', async () => {
    const changes: Record<string, unknown>[] = [];
    const { user } = renderScreen(
      <MappingHarness
        autoOutput={false}
        mappings={[
          { sourceField: 'id', targetColumn: 'id' },
          { sourceField: 'title', targetColumn: 'my_title' },
        ]}
        onChange={(next) => changes.push(next)}
      />,
      {
        handlers: [
          http.get('/api/v1/api-connections/selectable', () => HttpResponse.json([connection])),
        ],
      },
    );

    await user.click(await screen.findByRole('button', { name: '출력 정책 바꾸기' }));

    expect(changes).toHaveLength(1);
    expect(changes[0].fieldMappings).toEqual([
      { sourceField: 'id', targetColumn: 'id_1' },
      { sourceField: 'title', targetColumn: 'my_title' },
    ]);
  });
});

describe('ApiCallStepConfig 「API 연결」 팝오버 한글 조합 Esc (WD-1754)', () => {
  it.each(COMPOSING_ESCAPES)('조합 중 Esc($form)는 팝오버와 친 글자를 남기고, 이어 누른 보통 Esc 는 닫는다 (WD-1754)', async ({ event }) => {
    const { user } = renderSaved();
    await user.click(await screen.findByRole('combobox', { name: /API 연결/ }));
    const input = await screen.findByPlaceholderText('연결 검색...');

    expectKeptOnComposingEscape(input, event);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(input).not.toBeInTheDocument());
  });
});

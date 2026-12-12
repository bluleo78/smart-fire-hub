/**
 * ReportTemplateDetailPage — 사용자 노출 문구와 단건 조회 실패 분기 (WD-1498)
 *
 * 화면 문구는 「리포트 양식」으로 통일하고, 단건 조회 404 는 「불러오기 실패」가 아니라 없는 양식 안내로 보낸다.
 * 500 같은 그 밖의 실패만 「정보를 불러오는 데 실패」 안내를 쓴다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import { createTemplates } from '../../../e2e/factories/ai-insight.factory';
import ReportTemplateDetailPage from './ReportTemplateDetailPage';

const API = '/api/v1';

/** 상세 화면을 주어진 주소로 띄운다 — 단건 조회 응답만 시험마다 바꾼다 */
function renderDetail(path: string, single?: () => Response) {
  return renderScreen(<ReportTemplateDetailPage />, {
    path,
    route: '/ai-insights/templates/:id',
    handlers: [
      ...authHandlers({ permissions: ['proactive:read', 'proactive:write'] }),
      http.get(`${API}/proactive/templates`, () => HttpResponse.json(createTemplates())),
      http.get(`${API}/proactive/jobs`, () => HttpResponse.json([])),
      ...(single ? [http.get(`${API}/proactive/templates/7`, single)] : []),
    ],
  });
}

describe('ReportTemplateDetailPage 문구·조회 실패 분기 (WD-1498)', () => {
  it('단건 조회가 404 면 없는 양식 안내 토스트를 띄우고 목록으로 이동한다', async () => {
    const view = renderDetail('/ai-insights/templates/7', () => HttpResponse.json({ message: 'not found' }, { status: 404 }));
    expect(await screen.findByText('리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    expect(screen.queryByText(/불러오는 데 실패/)).not.toBeInTheDocument();
  });

  it('단건 조회가 500 이면 「리포트 양식 정보를 불러오는 데 실패했습니다.」 를 띄운다', async () => {
    const view = renderDetail('/ai-insights/templates/7', () => HttpResponse.json({ message: 'boom' }, { status: 500 }));
    expect(await screen.findByText('리포트 양식 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    expect(screen.queryByText(/찾을 수 없습니다/)).not.toBeInTheDocument();
  });

  it('새 양식 화면은 제목 「새 리포트 양식」 이고 입력 안내에 「템플릿」 이 없다', async () => {
    renderDetail('/ai-insights/templates/new');
    expect(await screen.findByRole('heading', { name: '새 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('리포트 양식 이름')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('리포트 양식 설명을 입력하세요')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/템플릿/)).not.toBeInTheDocument();
  });
});

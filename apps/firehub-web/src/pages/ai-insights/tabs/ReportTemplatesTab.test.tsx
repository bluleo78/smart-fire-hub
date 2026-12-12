/**
 * ReportTemplatesTab — 사용자에게 보이는 문구를 「리포트 양식」으로 통일했는지 확인한다 (WD-1499)
 *
 * 같은 대상을 목록은 「템플릿」, 상세·내비게이션은 「리포트 양식」으로 부르던 혼용을 없앤다.
 * 실제 요청(MSW)으로 목록을 그려 제목·버튼·검색 칸에 「템플릿」이 남지 않았는지 본다.
 */
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import type { ReportTemplateSummary } from '../../../api/proactive';
import ReportTemplatesTab from './ReportTemplatesTab';

/** 기본 양식 1건 + 커스텀 양식 1건 */
const templates: ReportTemplateSummary[] = [
  { id: 1, name: '기본 일일 점검', description: null, sectionCount: 2, builtin: true, createdAt: '2026-11-01T00:00:00', updatedAt: '2026-11-01T00:00:00' },
  { id: 2, name: '우리 팀 점검', description: null, sectionCount: 1, builtin: false, createdAt: '2026-11-02T00:00:00', updatedAt: '2026-11-02T00:00:00' },
];

describe('ReportTemplatesTab 문구 (WD-1499)', () => {
  it('제목·버튼·검색 칸이 「리포트 양식」으로 보이고 「템플릿」은 없다', async () => {
    const { container } = renderScreen(<ReportTemplatesTab />, {
      handlers: [
        // 쓰기 권한이 있어야 「새 리포트 양식」 버튼이 보인다
        ...authHandlers({ permissions: ['proactive:write'] }),
        http.get('/api/v1/proactive/templates', () => HttpResponse.json(templates)),
      ],
    });

    expect(await screen.findByRole('heading', { level: 2, name: '기본 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '커스텀 리포트 양식' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '새 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('리포트 양식 이름으로 검색...')).toBeInTheDocument();
    // 화면 어디에도 「템플릿」 문구가 남지 않는다
    expect(container.textContent).not.toContain('템플릿');
  });
});

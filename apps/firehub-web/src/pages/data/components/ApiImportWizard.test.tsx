/**
 * API 가져오기 마법사(ApiImportWizard) 화면 시험 (WD-1436) — E2E dataset-api-import-name.spec.ts 에서 옮겼다.
 * 옮긴 것: 기본 파이프라인 이름·customUrl payload(WD-31④·WD-925), 서버 매핑 거절 문구(WD-154),
 *   실행·트리거 권한별 옵션 노출과 payload(WD-251), URL 형식 검사 문구·aria 연결·trim(WD-909).
 * E2E 에 남긴 것: 창 폭·단계 이름 줄바꿈(WD-375, @layout), 휴지통 누름 영역(WD-1023, @layout),
 *   URL 오류 때 칸으로 초점 이동(WD-909, @input).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { API_FULL_URL_PLACEHOLDER } from '@/lib/api-connection-form';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';

import { createColumn, createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { DATASET_WRITE_PERMISSIONS } from '../../../../e2e/fixtures/dataset.fixture';
import { permissionsHandler } from '../../admin/adminShared.test-helpers';
import { captureRequests, expectNoRequest } from '../dataTest.test-helpers';
import { ApiImportWizard } from './ApiImportWizard';

/** 데이터셋 이름이 요청 본문에 새는지 보려고 눈에 띄는 이름을 쓴다 */
const DATASET = createDatasetDetail({
  id: 1,
  name: '인사 급여',
  rowCount: 0,
  columns: [
    createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
    createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', columnOrder: 1 }),
  ],
});
const URL_OK = 'https://api.example.com/v1/data';
const OK_RESPONSE = { pipelineId: 11, triggerId: null, executionId: null };

/** 마법사를 열린 채로 올린다 — permissions 로 실행·트리거 권한 유무를 정한다 */
function renderWizard(handlers: RequestHandler[] = [], permissions: string[] = DATASET_WRITE_PERMISSIONS): ScreenResult {
  return renderScreen(
    <ApiImportWizard open onOpenChange={() => {}} datasetId={DATASET.id} datasetName={DATASET.name} datasetColumns={DATASET.columns} />,
    { handlers: [...handlers, permissionsHandler(permissions)] },
  );
}

/** 1단계 URL 을 채우고 「다음」 — 2단계(응답 매핑)로 간다 */
async function fillUrl(user: ScreenResult['user'], value = URL_OK) {
  const dialog = await screen.findByRole('dialog');
  const input = within(dialog).getByPlaceholderText(API_FULL_URL_PLACEHOLDER);
  await user.clear(input);
  await user.click(input);
  await user.paste(value);
  return { dialog, input };
}

/** 실행 옵션(4단계)까지 진행한다 — 매핑 1개를 추가해야 3단계로 갈 수 있다 */
async function openOptionsStep(user: ScreenResult['user']) {
  const { dialog } = await fillUrl(user);
  await user.click(within(dialog).getByRole('button', { name: '다음' }));
  await user.click(await within(dialog).findByRole('button', { name: '매핑 추가' }));
  await user.click(within(dialog).getByRole('button', { name: '다음' }));
  await user.click(within(dialog).getByRole('button', { name: '다음' }));
  expect(await within(dialog).findByLabelText('파이프라인 이름')).toBeInTheDocument();
  return dialog;
}

describe('API 가져오기 마법사 — 기본 이름과 payload', () => {
  it('기본 파이프라인 이름은 데이터셋 id 만 쓰고 요청에 데이터셋 이름이 없으며, URL 은 customUrl 로 보낸다 (WD-31④·WD-925)', async () => {
    const create = captureRequests('POST', '/datasets/1/api-import', () => HttpResponse.json(OK_RESPONSE));
    const { user } = renderWizard([create.handler]);
    const dialog = await openOptionsStep(user);

    const nameInput = within(dialog).getByLabelText('파이프라인 이름');
    expect(nameInput).toHaveValue('API Import #1');
    expect(nameInput).toHaveAttribute('placeholder', 'API Import #1');
    // 서버 상한과 같은 100자까지만 입력된다 (WD-2072)
    expect(nameInput).toHaveAttribute('maxlength', '100');

    // 이름을 지워도 같은 기본값으로 보낸다
    await user.clear(nameInput);
    await user.click(within(dialog).getByRole('button', { name: '완료' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    const body = create.calls[0].body as { pipelineName: string; apiConfig: Record<string, unknown> };
    expect(body).toMatchObject({ pipelineName: 'API Import #1' });
    expect(JSON.stringify(body)).not.toContain('인사 급여');
    // 편집기가 읽는 키는 customUrl — 옛 url 키로 보내면 편집기의 URL 칸이 비었다(WD-925)
    expect(body.apiConfig.customUrl).toBe(URL_OK);
    expect(body.apiConfig).not.toHaveProperty('url');
  });

  it('서버가 매핑을 거절하면 그 이유를 그대로 보인다 (WD-154)', async () => {
    const serverMessage = "스텝 'API Data Collection': 비어 있는 매핑 행이 있습니다 — 채우거나 삭제하세요";
    const create = captureRequests('POST', '/datasets/1/api-import', () =>
      HttpResponse.json({ status: 400, error: 'Bad Request', message: serverMessage }, { status: 400 }),
    );
    const { user } = renderWizard([create.handler]);
    const dialog = await openOptionsStep(user);
    await user.click(within(dialog).getByRole('button', { name: '완료' }));

    expect(await screen.findByText(serverMessage)).toBeInTheDocument();
    expect(screen.queryByText('API 임포트 생성에 실패했습니다.')).not.toBeInTheDocument();
  });
});

describe('API 가져오기 마법사 — 실행·트리거 권한 (WD-251)', () => {
  it('실행·트리거 권한이 없으면 즉시 실행·스케줄 옵션을 숨기고 요청에도 싣지 않는다', async () => {
    const create = captureRequests('POST', '/datasets/1/api-import', () => HttpResponse.json(OK_RESPONSE));
    const { user } = renderWizard([create.handler]);
    const dialog = await openOptionsStep(user);
    expect(within(dialog).queryByLabelText('생성 후 즉시 실행')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('스케줄 설정 (선택)')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '완료' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ executeImmediately: false, schedule: null });
  });

  it('실행·트리거 권한이 있으면 두 옵션이 보이고 기본값대로 즉시 실행을 보낸다', async () => {
    const create = captureRequests('POST', '/datasets/1/api-import', () =>
      HttpResponse.json({ pipelineId: 11, triggerId: 5, executionId: 7 }),
    );
    const { user } = renderWizard([create.handler], [...DATASET_WRITE_PERMISSIONS, 'pipeline:execute', 'trigger:write']);
    const dialog = await openOptionsStep(user);
    expect(await within(dialog).findByLabelText('생성 후 즉시 실행')).toBeChecked();
    await user.click(within(dialog).getByLabelText('스케줄 설정 (선택)'));

    await user.click(within(dialog).getByRole('button', { name: '완료' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ executeImmediately: true, schedule: { cronExpression: '0 0 * * *' } });
  });
});

/**
 * WD-909 — 1단계 URL 오류는 토스트가 아니라 칸 아래에 보이고(accessible description·aria-invalid),
 * 앞뒤 공백이 든 정상 URL 은 trim 해서 미리보기·생성에 보낸다. 오류 때 초점이 칸으로 가는 것은 E2E(@input)가 본다.
 */
describe('API 가져오기 마법사 — URL 형식 검사 (WD-909)', () => {
  const cases = [
    { name: '빈 값', value: '', message: 'URL을 입력하세요.' },
    { name: '공백만', value: '   ', message: 'URL을 입력하세요.' },
    { name: '스킴 없음', value: API_FULL_URL_PLACEHOLDER, message: 'URL은 http 또는 https로 시작해야 합니다.' },
    { name: '가운데 공백', value: 'https://exa mple.com', message: 'URL 형식이 올바르지 않습니다.' },
  ];

  for (const c of cases) {
    it(`${c.name} — 칸 아래에 오류를 보이고 다음 단계로 가지 않는다`, async () => {
      const { user } = renderWizard();
      const { dialog, input } = await fillUrl(user, c.value);
      await user.click(within(dialog).getByRole('button', { name: '다음' }));

      await waitFor(() => expect(input).toHaveAccessibleDescription(c.message));
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getAllByText(c.message)).toHaveLength(1);
      // 2단계로 넘어가지 않았다 — 테스트 호출 버튼이 없고 지금 단계 이름이 그대로다
      expect(within(dialog).queryByRole('button', { name: '테스트 호출' })).not.toBeInTheDocument();
      expect(within(dialog).getByText('API 설정', { exact: true })).toBeInTheDocument();
    });
  }

  it('입력하면 오류가 지워진다', async () => {
    const { user } = renderWizard();
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText('URL', { exact: false });
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(input).toHaveAccessibleDescription('URL을 입력하세요.'));

    await user.type(input, 'h');
    await waitFor(() => expect(screen.queryByText('URL을 입력하세요.')).not.toBeInTheDocument());
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('앞뒤 공백이 든 정상 URL 은 통과하고 미리보기·생성에 trim 한 값을 보낸다', async () => {
    const preview = captureRequests('POST', '/pipelines/api-call/preview', () =>
      HttpResponse.json({ success: true, rawJson: '[]', rows: [], columns: [], totalExtractedRows: 0, errorMessage: null, resolvedUrl: null }),
    );
    const create = captureRequests('POST', '/datasets/1/api-import', () => HttpResponse.json(OK_RESPONSE));
    const { user } = renderWizard([preview.handler, create.handler]);
    const { dialog } = await fillUrl(user, `  ${URL_OK}  `);
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(await within(dialog).findByRole('button', { name: '테스트 호출' }));
    await waitFor(() => expect(preview.calls).toHaveLength(1));
    expect(preview.calls[0].body).toMatchObject({ url: URL_OK });

    await user.click(within(dialog).getByRole('button', { name: '매핑 추가' }));
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(within(dialog).getByRole('button', { name: '완료' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ apiConfig: { customUrl: URL_OK } });
  });

  it('잘못된 URL 로는 미리보기·생성 요청이 나가지 않는다', async () => {
    const preview = captureRequests('POST', '/pipelines/api-call/preview');
    const create = captureRequests('POST', '/datasets/1/api-import');
    const { user } = renderWizard([preview.handler, create.handler]);
    const { dialog } = await fillUrl(user, 'https://exa mple.com');
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await expectNoRequest(() => [...preview.calls, ...create.calls]);
  });
});

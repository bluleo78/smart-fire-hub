/**
 * 데이터셋 매핑 탭(DatasetMappingTab) 화면 시험 (WD-1436) — E2E dataset-mapping.spec.ts 에서 옮겼다.
 * 옮긴 것: 권한별 편집 진입점(WD-131), 온톨로지 연결 PUT, 빈·저장 상태 배지, 은퇴 배너(#399),
 *   엔티티·관계 추가/수정/삭제와 PUT payload, 유효성 문구(#300·#324), 중복 방지(#408·#501), 활성화·강등 확인(#297·#400),
 *   저장 실패 문구, 탭 전환·목록으로 돌아가기 가드(#502·#634 — 실제 DatasetDetailPage 위에서).
 * E2E 에 남긴 것: 375px 헤더 폭(@layout), 대화상자 닫힘·제출 실패 포커스(#328·#330·WD-980 — @input),
 *   대표 정상 흐름 1건(@wiring), 중복 트리플 인라인 오류 뒤 포커스(@input).
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { server as mswServer } from '@/test/msw/server';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import type { MappingSpec } from '@/types/mapping';

import {
  createBinding,
  createMappingDataset,
  createMappingResponse,
  createOntologySummaries,
  MAPPING_DATASET_ID,
  MAPPING_ONTOLOGY_ID,
} from '../../../../e2e/factories/mapping.factory';
import { createOntologySchema } from '../../../../e2e/factories/ontology.factory';
import { chooseOption, createGate, permissionsHandler } from '../../admin/adminShared.test-helpers';
import { API, captureRequests, dataBaseHandlers, expectNoRequest, expectNoToast, findToast, renderDatasetDetail } from '../dataTest.test-helpers';
import { DatasetMappingTab } from './DatasetMappingTab';

const DS = `${API}/datasets/${MAPPING_DATASET_ID}`;
const NOT_FOUND = { message: '매핑이 없습니다' };
/** 팩토리 매핑의 버전 — 저장 본문이 이 글자 그대로 돌려보내야 한다(WD-1887) */
const UPDATED_AT = createMappingResponse().updatedAt;
/** 서버가 쓰기마다 새로 매기는 버전(마이크로초) */
const versionAt = (n: number) => `2026-12-24T01:00:00.${String(n).padStart(6, '0')}`;
/** 낡은 기준의 저장을 거절하는 서버 문구(WD-1887) */
const EDIT_CONFLICT_MESSAGE =
  '이 매핑은 편집을 시작한 뒤 다른 곳에서 변경되어 저장하지 않았습니다. 최신 매핑을 확인한 뒤 다시 저장하세요.';

type SaveBody = MappingSpec & { expectedUpdatedAt?: string; expectedAbsent?: true };

/** 저장 본문에서 spec 만 — 서버는 기준 필드를 저장하지 않는다 */
const specOf = ({ entities, relations }: MappingSpec): MappingSpec => ({ entities, relations });

/** 매핑 응답 — 'none' 이면 저장본 없음(404), 아니면 그 본문 */
type MappingGet = ReturnType<typeof createMappingResponse> | 'none';

/** 탭이 마운트 때 읽는 조회(바인딩·온톨로지 목록/스키마·매핑) 핸들러 */
function mappingHandlers(opts: { bound?: boolean; mapping?: MappingGet; summaries?: ReturnType<typeof createOntologySummaries> } = {}): RequestHandler[] {
  const { bound = true, mapping = createMappingResponse(), summaries } = opts;
  return [
    http.get(`${DS}/ontology`, () => HttpResponse.json(createBinding(bound ? MAPPING_ONTOLOGY_ID : null))),
    http.get(`${API}/ontologies`, () => HttpResponse.json(createOntologySummaries(summaries))),
    http.get(`${API}/ontology/${MAPPING_ONTOLOGY_ID}`, () => HttpResponse.json(createOntologySchema())),
    http.get(`${DS}/mapping`, () =>
      mapping === 'none' ? HttpResponse.json(NOT_FOUND, { status: 404 }) : HttpResponse.json(mapping),
    ),
  ];
}

/** 매핑 탭만 올린다 — canWrite=false 면 dataset:read 만 가진 조회 전용 사용자 */
function renderMapping(opts: { bound?: boolean; canWrite?: boolean; mapping?: MappingGet; summaries?: ReturnType<typeof createOntologySummaries>; handlers?: RequestHandler[] } = {}): ScreenResult {
  const { canWrite = true, handlers = [], ...rest } = opts;
  return renderScreen(<DatasetMappingTab dataset={createMappingDataset()} datasetId={MAPPING_DATASET_ID} />, {
    handlers: [
      ...handlers,
      permissionsHandler(canWrite ? ['dataset:read', 'dataset:write'] : ['dataset:read']),
      ...mappingHandlers(rest),
    ],
  });
}

/** 저장 PUT 을 붙잡는다 */
function capturePut(status: 'draft' | 'active' = 'draft') {
  return captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/mapping`, () =>
    HttpResponse.json(createMappingResponse({ status })),
  );
}

const spec = (entities: { entityType: string; nameColumn: string; properties?: { column: string; propertyName: string }[] }[], relations: { subjectRef: number; relation: string; objectRef: number }[] = []) =>
  createMappingResponse({ spec: { entities: entities.map((e) => ({ properties: [], ...e })), relations } });

const INCIDENT = { entityType: 'Incident', nameColumn: 'incident_name' };
const BUILDING = { entityType: 'Building', nameColumn: 'building_name' };
const DAMAGE = { entityType: 'Damage', nameColumn: 'damage_name' };

/** 관계 OCCURRED_AT 를 지워(확인 포함) 변경 상태를 만든다 */
async function deleteRelation(user: ScreenResult['user']) {
  await user.click(within(await screen.findByTestId('relation-row-OCCURRED_AT')).getByRole('button', { name: '삭제' }));
  await user.click(within(await screen.findByTestId('relation-delete-confirm')).getByRole('button', { name: '삭제' }));
}

/** 엔티티 추가 대화상자에서 타입·이름 컬럼을 고른다 */
async function pickEntity(user: ScreenResult['user'], type: string, nameColumn?: string) {
  await chooseOption(user, screen.getByTestId('entity-type-select'), type);
  if (nameColumn) await chooseOption(user, screen.getByTestId('entity-name-column-select'), nameColumn);
}

/** window.confirm 은 happy-dom 에 없어 spyOn 할 수 없다 — 전역으로 심고 시험이 끝나면 걷는다 */
function stubConfirm(answer: boolean) {
  const fn = vi.fn().mockReturnValue(answer);
  vi.stubGlobal('confirm', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('매핑 탭 — 권한(WD-131)', () => {
  it('dataset:write 가 없으면 매핑을 조회만 할 수 있고 편집 버튼이 없다', async () => {
    const put = capturePut();
    const activate = captureRequests('POST', `/datasets/${MAPPING_DATASET_ID}/mapping/activate`);
    renderMapping({ canWrite: false, mapping: createMappingResponse({ status: 'active' }), handlers: [put.handler, activate.handler] });

    expect(await screen.findByTestId('mapping-readonly-notice')).toHaveTextContent(
      '매핑을 편집하려면 데이터셋 쓰기 권한이 필요합니다. 관리자에게 권한을 요청하세요.',
    );
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성');
    const tab = screen.getByTestId('mapping-tab');
    expect(within(screen.getByTestId('entity-mapping-table')).getAllByRole('row').length).not.toBe(1);
    expect(screen.queryByTestId('mapping-save-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mapping-activate-button')).not.toBeInTheDocument();
    expect(within(tab).queryByRole('button', { name: /엔티티 매핑 추가|관계 매핑 추가|^수정$|^삭제$/ })).not.toBeInTheDocument();
    expect(within(tab).queryByRole('columnheader', { name: '액션' })).not.toBeInTheDocument();
    await expectNoRequest(() => [...put.calls, ...activate.calls]);
  });

  it('dataset:write 가 없으면 미바인딩 데이터셋에 연결 대신 안내만 보인다', async () => {
    renderMapping({ bound: false, canWrite: false });
    const card = await screen.findByTestId('ontology-binding-card');
    expect(await within(card).findByTestId('ontology-binding-readonly')).toHaveTextContent(
      '지식 모델이 아직 연결되지 않았습니다. 연결하려면 데이터셋 쓰기 권한이 필요합니다. 관리자에게 권한을 요청하세요.',
    );
    expect(within(card).queryByTestId('ontology-select')).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: '연결' })).not.toBeInTheDocument();
  });

  it('dataset:write 가 있으면 편집 버튼이 보이고 조회 전용 안내는 없다', async () => {
    renderMapping({ mapping: createMappingResponse({ status: 'active' }) });
    expect(await screen.findByTestId('mapping-save-button')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-activate-button')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '엔티티 매핑 추가' })).toBeInTheDocument();
    expect(screen.queryByTestId('mapping-readonly-notice')).not.toBeInTheDocument();
  });
});

describe('매핑 탭 — 온톨로지 연결·상태 표시', () => {
  it('미바인딩 데이터셋은 연결 카드를 보여주고, 선택한 온톨로지 ID 를 PUT 으로 보낸다', async () => {
    const put = captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/ontology`, () => new HttpResponse(null, { status: 204 }));
    const { user } = renderMapping({ bound: false, handlers: [put.handler] });
    expect(await screen.findByTestId('ontology-binding-card')).toBeInTheDocument();
    // 서버 안내가 이 카드 이름을 가리키므로 제목을 글자까지 고정한다(WD-2046)
    expect(screen.getByRole('heading', { name: '지식 모델 연결' })).toBeInTheDocument();

    await chooseOption(user, await screen.findByTestId('ontology-select'), '화재조사 보고서 (v1)');
    await user.click(screen.getByRole('button', { name: '연결' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    // 「연결 없음」을 보고 눌렀다는 기준을 싣는다(WD-1919)
    expect(put.calls[0].body).toEqual({ ontologyId: MAPPING_ONTOLOGY_ID, expectedOntologyAbsent: true });
  });

  it('연결 카드를 띄워 둔 사이 다른 사람이 연결해 거절되면 까닭을 알리고 그 연결과 매핑을 보인다 (WD-1919)', async () => {
    const message = '화면을 불러온 뒤 다른 곳에서 이 데이터셋에 지식 모델을 먼저 연결해 연결하지 않았습니다.';
    let bound = false;
    const put = captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/ontology`, () =>
      HttpResponse.json({ code: 'EDIT_CONFLICT', message }, { status: 409 }),
    );
    const { user } = renderMapping({
      handlers: [
        put.handler,
        http.get(`${DS}/ontology`, () => HttpResponse.json(createBinding(bound ? MAPPING_ONTOLOGY_ID : null))),
        http.get(`${DS}/mapping`, () =>
          bound ? HttpResponse.json(createMappingResponse()) : HttpResponse.json(NOT_FOUND, { status: 404 }),
        ),
      ],
    });
    await screen.findByTestId('ontology-binding-card');
    await chooseOption(user, await screen.findByTestId('ontology-select'), '건축물 대장 (v3)');
    bound = true;
    await user.click(screen.getByRole('button', { name: '연결' }));

    await findToast(message);
    expect(await screen.findByText(/지식 모델: 화재조사 보고서/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 2개 · 관계 1개'));
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();
    expect(put.calls).toHaveLength(1);
  });

  it('매핑이 없으면(404) 에러 토스트 없이 빈 상태를 보여준다', async () => {
    renderMapping({ mapping: 'none' });
    expect(await screen.findByTestId('mapping-empty')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 0개 · 관계 0개');
    // 404 는 정상 초기 상태 — 늦게 뜨는 토스트까지 보려고 잠깐 기다린다
    await expectNoToast(200);
  });

  // WD-1760: 두 글 사이 간격이 CSS 여백뿐이면 낭독기가 「매핑지식 모델」로 붙여 읽는다.
  // 접근성 이름으로는 잴 수 없다 — happy-dom 은 CSS 가 없어 span 을 inline 으로 보지 않아 공백을 스스로 넣는다(거짓 통과). DOM 글자 그대로를 본다.
  it('제목 글에서 「지식그래프 매핑」과 「온톨로지」가 띄어진다', async () => {
    renderMapping();
    await screen.findByText(/지식 모델: 화재조사 보고서/);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^지식그래프 매핑 지식 모델: 화재조사 보고서/);
  });

  it('저장된 매핑이 있으면 상태 배지와 요약을 보여준다', async () => {
    renderMapping({ mapping: createMappingResponse({ status: 'active' }) });
    expect(await screen.findByTestId('mapping-tab')).toBeInTheDocument();
    expect(await screen.findByText('엔티티 2개 · 관계 1개')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성');
    expect(screen.queryByTestId('mapping-empty')).not.toBeInTheDocument();
  });

  it('온톨로지가 은퇴 상태면 경고 배너를 보여준다 (#399)', async () => {
    renderMapping({
      mapping: createMappingResponse({ status: 'active' }),
      summaries: [{ id: MAPPING_ONTOLOGY_ID, domain: '화재조사 보고서', schemaVersion: 1, status: 'archived', entityCount: 6, datasetCount: 3, updatedAt: '2026-04-12T09:00:00Z' }],
    });
    expect(await screen.findByTestId('ontology-status-banner')).toHaveTextContent('은퇴한 지식 모델');
  });

  describe('초안 배너 「활성화」 — 목록 요약과 스키마 중 더 새 쪽의 타입 수로 판정(WD-1710 리뷰 후속)', () => {
    const REASON = '엔티티 타입을 1개 이상 만든 뒤 활성화할 수 있습니다.';
    const draftSummary = (entityCount: number, schemaVersion: number) => [
      { id: MAPPING_ONTOLOGY_ID, domain: '화재조사 보고서', schemaVersion, status: 'draft' as const, entityCount, datasetCount: 0, updatedAt: '2026-04-12T09:00:00Z' },
    ];
    // 배너의 활성화 버튼은 ontology:write 보유자에게만 보인다 — 매핑 탭 기본 권한 앞에 덮어쓴다
    const renderDraft = (summaries: ReturnType<typeof draftSummary>, schema: ReturnType<typeof createOntologySchema>) =>
      renderMapping({
        mapping: createMappingResponse({ status: 'draft' }),
        summaries,
        handlers: [
          permissionsHandler(['dataset:read', 'dataset:write', 'ontology:write']),
          http.get(`${API}/ontology/${MAPPING_ONTOLOGY_ID}`, () => HttpResponse.json(schema)),
        ],
      });
    const activateButton = async () =>
      within(await screen.findByTestId('ontology-status-banner')).getByRole('button', { name: '활성화' });

    it('요약은 타입 0개지만 스키마가 더 새 버전이고 타입이 있으면 막지 않는다', async () => {
      renderDraft(draftSummary(0, 1), createOntologySchema({ schemaVersion: 2 }));
      await waitFor(async () => expect(await activateButton()).toBeEnabled());
      expect(screen.getByTestId('ontology-status-banner')).not.toHaveTextContent(REASON);
    });

    it('요약이 더 새 버전이고 타입이 있으면, 낡은 스키마가 타입 0개여도 막지 않는다', async () => {
      renderDraft(draftSummary(2, 3), createOntologySchema({ schemaVersion: 1, entities: [], relations: [] }));
      // 스키마가 도착한 뒤에도 요약 쪽 값을 쓰는지 본다
      await screen.findByText(/지식 모델: 화재조사 보고서/);
      expect(await activateButton()).toBeEnabled();
      expect(screen.getByTestId('ontology-status-banner')).not.toHaveTextContent(REASON);
    });

    it('두 쪽 모두 타입 0개면 막고 이유를 보인다', async () => {
      renderDraft(draftSummary(0, 1), createOntologySchema({ schemaVersion: 1, entities: [], relations: [] }));
      await waitFor(async () => expect(await activateButton()).toBeDisabled());
      expect(screen.getByTestId('ontology-status-banner')).toHaveTextContent(REASON);
    });
  });
});

describe('매핑 탭 — 엔티티 매핑 편집', () => {
  it('엔티티 매핑을 추가하고 저장하면 spec 구조가 그대로 PUT 페이로드에 담긴다', async () => {
    const put = capturePut();
    const { user } = renderMapping({ mapping: 'none', handlers: [put.handler] });

    await user.click(await screen.findByRole('button', { name: '엔티티 매핑 추가' }));
    const dialog = await screen.findByTestId('entity-mapping-dialog');
    await pickEntity(user, 'Damage', 'damage_name');
    await user.click(within(dialog).getByRole('button', { name: '속성 추가' }));
    await chooseOption(user, within(dialog).getByTestId('property-column-select-0'), 'damage_amount');
    // 속성명 선택지는 Damage 에 정의된 것만 나와야 한다
    await user.click(within(dialog).getByTestId('property-name-select-0'));
    expect(await screen.findAllByRole('option')).toHaveLength(1);
    await user.click(screen.getByRole('option', { name: '피해액' }));

    await user.click(within(dialog).getByRole('button', { name: '확인' }));
    await waitFor(() => expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({
      expectedAbsent: true,
      entities: [{ entityType: 'Damage', nameColumn: 'damage_name', properties: [{ column: 'damage_amount', propertyName: '피해액' }] }],
      relations: [],
    });
  });

  it('이미 매핑된 엔티티 타입은 추가 대화상자 드롭다운에서 제외된다 (#408)', async () => {
    const { user } = renderMapping({ mapping: spec([INCIDENT]) });
    await user.click(await screen.findByRole('button', { name: '엔티티 매핑 추가' }));
    await user.click(await screen.findByTestId('entity-type-select'));
    expect(await screen.findByRole('option', { name: 'Building' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Incident' })).not.toBeInTheDocument();
  });

  it('엔티티 수정 대화상자에서는 자기 자신의 타입이 드롭다운에 남아 있다 (#408)', async () => {
    const { user } = renderMapping({ mapping: spec([INCIDENT, BUILDING]) });
    await user.click(within(await screen.findByTestId('entity-row-Incident')).getByRole('button', { name: '수정' }));
    await user.click(await screen.findByTestId('entity-type-select'));
    expect(await screen.findByRole('option', { name: 'Incident' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Building' })).not.toBeInTheDocument();
  });

  it('저장 전이라도 엔티티를 추가하면 빈 상태 문구가 사라진다 (#298)', async () => {
    const { user } = renderMapping({ mapping: 'none' });
    expect(await screen.findByTestId('mapping-empty')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '엔티티 매핑 추가' }));
    await pickEntity(user, 'Damage', 'damage_name');
    await user.click(within(screen.getByTestId('entity-mapping-dialog')).getByRole('button', { name: '확인' }));
    await waitFor(() => expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument());

    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 1개 · 관계 0개');
    expect(screen.queryByTestId('mapping-empty')).not.toBeInTheDocument();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
  });

  it('속성 행에 컬럼/속성을 고르지 않고 확인하면 에러를 보이고 대화상자를 닫지 않는다', async () => {
    const { user } = renderMapping({ mapping: 'none' });
    await user.click(await screen.findByRole('button', { name: '엔티티 매핑 추가' }));
    const dialog = await screen.findByTestId('entity-mapping-dialog');
    await pickEntity(user, 'Damage', 'damage_name');
    await user.click(within(dialog).getByRole('button', { name: '속성 추가' }));
    await user.click(within(dialog).getByRole('button', { name: '확인' }));

    expect(await within(dialog).findByText('모든 속성 행에서 데이터셋 컬럼과 지식 모델 속성을 선택해야 합니다.')).toBeInTheDocument();
    expect(screen.getByTestId('entity-mapping-dialog')).toBeInTheDocument();
  });

  it('숫자 속성에 텍스트 컬럼을 고르면 행별 사유를 보여주고 확인을 막는다 (#324)', async () => {
    const put = capturePut();
    const { user } = renderMapping({ mapping: 'none', handlers: [put.handler] });
    await user.click(await screen.findByRole('button', { name: '엔티티 매핑 추가' }));
    const dialog = await screen.findByTestId('entity-mapping-dialog');
    await pickEntity(user, 'Damage', 'damage_name');
    await user.click(within(dialog).getByRole('button', { name: '속성 추가' }));
    await chooseOption(user, within(dialog).getByTestId('property-column-select-0'), 'damage_name');
    await chooseOption(user, within(dialog).getByTestId('property-name-select-0'), '피해액');

    expect(await within(dialog).findByTestId('property-type-error-0')).toHaveTextContent('텍스트 컬럼은 숫자 속성(number)에 연결할 수 없습니다');
    expect(within(dialog).getByTestId('property-name-select-0')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByRole('button', { name: '확인' })).toBeDisabled();

    // 숫자 컬럼으로 바꾸면 사유가 사라지고 정상 저장까지 이어진다
    await chooseOption(user, within(dialog).getByTestId('property-column-select-0'), 'damage_amount');
    await waitFor(() => expect(within(dialog).queryByTestId('property-type-error-0')).not.toBeInTheDocument());
    await user.click(within(dialog).getByRole('button', { name: '확인' }));
    await waitFor(() => expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({
      expectedAbsent: true,
      entities: [{ entityType: 'Damage', nameColumn: 'damage_name', properties: [{ column: 'damage_amount', propertyName: '피해액' }] }],
      relations: [],
    });
  });

  it('필수 셀렉트를 비운 채 확인하면 오류는 요건문으로 뜨고 placeholder 지시문은 그대로 남는다 (#300)', async () => {
    const { user } = renderMapping({ mapping: 'none' });
    await user.click(await screen.findByRole('button', { name: '엔티티 매핑 추가' }));
    const dialog = await screen.findByTestId('entity-mapping-dialog');
    await user.click(within(dialog).getByRole('button', { name: '확인' }));

    expect(await within(dialog).findByText('엔티티 타입은 필수입니다')).toBeInTheDocument();
    expect(within(dialog).getByText('이름 컬럼은 필수입니다')).toBeInTheDocument();
    expect(screen.getByTestId('entity-mapping-dialog')).toBeInTheDocument();
    expect(within(dialog).getByTestId('entity-type-select')).toHaveTextContent('엔티티 타입을 선택하세요');
    expect(within(dialog).getByTestId('entity-name-column-select')).toHaveTextContent('이름으로 쓸 컬럼을 선택하세요');
    expect(within(dialog).getByTestId('entity-type-select')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByTestId('entity-type-select')).toHaveAttribute('aria-describedby', 'entity-type-error');
  });

  it('속성 행은 라벨과 placeholder 가 서로 다른 문구로 컬럼/속성을 구분한다 (#300)', async () => {
    const { user } = renderMapping({ mapping: 'none' });
    await user.click(await screen.findByRole('button', { name: '엔티티 매핑 추가' }));
    const dialog = await screen.findByTestId('entity-mapping-dialog');
    await chooseOption(user, within(dialog).getByTestId('entity-type-select'), 'Damage');
    await user.click(within(dialog).getByRole('button', { name: '속성 추가' }));

    expect(await within(dialog).findByText('속성 매핑')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('데이터셋 컬럼')).toHaveAttribute('id', 'property-column-0');
    expect(within(dialog).getByLabelText('지식 모델 속성')).toHaveAttribute('id', 'property-name-0');
    expect(within(dialog).getByTestId('property-column-select-0')).toHaveTextContent('컬럼 선택');
    expect(within(dialog).getByTestId('property-name-select-0')).toHaveTextContent('속성 선택');
  });

  it('엔티티 타입을 바꾸면 이전 타입의 속성 행이 사라지고, 저장 페이로드에도 남지 않는다', async () => {
    const put = capturePut();
    const { user } = renderMapping({
      mapping: spec([{ ...DAMAGE, properties: [{ column: 'damage_amount', propertyName: '피해액' }] }]),
      handlers: [put.handler],
    });
    await user.click(within(await screen.findByTestId('entity-row-Damage')).getByRole('button', { name: '수정' }));
    const dialog = await screen.findByTestId('entity-mapping-dialog');
    expect(within(dialog).getByTestId('property-column-select-0')).toBeInTheDocument();

    await chooseOption(user, within(dialog).getByTestId('entity-type-select'), 'Incident');
    expect(within(dialog).queryByTestId('property-column-select-0')).not.toBeInTheDocument();
    await chooseOption(user, within(dialog).getByTestId('entity-name-column-select'), 'incident_name');
    await user.click(within(dialog).getByRole('button', { name: '확인' }));
    await waitFor(() => expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({ expectedUpdatedAt: UPDATED_AT, entities: [{ entityType: 'Incident', nameColumn: 'incident_name', properties: [] }], relations: [] });
  });

  it('참조되는 엔티티를 삭제하면 관계 동반 삭제를 고지하고, 남은 관계는 재계산된 인덱스로 저장된다', async () => {
    const put = capturePut();
    const { user } = renderMapping({
      mapping: spec([INCIDENT, BUILDING, DAMAGE], [
        { subjectRef: 0, relation: 'OCCURRED_AT', objectRef: 1 },
        { subjectRef: 0, relation: 'RESULTED_IN', objectRef: 2 },
      ]),
      handlers: [put.handler],
    });
    await user.click(within(await screen.findByTestId('entity-row-Building')).getByRole('button', { name: '삭제' }));
    const confirm = await screen.findByTestId('entity-delete-confirm');
    // WD-13 — 삭제 버튼은 파괴적 변형
    expect(within(confirm).getByRole('button', { name: '삭제' })).toHaveAttribute('data-variant', 'destructive');
    expect(confirm).toHaveTextContent('관계 1건');
    await user.click(within(confirm).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('엔티티 2개 · 관계 1개')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    // Damage 는 인덱스 2 → 1 로 재계산돼야 한다
    expect(put.calls[0].body).toEqual({
      expectedUpdatedAt: UPDATED_AT,
      entities: [
        { entityType: 'Incident', nameColumn: 'incident_name', properties: [] },
        { entityType: 'Damage', nameColumn: 'damage_name', properties: [] },
      ],
      relations: [{ subjectRef: 0, relation: 'RESULTED_IN', objectRef: 1 }],
    });
  });
});

describe('매핑 탭 — 관계 매핑 편집', () => {
  it('엔티티가 2개 미만이면 관계 추가 비활성 사유를 안내하고, 2개 이상이면 안내가 사라진다 (#300)', async () => {
    const { user } = renderMapping({ mapping: 'none' });
    const table = await screen.findByTestId('relation-mapping-table');
    const addButton = within(table).getByRole('button', { name: '관계 매핑 추가' });
    expect(addButton).toBeDisabled();
    const hint = document.getElementById('relation-add-hint');
    expect(hint).toHaveTextContent('엔티티 매핑을 2개 이상 추가하면 관계를 연결할 수 있습니다.');
    expect(addButton).toHaveAttribute('aria-describedby', 'relation-add-hint');

    for (const [type, nameColumn] of [['Damage', 'damage_name'], ['Incident', 'incident_name']]) {
      await user.click(screen.getByRole('button', { name: '엔티티 매핑 추가' }));
      await pickEntity(user, type, nameColumn);
      await user.click(within(screen.getByTestId('entity-mapping-dialog')).getByRole('button', { name: '확인' }));
      await waitFor(() => expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument());
    }
    expect(document.getElementById('relation-add-hint')).toBeNull();
    expect(addButton).toBeEnabled();
    expect(addButton).not.toHaveAttribute('aria-describedby');
  });

  it('관계 추가 시 관계 드롭다운은 선택한 끝점 조합의 허용 트리플만 보여준다', async () => {
    const put = capturePut();
    const { user } = renderMapping({ mapping: spec([INCIDENT, BUILDING]), handlers: [put.handler] });
    await user.click(await screen.findByRole('button', { name: '관계 매핑 추가' }));
    const dialog = await screen.findByTestId('relation-mapping-dialog');
    await chooseOption(user, within(dialog).getByTestId('relation-subject-select'), 'Incident (incident_name)');
    await chooseOption(user, within(dialog).getByTestId('relation-object-select'), 'Building (building_name)');
    // Incident→Building 허용 트리플은 OCCURRED_AT 하나뿐이다
    await user.click(within(dialog).getByTestId('relation-type-select'));
    expect(await screen.findAllByRole('option')).toHaveLength(1);
    await user.click(screen.getByRole('option', { name: 'OCCURRED_AT' }));
    await user.click(within(dialog).getByRole('button', { name: '확인' }));
    await waitFor(() => expect(screen.queryByTestId('relation-mapping-dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({
      expectedUpdatedAt: UPDATED_AT,
      entities: [
        { entityType: 'Incident', nameColumn: 'incident_name', properties: [] },
        { entityType: 'Building', nameColumn: 'building_name', properties: [] },
      ],
      relations: [{ subjectRef: 0, relation: 'OCCURRED_AT', objectRef: 1 }],
    });
  });

  it('이미 있는 (주어-관계-목적어) 트리플은 추가를 막고 인라인 에러를 보인다 (#501)', async () => {
    const { user } = renderMapping({ mapping: spec([INCIDENT, BUILDING], [{ subjectRef: 0, relation: 'OCCURRED_AT', objectRef: 1 }]) });
    await user.click(await screen.findByRole('button', { name: '관계 매핑 추가' }));
    const dialog = await screen.findByTestId('relation-mapping-dialog');
    await chooseOption(user, within(dialog).getByTestId('relation-subject-select'), 'Incident (incident_name)');
    await chooseOption(user, within(dialog).getByTestId('relation-object-select'), 'Building (building_name)');
    await chooseOption(user, within(dialog).getByTestId('relation-type-select'), 'OCCURRED_AT');
    await user.click(within(dialog).getByRole('button', { name: '확인' }));

    // 대화상자는 닫히지 않고 인라인 에러가 뜨며 관계는 여전히 1개다
    expect(await within(dialog).findByText('이미 동일한 관계 매핑이 있습니다.')).toBeInTheDocument();
    expect(screen.getByTestId('relation-mapping-dialog')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByTestId('relation-mapping-dialog')).not.toBeInTheDocument());
    expect(screen.getByText('엔티티 2개 · 관계 1개')).toBeInTheDocument();
  });

  it('관계 삭제는 확인 대화상자를 거치고, 취소하면 관계가 남는다 (#299)', async () => {
    const { user } = renderMapping();
    await user.click(within(await screen.findByTestId('relation-row-OCCURRED_AT')).getByRole('button', { name: '삭제' }));

    const confirm = await screen.findByTestId('relation-delete-confirm');
    expect(within(confirm).getByRole('button', { name: '삭제' })).toHaveAttribute('data-variant', 'destructive');
    expect(confirm).toHaveTextContent('Incident (incident_name) → OCCURRED_AT → Building (building_name) 관계 매핑을 삭제합니다.');
    expect(screen.getByTestId('relation-row-OCCURRED_AT')).toBeInTheDocument();
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();

    await user.click(within(confirm).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByTestId('relation-delete-confirm')).not.toBeInTheDocument());
    expect(screen.getByTestId('relation-row-OCCURRED_AT')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 2개 · 관계 1개');
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();

    await deleteRelation(user);
    await waitFor(() => expect(screen.queryByTestId('relation-row-OCCURRED_AT')).not.toBeInTheDocument());
    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 2개 · 관계 0개');
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
  });
});

describe('매핑 탭 — 저장·활성화', () => {
  it('저장이 400 으로 실패하면 백엔드의 한국어 메시지를 그대로 보여준다', async () => {
    const put = captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/mapping`, () =>
      HttpResponse.json({ message: '지식 모델에 없는 엔티티 타입입니다: Ghost' }, { status: 400 }),
    );
    const { user } = renderMapping({ handlers: [put.handler] });
    await deleteRelation(user);
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByText('지식 모델에 없는 엔티티 타입입니다: Ghost')).toBeInTheDocument();
  });

  it('활성화하면 상태 배지가 활성으로 바뀐다', async () => {
    let active = false;
    const activate = captureRequests('POST', `/datasets/${MAPPING_DATASET_ID}/mapping/activate`, () => {
      active = true;
      return HttpResponse.json(createMappingResponse({ status: 'active' }));
    });
    const get = http.get(`${DS}/mapping`, () => HttpResponse.json(createMappingResponse({ status: active ? 'active' : 'draft' })));
    const { user } = renderMapping({ handlers: [activate.handler, get] });
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('초안'));
    await user.click(await screen.findByTestId('mapping-activate-button'));
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성'));
  });

  it('이미 활성 상태면 활성화 버튼이 비활성화돼 재클릭으로 재요청이 발생하지 않는다 (#400)', async () => {
    const activate = captureRequests('POST', `/datasets/${MAPPING_DATASET_ID}/mapping/activate`);
    const { user } = renderMapping({ mapping: createMappingResponse({ status: 'active' }), handlers: [activate.handler] });
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성'));
    const button = await screen.findByTestId('mapping-activate-button');
    expect(button).toBeDisabled();
    await user.click(button);
    await expectNoRequest(activate.calls);
  });

  it('저장되지 않은 변경이 있으면 활성화를 막는다', async () => {
    const activate = captureRequests('POST', `/datasets/${MAPPING_DATASET_ID}/mapping/activate`);
    const { user } = renderMapping({ mapping: createMappingResponse({ status: 'draft' }), handlers: [activate.handler] });
    await deleteRelation(user);
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    await user.click(screen.getByTestId('mapping-activate-button'));
    expect(await screen.findByText('저장되지 않은 변경이 있습니다. 먼저 저장하세요.')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('초안');
    await expectNoRequest(activate.calls);
  });

  it('변경이 없으면 초안 저장을 막아 활성 매핑이 강등되지 않는다 (#297)', async () => {
    const put = capturePut();
    const { user } = renderMapping({ mapping: createMappingResponse({ status: 'active' }), handlers: [put.handler] });
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성'));
    expect(await screen.findByTestId('mapping-save-button')).toBeDisabled();
    await deleteRelation(user);
    expect(screen.getByTestId('mapping-save-button')).toBeEnabled();
    // 강등 확인 전에는 PUT 이 나가지 않는다
    await expectNoRequest(put.calls);
  });

  it('활성 매핑을 편집 후 저장하면 강등 확인을 거친 뒤에만 PUT 이 나간다 (#297)', async () => {
    const put = capturePut();
    const { user } = renderMapping({ mapping: createMappingResponse({ status: 'active' }), handlers: [put.handler] });
    await deleteRelation(user);
    await user.click(screen.getByTestId('mapping-save-button'));
    const confirm = await screen.findByTestId('mapping-demote-confirm');

    // 취소하면 저장이 일어나지 않고 활성 상태가 유지된다
    await user.click(within(confirm).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByTestId('mapping-demote-confirm')).not.toBeInTheDocument());
    // 창이 닫힌 뒤 늦게 나가는 PUT 도 잡도록 잠시 기다려 본다
    await expectNoRequest(put.calls);
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성');

    // 확인하면 강등된 spec 이 저장된다
    await user.click(screen.getByTestId('mapping-save-button'));
    await user.click(within(await screen.findByTestId('mapping-demote-confirm')).getByRole('button', { name: '초안으로 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({
      expectedUpdatedAt: UPDATED_AT,
      entities: [
        { entityType: 'Incident', nameColumn: 'incident_name', properties: [] },
        { entityType: 'Building', nameColumn: 'building_name', properties: [] },
      ],
      relations: [],
    });
  });
});

/**
 * 상세 화면 가드 — 탭 전환(#502)과 「목록으로 돌아가기」(#634)는 DatasetDetailPage 가 mappingDirty 를 받아 막는다.
 * 탭 전환 확인은 window.confirm 이라 spy 로 답을 정한다.
 */
describe('매핑 탭 미저장 변경 — 상세 화면 가드', () => {
  /** 상세 화면을 매핑 탭으로 올린다 — 필드 탭 이동까지 필요한 조회를 함께 채운다 */
  function renderDetailMapping() {
    return renderDatasetDetail(MAPPING_DATASET_ID, {
      path: `/data/datasets/${MAPPING_DATASET_ID}?tab=mapping`,
      permissions: ['dataset:read', 'dataset:write'],
      handlers: [
        http.get(DS, () => HttpResponse.json(createMappingDataset())),
        http.get(`${DS}/stats`, () => HttpResponse.json([])),
        ...mappingHandlers(),
        ...dataBaseHandlers({ permissions: ['dataset:read', 'dataset:write'] }),
      ],
    });
  }

  it('캐시에 있는 다른 데이터셋으로 바로 옮기면 열어 둔 수정 대화상자를 닫고 그 데이터셋의 매핑을 보인다 (WD-1792)', async () => {
    const otherId = MAPPING_DATASET_ID + 1;
    const { user, queryClient } = renderDetailMapping();
    await user.click(within(await screen.findByTestId('entity-row-Incident')).getByRole('button', { name: '수정' }));
    await screen.findByTestId('entity-mapping-dialog');
    // 이미 본 데이터셋이라 로딩 화면 없이 바로 바뀌는 경우 — 탭이 그대로 남으면 옛 대화상자가 새 매핑 위에 뜬다
    queryClient.setQueryData(['datasets', otherId], { ...createMappingDataset(), id: otherId });
    queryClient.setQueryData(['datasets', otherId, 'ontology-binding'], { ...createBinding(MAPPING_ONTOLOGY_ID), datasetId: otherId });
    queryClient.setQueryData(['datasets', otherId, 'mapping'], createMappingResponse({ datasetId: otherId, spec: spec([INCIDENT]).spec }));
    act(() => {
      window.history.pushState(null, '', `/data/datasets/${otherId}?tab=mapping`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 1개 · 관계 0개'));
    expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
  });

  it('미저장 변경이 있으면 다른 탭 전환 시 확인을 요구하고, 취소하면 편집이 보존된다', async () => {
    const confirm = stubConfirm(false);
    const { user } = renderDetailMapping();
    await deleteRelation(user);
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 2개 · 관계 0개');

    await user.click(screen.getByRole('tab', { name: '필드' }));
    // Radix 탭은 마우스 누름과 포커스에서 각각 전환을 시도한다 — 거절한 뒤의 두 번째 시도는 다시 묻지 않는다 (WD-1815)
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain('저장하지 않은 매핑 변경사항이 있습니다');
    expect(screen.getByTestId('mapping-tab')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 2개 · 관계 0개');
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();

    // 다시 누르면 새로 묻는다
    await user.click(screen.getByRole('tab', { name: '필드' }));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('탭 전환을 「취소」하면 초점이 지금 탭으로 돌아와, 창에 다녀와도 다시 묻지 않는다 (WD-1815)', async () => {
    const confirm = stubConfirm(false);
    const { user } = renderDetailMapping();
    await deleteRelation(user);

    await user.click(screen.getByRole('tab', { name: '필드' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '매핑' })).toHaveFocus());

    // 다른 창에 다녀오면 브라우저가 초점 있던 요소에 blur·focus 를 다시 보낸다
    const focused = document.activeElement as HTMLElement;
    fireEvent.blur(focused);
    fireEvent.focus(focused);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
  });

  it('미저장 변경이 있을 때 탭 전환을 확인하면 편집이 소실된 채 이동하고, 돌아오면 서버 저장본으로 다시 채운다', async () => {
    stubConfirm(true);
    const { user } = renderDetailMapping();
    await deleteRelation(user);

    await user.click(screen.getByRole('tab', { name: '필드' }));
    await waitFor(() => expect(screen.queryByTestId('mapping-tab')).not.toBeInTheDocument());
    expect(await screen.findByText(/필드 목록/)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '매핑' }));
    expect(await screen.findByText('엔티티 2개 · 관계 1개')).toBeInTheDocument();
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
  });

  it('미저장 변경이 없으면 탭 전환 시 확인 없이 즉시 이동한다', async () => {
    const confirm = stubConfirm(false);
    const { user } = renderDetailMapping();
    await screen.findByTestId('relation-row-OCCURRED_AT');
    await user.click(screen.getByRole('tab', { name: '필드' }));
    await waitFor(() => expect(screen.queryByTestId('mapping-tab')).not.toBeInTheDocument());
    expect(await screen.findByText(/필드 목록/)).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('매핑 탭이 dirty 한 상태에서 「목록으로 돌아가기」를 누르면 이탈 확인 대화상자가 뜨고, 이탈하면 목록으로 간다 (#634)', async () => {
    const { user, location } = renderDetailMapping();
    await deleteRelation(user);
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
    // 즉시 이동하지 않고 상세에 머문다
    expect(location()).toBe(`/data/datasets/${MAPPING_DATASET_ID}?tab=mapping`);

    await user.click(screen.getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
  });

  it('매핑 탭이 dirty 하지 않으면 「목록으로 돌아가기」가 확인 없이 즉시 이동한다 (#634)', async () => {
    const { user, location } = renderDetailMapping();
    await screen.findByTestId('relation-row-OCCURRED_AT');
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 목록 주소에는 그릴 화면이 없다(route 는 상세뿐) — 상세 화면(매핑 행)이 사라질 때까지 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByTestId('relation-row-OCCURRED_AT')).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

/** 바꿀 대상 온톨로지 — 팩토리 요약의 두 번째(활성) 항목과 짝이 맞는다 */
const NEXT_ONTOLOGY_ID = 2;
/** 바꿀 온톨로지의 스키마 조회 */
const nextSchema = () =>
  http.get(`${API}/ontology/${NEXT_ONTOLOGY_ID}`, () => HttpResponse.json(createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 })));
const NEXT_OPTION = '건축물 대장 (v3)';
/** 매핑이 있거나 있을 수 있을 때 함께 보이는 그래프 정리 안내 (WD-1880) */
const GRAPH_LOSS =
  '매핑으로 적재된 그래프는 새 지식 모델로 반영할 때 정리되며, 함께 사라진 정정값과 합친 이름은 연결을 되돌려도 돌아오지 않습니다.';

/** 변경 뒤 연결·매핑 다시 읽기에 줄 응답 */
interface AfterChange {
  binding: () => Response;
  mapping: () => Response;
}
const nextBinding = () => HttpResponse.json(createBinding(NEXT_ONTOLOGY_ID));
const noMapping = () => HttpResponse.json(NOT_FOUND, { status: 404 });

/**
 * 온톨로지 변경 흐름의 핸들러 — PUT 이 성공하면 바인딩 재조회는 새 온톨로지를, 매핑 재조회는 404(저장본 없음)를 돌려준다.
 * 왜 상태를 두나: 서버는 다른 모델로 다시 연결하면 이전 모델 기준 매핑을 지우므로, 성공 뒤 재조회가 옛 응답을 돌려주면
 * 「화면이 옛 매핑을 보이지 않는다」는 단언이 실제 서버 동작과 어긋난다.
 * @param opts.mapping 변경 전 매핑 응답('none' 이면 404)
 * @param opts.respond PUT 응답 — 기본 204(본문 없음)
 * @param opts.after 변경 뒤 다시 읽기 응답 — 부를 때마다 읽으므로 시험 도중 바꿀 수 있다
 */
function changeFlow(opts: { mapping?: MappingGet; respond?: () => Response; after?: AfterChange } = {}) {
  const { mapping = createMappingResponse(), respond = () => new HttpResponse(null, { status: 204 }) } = opts;
  const after = opts.after ?? { binding: nextBinding, mapping: noMapping };
  let changed = false;
  const put = captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/ontology`, () => {
    const res = respond();
    if (res.status < 400) changed = true;
    return res;
  });
  const handlers: RequestHandler[] = [
    put.handler,
    http.get(`${DS}/ontology`, () => (changed ? after.binding() : HttpResponse.json(createBinding(MAPPING_ONTOLOGY_ID)))),
    http.get(`${DS}/mapping`, () => {
      if (changed) return after.mapping();
      return mapping === 'none' ? noMapping() : HttpResponse.json(mapping);
    }),
    nextSchema(),
  ];
  return { put, handlers };
}

/** 매핑 탭 제목(h2) — 대화상자 제목도 h2 라 탭 안에서만 찾는다. 모달이 열린 동안 배경은 접근성 트리에서 빠지므로 hidden 도 찾는다 */
const tabTitle = () => within(screen.getByTestId('mapping-tab')).getByRole('heading', { level: 2, hidden: true });

/** 「변경」 버튼을 눌러 「지식 모델 변경」 대화상자를 연다 */
async function openChangeDialog(user: ScreenResult['user']) {
  await user.click(await screen.findByRole('button', { name: '변경' }));
  return screen.findByRole('dialog', { name: '지식 모델 변경' });
}

/** 엔티티 매핑 하나(Damage)를 저장하지 않고 추가해 dirty 상태를 만든다 */
async function addUnsavedEntity(user: ScreenResult['user'], type = 'Damage', nameColumn = 'damage_name') {
  await user.click(await screen.findByRole('button', { name: '엔티티 매핑 추가' }));
  await pickEntity(user, type, nameColumn);
  await user.click(within(screen.getByTestId('entity-mapping-dialog')).getByRole('button', { name: '확인' }));
  await waitFor(() => expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument());
  expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
}

describe('매핑 탭 — 온톨로지 변경(WD-1694)', () => {
  it('쓰기 권한이 있으면 제목의 온톨로지 이름 뒤에 「변경」이 보이고, 조회 전용이면 보이지 않는다', async () => {
    renderMapping();
    const button = await screen.findByRole('button', { name: '변경' });
    const heading = tabTitle();
    expect(heading).toContainElement(button);
    await waitFor(() => expect(heading).toHaveTextContent('지식 모델: 화재조사 보고서변경 · 테이블'));
    expect(button).toHaveAttribute('data-variant', 'link');
  });

  it('조회 전용이면 「변경」이 보이지 않는다', async () => {
    renderMapping({ canWrite: false });
    expect(await screen.findByTestId('mapping-readonly-notice')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '변경' })).not.toBeInTheDocument();
  });

  it('권한을 불러오는 동안에는 「변경」을 숨기고, 쓰기 권한이 확인되면 보인다', async () => {
    const gate = createGate();
    renderMapping({
      handlers: [
        http.get('/api/v1/auth/me/permissions', async () => {
          await gate.promise;
          return HttpResponse.json(['dataset:read', 'dataset:write']);
        }),
      ],
    });
    expect(await screen.findByText('엔티티 2개 · 관계 1개')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '변경' })).not.toBeInTheDocument();
    gate.release();
    expect(await screen.findByRole('button', { name: '변경' })).toBeInTheDocument();
  });

  it('변경을 누르면 「온톨로지 변경」 대화상자에 「현재: ○○」가 보이고, 새 온톨로지 목록에서 지금 것이 빠져 있고 활성 온톨로지만 나온다', async () => {
    const summaries = [
      ...createOntologySummaries(),
      { id: 3, domain: '소방시설 점검', schemaVersion: 1, status: 'draft' as const, entityCount: 0, datasetCount: 0, updatedAt: '2026-08-06T09:00:00Z' },
      { id: 4, domain: '구 화재조사(2024)', schemaVersion: 6, status: 'archived' as const, entityCount: 6, datasetCount: 2, updatedAt: '2026-03-02T09:00:00Z' },
    ];
    const { user } = renderMapping({ summaries });
    const dialog = await openChangeDialog(user);
    expect(dialog).toHaveTextContent('현재: 화재조사 보고서');
    const select = within(dialog).getByRole('combobox', { name: /새 지식 모델/ });
    expect(select).toHaveAttribute('aria-required', 'true');
    await user.click(select);
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual([NEXT_OPTION]);
  });

  it('저장 매핑이 엔티티 2·관계 1이면 「엔티티 2개 · 관계 1개 매핑이 삭제됩니다.」 경고와 「매핑 삭제 후 변경」 버튼이다', async () => {
    const { user } = renderMapping();
    const dialog = await openChangeDialog(user);
    expect(within(dialog).getByText('기존 매핑 삭제')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('엔티티 2개 · 관계 1개 매핑이 삭제됩니다.');
    expect(dialog).toHaveTextContent(GRAPH_LOSS);
    expect(dialog).not.toHaveTextContent('저장하지 않은 변경도 사라집니다.');
    const submit = within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' });
    expect(submit).toHaveAttribute('data-variant', 'destructive');
  });

  it('매핑이 없으면(404) 경고 없이 「변경」 버튼이다', async () => {
    const { user } = renderMapping({ mapping: 'none' });
    const dialog = await openChangeDialog(user);
    expect(within(dialog).queryByText('기존 매핑 삭제')).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('매핑이 삭제됩니다');
    expect(dialog).not.toHaveTextContent(GRAPH_LOSS);
    expect(within(dialog).getByRole('button', { name: '변경' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '매핑 삭제 후 변경' })).not.toBeInTheDocument();
  });

  it('엔티티를 추가하고 저장하지 않은 채 열면 「저장하지 않은 변경도 사라집니다.」가 보이고, 저장 매핑이 없어도 이 줄만 있는 경고와 「매핑 삭제 후 변경」 버튼이다', async () => {
    const { user } = renderMapping({ mapping: 'none' });
    await addUnsavedEntity(user);
    const dialog = await openChangeDialog(user);
    expect(within(dialog).getByText('기존 매핑 삭제')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('저장하지 않은 변경도 사라집니다.');
    expect(dialog).not.toHaveTextContent('매핑이 삭제됩니다');
    expect(dialog).not.toHaveTextContent(GRAPH_LOSS);
    expect(within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' })).toBeInTheDocument();
  });

  it('고르기 전 실행 버튼 비활성, 고르고 실행하면 PUT 이 알린 연결·매핑을 기준으로 한 번 가고, 대화상자가 닫히며 새 온톨로지의 빈 매핑을 보인다', async () => {
    const { put, handlers } = changeFlow();
    const { user } = renderMapping({ handlers });
    const dialog = await openChangeDialog(user);
    const submit = within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' });
    expect(submit).toBeDisabled();

    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), NEXT_OPTION);
    expect(submit).toBeEnabled();
    await user.click(submit);

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({
      ontologyId: NEXT_ONTOLOGY_ID,
      expectedOntologyId: MAPPING_ONTOLOGY_ID,
      expectedMappingUpdatedAt: UPDATED_AT,
    });
    await findToast('지식 모델을 연결했습니다.');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 모델 변경' })).not.toBeInTheDocument());
    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 건축물 대장'));
    await waitFor(() => expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 0개 · 관계 0개'));
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음'));
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
    expect(put.calls).toHaveLength(1);
  });

  it('저장 매핑 없이 저장하지 않은 편집만 있던 채 바꿔도 편집이 비워지고 「저장되지 않은 변경」이 사라진다', async () => {
    const { put, handlers } = changeFlow({ mapping: 'none' });
    const { user } = renderMapping({ mapping: 'none', handlers });
    await addUnsavedEntity(user);
    const dialog = await openChangeDialog(user);
    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), NEXT_OPTION);
    await user.click(within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    // WD-1919: 저장 매핑이 없다고 알렸으면 「없음」을 기준으로 보낸다
    expect(put.calls[0].body).toEqual({
      ontologyId: NEXT_ONTOLOGY_ID,
      expectedOntologyId: MAPPING_ONTOLOGY_ID,
      expectedMappingAbsent: true,
    });
    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 건축물 대장'));
    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 0개 · 관계 0개');
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
    // WD-1792: 화면에서 직접 바꾼 것은 안내하지 않는다
    expectNoBanner();
  });

  /** PUT 은 성공하지만 뒤이은 다시 읽기를 시험이 정하는 흐름(WD-1892) — after 를 바꾸면 「다시 시도」가 받는 응답이 바뀐다 */
  function renderRecheckAfterChange(after: AfterChange) {
    return { ...renderMapping({ handlers: changeFlow({ after }).handlers }), after };
  }

  const readFailure = () => HttpResponse.json({ message: '서버 오류' }, { status: 500 });

  /** 「변경」 창에서 2번 온톨로지로 바꾸고, 연결 다시 읽기가 실패한 것까지 기다린다 — 실패가 닿기 전 화면으로 거짓 통과하지 않게 (WD-1892) */
  async function changeThenBindingFails({ user, queryClient }: ScreenResult) {
    const dialog = await openChangeDialog(user);
    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), NEXT_OPTION);
    await user.click(await within(dialog).findByRole('button', { name: '매핑 삭제 후 변경' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 모델 변경' })).not.toBeInTheDocument());
    await waitFor(() => expect(queryClient.getQueryState(BINDING_KEY)?.status).toBe('error'));
  }

  it('온톨로지를 바꾼 직후 연결을 다시 읽지 못해도 새 온톨로지의 빈 매핑을 보이고 저장할 수 있다 (WD-1892)', async () => {
    const view = renderRecheckAfterChange({ binding: readFailure, mapping: noMapping });
    await changeThenBindingFails(view);

    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 건축물 대장'));
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음'));
    await addUnsavedEntity(view.user);
    expect(screen.getByRole('button', { name: '초안 저장' })).toBeEnabled();
  });

  it('온톨로지를 바꾼 직후 연결도 매핑도 다시 읽지 못하면 새 온톨로지를 보이되 저장할 수 없고, 다시 읽으면 풀린다 (WD-1892)', async () => {
    const view = renderRecheckAfterChange({ binding: readFailure, mapping: readFailure });
    const { user, after } = view;
    await changeThenBindingFails(view);

    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 건축물 대장'));
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 0개 · 관계 0개');
    await addUnsavedEntity(user);
    const save = screen.getByRole('button', { name: '초안 저장' });
    expect(save).toBeDisabled();

    after.binding = nextBinding;
    after.mapping = noMapping;
    await user.click(retry);
    await waitFor(() => expect(save).toBeEnabled());
  });

  it('mappingRemoved 응답이면 이전 모델 이름을 담은 WD-184 토스트를 띄운다', async () => {
    const { handlers } = changeFlow({
      respond: () =>
        HttpResponse.json({
          datasetId: MAPPING_DATASET_ID,
          ontologyId: NEXT_ONTOLOGY_ID,
          mappingRemoved: true,
          previousOntologyId: MAPPING_ONTOLOGY_ID,
          previousOntologyName: '화재조사 보고서',
        }),
    });
    const { user } = renderMapping({ handlers });
    const dialog = await openChangeDialog(user);
    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), NEXT_OPTION);
    await user.click(within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' }));
    await findToast('지식 모델을 연결했습니다. 이전 모델(화재조사 보고서) 기준 매핑을 삭제했습니다.');
  });

  it('500 이면 실패 토스트가 뜨고 대화상자와 고른 값이 남으며, 닫았다 다시 열면 값이 비어 있다', async () => {
    const { put, handlers } = changeFlow({ respond: () => HttpResponse.json({}, { status: 500 }) });
    const { user } = renderMapping({ handlers });
    const dialog = await openChangeDialog(user);
    const select = within(dialog).getByRole('combobox', { name: /새 지식 모델/ });
    await chooseOption(user, select, NEXT_OPTION);
    await user.click(within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    await findToast('지식 모델 변경에 실패했습니다.');
    expect(screen.getByRole('dialog', { name: '지식 모델 변경' })).toBeInTheDocument();
    expect(select).toHaveTextContent(NEXT_OPTION);
    expect(within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' })).toBeEnabled();
    expect(tabTitle()).toHaveTextContent('지식 모델: 화재조사 보고서');

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 모델 변경' })).not.toBeInTheDocument());
    const reopened = await openChangeDialog(user);
    expect(within(reopened).getByRole('combobox', { name: /새 지식 모델/ })).not.toHaveTextContent(NEXT_OPTION);
    expect(within(reopened).getByRole('button', { name: '매핑 삭제 후 변경' })).toBeDisabled();
  });

  it('취소로 닫으면 PUT 이 안 가고 초점이 「변경」 버튼으로 돌아오며, 다시 열면 고른 값이 비어 있다', async () => {
    const { put, handlers } = changeFlow();
    const { user } = renderMapping({ handlers });
    const dialog = await openChangeDialog(user);
    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), NEXT_OPTION);
    await user.click(within(dialog).getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 모델 변경' })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: '변경' })).toHaveFocus());
    await expectNoRequest(put.calls);

    const reopened = await openChangeDialog(user);
    const select = within(reopened).getByRole('combobox', { name: /새 지식 모델/ });
    expect(select).not.toHaveTextContent(NEXT_OPTION);
    expect(select).toHaveTextContent('새 지식 모델을 선택하세요');
    expect(within(reopened).getByRole('button', { name: '매핑 삭제 후 변경' })).toBeDisabled();
  });

  it('활성 온톨로지가 지금 것 하나뿐이면 빈 목록 안내와 지식 모델 링크가 보이고 실행 버튼이 비활성이다', async () => {
    const { user } = renderMapping({ summaries: createOntologySummaries().slice(0, 1) });
    const dialog = await openChangeDialog(user);
    expect(await within(dialog).findByText('바꿀 수 있는 활성 지식 모델이 없습니다.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '지식 모델로 이동' })).toHaveAttribute('href', '/knowledge-graph/model');
    expect(within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' })).toBeDisabled();
  });

  // WD-1899: 최신인지 모르는 매핑의 개수를 확정된 것처럼 보이지 않는다
  const OLD_COUNT = '엔티티 2개';
  const CHECKING = '기존 매핑을 확인하는 중입니다…';
  const UNKNOWN = '기존 매핑을 확인하지 못했습니다. 매핑이 있으면 모두 삭제됩니다.';
  const submitButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' });
  const chooseNext = (user: ScreenResult['user'], dialog: HTMLElement, option = NEXT_OPTION) =>
    chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), option);

  it('매핑을 다시 읽는 동안 옛 개수 대신 확인 중을 보이고 실행을 잠근다. 읽으면 새 개수를 보인다 (WD-1899)', async () => {
    const { user, state, reread } = await renderStaleMapping();
    const dialog = await openChangeDialog(user);
    expect(dialog).toHaveTextContent('엔티티 2개 · 관계 1개 매핑이 삭제됩니다.');
    state.mapping = spec([INCIDENT]);
    state.gate = createGate();
    reread();

    expect(await within(dialog).findByTestId('ontology-change-checking')).toHaveTextContent(CHECKING);
    expect(dialog).not.toHaveTextContent(OLD_COUNT);
    // 보일 줄이 없으면 제목만 있는 빈 배너도 없다
    expect(within(dialog).queryByTestId('ontology-change-warning')).not.toBeInTheDocument();
    await chooseNext(user, dialog);
    expect(submitButton(dialog)).toBeDisabled();

    state.gate.release();
    await waitFor(() => expect(dialog).toHaveTextContent('엔티티 1개 · 관계 0개 매핑이 삭제됩니다.'));
    expect(within(dialog).queryByTestId('ontology-change-checking')).not.toBeInTheDocument();
    expect(submitButton(dialog)).toBeEnabled();
  });

  it('매핑을 다시 읽지 못하면 옛 개수 대신 모른다고 알리고, 실행은 할 수 있다 (WD-1899)', async () => {
    const { user, state, reread } = await renderStaleMapping();
    const dialog = await openChangeDialog(user);
    state.failing = true;
    reread();

    await waitFor(() => expect(within(dialog).getByTestId('ontology-change-warning')).toHaveTextContent(UNKNOWN));
    // 매핑이 있을 수 있으니 그래프 정리도 함께 알린다(WD-1880)
    expect(dialog).toHaveTextContent(GRAPH_LOSS);
    expect(dialog).not.toHaveTextContent(OLD_COUNT);
    expect(within(dialog).queryByTestId('ontology-change-checking')).not.toBeInTheDocument();
    await chooseNext(user, dialog);
    expect(submitButton(dialog)).toBeEnabled();
  });

  it('오프라인으로 멈추면 연결 안내를 보이고 실행을 잠그며, 연결되면 개수를 보인다 (WD-1899)', async () => {
    const { user, reread } = await renderStaleMapping();
    const dialog = await openChangeDialog(user);
    await chooseNext(user, dialog);
    try {
      act(() => onlineManager.setOnline(false));
      reread();
      expect(await within(dialog).findByTestId('ontology-change-checking')).toHaveTextContent(
        '인터넷 연결이 없어 기존 매핑을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.',
      );
      expect(dialog).not.toHaveTextContent(OLD_COUNT);
      expect(submitButton(dialog)).toBeDisabled();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await waitFor(() => expect(dialog).toHaveTextContent('엔티티 2개 · 관계 1개 매핑이 삭제됩니다.'));
    expect(within(dialog).queryByTestId('ontology-change-checking')).not.toBeInTheDocument();
    expect(submitButton(dialog)).toBeEnabled();
  });

  it('편집이 있을 때 매핑을 확인하는 중이면 저장된 매핑도 지워진다는 것을 개수 없이 알린다 (WD-1899)', async () => {
    const { user, state, reread } = await renderStaleMapping();
    await addUnsavedEntity(user);
    const dialog = await openChangeDialog(user);
    state.gate = createGate();
    reread();

    await within(dialog).findByTestId('ontology-change-checking');
    const warning = within(dialog).getByTestId('ontology-change-warning');
    expect(warning).toHaveTextContent('저장된 매핑이 있으면 모두 삭제됩니다.');
    expect(warning).toHaveTextContent('저장하지 않은 변경도 사라집니다.');
    expect(warning).not.toHaveTextContent(OLD_COUNT);

    state.gate.release();
    await waitFor(() => expect(warning).toHaveTextContent('엔티티 2개 · 관계 1개 매핑이 삭제됩니다.'));
    expect(warning).not.toHaveTextContent('저장된 매핑이 있으면');
  });

  it('온톨로지를 바꾼 직후 다시 열면 지워진 옛 매핑의 개수를 보이지 않는다 (WD-1899)', async () => {
    const gate = createGate();
    const { put, handlers } = changeFlow();
    // 변경 뒤의 매핑 다시 읽기를 붙잡았다가 실패시킨다
    const heldMapping = http.get(`${DS}/mapping`, async () => {
      if (put.calls.length === 0) return HttpResponse.json(createMappingResponse());
      await gate.promise;
      return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
    });
    const { user } = renderMapping({ handlers: [heldMapping, ...handlers] });
    const dialog = await openChangeDialog(user);
    await chooseNext(user, dialog);
    await user.click(submitButton(dialog));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 모델 변경' })).not.toBeInTheDocument());

    const reopened = await openChangeDialog(user);
    expect(reopened).toHaveTextContent('현재: 건축물 대장');
    expect(within(reopened).getByTestId('ontology-change-checking')).toHaveTextContent(CHECKING);
    expect(reopened).not.toHaveTextContent(OLD_COUNT);

    gate.release();
    await waitFor(() => expect(within(reopened).getByTestId('ontology-change-warning')).toHaveTextContent(UNKNOWN));
    expect(reopened).not.toHaveTextContent(OLD_COUNT);
  });

  it('화면을 연 뒤 다른 곳에서 바뀐 매핑은 창을 열 때 다시 읽어 새 개수로 알린다 (WD-1899 리뷰 후속)', async () => {
    const { user, state } = await renderStaleMapping();
    // 화면은 아무것도 다시 읽지 않은 채 서버의 매핑만 바뀐다
    state.mapping = spec([INCIDENT, BUILDING, DAMAGE]);
    state.gate = createGate();
    const dialog = await openChangeDialog(user);
    expect(within(dialog).getByTestId('ontology-change-checking')).toHaveTextContent(CHECKING);
    expect(dialog).not.toHaveTextContent(OLD_COUNT);
    await chooseNext(user, dialog);
    expect(submitButton(dialog)).toBeDisabled();

    state.gate.release();
    await waitFor(() => expect(dialog).toHaveTextContent('엔티티 3개 · 관계 0개 매핑이 삭제됩니다.'));
    expect(submitButton(dialog)).toBeEnabled();
  });

  it('실행 중에 매핑을 다시 읽어도 실행할 때의 경고를 그대로 두고, 실패하면 지금 상태를 따른다 (WD-1899 리뷰 후속)', async () => {
    const { user, state, reread } = await renderStaleMapping();
    const putGate = createGate();
    mswServer.use(
      http.put(`${DS}/ontology`, async () => {
        await putGate.promise;
        return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
      }),
    );
    const dialog = await openChangeDialog(user);
    await chooseNext(user, dialog);
    await waitFor(() => expect(submitButton(dialog)).toBeEnabled());
    await user.click(submitButton(dialog));
    await within(dialog).findByRole('button', { name: '변경 중...' });

    state.mapping = spec([INCIDENT]);
    reread();
    // 탭의 요약이 새 개수가 될 때까지 기다린다 — 다시 읽기가 닿기 전 화면으로 거짓 통과하지 않게
    await waitFor(() => expect(summaryText()).toBe('엔티티 1개 · 관계 0개'));
    expect(dialog).toHaveTextContent('엔티티 2개 · 관계 1개 매핑이 삭제됩니다.');
    expect(within(dialog).queryByTestId('ontology-change-checking')).not.toBeInTheDocument();

    putGate.release();
    await waitFor(() => expect(dialog).toHaveTextContent('엔티티 1개 · 관계 0개 매핑이 삭제됩니다.'));
  });

  // WD-1919: 창이 알린 연결·매핑을 기준으로 보내고, 서버의 것이 다르면 거절돼 다시 알린다
  const BIND_CONFLICT_MESSAGE =
    '지식 모델 연결이나 매핑이 화면에 불러온 뒤 다른 곳에서 변경되어 지식 모델을 변경하지 않았습니다. 최신 연결과 매핑을 확인한 뒤 다시 변경하세요.';
  const bindConflict = () => HttpResponse.json({ code: 'EDIT_CONFLICT', message: BIND_CONFLICT_MESSAGE }, { status: 409 });
  const changeSelect = (dialog: HTMLElement) => within(dialog).getByRole('combobox', { name: /새 지식 모델/ });

  it('매핑을 확인하지 못한 채 바꾸면 매핑 기준 없이 연결만 견줘 보낸다 (WD-1919)', async () => {
    const { user, state, reread } = await renderStaleMapping();
    const put = captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/ontology`, () => new HttpResponse(null, { status: 204 }));
    mswServer.use(put.handler);
    const dialog = await openChangeDialog(user);
    state.failing = true;
    reread();
    await waitFor(() => expect(within(dialog).getByTestId('ontology-change-warning')).toHaveTextContent(UNKNOWN));
    await chooseNext(user, dialog);
    await user.click(submitButton(dialog));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({ ontologyId: NEXT_ONTOLOGY_ID, expectedOntologyId: MAPPING_ONTOLOGY_ID });
  });

  it('창을 연 뒤 다른 곳에서 매핑이 바뀌어 거절되면 새 개수를 알리고, 다시 누르면 새 버전으로 바꾼다 (WD-1919)', async () => {
    const { user, state } = await renderStaleMapping();
    const changed = createMappingResponse({
      spec: { entities: [{ properties: [], ...INCIDENT }], relations: [] },
      updatedAt: versionAt(7),
    });
    // 실제 서버처럼 기준 버전이 지금 매핑과 다르면 거절한다
    const put = captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/ontology`, (call) => {
      const body = call.body as { expectedMappingUpdatedAt?: string };
      return body.expectedMappingUpdatedAt === state.mapping.updatedAt ? new HttpResponse(null, { status: 204 }) : bindConflict();
    });
    mswServer.use(put.handler, nextSchema());
    const dialog = await openChangeDialog(user);
    await chooseNext(user, dialog);
    await waitFor(() => expect(submitButton(dialog)).toBeEnabled());
    state.mapping = changed;
    await user.click(submitButton(dialog));

    await findToast(BIND_CONFLICT_MESSAGE);
    await waitFor(() => expect(dialog).toHaveTextContent('엔티티 1개 · 관계 0개 매핑이 삭제됩니다.'));
    expect(changeSelect(dialog)).toHaveTextContent(NEXT_OPTION);
    await waitFor(() => expect(submitButton(dialog)).toBeEnabled());

    await user.click(submitButton(dialog));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 모델 변경' })).not.toBeInTheDocument());
    expect(put.calls).toHaveLength(2);
    expect(put.calls[1].body).toEqual({
      ontologyId: NEXT_ONTOLOGY_ID,
      expectedOntologyId: MAPPING_ONTOLOGY_ID,
      expectedMappingUpdatedAt: versionAt(7),
    });
  });

  it('다른 곳에서 내가 고른 온톨로지로 먼저 바꿔 거절되면 「현재」가 바뀌고 고른 값이 비며 실행이 잠긴다 (WD-1919)', async () => {
    const { user, state, ready, refetch } = renderWithExternal();
    mswServer.use(http.put(`${DS}/ontology`, () => bindConflict()));
    await ready();
    const dialog = await openChangeDialog(user);
    await chooseNext(user, dialog);
    await waitFor(() => expect(submitButton(dialog)).toBeEnabled());
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = 'none';
    await user.click(submitButton(dialog));

    await findToast(BIND_CONFLICT_MESSAGE);
    await waitFor(() => expect(dialog).toHaveTextContent('현재: 건축물 대장'));
    expect(changeSelect(dialog)).toHaveTextContent('새 지식 모델을 선택하세요');
    await waitFor(() => expect(within(dialog).queryByTestId('ontology-change-checking')).not.toBeInTheDocument());
    expect(within(dialog).getByRole('button', { name: '변경' })).toBeDisabled();

    // 연결이 다시 원래대로 바뀌어도 비워진 값이 저절로 되살아나 실행이 켜지지 않는다
    state.ontologyId = MAPPING_ONTOLOGY_ID;
    await refetch(BINDING_KEY);
    await waitFor(() => expect(dialog).not.toHaveTextContent('현재: 건축물 대장'));
    expect(changeSelect(dialog)).toHaveTextContent('새 지식 모델을 선택하세요');
    expect(within(dialog).getByRole('button', { name: '변경' })).toBeDisabled();
  });

  it('연결이 바뀐 직후 온톨로지 이름을 따로 읽지 못해도 「현재」는 번호가 아니라 이름이다 (WD-1919)', async () => {
    const { user, state, ready } = renderWithExternal();
    mswServer.use(http.get(`${API}/ontology/${NEXT_ONTOLOGY_ID}`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })));
    await ready();
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = 'none';
    const dialog = await openChangeDialog(user);
    await waitFor(() => expect(dialog).toHaveTextContent('현재: 건축물 대장'));
  });

  it('창을 열면 연결도 다시 읽어, 읽는 동안 실행을 잠그고 읽은 뒤 새 「현재」를 보인다 (WD-1919)', async () => {
    const { user, state, ready } = renderWithExternal();
    await ready();
    // 화면은 아무것도 다시 읽지 않은 채 서버의 연결만 바뀐다(이전 모델 기준 매핑은 지워진다)
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = 'none';
    state.bindingGate = createGate();
    const dialog = await openChangeDialog(user);
    expect(within(dialog).getByTestId('ontology-change-checking')).toHaveTextContent(CHECKING);
    expect(dialog).not.toHaveTextContent(OLD_COUNT);
    await chooseNext(user, dialog);
    expect(within(dialog).getByRole('button', { name: /변경$/ })).toBeDisabled();

    state.bindingGate.release();
    await waitFor(() => expect(dialog).toHaveTextContent('현재: 건축물 대장'));
    await waitFor(() => expect(within(dialog).queryByTestId('ontology-change-checking')).not.toBeInTheDocument());
    expect(changeSelect(dialog)).toHaveTextContent('새 지식 모델을 선택하세요');
    expect(within(dialog).getByRole('button', { name: '변경' })).toBeDisabled();
  });

  it('창을 열 때 연결 다시 읽기가 실패해도 실행은 할 수 있고, 보던 연결을 기준으로 보낸다 (WD-1919)', async () => {
    const { user } = await renderStaleMapping();
    const put = captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/ontology`, () => new HttpResponse(null, { status: 204 }));
    mswServer.use(put.handler, nextSchema(), http.get(`${DS}/ontology`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })));
    const dialog = await openChangeDialog(user);
    await waitFor(() => expect(within(dialog).queryByTestId('ontology-change-checking')).not.toBeInTheDocument());
    await chooseNext(user, dialog);
    await user.click(submitButton(dialog));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({
      ontologyId: NEXT_ONTOLOGY_ID,
      expectedOntologyId: MAPPING_ONTOLOGY_ID,
      expectedMappingUpdatedAt: UPDATED_AT,
    });
  });

  describe('닫히는 동안 (WD-1899 리뷰 후속)', () => {
    /** happy-dom 에는 닫힘 애니메이션이 없어 창이 바로 사라진다 — 애니메이션이 있는 것으로 보여 닫히는 창을 붙잡아 둔다 */
    function holdClosingDialog() {
      const original = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
        const style = original(el, pseudo);
        const state = el.getAttribute('data-state');
        if (el.getAttribute('data-testid') !== 'ontology-change-dialog') return style;
        return new Proxy(style, {
          get: (target, key) => {
            if (key === 'animationName') return state === 'closed' ? 'exit' : 'enter';
            const value = Reflect.get(target, key, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      });
    }
    const closingDialog = () => {
      const dialog = screen.getByTestId('ontology-change-dialog');
      expect(dialog).toHaveAttribute('data-state', 'closed');
      return dialog;
    };
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('변경에 성공해 매핑과 편집이 비워져도 실행할 때의 경고가 남는다', async () => {
      const { handlers } = changeFlow();
      const { user } = renderMapping({ handlers });
      await addUnsavedEntity(user);
      const dialog = await openChangeDialog(user);
      await chooseNext(user, dialog);
      await waitFor(() => expect(submitButton(dialog)).toBeEnabled());
      const warning = within(dialog).getByTestId('ontology-change-warning').textContent;
      const select = within(dialog).getByTestId('ontology-change-select');
      expect(warning).toContain('엔티티 2개 · 관계 1개 매핑이 삭제됩니다.');
      expect(warning).toContain('저장하지 않은 변경도 사라집니다.');
      holdClosingDialog();
      await user.click(submitButton(dialog));

      await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음'));
      const closing = closingDialog();
      expect(within(closing).getByTestId('ontology-change-warning').textContent).toBe(warning);
      expect(within(closing).queryByTestId('ontology-change-checking')).not.toBeInTheDocument();
      // WD-1919: 연결이 바뀌어 선택지에서 빠진 값도 닫히는 창에서는 비지 않는다
      expect(select).toHaveTextContent(NEXT_OPTION);
    });

    it('확인하는 중에 취소하면 그 뒤 매핑을 읽어도 안내가 바뀌지 않는다', async () => {
      const { user, state } = await renderStaleMapping();
      state.mapping = spec([INCIDENT]);
      state.gate = createGate();
      const dialog = await openChangeDialog(user);
      holdClosingDialog();
      await user.click(within(dialog).getByRole('button', { name: '취소' }));
      state.gate.release();
      await waitFor(() => expect(summaryText()).toBe('엔티티 1개 · 관계 0개'));
      const closing = closingDialog();
      expect(within(closing).getByTestId('ontology-change-checking')).toHaveTextContent(CHECKING);
      expect(within(closing).queryByTestId('ontology-change-warning')).not.toBeInTheDocument();
    });
  });
});

const CONFLICT_TITLE = '다른 곳에서 매핑이 변경되었습니다';
const DISCARDED_TITLE = '지식 모델이 변경되어 저장하지 않은 편집을 비웠습니다';
const MAPPING_KEY = ['datasets', MAPPING_DATASET_ID, 'mapping'];
const BINDING_KEY = ['datasets', MAPPING_DATASET_ID, 'ontology-binding'];

/** 두 안내 배너가 모두 없는지 본다 */
function expectNoBanner() {
  expect(screen.queryByTestId('mapping-conflict-banner')).not.toBeInTheDocument();
  expect(screen.queryByTestId('mapping-discarded-banner')).not.toBeInTheDocument();
}

/**
 * 화면 밖(AI 채팅 등)에서 매핑·온톨로지 연결을 바꿀 수 있는 서버(WD-1792).
 * state 를 바꾼 뒤 refetch 로 쿼리를 무효화하면 화면이 새 값을 받는다. gate 를 심으면 그 조회의 응답을 붙잡는다.
 */
function renderWithExternal(initial: MappingGet = createMappingResponse()) {
  const state: {
    ontologyId: number;
    mapping: MappingGet;
    bindingGate?: ReturnType<typeof createGate>;
    mappingGate?: ReturnType<typeof createGate>;
    putGate?: ReturnType<typeof createGate>;
  } = { ontologyId: MAPPING_ONTOLOGY_ID, mapping: initial };
  let writes = 0;
  // 실제 서버처럼 기준 버전이 어긋나면 409(WD-1887), 맞으면 보낸 spec 을 지금 연결된 온톨로지의 초안으로 저장해 돌려준다.
  // 비교는 요청이 닿은 때에 한다 — putGate 로 붙잡은 동안의 밖의 변경은 「내 저장 뒤의 변경」이다.
  const put = captureRequests('PUT', `/datasets/${MAPPING_DATASET_ID}/mapping`, async (call) => {
    const body = call.body as SaveBody;
    const current = state.mapping === 'none' ? null : state.mapping;
    const stale =
      (body.expectedAbsent && current !== null) ||
      (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current?.updatedAt);
    await state.putGate?.promise;
    if (stale) return HttpResponse.json({ code: 'EDIT_CONFLICT', message: EDIT_CONFLICT_MESSAGE }, { status: 409 });
    writes += 1;
    const saved = createMappingResponse({ ontologyId: state.ontologyId, spec: specOf(body), updatedAt: versionAt(writes) });
    state.mapping = saved;
    return HttpResponse.json(saved);
  });
  const result = renderMapping({
    handlers: [
      put.handler,
      http.get(`${DS}/ontology`, async () => {
        await state.bindingGate?.promise;
        return HttpResponse.json(createBinding(state.ontologyId));
      }),
      http.get(`${DS}/mapping`, async () => {
        await state.mappingGate?.promise;
        return state.mapping === 'none' ? HttpResponse.json(NOT_FOUND, { status: 404 }) : HttpResponse.json(state.mapping);
      }),
      nextSchema(),
    ],
  });
  const refetch = (queryKey: unknown[]) => act(() => result.queryClient.invalidateQueries({ queryKey }));
  /** 첫 조회가 끝나 표가 보일 때까지 기다린다 */
  const ready = () => screen.findByRole('button', { name: '엔티티 매핑 추가' });
  /** 밖에서 같은 온톨로지의 매핑만 바뀜 */
  const changeMapping = async (mapping: MappingGet) => {
    state.mapping = mapping;
    await refetch(MAPPING_KEY);
  };
  /** 밖에서 온톨로지 연결이 바뀜 — 서버는 이전 모델 기준 매핑을 지운다 */
  const changeOntology = async () => {
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = 'none';
    await refetch(MAPPING_KEY);
    await refetch(BINDING_KEY);
  };
  return { ...result, state, put, refetch, ready, changeMapping, changeOntology };
}

const summaryText = () => screen.getByTestId('mapping-summary').textContent;

/** 온톨로지가 바뀐 뒤의 끝 상태 — 빈 초안, 미저장 표시 없음, 충돌 배너 없음 */
async function expectDiscarded() {
  const banner = await screen.findByTestId('mapping-discarded-banner');
  expect(banner).toHaveTextContent(DISCARDED_TITLE);
  expect(banner).toHaveTextContent('이전 지식 모델 기준 편집은 새 지식 모델에 저장할 수 없습니다. 지금 연결된 지식 모델에 맞춰 다시 매핑해 주세요.');
  await waitFor(() => expect(summaryText()).toBe('엔티티 0개 · 관계 0개'));
  expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
  expect(screen.queryByTestId('mapping-conflict-banner')).not.toBeInTheDocument();
}

/** 연결만 새 값이고 매핑은 다시 읽지 못하는 상태에서 「다시 시도」를 한 번 눌러 또 실패하게 한다 */
async function failRetryOnce() {
  const { user, state, refetch, ready } = renderWithExternal();
  await ready();
  let calls = 0;
  let failing = true;
  state.ontologyId = NEXT_ONTOLOGY_ID;
  mswServer.use(
    http.get(`${DS}/mapping`, () => {
      calls += 1;
      return failing ? HttpResponse.json({ message: '실패' }, { status: 500 }) : HttpResponse.json(NOT_FOUND, { status: 404 });
    }),
  );
  await refetch(BINDING_KEY);
  const retry = within(await screen.findByTestId('mapping-mismatch-banner')).getByRole('button', { name: '다시 시도' });
  const before = calls;
  await user.click(retry);
  await waitFor(() => expect(calls).toBe(before + 1));
  /** 이제부터 매핑 조회가 성공한다(저장본 없음) */
  const recover = () => {
    failing = false;
  };
  return { refetch, retry, recover };
}

describe('매핑 탭 — 저장하지 않은 편집과 밖에서 온 변경(WD-1792)', () => {
  it('편집이 없으면 매핑이 바뀔 때 안내 없이 새 값을 보인다', async () => {
    const { ready, changeMapping } = renderWithExternal();
    await ready();
    await changeMapping(spec([INCIDENT]));
    await waitFor(() => expect(summaryText()).toBe('엔티티 1개 · 관계 0개'));
    expectNoBanner();
  });

  it('편집이 있으면 매핑이 바뀌어도 편집을 지키고 충돌 배너를 보인다', async () => {
    const { user, ready, changeMapping } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    await changeMapping(spec([INCIDENT]));
    const banner = await screen.findByTestId('mapping-conflict-banner');
    expect(banner).toHaveTextContent(CONFLICT_TITLE);
    expect(banner).toHaveTextContent(
      '편집 중인 내용은 그대로 두었습니다. 저장하면 다른 곳에서 변경한 매핑을 덮어씁니다. 다시 불러오면 편집 중인 내용은 사라집니다.',
    );
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
  });

  it('「다시 불러오기」를 누르면 새 값을 받고 포커스가 「엔티티 매핑 추가」로 간다', async () => {
    const { user, ready, changeMapping } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    await changeMapping(spec([INCIDENT]));
    await user.click(within(await screen.findByTestId('mapping-conflict-banner')).getByRole('button', { name: '다시 불러오기' }));
    expect(summaryText()).toBe('엔티티 1개 · 관계 0개');
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
    expectNoBanner();
    expect(screen.getByRole('button', { name: '엔티티 매핑 추가' })).toHaveFocus();
  });

  it('충돌 뒤 그대로 저장하면 내 편집이 PUT 되고 배너가 사라진다', async () => {
    const { user, put, ready, changeMapping } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    await changeMapping(spec([INCIDENT]));
    await screen.findByTestId('mapping-conflict-banner');
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { entities: { entityType: string }[] }).entities.map((e) => e.entityType)).toEqual([
      'Incident',
      'Building',
      'Damage',
    ]);
    await waitFor(() => expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument());
    await findToast('매핑을 초안으로 저장했습니다.');
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(summaryText()).toBe('엔티티 3개 · 관계 1개');
    expectNoBanner();
  });

  it('충돌 상태에서 저장 요청 중에는 충돌 배너를 숨긴다', async () => {
    const { user, state, put, ready, changeMapping } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    await changeMapping(spec([INCIDENT]));
    await screen.findByTestId('mapping-conflict-banner');
    state.putGate = createGate();
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(screen.queryByTestId('mapping-conflict-banner')).not.toBeInTheDocument();
    state.putGate.release();
    await findToast('매핑을 초안으로 저장했습니다.');
    expectNoBanner();
  });

  it('저장 응답 전에 연 수정 대화상자를 응답 뒤 확인해도 충돌 배너가 없다', async () => {
    const { user, state, put, ready } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    state.putGate = createGate();
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.click(within(screen.getByTestId('entity-row-Incident')).getByRole('button', { name: '수정' }));
    await screen.findByTestId('entity-mapping-dialog');
    state.putGate.release();
    await findToast('매핑을 초안으로 저장했습니다.');
    await chooseOption(user, screen.getByTestId('entity-name-column-select'), 'building_name');
    await user.click(within(screen.getByTestId('entity-mapping-dialog')).getByRole('button', { name: '확인' }));
    await waitFor(() => expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('entity-row-Incident')).toHaveTextContent('building_name');
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    expectNoBanner();
  });

  it('저장 요청 중에 한 편집은 저장이 끝나도 미저장 편집으로 남는다', async () => {
    const { user, state, put, ready } = renderWithExternal('none');
    await ready();
    await addUnsavedEntity(user);
    state.putGate = createGate();
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await addUnsavedEntity(user, 'Incident', 'incident_name');
    state.putGate.release();
    await findToast('매핑을 초안으로 저장했습니다.');
    expect(screen.getByTestId('entity-row-Incident')).toBeInTheDocument();
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    expectNoBanner();
  });

  it('연결 캐시가 낡은 채 저장해도 저장한 매핑이 화면에 남고 연결을 다시 읽는다', async () => {
    const { user, state, put, ready } = renderWithExternal('none');
    await ready();
    await addUnsavedEntity(user);
    // 다른 사용자가 온톨로지를 바꿨지만 이 화면의 연결 캐시는 아직 1
    state.ontologyId = NEXT_ONTOLOGY_ID;
    const summaries: (string | null)[] = [];
    const observer = new MutationObserver(() => {
      summaries.push(screen.queryByTestId('mapping-summary')?.textContent ?? null);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 건축물 대장'));
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('초안'));
    observer.disconnect();
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(summaries).not.toContain('엔티티 0개 · 관계 0개');
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
    expectNoBanner();
  });

  it('활성화 상태만 바뀌면 편집을 지키고 충돌 배너를 띄우지 않는다', async () => {
    const { user, ready, changeMapping } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    await changeMapping(createMappingResponse({ status: 'active' }));
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성'));
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    expectNoBanner();
  });

  it('저장 매핑 없이 편집하던 중 온톨로지가 바뀌면 편집을 비우고 알리며, 「닫기」로 안내를 끈다', async () => {
    const { user, ready, changeOntology } = renderWithExternal('none');
    await ready();
    await addUnsavedEntity(user);
    await changeOntology();
    await expectDiscarded();
    await user.click(screen.getByRole('button', { name: '편집 비움 안내 닫기' }));
    expectNoBanner();
    expect(screen.getByRole('button', { name: '엔티티 매핑 추가' })).toHaveFocus();
  });

  it('온톨로지 변경에서 매핑 응답이 먼저 와도 끝 상태가 같다', async () => {
    const { user, state, refetch, ready } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = 'none';
    state.bindingGate = createGate();
    await refetch(MAPPING_KEY);
    // 연결 응답이 오기 전 — 사라진 매핑은 덮어쓸 것이 없으므로 충돌이 아니고 편집도 그대로다
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음'));
    expect(screen.queryByTestId('mapping-conflict-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    state.bindingGate.release();
    await refetch(BINDING_KEY);
    await expectDiscarded();
  });

  it('새 온톨로지의 매핑이 연결보다 먼저 오면 연결을 다시 읽고, 그동안 편집을 두며 충돌 배너가 없다', async () => {
    const { user, state, refetch, ready } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = createMappingResponse({ ontologyId: NEXT_ONTOLOGY_ID, spec: { entities: [], relations: [] } });
    state.bindingGate = createGate();
    await refetch(MAPPING_KEY);
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음'));
    expect(screen.queryByTestId('mapping-conflict-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    // 연결 키는 시험이 무효화하지 않는다 — 탭이 불일치를 보고 스스로 다시 읽는다
    state.bindingGate.release();
    await expectDiscarded();
  });

  it('온톨로지 변경에서 연결 응답이 먼저 와도 옛 편집이 남지 않는다', async () => {
    const { user, state, refetch, ready } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = 'none';
    state.mappingGate = createGate();
    await refetch(BINDING_KEY);
    // 매핑 캐시는 아직 옛 온톨로지의 것 — 그 행이 새 온톨로지 아래 보이면 안 된다
    await expectDiscarded();
    expect(screen.queryByTestId('entity-row-Incident')).not.toBeInTheDocument();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
    state.mappingGate.release();
    await refetch(MAPPING_KEY);
    await expectDiscarded();
  });

  it('연결만 새 값이고 매핑 캐시가 낡았으면 매핑도 스스로 다시 읽어 새 온톨로지의 매핑을 보인다', async () => {
    const { state, refetch, ready } = renderWithExternal();
    await ready();
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = createMappingResponse({
      ontologyId: NEXT_ONTOLOGY_ID,
      status: 'active',
      spec: { entities: [{ entityType: 'Facility', nameColumn: 'building_name', properties: [] }], relations: [] },
    });
    // 매핑 키는 시험이 무효화하지 않는다 — 빈 화면에서 저장해 남의 매핑을 덮어쓰지 않게 탭이 다시 읽어야 한다
    await refetch(BINDING_KEY);
    expect(await screen.findByTestId('entity-row-Facility')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성');
    expectNoBanner();
  });

  it('저장 응답을 기다리는 동안 온톨로지가 바뀌어 편집을 비웠으면, 응답이 와도 비움 안내가 남는다', async () => {
    const { user, state, put, ready, changeOntology } = renderWithExternal('none');
    await ready();
    await addUnsavedEntity(user);
    state.putGate = createGate();
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await changeOntology();
    await screen.findByTestId('mapping-discarded-banner');
    state.putGate.release();
    await findToast('매핑을 초안으로 저장했습니다.');
    expect(screen.getByTestId('mapping-discarded-banner')).toBeInTheDocument();
  });

  it('저장 응답을 기다리는 동안 이 화면에서 온톨로지를 바꾸면, 응답이 늦게 와도 비움 안내가 뜨지 않는다', async () => {
    const { user, state, put, ready } = renderWithExternal('none');
    await ready();
    await addUnsavedEntity(user);
    state.putGate = createGate();
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    mswServer.use(
      http.put(`${DS}/ontology`, () => {
        state.ontologyId = NEXT_ONTOLOGY_ID;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const dialog = await openChangeDialog(user);
    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), NEXT_OPTION);
    const submit = within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' });
    // 창을 열 때의 연결 다시 읽기(WD-1919)가 끝난 뒤에 누른다
    await waitFor(() => expect(submit).toBeEnabled());
    // 연결은 바뀌었지만 화면이 그 연결을 다시 읽기 전에 저장 응답이 오게 한다
    state.bindingGate = createGate();
    await user.click(submit);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 모델 변경' })).not.toBeInTheDocument());
    state.putGate.release();
    await findToast('매핑을 초안으로 저장했습니다.');
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
    state.bindingGate.release();
    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 건축물 대장'));
    expectNoBanner();
  });

  it('연결과 매핑의 온톨로지가 어긋난 동안에는 저장할 수 없고, 맞으면 다시 저장할 수 있다', async () => {
    const active = createMappingResponse({ status: 'active' });
    const { user, state, put, refetch, ready } = renderWithExternal(active);
    await ready();
    await addUnsavedEntity(user);
    const save = screen.getByRole('button', { name: '초안 저장' });
    expect(save).toBeEnabled();
    // 매핑만 다른 온톨로지의 것으로 먼저 온다 — 이때 저장하면 「활성 → 초안」 확인도 충돌 배너도 없이 덮어쓴다
    state.mapping = createMappingResponse({ ontologyId: NEXT_ONTOLOGY_ID, status: 'active' });
    state.bindingGate = createGate();
    await refetch(MAPPING_KEY);
    await waitFor(() => expect(save).toBeDisabled());
    state.mapping = active;
    state.bindingGate.release();
    await refetch(MAPPING_KEY);
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    expect(await screen.findByTestId('mapping-demote-confirm')).toBeInTheDocument();
    expect(put.calls).toHaveLength(0);
  });

  it('어긋난 뒤 다시 읽기가 실패하면 저장할 수 없는 까닭을 알리고, 「다시 시도」로 푼다', async () => {
    const { user, state, refetch, ready } = renderWithExternal();
    await ready();
    let failing = true;
    // 연결만 새 값이고, 매핑은 다시 읽지 못해 옛 온톨로지의 것이 캐시에 남는다
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = 'none';
    mswServer.use(
      http.get(`${DS}/mapping`, () => (failing ? HttpResponse.json({ message: '실패' }, { status: 500 }) : HttpResponse.json(NOT_FOUND, { status: 404 }))),
    );
    await refetch(BINDING_KEY);
    const banner = await screen.findByTestId('mapping-mismatch-banner');
    expect(banner).toHaveTextContent('연결과 매핑을 모두 불러올 때까지 저장할 수 없습니다.');
    await addUnsavedEntity(user);
    expect(screen.getByRole('button', { name: '초안 저장' })).toBeDisabled();
    failing = false;
    await user.click(within(banner).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '초안 저장' })).toBeEnabled());
    expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    // 누른 버튼이 배너와 함께 사라졌으므로 포커스를 옮긴다
    expect(screen.getByRole('button', { name: '엔티티 매핑 추가' })).toHaveFocus();
  });

  it('「다시 시도」가 또 실패하면 배너와 포커스가 그대로 있어 다시 누를 수 있다', async () => {
    const { refetch, retry } = await failRetryOnce();
    await refetch(MAPPING_KEY);
    expect(screen.getByTestId('mapping-mismatch-banner')).toBeInTheDocument();
    expect(retry).toHaveFocus();
  });

  it('둘 다 새로 읽었는데도 온톨로지가 다르면(옛 매핑 행이 남음) 저장할 수 있고, 저장하면 새 온톨로지의 매핑이 된다', async () => {
    const { user, put, ready } = renderWithExternal(createMappingResponse({ ontologyId: NEXT_ONTOLOGY_ID, status: 'active' }));
    await ready();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
    await addUnsavedEntity(user);
    const save = screen.getByRole('button', { name: '초안 저장' });
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument();
    await user.click(save);
    // 옛 행도 활성이면 투영되고 있으므로, 덮어쓰기 전에 똑같이 묻는다
    const confirm = await screen.findByTestId('mapping-demote-confirm');
    expect(put.calls).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: '초안으로 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await findToast('매핑을 초안으로 저장했습니다.');
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('초안'));
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expectNoBanner();
  });

  it('옛 매핑 행이 남은 채 연결이 또 바뀌면 매핑도 다시 읽어, 그사이 남이 저장한 매핑을 보인다', async () => {
    const { state, refetch, ready } = renderWithExternal(createMappingResponse({ ontologyId: 3 }));
    await ready();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = createMappingResponse({
      ontologyId: NEXT_ONTOLOGY_ID,
      spec: { entities: [{ entityType: 'Facility', nameColumn: 'building_name', properties: [] }], relations: [] },
    });
    // 매핑 키는 시험이 무효화하지 않는다
    await refetch(BINDING_KEY);
    expect(await screen.findByTestId('entity-row-Facility')).toBeInTheDocument();
  });

  it('「다시 시도」가 실패한 뒤 다른 곳으로 옮긴 포커스는, 나중에 풀려도 뺏지 않는다', async () => {
    const { refetch, retry, recover } = await failRetryOnce();
    act(() => retry.blur());
    recover();
    await refetch(MAPPING_KEY);
    await waitFor(() => expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '엔티티 매핑 추가' })).not.toHaveFocus();
  });

  it('온톨로지를 못 불러와 편집 창이 뜨지 않은 채 「다시 불러오기」를 누르면, 나중에 불러와도 옛 창이 뜨지 않는다', async () => {
    const { user, ready, changeMapping, refetch } = renderWithExternal();
    let failing = true;
    mswServer.use(
      http.get(`${API}/ontology/${MAPPING_ONTOLOGY_ID}`, () =>
        failing ? HttpResponse.json({ message: '실패' }, { status: 500 }) : HttpResponse.json(createOntologySchema()),
      ),
    );
    await ready();
    await deleteRelation(user);
    await user.click(within(screen.getByTestId('entity-row-Building')).getByRole('button', { name: '수정' }));
    await changeMapping(spec([INCIDENT]));
    await user.click(within(await screen.findByTestId('mapping-conflict-banner')).getByRole('button', { name: '다시 불러오기' }));
    expect(summaryText()).toBe('엔티티 1개 · 관계 0개');
    failing = false;
    await refetch([]);
    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 화재조사 보고서'));
    expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument();
    expectNoBanner();
  });

  it('「활성 매핑을 초안으로 되돌립니다」 창이 떠 있을 때 매핑이 바뀌면 창을 닫고 충돌 배너를 보이며, 다시 불러와도 창이 뜨지 않는다', async () => {
    const { user, put, ready, changeMapping } = renderWithExternal(createMappingResponse({ status: 'active' }));
    await ready();
    await addUnsavedEntity(user);
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await screen.findByTestId('mapping-demote-confirm');
    await changeMapping({ ...spec([INCIDENT]), status: 'active' });
    const banner = await screen.findByTestId('mapping-conflict-banner');
    await waitFor(() => expect(screen.queryByTestId('mapping-demote-confirm')).not.toBeInTheDocument());
    expect(put.calls).toHaveLength(0);
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    await user.click(within(banner).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(summaryText()).toBe('엔티티 1개 · 관계 0개'));
    expect(screen.queryByTestId('mapping-demote-confirm')).not.toBeInTheDocument();
  });

  it('활성 매핑에서 충돌 배너를 보고도 저장하면 확인 창이 그대로 떠 있고, 확인하면 내 편집으로 덮어쓴다', async () => {
    const { user, put, ready, changeMapping, refetch } = renderWithExternal(createMappingResponse({ status: 'active' }));
    await ready();
    await addUnsavedEntity(user);
    await changeMapping({ ...spec([INCIDENT]), status: 'active' });
    await screen.findByTestId('mapping-conflict-banner');
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    const confirm = await screen.findByTestId('mapping-demote-confirm');
    // 같은 내용을 다시 읽는 것은 바뀐 것이 아니므로 창을 닫지 않는다
    await refetch(MAPPING_KEY);
    expect(confirm).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: '초안으로 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await findToast('매핑을 초안으로 저장했습니다.');
    expectNoBanner();
  });

  it('온톨로지 내용을 못 불러와 편집 창이 뜨지 않았으면 새 매핑을 바로 보이고, 나중에 불러와도 옛 창이 뜨지 않는다', async () => {
    const { user, ready, changeMapping, refetch } = renderWithExternal();
    let failing = true;
    mswServer.use(
      http.get(`${API}/ontology/${MAPPING_ONTOLOGY_ID}`, () =>
        failing ? HttpResponse.json({ message: '실패' }, { status: 500 }) : HttpResponse.json(createOntologySchema()),
      ),
    );
    await ready();
    await user.click(within(screen.getByTestId('entity-row-Incident')).getByRole('button', { name: '수정' }));
    expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument();
    await changeMapping(spec([INCIDENT]));
    await waitFor(() => expect(summaryText()).toBe('엔티티 1개 · 관계 0개'));
    failing = false;
    await refetch([]);
    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 화재조사 보고서'));
    expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument();
    expectNoBanner();
  });

  it('편집이 없으면 온톨로지가 바뀌어도 비움 배너를 띄우지 않는다', async () => {
    const { ready, changeOntology } = renderWithExternal();
    await ready();
    await changeOntology();
    await waitFor(() => expect(summaryText()).toBe('엔티티 0개 · 관계 0개'));
    expectNoBanner();
  });

  it('수정 대화상자를 연 채 매핑이 바뀌면 대화상자를 두고, 확인한 입력이 초안에 반영되며 충돌 배너가 뜬다', async () => {
    const { user, ready, changeMapping } = renderWithExternal();
    await ready();
    await user.click(within(screen.getByTestId('entity-row-Incident')).getByRole('button', { name: '수정' }));
    await screen.findByTestId('entity-mapping-dialog');
    await changeMapping(spec([INCIDENT]));
    expect(screen.getByTestId('entity-mapping-dialog')).toBeInTheDocument();
    await chooseOption(user, screen.getByTestId('entity-name-column-select'), 'building_name');
    await user.click(within(screen.getByTestId('entity-mapping-dialog')).getByRole('button', { name: '확인' }));
    expect(await screen.findByTestId('mapping-conflict-banner')).toBeInTheDocument();
    expect(screen.getByTestId('entity-row-Incident')).toHaveTextContent('building_name');
    expect(screen.getByTestId('entity-row-Building')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
  });

  it('수정 대화상자를 연 채 매핑이 바뀌고 취소하면 새 값을 보인다', async () => {
    const { user, ready, changeMapping } = renderWithExternal();
    await ready();
    await user.click(within(screen.getByTestId('entity-row-Incident')).getByRole('button', { name: '수정' }));
    const dialog = await screen.findByTestId('entity-mapping-dialog');
    await changeMapping(spec([INCIDENT]));
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(summaryText()).toBe('엔티티 1개 · 관계 0개'));
    expectNoBanner();
  });

  it('추가 대화상자를 연 채 온톨로지가 바뀌면 대화상자를 닫고 비움 배너를 띄운다', async () => {
    const { user, ready, changeOntology } = renderWithExternal();
    await user.click(await ready());
    await screen.findByTestId('entity-mapping-dialog');
    await changeOntology();
    await waitFor(() => expect(screen.queryByTestId('entity-mapping-dialog')).not.toBeInTheDocument());
    await expectDiscarded();
  });

  it('내가 저장한 것은 어느 안내도 띄우지 않는다', async () => {
    const { user, put, ready } = renderWithExternal('none');
    await ready();
    await addUnsavedEntity(user);
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await findToast('매핑을 초안으로 저장했습니다.');
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
    expectNoBanner();
  });
});

/** 첫 조회부터 실패하는 매핑 탭(WD-1845) — state.failing 을 false 로 바꾸기 전까지 매핑 GET 이 500 이다. gate 를 심으면 응답을 붙잡는다 */
function renderFailingMapping() {
  const state: { failing: boolean; calls: number; gate?: ReturnType<typeof createGate> } = { failing: true, calls: 0 };
  const result = renderMapping({
    handlers: [
      http.get(`${DS}/mapping`, async () => {
        state.calls += 1;
        await state.gate?.promise;
        return state.failing
          ? HttpResponse.json({ message: '서버 오류' }, { status: 500 })
          : HttpResponse.json(createMappingResponse({ status: 'active' }));
      }),
    ],
  });
  return { ...result, state };
}

describe('매핑 탭 — 매핑을 모르는 채 저장하지 않는다(WD-1845)', () => {
  it('첫 매핑 조회가 500 이면 「없음」 대신 까닭과 「다시 시도」를 보이고, 성공하면 활성 매핑을 보인다', async () => {
    const { user, state } = renderFailingMapping();
    const banner = await screen.findByTestId('mapping-load-error');
    expect(banner).toHaveTextContent('매핑을 불러오지 못했습니다');
    expect(banner).toHaveTextContent('서버 오류');
    expect(banner).toHaveTextContent('불러올 때까지 저장할 수 없습니다.');
    expect(screen.queryByTestId('mapping-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mapping-save-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mapping-empty')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '엔티티 매핑 추가' })).not.toBeInTheDocument();
    // 안내가 매핑 쿼리를 새로 구독하면 마운트 때마다 다시 읽어 「불러오는 중」과 오가며 요청이 끝없이 나간다
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(state.calls).toBe(1);

    state.failing = false;
    await user.click(within(banner).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성'));
    expect(screen.queryByTestId('mapping-load-error')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '엔티티 매핑 추가' })).toHaveFocus();
  });

  it('「다시 시도」가 또 실패하면 배너와 버튼 초점이 남는다', async () => {
    const { user, state } = renderFailingMapping();
    const banner = await screen.findByTestId('mapping-load-error');
    state.gate = createGate();
    const retry = within(banner).getByRole('button', { name: '다시 시도' });
    await user.click(retry);
    await waitFor(() => expect(retry).toHaveTextContent('다시 시도 중…'));
    // 다시 읽는 동안 쿼리는 오류를 비우지만 안내와 까닭은 그대로 둔다
    expect(screen.getByTestId('mapping-load-error')).toHaveTextContent('서버 오류');
    state.gate.release();
    await waitFor(() => expect(retry).toHaveTextContent(/^다시 시도$/));
    expect(screen.getByTestId('mapping-load-error')).toBeInTheDocument();
    expect(retry).toHaveFocus();
    expect(state.calls).toBe(2);
  });

  it('연결 조회가 실패하면 연결 카드 대신 안내를 보인다', async () => {
    renderMapping({
      handlers: [http.get(`${DS}/ontology`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))],
    });
    const banner = await screen.findByTestId('mapping-load-error');
    expect(banner).toHaveTextContent('서버 오류');
    // 매핑은 읽었으므로 실패한 쪽만 제목에 적는다
    expect(banner).toHaveTextContent('지식 모델 연결을 불러오지 못했습니다');
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();
  });

  it('연결과 매핑이 모두 실패하면 제목에 둘 다 적는다', async () => {
    const fail = () => HttpResponse.json({ message: '서버 오류' }, { status: 500 });
    renderMapping({ handlers: [http.get(`${DS}/ontology`, fail), http.get(`${DS}/mapping`, fail)] });
    await waitFor(() =>
      expect(screen.getByTestId('mapping-load-error')).toHaveTextContent('지식 모델 연결과 매핑을 불러오지 못했습니다'),
    );
  });

  it('「다시 시도」에 포커스를 둔 채 안내가 불러오는 중·연결 카드로 바뀌어도 포커스가 탭 안에 남는다', async () => {
    let failing = true;
    const mappingGate = createGate();
    const { queryClient } = renderMapping({
      handlers: [
        http.get(`${DS}/ontology`, () =>
          failing ? HttpResponse.json({ message: '서버 오류' }, { status: 500 }) : HttpResponse.json(createBinding(null)),
        ),
        // 매핑 첫 조회는 실패 없이 늦기만 하다 — 연결이 먼저 풀리면 안내가 「불러오는 중」으로 바뀐다
        http.get(`${DS}/mapping`, async () => {
          await mappingGate.promise;
          return HttpResponse.json(NOT_FOUND, { status: 404 });
        }),
      ],
    });
    const banner = await screen.findByTestId('mapping-load-error');
    failing = false;
    act(() => within(banner).getByRole('button').focus());
    // 매핑을 읽는 동안에는 버튼이 잠기므로 창 복귀·재연결처럼 저절로 다시 읽힌 것으로 연결을 푼다
    await act(() => queryClient.invalidateQueries({ queryKey: BINDING_KEY }));
    const loading = await screen.findByText('불러오는 중...');
    expect(loading).toHaveFocus();
    mappingGate.release();
    const card = await screen.findByTestId('ontology-binding-card');
    expect(document.activeElement).toContainElement(card);
    expect(document.body).not.toHaveFocus();
  });

  it('매핑이 없던 데이터셋의 연결이 바뀌면 매핑을 다시 읽을 때까지 저장할 수 없다', async () => {
    const { user, state, put, refetch, ready } = renderWithExternal('none');
    await ready();
    state.ontologyId = NEXT_ONTOLOGY_ID;
    state.mapping = createMappingResponse({ ontologyId: NEXT_ONTOLOGY_ID, status: 'active' });
    state.mappingGate = createGate();
    await refetch(BINDING_KEY);
    await waitFor(() => expect(tabTitle()).toHaveTextContent('지식 모델: 건축물 대장'));
    expect(screen.queryByTestId('mapping-empty')).not.toBeInTheDocument();
    await addUnsavedEntity(user);
    const save = screen.getByRole('button', { name: '초안 저장' });
    expect(save).toBeDisabled();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('확인 중');
    state.mappingGate.release();
    expect(await screen.findByTestId('mapping-conflict-banner')).toBeInTheDocument();
    await user.click(save);
    expect(await screen.findByTestId('mapping-demote-confirm')).toBeInTheDocument();
    expect(put.calls).toHaveLength(0);
  });

  it('그 다시 읽기가 실패하면 까닭을 알리고 「다시 시도」로 푼다', async () => {
    const { user, state, refetch, ready } = renderWithExternal('none');
    await ready();
    let failing = true;
    state.ontologyId = NEXT_ONTOLOGY_ID;
    mswServer.use(
      http.get(`${DS}/mapping`, () =>
        failing ? HttpResponse.json({ message: '실패' }, { status: 500 }) : HttpResponse.json(NOT_FOUND, { status: 404 }),
      ),
    );
    await refetch(BINDING_KEY);
    const banner = await screen.findByTestId('mapping-mismatch-banner');
    expect(banner).toHaveTextContent('매핑을 다시 불러오지 못했습니다');
    expect(banner).toHaveTextContent('연결과 매핑을 모두 불러올 때까지 저장할 수 없습니다.');
    expect(screen.queryByTestId('mapping-empty')).not.toBeInTheDocument();
    await addUnsavedEntity(user);
    expect(screen.getByRole('button', { name: '초안 저장' })).toBeDisabled();
    expect(screen.getByTestId('mapping-status')).not.toHaveTextContent('없음');
    failing = false;
    await user.click(within(banner).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '초안 저장' })).toBeEnabled());
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
    expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument();
  });

  it.each([
    ['쓰기 권한이 있으면 저장할 수 없다는 줄도', true],
    ['조회 전용이면 까닭만', false],
  ])('「없음」을 다시 확인하다 오프라인으로 멈추면 배너로 까닭을 보이고(%s), 연결되면 저절로 풀린다 (WD-1899 리뷰 후속)', async (_name, canWrite) => {
    const { queryClient } = renderMapping({ mapping: 'none', canWrite });
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음'));
    await screen.findByTestId(canWrite ? 'mapping-save-button' : 'mapping-readonly-notice');
    try {
      act(() => {
        onlineManager.setOnline(false);
        void queryClient.invalidateQueries({ queryKey: MAPPING_KEY });
      });
      const banner = await screen.findByTestId('mapping-mismatch-banner');
      expect(banner).toHaveTextContent('매핑을 다시 불러오지 못했습니다');
      expect(banner).toHaveTextContent('인터넷 연결이 없어 매핑을 불러오지 못하고 있습니다');
      expect(screen.getByTestId('mapping-status')).toHaveTextContent('확인 중');
      if (canWrite) expect(banner).toHaveTextContent('저장할 수 없습니다');
      else expect(banner).not.toHaveTextContent('저장할 수 없습니다');
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await waitFor(() => expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument());
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
  });

  it('저장하는 사이 밖에서 바뀐 매핑을 늦은 응답이 덮지 않는다', async () => {
    const { user, changeMapping, ready } = renderWithExternal();
    await ready();
    const putGate = createGate();
    let puts = 0;
    // 저장 응답은 내 spec 이지만, 서버는 그 뒤에 바뀐 밖의 매핑을 계속 준다
    mswServer.use(
      http.put(`${DS}/mapping`, async ({ request }) => {
        puts += 1;
        const body = specOf((await request.json()) as MappingSpec);
        await putGate.promise;
        return HttpResponse.json(createMappingResponse({ spec: body }));
      }),
    );
    await addUnsavedEntity(user);
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(puts).toBe(1));
    await changeMapping(spec([INCIDENT]));
    putGate.release();
    await findToast('매핑을 초안으로 저장했습니다.');
    await waitFor(() => expect(summaryText()).toBe('엔티티 1개 · 관계 0개'));
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
  });

  /** 저장하는 사이 밖에서 매핑이 바뀐 뒤, 응답 직전에 beforeReply 를 하고 저장을 마친다 */
  async function saveOverOutsideChange(beforeReply: () => void) {
    const view = renderWithExternal();
    const { user, changeMapping, ready } = view;
    await ready();
    const putGate = createGate();
    let puts = 0;
    mswServer.use(
      http.put(`${DS}/mapping`, async ({ request }) => {
        puts += 1;
        const body = specOf((await request.json()) as MappingSpec);
        await putGate.promise;
        return HttpResponse.json(createMappingResponse({ spec: body }));
      }),
    );
    await addUnsavedEntity(user);
    await user.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(puts).toBe(1));
    await changeMapping(spec([INCIDENT]));
    beforeReply();
    putGate.release();
    await findToast('매핑을 초안으로 저장했습니다.');
    return { ...view, puts: () => puts };
  }

  it('저장과 밖의 변경이 겹친 뒤 다시 읽기까지 실패하면 저장을 막고, 「다시 시도」로 읽어야 풀린다', async () => {
    let failing = true;
    const { user, puts } = await saveOverOutsideChange(() =>
      mswServer.use(
        http.get(`${DS}/mapping`, () =>
          failing
            ? HttpResponse.json({ message: '서버 오류' }, { status: 500 })
            : HttpResponse.json(spec([INCIDENT])),
        ),
      ),
    );
    const banner = await screen.findByTestId('mapping-mismatch-banner');
    expect(banner).toHaveTextContent('매핑을 다시 불러오지 못했습니다');
    expect(banner).toHaveTextContent('서버 오류');
    expect(banner).toHaveTextContent('최신이 아닐 수 있습니다');
    await user.click(screen.getAllByRole('button', { name: /삭제/ })[0]);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: '초안 저장' });
    expect(save).toBeDisabled();
    expect(screen.getByRole('button', { name: '활성화' })).toBeDisabled();
    expect(banner).toHaveTextContent('저장하거나 활성화할 수 없습니다');

    // 또 실패하면 그대로 막혀 있고 배너도 남는다
    await user.click(within(banner).getByRole('button', { name: '다시 시도' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.getByTestId('mapping-mismatch-banner')).toBeInTheDocument();
    expect(save).toBeDisabled();

    failing = false;
    await user.click(within(screen.getByTestId('mapping-mismatch-banner')).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument();
    expect(puts()).toBe(1);
  });

  it('저장과 밖의 변경이 겹친 직후 오프라인이 되면 까닭을 보이고, 연결되면 저절로 풀린다', async () => {
    try {
      await saveOverOutsideChange(() => onlineManager.setOnline(false));
      const banner = await screen.findByTestId('mapping-mismatch-banner');
      expect(banner).toHaveTextContent('인터넷 연결이 없어 매핑을 불러오지 못하고 있습니다.');
      expect(banner).toHaveTextContent('최신이 아닐 수 있습니다');
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await waitFor(() => expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument());
    expect(summaryText()).toBe('엔티티 1개 · 관계 0개');
  });

  it('「온톨로지 변경」 창은 「없음」을 다시 읽는 동안 실행을 잠그고, 매핑이 읽히면 삭제 경고를 보인다', async () => {
    const { user, state, queryClient, ready } = renderWithExternal('none');
    await ready();
    const dialog = await openChangeDialog(user);
    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), NEXT_OPTION);
    expect(within(dialog).getByRole('button', { name: '변경' })).toBeEnabled();
    state.mapping = createMappingResponse({ status: 'active' });
    state.mappingGate = createGate();
    // 응답을 붙잡아 두므로 무효화가 끝나기를 기다리지 않는다
    act(() => {
      void queryClient.invalidateQueries({ queryKey: MAPPING_KEY });
    });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '변경' })).toBeDisabled());
    state.mappingGate.release();
    expect(await within(dialog).findByTestId('ontology-change-warning')).toHaveTextContent('엔티티 2개 · 관계 1개 매핑이 삭제됩니다.');
    expect(within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' })).toBeEnabled();
  });

  it('조회 전용이어도 「없음」 재확인이 실패하면 까닭과 「다시 시도」를 보이고, 저장 문구는 붙이지 않는다', async () => {
    let failing = false;
    const { user, queryClient } = renderMapping({
      canWrite: false,
      handlers: [
        http.get(`${DS}/mapping`, () =>
          failing ? HttpResponse.json({ message: '서버 오류' }, { status: 500 }) : HttpResponse.json(NOT_FOUND, { status: 404 }),
        ),
      ],
    });
    expect(await screen.findByTestId('mapping-readonly-notice')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
    failing = true;
    await act(() => queryClient.invalidateQueries({ queryKey: MAPPING_KEY }));
    const banner = await screen.findByTestId('mapping-mismatch-banner');
    expect(banner).toHaveTextContent('매핑을 다시 불러오지 못했습니다');
    expect(banner).toHaveTextContent('서버 오류');
    expect(banner).not.toHaveTextContent('저장할 수 없습니다');
    failing = false;
    await user.click(within(banner).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument());
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('없음');
    // 옮길 '추가' 버튼이 없으므로 제목이 포커스를 받는다
    expect(screen.getByRole('heading', { name: /지식그래프 매핑/ })).toHaveFocus();
  });
});

describe('매핑 탭 — 화면이 모르는 변경을 덮어쓰지 않는다(WD-1887)', () => {
  /** 밖에서 바꾼 매핑 — 화면은 아직 모른다 */
  const outside = (overrides: Parameters<typeof createMappingResponse>[0] = {}) =>
    createMappingResponse({ ...spec([INCIDENT]), updatedAt: versionAt(900), ...overrides });
  const saveButton = () => screen.getByRole('button', { name: '초안 저장' });
  const bodyOf = (calls: { body: unknown }[], index: number) => calls[index].body as SaveBody;

  /** 편집한 뒤, 화면이 모르는 새 매핑이 서버에 있는 상태에서 저장해 409 를 받는다 */
  async function saveIntoConflict(initial?: MappingGet, next: ReturnType<typeof createMappingResponse> = outside()) {
    const view = renderWithExternal(initial);
    const { user, state, ready } = view;
    await ready();
    await addUnsavedEntity(user);
    state.mapping = next;
    await user.click(saveButton());
    await findToast(EDIT_CONFLICT_MESSAGE);
    return view;
  }

  it('저장이 409 면 서버 문구를 알리고, 편집을 남긴 채 충돌 배너를 보인다', async () => {
    await saveIntoConflict();
    expect(await screen.findByTestId('mapping-conflict-banner')).toHaveTextContent(CONFLICT_TITLE);
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    expect(screen.queryByText('매핑을 초안으로 저장했습니다.')).not.toBeInTheDocument();
  });

  it('배너를 보고 다시 저장하면 새로 읽은 값을 기준으로 저장된다', async () => {
    const { user, put } = await saveIntoConflict();
    await screen.findByTestId('mapping-conflict-banner');
    await user.click(saveButton());

    await findToast('매핑을 초안으로 저장했습니다.');
    expect(bodyOf(put.calls, 1).expectedUpdatedAt).toBe(versionAt(900));
    await waitFor(() => expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument());
    expect(screen.queryByTestId('mapping-conflict-banner')).not.toBeInTheDocument();
    expect(summaryText()).toBe('엔티티 3개 · 관계 1개');
  });

  it('「다시 불러오기」를 누르면 새 매핑이 보이고 편집은 사라진다', async () => {
    const { user } = await saveIntoConflict();
    await user.click(within(await screen.findByTestId('mapping-conflict-banner')).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(summaryText()).toBe('엔티티 1개 · 관계 0개'));
    expect(screen.queryByTestId('entity-row-Damage')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument();
  });

  it('배너를 보고 덮어쓰는 사이 또 바뀌었으면 다시 409 이고 편집이 남는다', async () => {
    const { user, state, put } = await saveIntoConflict();
    await screen.findByTestId('mapping-conflict-banner');
    state.mapping = createMappingResponse({ ...spec([BUILDING]), updatedAt: versionAt(901) });
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(await screen.findByTestId('mapping-conflict-banner')).toBeInTheDocument();
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    expect(screen.queryByText('매핑을 초안으로 저장했습니다.')).not.toBeInTheDocument();
  });

  it('「없음」에서 편집해 저장했는데 그사이 매핑이 생겼으면 409 뒤 충돌 배너가 뜨고 편집이 남는다', async () => {
    const { put } = await saveIntoConflict('none');
    expect(bodyOf(put.calls, 0).expectedAbsent).toBe(true);
    expect(await screen.findByTestId('mapping-conflict-banner')).toBeInTheDocument();
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
  });

  it('밖에서 활성화만 했으면 배너 없이 배지가 「활성」이 되고, 다시 저장하면 초안 강등 확인을 묻는다', async () => {
    const { user, put } = await saveIntoConflict(
      createMappingResponse(),
      createMappingResponse({ status: 'active', updatedAt: versionAt(900) }),
    );
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성'));
    expect(screen.queryByTestId('mapping-conflict-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    await user.click(saveButton());
    await user.click(within(await screen.findByTestId('mapping-demote-confirm')).getByRole('button', { name: '초안으로 저장' }));

    await findToast('매핑을 초안으로 저장했습니다.');
    expect(bodyOf(put.calls, 1).expectedUpdatedAt).toBe(versionAt(900));
  });

  it('409 뒤 다시 읽기까지 실패하면 편집을 남긴 채 저장을 막고, 「다시 시도」로 읽으면 풀린다', async () => {
    const { user, state, ready } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    state.mapping = outside();
    let failing = true;
    mswServer.use(
      http.get(`${DS}/mapping`, () =>
        failing ? HttpResponse.json({ message: '서버 오류' }, { status: 500 }) : HttpResponse.json(state.mapping as object),
      ),
    );
    await user.click(saveButton());

    await findToast(EDIT_CONFLICT_MESSAGE);
    const banner = await screen.findByTestId('mapping-mismatch-banner');
    expect(banner).toHaveTextContent('서버 오류');
    expect(screen.getByTestId('entity-row-Damage')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByTestId('mapping-conflict-banner')).not.toBeInTheDocument();

    failing = false;
    await user.click(within(banner).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('mapping-conflict-banner')).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    expect(screen.queryByTestId('mapping-mismatch-banner')).not.toBeInTheDocument();
  });

  it('409 뒤 다시 읽기가 끝날 때까지 저장 중으로 남는다 — 옛 매핑 기준으로 다시 누를 수 없다', async () => {
    const { user, state, ready } = renderWithExternal();
    await ready();
    await addUnsavedEntity(user);
    state.mapping = outside();
    state.mappingGate = createGate();
    await user.click(saveButton());

    await expectNoToast(200);
    expect(screen.getByTestId('mapping-save-button')).toHaveTextContent('저장 중...');
    expect(screen.getByTestId('mapping-save-button')).toBeDisabled();
    state.mappingGate.release();
    await findToast(EDIT_CONFLICT_MESSAGE);
    expect(saveButton()).toBeEnabled();
  });

  it('연달아 두 번 저장해도 앞 저장의 응답을 기준으로 보내 409 가 나지 않는다', async () => {
    const { user, state, put, ready } = renderWithExternal('none');
    await ready();
    // 저장 뒤 다시 읽기에 기대지 않는지 보려고 그 뒤의 조회는 붙잡는다 — 기준은 응답에서 와야 한다
    await addUnsavedEntity(user);
    state.mappingGate = createGate();
    await user.click(saveButton());
    await waitFor(() => expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument());
    await addUnsavedEntity(user, 'Incident', 'incident_name');
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId('mapping-dirty')).not.toBeInTheDocument());
    expect(bodyOf(put.calls, 1).expectedUpdatedAt).toBe(versionAt(1));
    expect(screen.queryByText(EDIT_CONFLICT_MESSAGE)).not.toBeInTheDocument();
    state.mappingGate.release();
  });

  it('활성화한 뒤 편집해 저장하면 활성화 응답의 버전을 기준으로 보낸다', async () => {
    const { user, state, put, ready } = renderWithExternal();
    await ready();
    mswServer.use(
      http.post(`${DS}/mapping/activate`, () => {
        state.mapping = createMappingResponse({ status: 'active', updatedAt: versionAt(500) });
        return HttpResponse.json(state.mapping);
      }),
    );
    await user.click(screen.getByTestId('mapping-activate-button'));
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성'));
    await addUnsavedEntity(user);
    await user.click(saveButton());
    await user.click(within(await screen.findByTestId('mapping-demote-confirm')).getByRole('button', { name: '초안으로 저장' }));

    await findToast('매핑을 초안으로 저장했습니다.');
    expect(bodyOf(put.calls, 0).expectedUpdatedAt).toBe(versionAt(500));
  });

  it('화면이 모르는 변경이 있으면 활성화가 거절되고, 바뀐 매핑을 본 뒤 그 버전으로 다시 활성화할 수 있다', async () => {
    const message = '이 매핑은 화면에 불러온 뒤 다른 곳에서 변경되어 활성화하지 않았습니다.';
    const { user, state, ready } = renderWithExternal();
    await ready();
    const activate = captureRequests('POST', `/datasets/${MAPPING_DATASET_ID}/mapping/activate`, (call) => {
      const current = state.mapping as Exclude<MappingGet, 'none'>;
      if ((call.body as { expectedUpdatedAt?: string }).expectedUpdatedAt !== current.updatedAt)
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message }, { status: 409 });
      state.mapping = { ...current, status: 'active', updatedAt: versionAt(901) };
      return HttpResponse.json(state.mapping);
    });
    mswServer.use(activate.handler);
    state.mapping = createMappingResponse({ spec: spec([INCIDENT]).spec, updatedAt: versionAt(900) });
    await user.click(screen.getByTestId('mapping-activate-button'));

    await findToast(message);
    expect(bodyOf(activate.calls, 0).expectedUpdatedAt).toBe(UPDATED_AT);
    expect(screen.getByTestId('mapping-summary')).toHaveTextContent('엔티티 1개 · 관계 0개');
    expect(screen.getByTestId('mapping-status')).toHaveTextContent('초안');
    // 편집한 것이 없으니 새 매핑을 그대로 받는다 — 충돌 배너는 없다
    expectNoBanner();

    await user.click(screen.getByTestId('mapping-activate-button'));
    await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent('활성'));
    expect(bodyOf(activate.calls, 1).expectedUpdatedAt).toBe(versionAt(900));
  });

  it('활성화 요청 중에는 편집해도 저장할 수 없고, 끝나면 활성화 응답의 버전으로 저장한다', async () => {
    const { user, state, put, ready } = renderWithExternal();
    await ready();
    const gate = createGate();
    mswServer.use(
      http.post(`${DS}/mapping/activate`, async () => {
        await gate.promise;
        state.mapping = createMappingResponse({ status: 'active', updatedAt: versionAt(500) });
        return HttpResponse.json(state.mapping);
      }),
    );
    await user.click(screen.getByTestId('mapping-activate-button'));
    await addUnsavedEntity(user);
    expect(screen.getByTestId('mapping-dirty')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    gate.release();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await user.click(saveButton());
    await user.click(within(await screen.findByTestId('mapping-demote-confirm')).getByRole('button', { name: '초안으로 저장' }));
    await findToast('매핑을 초안으로 저장했습니다.');
    expect(bodyOf(put.calls, 0).expectedUpdatedAt).toBe(versionAt(500));
  });

  it('다시 읽은 매핑이 버전만 다르면 강등 확인 창을 닫지 않고, 새 버전을 기준으로 저장한다', async () => {
    const { user, put, ready, changeMapping } = renderWithExternal(createMappingResponse({ status: 'active' }));
    await ready();
    await addUnsavedEntity(user);
    await user.click(saveButton());
    const confirm = await screen.findByTestId('mapping-demote-confirm');
    await changeMapping(createMappingResponse({ status: 'active', updatedAt: versionAt(900) }));
    await user.click(within(confirm).getByRole('button', { name: '초안으로 저장' }));

    await findToast('매핑을 초안으로 저장했습니다.');
    expect(bodyOf(put.calls, 0).expectedUpdatedAt).toBe(versionAt(900));
  });
});

/** WD-1899: 매핑을 읽어 둔 화면 — state 를 바꾼 뒤 reread 로 다시 읽게 한다. failing 이면 500, gate 를 심으면 응답을 붙잡는다 */
async function renderStaleMapping(opts: { canWrite?: boolean; status?: 'draft' | 'active' } = {}) {
  const { canWrite, status = 'draft' } = opts;
  const state: {
    mapping: ReturnType<typeof createMappingResponse>;
    failing: boolean;
    calls: number;
    gate?: ReturnType<typeof createGate>;
  } = { mapping: createMappingResponse({ status }), failing: false, calls: 0 };
  const view = renderMapping({
    canWrite,
    handlers: [
      http.get(`${DS}/mapping`, async () => {
        state.calls += 1;
        await state.gate?.promise;
        return state.failing
          ? HttpResponse.json({ message: '서버 오류입니다' }, { status: 500 })
          : HttpResponse.json(state.mapping);
      }),
    ],
  });
  await waitFor(() => expect(screen.getByTestId('mapping-status')).toHaveTextContent(status === 'active' ? '활성' : '초안'));
  // 쓰기 권한이 늦게 와 버튼이 나중에 생긴다
  if (canWrite !== false) await screen.findByTestId('mapping-activate-button');
  else await screen.findByTestId('mapping-readonly-notice');
  /** 다시 읽기를 시작한다 — 응답을 붙잡거나 오프라인이면 끝나지 않으므로 기다리지 않는다 */
  const reread = () =>
    act(() => {
      void view.queryClient.invalidateQueries({ queryKey: MAPPING_KEY });
    });
  return { ...view, state, reread };
}

describe('매핑 탭 — 최신인지 모르는 매핑을 활성화하지 않는다(WD-1899)', () => {
  const activateButton = () => screen.getByTestId('mapping-activate-button');
  const banner = () => screen.queryByTestId('mapping-mismatch-banner');
  const ACTIVATE_BLOCKED = '매핑을 다시 불러올 때까지 활성화할 수 없습니다.';

  it('다시 읽는 동안 활성화할 수 없고 배너는 없으며, 읽으면 활성화할 수 있다', async () => {
    const { state, reread } = await renderStaleMapping();
    expect(activateButton()).toBeEnabled();
    state.mapping = spec([INCIDENT]);
    state.gate = createGate();
    reread();
    await waitFor(() => expect(activateButton()).toBeDisabled());
    expect(banner()).not.toBeInTheDocument();
    state.gate.release();
    await waitFor(() => expect(activateButton()).toBeEnabled());
    expect(summaryText()).toBe('엔티티 1개 · 관계 0개');
  });

  it('다시 읽기가 실패하면 까닭과 「다시 시도」를 보이고, 읽으면 풀린다', async () => {
    const { user, state, reread } = await renderStaleMapping();
    state.failing = true;
    reread();
    const shown = await screen.findByTestId('mapping-mismatch-banner');
    expect(activateButton()).toBeDisabled();
    expect(shown).toHaveTextContent('매핑을 다시 불러오지 못했습니다');
    expect(shown).toHaveTextContent('서버 오류입니다');
    expect(shown).toHaveTextContent('화면의 매핑이 최신이 아닐 수 있습니다');
    expect(shown).toHaveTextContent(ACTIVATE_BLOCKED);
    expect(shown).not.toHaveTextContent('저장하거나');

    state.failing = false;
    await user.click(within(shown).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(banner()).not.toBeInTheDocument());
    expect(activateButton()).toBeEnabled();
  });

  it('「다시 시도」가 또 실패하면 배너와 초점이 그대로다', async () => {
    const { user, state, queryClient, reread } = await renderStaleMapping();
    state.failing = true;
    reread();
    const retry = within(await screen.findByTestId('mapping-mismatch-banner')).getByRole('button', { name: '다시 시도' });
    state.gate = createGate();
    const before = state.calls;
    await user.click(retry);
    await waitFor(() => expect(state.calls).toBe(before + 1));
    expect(banner()).toBeInTheDocument();
    expect(activateButton()).toBeDisabled();
    state.gate.release();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(banner()).toBeInTheDocument();
    expect(retry).toHaveFocus();
    expect(activateButton()).toBeDisabled();
  });

  it('오프라인으로 멈추면 까닭을 보이고, 연결되면 저절로 풀린다', async () => {
    const { reread } = await renderStaleMapping();
    try {
      act(() => onlineManager.setOnline(false));
      reread();
      expect(await screen.findByTestId('mapping-mismatch-banner')).toHaveTextContent(
        '인터넷 연결이 없어 매핑을 불러오지 못하고 있습니다',
      );
      expect(activateButton()).toBeDisabled();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await waitFor(() => expect(banner()).not.toBeInTheDocument());
    expect(activateButton()).toBeEnabled();
  });

  it('활성 매핑이면 활성화 안내 줄 없이 배너만 보인다', async () => {
    const { state, reread } = await renderStaleMapping({ status: 'active' });
    state.failing = true;
    reread();
    const shown = await screen.findByTestId('mapping-mismatch-banner');
    expect(shown).toHaveTextContent('화면의 매핑이 최신이 아닐 수 있습니다');
    expect(shown).not.toHaveTextContent('활성화할 수 없습니다');
    expect(shown).not.toHaveTextContent('저장할 수 없습니다');
  });

  it('조회 전용이어도 배너를 보이고 활성화 안내 줄은 없다', async () => {
    const { state, reread } = await renderStaleMapping({ canWrite: false });
    state.failing = true;
    reread();
    const shown = await screen.findByTestId('mapping-mismatch-banner');
    expect(shown).toHaveTextContent('서버 오류입니다');
    expect(shown).not.toHaveTextContent('활성화할 수 없습니다');
  });

  it('다시 읽기가 실패해도 편집한 초안은 저장할 수 있다', async () => {
    const { user, state, reread } = await renderStaleMapping();
    await addUnsavedEntity(user);
    state.failing = true;
    reread();
    await screen.findByTestId('mapping-mismatch-banner');
    expect(screen.getByTestId('mapping-save-button')).toBeEnabled();
  });
});

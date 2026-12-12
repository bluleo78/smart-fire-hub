/**
 * 온톨로지 지식 모델 편집기 화면 시험 보조(WD-1435 Task 4) — E2E `ontology-editor.spec.ts` 를 vitest 로 옮기며 쓰는 도구.
 * Task 3 의 renderOntology·ontologyHandlers·captureOntologyWrite 위에 「수정 모드 켜기·요소 선택」만 얹는다.
 *
 * describe 이름 규칙: `온톨로지 편집기 — <검증>`.
 * 캔버스(Cytoscape)는 가짜 모듈이라 캔버스 탭·초점 복원·마이크로태스크 경합은 E2E 에 남는다(@input) — 여기서는 DOM·요청·캐시만 본다.
 */
import { screen } from '@testing-library/react';
import type { RequestHandler } from 'msw';

import { ontologyHandlers, type OntologyHandlersOptions } from '@/test/msw/ontologyHandlers';

import { renderOntology } from './ontologyTest.test-helpers';

/**
 * 지식 모델 화면을 열고 「수정 모드」를 켠다. 이 버튼은 목록·스키마 응답이 모두 와야 그려지므로 버튼 자체를 기다린다.
 * @param writes 쓰기 API 캡처 핸들러 — 읽기 핸들러보다 앞에 둔다(앞쪽이 이긴다)
 * @param read 읽기 핸들러 옵션(스키마·사용처·요청 기록 등)
 */
export async function openEditMode(writes: RequestHandler[] = [], read: OntologyHandlersOptions = {}) {
  const view = renderOntology('model', { handlers: [...writes, ...ontologyHandlers(read)] });
  const toggle = await screen.findByRole('button', { name: '수정 모드' });
  await view.user.click(toggle);
  await screen.findByTestId('model-outline');
  return { ...view, toggle };
}

/** 수정 모드에서 아웃라인의 타입 행을 눌러 EntityInspector 를 연다 */
export async function openEntity(id: number, writes: RequestHandler[] = [], read: OntologyHandlersOptions = {}) {
  const opened = await openEditMode(writes, read);
  await opened.user.click(screen.getByTestId(`outline-entity-${id}`));
  await screen.findByTestId('entity-inspector');
  return opened;
}

/** 수정 모드에서 아웃라인의 관계 행을 눌러 RelationInspector 를 연다 */
export async function openRelation(id: number, writes: RequestHandler[] = [], read: OntologyHandlersOptions = {}) {
  const opened = await openEditMode(writes, read);
  await opened.user.click(screen.getByTestId(`outline-relation-${id}`));
  await screen.findByTestId('relation-inspector');
  return opened;
}

/** 인스펙터의 접근 이름 기준 입력 칸 — 필수 별표는 aria-hidden 이라 이름은 「타입 이름」 그대로다 */
/** 저장 상태 칩(data-state: saving·saved·error) */
export const saveChip = () => screen.getByTestId('save-status-chip');

export const field = (name: string) => screen.getByRole('textbox', { name });

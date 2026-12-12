/**
 * 관리 화면 테스트 공용 잎(leaf) 도구(WD-1434) — adminTest·apiConnection·role·userTest 헬퍼와 화면 테스트가 같이 쓴다.
 * 왜 따로 두나: 권한 코드 목록·내 권한 핸들러·기다리기·응답 붙잡는 문·입력 도우미가 헬퍼 파일마다 같은 모양으로 복제돼 있었다.
 * 이 파일은 다른 헬퍼 파일을 import 하지 않는다(순환 방지). 앱 전체를 끌어오는 '@/test/renderPage' 도 import 하지 않는다
 * — 역할·사용자 화면 테스트의 모듈 로딩 시간이 늘지 않게 하려는 것이다(LOAD 는 adminTest.test-helpers 가 둔다).
 */
import { screen } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect } from 'vitest';

import { createRole } from '../../../e2e/factories/auth.factory';

/** E2E setupAdminAuth 가 ADMIN 에게 주는 관리 화면 권한 코드 — 가드·화면 안 버튼이 모두 열리는 기본값 */
export const ADMIN_PERMISSION_CODES = [
  'user:read', 'user:write', 'role:assign', 'role:read', 'role:write', 'role:delete', 'permission:read',
  'audit:read', 'apiconnection:read', 'apiconnection:write', 'apiconnection:delete',
  'security:settings', 'dataset:read', 'dataset:classify', 'dataset:grant',
];

/** 시스템 역할 USER·ADMIN 과 사용자 정의 역할 EDITOR — 사용자·역할 화면 시험이 같은 id·설명으로 쓴다 */
export const ROLE_USER = createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true });
export const ROLE_ADMIN = createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true });
export const ROLE_EDITOR = createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false });

/**
 * 내 권한 조회(GET /auth/me/permissions) 핸들러 — useMyPermissions 가 읽는다. 기본은 ADMIN 의 전체 관리 권한.
 * 화면마다 일부 권한만 주고 싶으면 codes 를 넘긴다.
 */
export function permissionsHandler(codes: string[] = ADMIN_PERMISSION_CODES) {
  return http.get('/api/v1/auth/me/permissions', () => HttpResponse.json(codes));
}

/**
 * 지정한 ms 만큼 실제 시간으로 기다린다 — 「일어나지 않았다」를 보는 단언 전에 늦게 올 요청·디바운스가 지나가게 할 때 쓴다
 * (응답을 지연시키는 용도가 아니다).
 */
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 시험이 직접 푸는 관문(gate) — 타이머에 기대지 않고 「요청 진행 중」 구간을 만든다.
 * 핸들러에서 await gate.promise 로 응답을 붙잡고, 시험이 gate.release() 로 푼다.
 */
export function createGate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/**
 * 「요청이 나가지 않았다」를 단언한다 — 실제 시간으로 잠깐 기다린 뒤 수집된 요청이 0건인지 본다.
 * 왜 기다리나: 클라이언트 검증 오류는 동기로 뜨므로, 오류가 보이자마자 0건을 단언하면
 * 「오류를 보이고도 API 를 부르는」 결함의 요청이 아직 MSW 에 닿기 전이라 거짓 통과한다.
 * 한 틱(마이크로·매크로태스크)을 흘리고 짧게 더 기다려 그런 요청이 도착할 시간을 준다.
 */
export async function expectNoRequest(bodies: readonly unknown[], settleMs = 100) {
  await sleep(settleMs);
  expect(bodies).toHaveLength(0);
}

/**
 * 입력 칸을 비우고 값을 붙여 넣는다 — 긴 문자열도 한 번에 넣어 시험 시간을 줄인다.
 * user.type 은 글자마다 이벤트를 내 느리고, 붙여넣기는 onChange 한 번으로 같은 결과를 만든다.
 * 빈 문자열이면 비우기만 한다.
 */
export async function fill(user: UserEvent, el: HTMLElement, text: string) {
  await user.clear(el);
  if (text !== '') {
    await user.click(el);
    await user.paste(text);
  }
}

/** Radix Select 에서 옵션을 고른다 — 트리거(combobox)를 눌러 목록을 연 뒤 이름이 맞는 옵션을 누른다 */
export async function chooseOption(user: UserEvent, combobox: HTMLElement, optionName: string | RegExp) {
  await user.click(combobox);
  await user.click(await screen.findByRole('option', { name: optionName }));
}

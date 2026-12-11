/**
 * 역할 관리 화면 테스트 공용 도구(WD-1434) — 역할 목록(RoleListPage)·역할 상세(RoleDetailPage) 화면 테스트가 같이 쓴다.
 * E2E 의 setupAdminAuth·setupRoleDetailMocks·setupRoleListMocks·mockRoleInfoServer 를 MSW 로 옮긴 것이며,
 * 두 화면 테스트 파일에 같은 핸들러를 되풀이해 적지 않으려고 따로 둔다(테스트 파일을 잘게 쪼개지 않는 대신 도구만 나눈다).
 */
import { http, HttpResponse } from 'msw';

import type { PermissionResponse, RoleResponse, UpdateRoleRequest } from '@/types/role';

import { createPermissions, createRoleDetail } from '../../../e2e/factories/admin.factory';
import { createLevels } from '../../../e2e/factories/security-level.factory';
import { ROLE_ADMIN, ROLE_EDITOR, ROLE_USER } from './adminShared.test-helpers';

const API = '/api/v1';

/** 서버 오류 본문(ErrorResponse 모양) — 상태와 문구만 다르다(message 를 빼면 상태만 싣는다). */
export function roleErrorBody(status: number, message?: string, extra: Record<string, unknown> = {}) {
  return message === undefined ? { status, ...extra } : { status, message, ...extra };
}

/** 서버 RoleNotFoundException.MESSAGE 와 같은 문구 (WD-287). */
export const ROLE_GONE_MESSAGE = '역할을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';

/** GlobalExceptionHandler 가 내는 404 본문(ErrorResponse) 모양. */
export const roleNotFoundBody = { status: 404, error: 'Not Found', message: ROLE_GONE_MESSAGE };

/** 보안 등급 목록(GET /security-levels) 핸들러 — 열람 등급 카드가 라디오를 그리는 데 필요하다. */
export function securityLevelsHandler() {
  return http.get(`${API}/security-levels`, () => HttpResponse.json(createLevels()));
}

/** 역할의 열람 자격(GET /roles/:id/clearance) 핸들러. */
export function clearanceHandler(
  roleId: number,
  body: { securityLevelId?: number; userCount?: number; fixed?: boolean } = {},
) {
  return http.get(`${API}/roles/${roleId}/clearance`, () =>
    HttpResponse.json({ roleId, securityLevelId: 2, userCount: 14, fixed: false, ...body }),
  );
}

/** 열람 등급 미리보기(POST /roles/:id/clearance/preview) 핸들러 — 선택한 등급 id 로 결과를 정한다. */
export function previewHandler(
  roleId: number,
  respond: (securityLevelId: number) => Response | Promise<Response> | object,
) {
  return http.post(`${API}/roles/${roleId}/clearance/preview`, async ({ request }) => {
    const { securityLevelId } = (await request.json()) as { securityLevelId: number };
    const result = await respond(securityLevelId);
    return result instanceof Response ? result : HttpResponse.json(result);
  });
}

interface RoleServerOptions {
  id?: number;
  isSystem?: boolean;
  name?: string;
  description?: string | null;
  /** 시작 권한 id 목록(기본 DATASET_READ·DATASET_WRITE) */
  permissionIds?: number[];
  /** 전체 권한 목록(GET /permissions) */
  catalog?: PermissionResponse[];
  /** 서버가 서로 다른 값을 돌려줄 때 쓰는 역할 수정 시각의 처음 값 */
  updatedAt?: string;
}

/**
 * 이름·설명·권한을 가진 가짜 역할 서버(E2E mockRoleInfoServer 와 같은 동작) — 역할 상세 화면 한 건을 상태까지 흉내 낸다.
 * 왜 상태를 갖는가: 이름·설명 저장이 편집 기준(expectedUpdatedAt)을 싣고, 그사이 값이 바뀌었으면 서버가 409 로 거부하는 흐름(WD-575)을
 * 시험하려면 PUT 이 지금 서버 값과 비교해야 한다. 저장 뒤 재조회(GET)가 새 값·새 updatedAt 을 받는 흐름도 같은 상태를 쓴다.
 */
export function createRoleServer(opts: RoleServerOptions = {}) {
  const id = opts.id ?? 3;
  const isSystem = opts.isSystem ?? false;
  const catalog = opts.catalog ?? createPermissions();
  let name = opts.name ?? (isSystem ? 'USER' : 'EDITOR');
  let description: string | null = opts.description === undefined ? (isSystem ? '일반 사용자 역할' : '편집자 역할') : opts.description;
  let permissionIds = opts.permissionIds ?? [1, 2];
  // 서버처럼 마이크로초까지 둔 문자열 — 화면은 받은 값을 그대로 돌려보내야 한다
  let updatedAt = opts.updatedAt ?? '2026-01-01T09:00:00.123456';
  let version = 0;
  const bump = () => {
    version += 1;
    updatedAt = `2026-01-01T09:00:0${version}.654321`;
  };
  /** 받은 이름·설명 저장 본문(PUT /roles/:id) 순서대로 */
  const puts: UpdateRoleRequest[] = [];
  /** 받은 권한 저장 본문(PUT /roles/:id/permissions) 순서대로 */
  const permissionPuts: { permissionIds: number[]; expectedPermissionIds?: number[] }[] = [];

  const handlers = [
    http.get(`${API}/roles/${id}`, () =>
      HttpResponse.json(
        createRoleDetail({
          id,
          name,
          description,
          isSystem,
          permissions: catalog.filter((p) => permissionIds.includes(p.id)),
          updatedAt,
        }),
      ),
    ),
    http.put(`${API}/roles/${id}`, async ({ request }) => {
      const body = (await request.json()) as UpdateRoleRequest;
      puts.push(body);
      if (body.expectedUpdatedAt && body.expectedUpdatedAt !== updatedAt) {
        return HttpResponse.json(
          {
            status: 409,
            code: 'EDIT_CONFLICT',
            message: '다른 관리자가 이 역할의 이름·설명을 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.',
          },
          { status: 409 },
        );
      }
      name = body.name;
      description = body.description ?? null;
      bump();
      return new HttpResponse(null, { status: 204 });
    }),
    // 권한 저장 — 서버처럼 역할의 수정 시각(이름·설명 버전)은 바꾸지 않는다
    http.put(`${API}/roles/${id}/permissions`, async ({ request }) => {
      const body = (await request.json()) as { permissionIds: number[]; expectedPermissionIds?: number[] };
      permissionPuts.push(body);
      permissionIds = body.permissionIds;
      return HttpResponse.json({});
    }),
    http.get(`${API}/permissions`, () => HttpResponse.json(catalog)),
  ];

  return {
    id,
    handlers,
    puts,
    permissionPuts,
    state: () => ({ name, description, updatedAt, permissionIds }),
    /** 다른 관리자가 먼저 역할 이름을 바꿨다 */
    otherAdminRenames: () => {
      name = 'EDITOR_RENAMED';
      bump();
    },
  };
}

/** 역할 목록 서버 — 지금 행(rows)을 바꾸며 GET /roles 가 그 값을 돌려준다. */
export function createRoleListServer(initial?: RoleResponse[]) {
  let rows: RoleResponse[] = initial ?? [ROLE_USER, ROLE_ADMIN, ROLE_EDITOR];
  /** 목록 GET 횟수 — 재조회 여부를 센다 */
  const gets = { count: 0 };
  return {
    handlers: [
      http.get(`${API}/roles`, () => {
        gets.count += 1;
        return HttpResponse.json(rows);
      }),
    ],
    gets,
    set: (next: RoleResponse[]) => {
      rows = next;
    },
  };
}

import { z } from 'zod/v4';
import type { FireHubApiClient } from '../api-client.js';
import type { SafeToolFn, JsonResultFn } from '../firehub-mcp-server.js';

/**
 * 사용자/역할/권한 관련 MCP 도구 등록.
 * 각 도구는 firehub-mcp-server.ts의 TOOL_PERMISSION_REQUIREMENTS에
 * 매핑된 권한이 있어야 호출 가능하다.
 */
export function registerAdminTools(
  apiClient: FireHubApiClient,
  safeTool: SafeToolFn,
  jsonResult: JsonResultFn,
) {
  return [
    safeTool(
      'list_users',
      '사용자 목록을 조회합니다. 이름·이메일 검색과 페이지네이션을 지원하며, 각 사용자의 할당된 역할(roles)도 함께 반환합니다.',
      {
        search: z.string().optional().describe('이름 또는 이메일 검색어'),
        page: z.number().optional().describe('페이지 번호 (0부터 시작, 기본 0)'),
        size: z.number().optional().describe('페이지 크기 (기본 20)'),
      },
      async (args) => {
        const result = await apiClient.listUsers(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'get_user',
      '사용자 상세 정보와 할당된 역할 목록을 조회합니다.',
      {
        userId: z.number().describe('사용자 ID'),
      },
      async (args) => {
        const result = await apiClient.getUser(args.userId);
        return jsonResult(result);
      },
    ),

    safeTool(
      'set_user_roles',
      '사용자에게 역할을 할당합니다. roleIds 배열로 기존 역할이 전부 교체됩니다. 빈 배열이면 USER(기본 역할)만 남고 나머지가 제거됩니다. USER 는 기본 역할이라 뺄 수 없습니다(roleIds 에 없어도 서버가 남깁니다). 자기 자신·워크스페이스 소유자·마지막 활성 ADMIN 에게서 ADMIN 을 빼는 요청은 서버가 거부합니다(400/409).',
      {
        userId: z.number().describe('사용자 ID'),
        roleIds: z.array(z.number()).describe('할당할 역할 ID 목록 (기존 역할 전부 교체)'),
      },
      async (args) => {
        await apiClient.setUserRoles(args.userId, args.roleIds);
        return jsonResult({ success: true, userId: args.userId, roleIds: args.roleIds });
      },
    ),

    safeTool(
      'set_user_active',
      '이 워크스페이스에서 사용자의 멤버십을 정지(active:false)하거나 재활성화(active:true)합니다. 계정 자체와 다른 워크스페이스 소속에는 영향이 없습니다. 정지된 멤버는 이 워크스페이스의 데이터·기능에 접근할 수 없지만 목록에 남아 언제든 재활성화할 수 있습니다. 본인·워크스페이스 소유자·마지막 활성 ADMIN 의 정지는 서버가 거부합니다. ADMIN 이 아닌 호출자는 자기 권한·등급을 넘는 역할(시스템 ADMIN 포함)을 가진 멤버를 정지·재활성할 수 없습니다(403).',
      {
        userId: z.number().describe('사용자 ID'),
        active: z.boolean().describe('true: 이 워크스페이스 멤버십 재활성화, false: 이 워크스페이스 멤버십 정지'),
      },
      async (args) => {
        await apiClient.setUserActive(args.userId, args.active);
        return jsonResult({ success: true, userId: args.userId, active: args.active });
      },
    ),

    safeTool(
      'list_roles',
      '시스템에 등록된 모든 역할 목록을 조회합니다. 역할 ID를 set_user_roles에 사용하세요.',
      {},
      async () => {
        const result = await apiClient.listRoles();
        return jsonResult(result);
      },
    ),

    safeTool(
      'list_permissions',
      '시스템 권한 목록을 조회합니다. category로 필터링 가능합니다.',
      {
        category: z.string().optional().describe('권한 카테고리 (예: user, role, dataset, pipeline, trigger)'),
      },
      async (args) => {
        const result = await apiClient.listPermissions(args);
        return jsonResult(result);
      },
    ),
  ];
}

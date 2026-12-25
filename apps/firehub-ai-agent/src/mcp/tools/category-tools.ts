import { z } from 'zod/v4';
import type { FireHubApiClient } from '../api-client.js';
import type { CategoryUpdateBody } from '../api-client/category-api.js';
import { isEditConflictError } from '../api-errors.js';
import type { SafeToolFn, JsonResultFn } from '../firehub-mcp-server.js';

/** 목록 응답에서 생략한 칸을 채우는 데 필요한 부분만 본 모양. */
type ExistingCategory = { id: number; name: string; description?: string | null };

export function registerCategoryTools(
  apiClient: FireHubApiClient,
  safeTool: SafeToolFn,
  jsonResult: JsonResultFn,
) {
  return [
    safeTool('list_categories', '데이터셋 카테고리 목록을 조회합니다', {}, async () => {
      const result = await apiClient.listCategories();
      return jsonResult(result);
    }),

    safeTool(
      'create_category',
      '새 데이터셋 카테고리를 생성합니다',
      {
        name: z.string().describe('카테고리 이름'),
        description: z.string().optional().describe('카테고리 설명'),
      },
      async (args: { name: string; description?: string }) => {
        const result = await apiClient.createCategory(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'update_category',
      '데이터셋 카테고리의 이름·설명을 수정합니다. 바꿀 칸만 보내세요 — 생략한 name·description 은 기존 값을 유지합니다(둘 다 생략하면 오류). 설명을 지우는 것은 사용자가 비워 달라고 했을 때만 빈 문자열("")로 합니다.',
      {
        id: z.number().describe('카테고리 ID'),
        name: z.string().optional().describe('카테고리 이름 (생략 시 유지)'),
        description: z
          .string()
          .optional()
          .describe('카테고리 설명 (생략 시 유지, 빈 문자열 "" 이면 설명을 지움)'),
      },
      async (args: { id: number; name?: string; description?: string }) => {
        const { id, name, description } = args;
        if (name === undefined && description === undefined) {
          throw new Error('수정할 내용이 없습니다. name 과 description 중 하나 이상을 보내세요.');
        }
        let data: CategoryUpdateBody;
        // 서버 PUT 은 전체 교체라 name 이 필수이고 설명을 빼면 null 로 저장된다 — 생략한 칸은 현재 값으로 채운다(WD-2013).
        // 단건 조회 API 가 없어 목록에서 찾는다. 조회에 실패하면 예외가 그대로 나가 PUT 을 보내지 않는다.
        // 읽은 값은 expected 로 함께 보내, 읽은 뒤 남이 바꾼 값을 옛 값으로 덮지 않게 한다.
        if (name === undefined || description === undefined) {
          const categories = (await apiClient.listCategories()) as ExistingCategory[];
          const current = categories.find((category) => category.id === id);
          if (!current) {
            throw new Error(
              `카테고리 ${id}번을 찾을 수 없습니다. 카테고리 목록을 다시 조회해 확인하세요.`,
            );
          }
          const expected = { name: current.name, description: current.description ?? null };
          data = {
            name: name ?? expected.name,
            description: description ?? expected.description,
            expected,
          };
        } else {
          data = { name, description };
        }
        try {
          const result = await apiClient.updateCategory(id, data);
          return jsonResult(result);
        } catch (error) {
          // 편집 충돌은 에이전트가 할 일을 알 수 있게 풀어 쓴다.
          if (isEditConflictError(error)) {
            throw new Error(
              `카테고리 ${id}번은 조회한 뒤 다른 곳(사용자 화면 등)에서 먼저 변경되어 수정하지 않았습니다. ` +
                '최신 상태를 다시 조회해 사용자에게 바뀐 내용을 알리고 확인받은 뒤 다시 시도하세요.',
            );
          }
          throw error;
        }
      },
    ),
  ];
}

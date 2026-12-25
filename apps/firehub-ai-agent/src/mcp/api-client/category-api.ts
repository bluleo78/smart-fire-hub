import type { AxiosInstance } from 'axios';

/**
 * 카테고리 수정 본문. PUT 은 전체 교체라 description 을 빼면 설명이 지워진다.
 * expected(읽은 값)를 주면 그사이 남이 바꾼 값을 덮지 않고 409 를 받는다(WD-2013).
 */
export interface CategoryUpdateBody {
  name: string;
  description?: string | null;
  expected?: { name: string; description: string | null };
}

export function createCategoryApi(client: AxiosInstance) {
  return {
    async listCategories(): Promise<unknown> {
      const response = await client.get('/dataset-categories');
      return response.data;
    },
    async createCategory(data: { name: string; description?: string }): Promise<unknown> {
      const response = await client.post('/dataset-categories', data);
      return response.data;
    },
    async updateCategory(id: number, data: CategoryUpdateBody): Promise<unknown> {
      const response = await client.put(`/dataset-categories/${id}`, data);
      return response.data;
    },
  };
}

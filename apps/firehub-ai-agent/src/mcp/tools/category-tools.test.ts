import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createFireHubMcpServer } from '../firehub-mcp-server.js';
import { FireHubApiClient } from '../api-client.js';

function createMockClient(): FireHubApiClient {
  const client = Object.create(FireHubApiClient.prototype);
  const methodNames = Object.getOwnPropertyNames(FireHubApiClient.prototype).filter(
    (name) => name !== 'constructor',
  );
  for (const name of methodNames) {
    client[name] = vi.fn().mockResolvedValue({ mocked: true });
  }
  return client as FireHubApiClient;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function invokeTool(server: any, toolName: string, args: Record<string, unknown> = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const instance = server.instance as any;
  const entry = instance._registeredTools[toolName];
  if (!entry) throw new Error(`Tool ${toolName} not found`);
  return entry.handler(args, {});
}

describe('Category MCP Tools', () => {
  let client: FireHubApiClient;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let server: any;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client = createMockClient();
    server = createFireHubMcpServer(client);
  });

  describe('list_categories', () => {
    it('calls apiClient.listCategories', async () => {
      const result = await invokeTool(server, 'list_categories');
      expect(client.listCategories).toHaveBeenCalled();
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.listCategories as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'list_categories');
      expect(result.isError).toBe(true);
    });
  });

  describe('create_category', () => {
    it('calls apiClient.createCategory with args', async () => {
      const args = { name: '화재 데이터', description: '화재 관련 데이터셋' };
      const result = await invokeTool(server, 'create_category', args);
      expect(client.createCategory).toHaveBeenCalledWith(args);
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.createCategory as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'create_category', { name: '카테고리' });
      expect(result.isError).toBe(true);
    });
  });

  describe('update_category', () => {
    it('calls apiClient.updateCategory with id and data', async () => {
      const args = { id: 3, name: '수정된 카테고리', description: '수정된 설명' };
      const result = await invokeTool(server, 'update_category', args);
      expect(client.updateCategory).toHaveBeenCalledWith(3, { name: '수정된 카테고리', description: '수정된 설명' });
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.updateCategory as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'update_category', {
        id: 3,
        name: '카테고리',
        description: '설명',
      });
      expect(result.isError).toBe(true);
    });

    // WD-2013: PUT 이 전체 교체라 생략한 설명은 현재 값으로 채워 보낸다
    describe('설명 보존 (WD-2013)', () => {
      const listWith = (description: string | null) =>
        (client.listCategories as ReturnType<typeof vi.fn>).mockResolvedValue([
          { id: 5, name: '옛 이름', description },
        ]);

      it('설명을 생략하면 현재 설명과 기준값을 함께 보낸다', async () => {
        listWith('기존 설명');
        const result = await invokeTool(server, 'update_category', { id: 5, name: '새 이름' });
        expect(client.updateCategory).toHaveBeenCalledWith(5, {
          name: '새 이름',
          description: '기존 설명',
          expected: { name: '옛 이름', description: '기존 설명' },
        });
        expect(result.isError).toBeFalsy();
      });

      it('설명이 원래 없으면 null 그대로 보낸다', async () => {
        listWith(null);
        const result = await invokeTool(server, 'update_category', { id: 5, name: '새 이름' });
        expect(client.updateCategory).toHaveBeenCalledWith(5, {
          name: '새 이름',
          description: null,
          expected: { name: '옛 이름', description: null },
        });
        expect(result.isError).toBeFalsy();
      });

      it('이름을 생략하면 현재 이름과 기준값을 함께 보낸다', async () => {
        listWith('기존 설명');
        const result = await invokeTool(server, 'update_category', { id: 5, description: '새 설명' });
        expect(client.updateCategory).toHaveBeenCalledWith(5, {
          name: '옛 이름',
          description: '새 설명',
          expected: { name: '옛 이름', description: '기존 설명' },
        });
        expect(result.isError).toBeFalsy();
      });

      it('이름을 생략하고 설명을 빈 문자열로 주면 이름은 두고 설명만 지운다', async () => {
        listWith('기존 설명');
        await invokeTool(server, 'update_category', { id: 5, description: '' });
        expect(client.updateCategory).toHaveBeenCalledWith(5, {
          name: '옛 이름',
          description: '',
          expected: { name: '옛 이름', description: '기존 설명' },
        });
      });

      it('이름과 설명을 모두 생략하면 조회·수정 없이 오류를 돌려준다', async () => {
        const result = await invokeTool(server, 'update_category', { id: 5 });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('수정할 내용이 없습니다');
        expect(client.listCategories).not.toHaveBeenCalled();
        expect(client.updateCategory).not.toHaveBeenCalled();
      });

      it('빈 문자열이면 조회하지 않고 설명을 지운다', async () => {
        await invokeTool(server, 'update_category', { id: 5, name: '새 이름', description: '' });
        expect(client.listCategories).not.toHaveBeenCalled();
        expect(client.updateCategory).toHaveBeenCalledWith(5, { name: '새 이름', description: '' });
      });

      it('설명을 주면 조회하지 않고 그대로 보낸다', async () => {
        await invokeTool(server, 'update_category', {
          id: 5,
          name: '새 이름',
          description: '새 설명',
        });
        expect(client.listCategories).not.toHaveBeenCalled();
        expect(client.updateCategory).toHaveBeenCalledWith(5, {
          name: '새 이름',
          description: '새 설명',
        });
      });

      it('목록에 없는 id 면 수정 요청 없이 오류를 돌려준다', async () => {
        listWith('기존 설명');
        const result = await invokeTool(server, 'update_category', { id: 99, name: '새 이름' });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('카테고리 99번을 찾을 수 없습니다');
        expect(client.updateCategory).not.toHaveBeenCalled();
      });

      it('목록 조회가 실패하면 수정 요청을 보내지 않는다', async () => {
        (client.listCategories as ReturnType<typeof vi.fn>).mockRejectedValue(
          new Error('API 오류'),
        );
        const result = await invokeTool(server, 'update_category', { id: 5, name: '새 이름' });
        expect(result.isError).toBe(true);
        expect(client.updateCategory).not.toHaveBeenCalled();
      });

      it('편집 충돌(409 EDIT_CONFLICT)이면 다시 확인하라는 한국어 오류를 돌려준다', async () => {
        listWith('기존 설명');
        // api-client 인터셉터가 던지는 형태 — status 와 원본 response 를 보존한다
        (client.updateCategory as ReturnType<typeof vi.fn>).mockRejectedValue(
          Object.assign(new Error('API 오류 (409): 충돌'), {
            status: 409,
            response: { status: 409, data: { code: 'EDIT_CONFLICT', message: '충돌' } },
          }),
        );
        const result = await invokeTool(server, 'update_category', { id: 5, name: '새 이름' });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('먼저 변경되어 수정하지 않았습니다');
      });
    });
  });
});

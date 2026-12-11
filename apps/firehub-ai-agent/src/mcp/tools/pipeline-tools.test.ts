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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getInputSchema(server: any, toolName: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const instance = server.instance as any;
  const entry = instance._registeredTools[toolName];
  if (!entry) throw new Error(`Tool ${toolName} not found`);
  return entry.inputSchema;
}

describe('Pipeline MCP Tools', () => {
  let client: FireHubApiClient;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let server: any;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client = createMockClient();
    server = createFireHubMcpServer(client);
  });

  describe('list_pipelines', () => {
    it('calls apiClient.listPipelines with args', async () => {
      const mockData = { content: [], totalElements: 0 };
      (client.listPipelines as ReturnType<typeof vi.fn>).mockResolvedValue(mockData);
      const result = await invokeTool(server, 'list_pipelines', { page: 0, size: 10 });
      expect(client.listPipelines).toHaveBeenCalledWith({ page: 0, size: 10 });
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.listPipelines as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'list_pipelines', {});
      expect(result.isError).toBe(true);
    });
  });

  describe('get_pipeline', () => {
    it('calls apiClient.getPipeline with id', async () => {
      const result = await invokeTool(server, 'get_pipeline', { id: 1 });
      expect(client.getPipeline).toHaveBeenCalledWith(1);
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.getPipeline as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'get_pipeline', { id: 1 });
      expect(result.isError).toBe(true);
    });
  });

  describe('create_pipeline', () => {
    it('calls apiClient.createPipeline with args', async () => {
      const args = {
        name: '테스트 파이프라인',
        steps: [{ name: 'step1', scriptType: 'SQL', scriptContent: 'SELECT 1' }],
      };
      const result = await invokeTool(server, 'create_pipeline', args);
      expect(client.createPipeline).toHaveBeenCalledWith(args);
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.createPipeline as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'create_pipeline', {
        name: '파이프라인',
        // WD-1185: 스텝 0개는 스키마에서 먼저 거절되므로, API 거절 경로를 보려면 유효한 스텝 1개가 필요하다.
        steps: [{ name: 'step1', scriptType: 'SQL', scriptContent: 'SELECT 1' }],
      });
      expect(result.isError).toBe(true);
    });
  });

  describe('update_pipeline', () => {
    it('calls apiClient.updatePipeline with id and data', async () => {
      const args = { id: 5, name: '수정된 파이프라인', isActive: false };
      const result = await invokeTool(server, 'update_pipeline', args);
      expect(client.updatePipeline).toHaveBeenCalledWith(5, { name: '수정된 파이프라인', isActive: false });
      expect(result.isError).toBeFalsy();
    });

    it('스텝 id 와 가린 스텝의 null scriptContent 를 그대로 api-client 로 전달한다 (WD-1306)', async () => {
      const steps = [
        { id: 11, name: '가린 스텝', scriptType: 'SQL', scriptContent: null, outputDatasetId: 3 },
        { name: '새 스텝', scriptType: 'SQL', scriptContent: 'SELECT 1' },
      ];
      const result = await invokeTool(server, 'update_pipeline', { id: 5, name: 'p', steps });
      expect(result.isError).toBeFalsy();
      expect(client.updatePipeline).toHaveBeenCalledWith(5, { name: 'p', steps });
    });

    it('returns isError on failure', async () => {
      (client.updatePipeline as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'update_pipeline', { id: 5, name: '파이프라인' });
      expect(result.isError).toBe(true);
    });
  });

  describe('delete_pipeline', () => {
    it('calls apiClient.deletePipeline with id', async () => {
      const result = await invokeTool(server, 'delete_pipeline', { id: 3 });
      expect(client.deletePipeline).toHaveBeenCalledWith(3);
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.deletePipeline as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'delete_pipeline', { id: 3 });
      expect(result.isError).toBe(true);
    });
  });

  describe('preview_api_call', () => {
    it('calls apiClient.previewApiCall with args', async () => {
      const args = {
        customUrl: 'https://api.example.com/data',
        method: 'GET',
        dataPath: '$.items',
      };
      const result = await invokeTool(server, 'preview_api_call', args);
      expect(client.previewApiCall).toHaveBeenCalledWith(args);
      expect(result.isError).toBeFalsy();
    });

    it('스키마는 method 로 GET 만 받고 생략도 받는다', () => {
      const schema = getInputSchema(server, 'preview_api_call');
      const base = { dataPath: '$.items', customUrl: 'https://api.example.com/data' };
      expect(schema.safeParse(base).success).toBe(true);
      expect(schema.safeParse({ ...base, method: 'GET' }).success).toBe(true);
      for (const method of ['POST', 'PUT', 'DELETE']) {
        const parsed = schema.safeParse({ ...base, method });
        expect(parsed.success).toBe(false);
        const issues = JSON.stringify(parsed.error.issues);
        expect(issues).toContain('「테스트 호출」');
        expect(issues).toContain('PUT·DELETE 는 미리볼 수 없습니다');
      }
    });

    it('preview_api_call 설명은 GET 전용·「테스트 호출」 대안·메서드 변경 우회 금지를 안내한다', () => {
      const description: string = server.instance._registeredTools['preview_api_call'].description;
      expect(description).toContain('GET');
      expect(description).toContain('「테스트 호출」');
      expect(description).toContain('_method');
    });

    it('returns isError on failure', async () => {
      (client.previewApiCall as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'preview_api_call', {
        method: 'GET',
        dataPath: '$.data',
      });
      expect(result.isError).toBe(true);
    });
  });

  describe('execute_pipeline', () => {
    it('calls apiClient.executePipeline with id', async () => {
      const result = await invokeTool(server, 'execute_pipeline', { id: 7 });
      expect(client.executePipeline).toHaveBeenCalledWith(7);
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.executePipeline as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'execute_pipeline', { id: 7 });
      expect(result.isError).toBe(true);
    });
  });

  describe('loadStrategy zod 파싱', () => {
    it('create_pipeline: loadStrategy=MERGE인 스텝은 zod 파싱에 성공한다', () => {
      const args = {
        name: '증분 파이프라인',
        steps: [
          {
            name: 'step1',
            scriptType: 'SQL',
            scriptContent: 'SELECT 1',
            loadStrategy: 'MERGE',
          },
        ],
      };
      const schema = getInputSchema(server, 'create_pipeline');
      const result = schema.safeParse(args);
      expect(result.success).toBe(true);
    });

    it('update_pipeline: loadStrategy=MERGE인 스텝은 zod 파싱에 성공한다', () => {
      const args = {
        id: 9,
        name: '증분 파이프라인',
        steps: [
          {
            name: 'step1',
            scriptType: 'SQL',
            scriptContent: 'SELECT 1',
            loadStrategy: 'MERGE',
          },
        ],
      };
      const schema = getInputSchema(server, 'update_pipeline');
      const result = schema.safeParse(args);
      expect(result.success).toBe(true);
    });

    it('create_pipeline: loadStrategy=FOO는 zod 파싱에 실패한다', () => {
      const args = {
        name: '잘못된 파이프라인',
        steps: [
          {
            name: 'step1',
            scriptType: 'SQL',
            scriptContent: 'SELECT 1',
            loadStrategy: 'FOO',
          },
        ],
      };
      const schema = getInputSchema(server, 'create_pipeline');
      const result = schema.safeParse(args);
      expect(result.success).toBe(false);
    });

    it('update_pipeline: loadStrategy=FOO는 zod 파싱에 실패한다', () => {
      const args = {
        id: 9,
        name: '잘못된 파이프라인',
        steps: [
          {
            name: 'step1',
            scriptType: 'SQL',
            scriptContent: 'SELECT 1',
            loadStrategy: 'FOO',
          },
        ],
      };
      const schema = getInputSchema(server, 'update_pipeline');
      const result = schema.safeParse(args);
      expect(result.success).toBe(false);
    });
  });

  describe('scriptMasked 스텝 loadStrategy 안내 (WD-1316)', () => {
    it('update_pipeline 도구 설명이 가린 스텝에 loadStrategy 를 대문자로 바꿔 그대로 보내라고 안내한다', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const entry = (server.instance as any)._registeredTools['update_pipeline'];
      expect(entry.description).toContain('loadStrategy');
      expect(entry.description).toContain('get_pipeline 이 준 값을 대문자로만 바꿔 그대로');
      expect(entry.description).toContain('append → APPEND');
      expect(entry.description).toContain('REPLACE');
    });

    it('update_pipeline loadStrategy 스키마 설명이 대문자로 바꿔 그대로 보내라고 안내한다', () => {
      const schema = getInputSchema(server, 'update_pipeline');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const stepShape = (schema as any).shape.steps.unwrap().element.shape;
      expect(stepShape.loadStrategy.description).toContain('scriptMasked');
      expect(stepShape.loadStrategy.description).toContain('대문자로만 바꿔 그대로 보낸다');
    });
  });

  describe('get_execution_status', () => {
    it('calls apiClient.getExecutionStatus with pipelineId and executionId', async () => {
      const result = await invokeTool(server, 'get_execution_status', { pipelineId: 1, executionId: 42 });
      expect(client.getExecutionStatus).toHaveBeenCalledWith(1, 42);
      expect(result.isError).toBeFalsy();
    });

    it('returns isError on failure', async () => {
      (client.getExecutionStatus as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('API 오류'));
      const result = await invokeTool(server, 'get_execution_status', { pipelineId: 1, executionId: 42 });
      expect(result.isError).toBe(true);
    });
  });

  // WD-362 — 페이지 크기는 서버 저장 검증과 같은 1~10000 정수만 받는다(0 이하는 실행기가 외부 API 를 끝없이 부르던 값)
  describe('API_CALL pagination.pageSize zod 파싱', () => {
    const argsWithPageSize = (pageSize: unknown) => ({
      name: 'API 파이프라인',
      steps: [
        {
          name: 'api',
          scriptType: 'API_CALL',
          apiConfig: {
            method: 'GET',
            customUrl: 'https://api.example.com',
            dataPath: '$.items',
            pagination: { type: 'OFFSET', pageSize },
          },
        },
      ],
    });

    it.each([1, 100, 10_000])('pageSize=%s 는 통과한다', (pageSize) => {
      const schema = getInputSchema(server, 'create_pipeline');
      expect(schema.safeParse(argsWithPageSize(pageSize)).success).toBe(true);
    });

    it.each([-5, 0, 10_001, 2.5])('pageSize=%s 는 거절된다', (pageSize) => {
      const schema = getInputSchema(server, 'create_pipeline');
      expect(schema.safeParse(argsWithPageSize(pageSize)).success).toBe(false);
    });
  });
});

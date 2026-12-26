import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createFireHubMcpServer } from '../firehub-mcp-server.js';
import { FireHubApiClient } from '../api-client.js';
import { clampAnalyticsResult, estimateTokens } from './analytics-tools.js';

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
  if (!entry) throw new Error(`Tool ${toolName} not found in registered tools`);
  return entry.handler(args, {});
}

describe('Analytics MCP Tools', () => {
  let client: FireHubApiClient;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let server: any;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client = createMockClient();
    server = createFireHubMcpServer(client);
  });

  // --- execute_analytics_query ---
  // WD-66: 결과를 읽는 도구 설명 자체에 "집계는 SQL 로" 규칙을 둬 opencode·cli 경로 모두에 적용한다.
  it('execute_analytics_query 설명이 원시 행 암산 대신 집계 SQL 계산을 지시한다 (WD-66)', () => {
    const entry = server.instance._registeredTools['execute_analytics_query'];
    expect(entry.description).toContain('원시 행으로 직접 계산하지 말고 집계 SQL');
  });

  it('execute_analytics_query calls apiClient.executeAnalyticsQuery with sql and maxRows', async () => {
    const mockResult = {
      queryType: 'SELECT',
      columns: ['id', 'name'],
      rows: [{ id: 1, name: 'test' }],
      affectedRows: 0,
      executionTimeMs: 42,
      totalRows: 1,
      truncated: false,
      error: null,
    };
    (client.executeAnalyticsQuery as ReturnType<typeof vi.fn>).mockResolvedValue(mockResult);

    const result = await invokeTool(server, 'execute_analytics_query', {
      sql: 'SELECT id, name FROM users',
      maxRows: 100,
    });

    expect(client.executeAnalyticsQuery).toHaveBeenCalledWith('SELECT id, name FROM users', 100);
    expect(result.content[0].type).toBe('text');
    expect(JSON.parse(result.content[0].text)).toEqual(mockResult);
    expect(result.isError).toBeUndefined();
  });

  it('execute_analytics_query works without maxRows', async () => {
    const mockResult = { queryType: 'SELECT', columns: ['cnt'], rows: [], affectedRows: 0, executionTimeMs: 5, totalRows: 0, truncated: false, error: null };
    (client.executeAnalyticsQuery as ReturnType<typeof vi.fn>).mockResolvedValue(mockResult);

    await invokeTool(server, 'execute_analytics_query', { sql: 'SELECT COUNT(*) as cnt FROM t' });

    // 이슈 #251: maxRows 미지정 시 tool 레이어가 기본값 1000으로 cap한다.
    expect(client.executeAnalyticsQuery).toHaveBeenCalledWith('SELECT COUNT(*) as cnt FROM t', 1000);
  });

  it('execute_analytics_query returns isError on failure', async () => {
    (client.executeAnalyticsQuery as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('DML not allowed in read-only mode'),
    );

    const result = await invokeTool(server, 'execute_analytics_query', { sql: 'DELETE FROM users' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('DML not allowed');
  });

  // --- 이슈 #251: execute_analytics_query 응답 크기 가드 ---
  describe('execute_analytics_query response size guard (#251)', () => {
    it('passes maxRows through when caller specifies it', async () => {
      (client.executeAnalyticsQuery as ReturnType<typeof vi.fn>).mockResolvedValue({
        queryType: 'SELECT', columns: ['id'], rows: [{ id: 1 }], affectedRows: 0, executionTimeMs: 1, totalRows: 1, truncated: false, error: null,
      });
      await invokeTool(server, 'execute_analytics_query', { sql: 'SELECT id FROM t', maxRows: 5000 });
      expect(client.executeAnalyticsQuery).toHaveBeenCalledWith('SELECT id FROM t', 5000);
    });

    it('clamps large response with truncated meta when serialized size exceeds threshold', async () => {
      // ~3000행 × 컬럼 7개로 약 200KB 초과 응답 시뮬레이션
      const bigRows = Array.from({ length: 3000 }, (_, i) => ({
        id: i,
        name: `name_${i}_with_some_padding_text_to_inflate_bytes`,
        addr: `address_line_${i}_${'x'.repeat(40)}`,
        phone: `010-${String(i).padStart(4, '0')}-1234`,
        email: `user${i}@example.com`,
        memo: `${'lorem ipsum '.repeat(5)}${i}`,
        created: `2026-01-${(i % 28) + 1}T00:00:00Z`,
      }));
      (client.executeAnalyticsQuery as ReturnType<typeof vi.fn>).mockResolvedValue({
        queryType: 'SELECT',
        columns: ['id', 'name', 'addr', 'phone', 'email', 'memo', 'created'],
        rows: bigRows,
        affectedRows: 0,
        executionTimeMs: 200,
        totalRows: 3000,
        truncated: false,
        error: null,
      });

      const result = await invokeTool(server, 'execute_analytics_query', { sql: 'SELECT * FROM users', maxRows: 10000 });
      const parsed = JSON.parse(result.content[0].text);

      expect(parsed.truncated).toBe(true);
      expect(parsed.totalRows).toBe(3000);
      expect(parsed.returnedRows).toBeLessThan(3000);
      expect(parsed.returnedRows).toBe(parsed.rows.length);
      expect(typeof parsed.hint).toBe('string');
      expect(parsed.hint).toMatch(/LIMIT|집계|차트/);
      // 직렬화 결과가 80KB 임계치 이하인지 확인 (이슈 #251 회귀 처리: 200KB → 80KB로 강화)
      expect(result.content[0].text.length).toBeLessThanOrEqual(80_000);
    });

    // 이슈 #251 회귀 (재처리): clamp 측정과 최종 직렬화 형식 정합성 회귀 방지.
    // 이전 버전은 clamp가 compact JSON으로 크기를 측정했지만 최종 응답은
    // JSON.stringify(_, null, 2) pretty-print로 직렬화하여 동일 데이터인데
    // 출력 시점 크기가 ~25–30% 더 커져 SDK token 한도를 재초과했다.
    // execute_analytics_query 출력이 compact 직렬화 형식인지(개행/들여쓰기 없음) 확인하고,
    // 클램프 임계치(80KB) 이내인지 보장한다.
    it('execute_analytics_query output is compact JSON (no pretty-print) — regression #251', async () => {
      // 명확하게 임계치를 넘는 페이로드로 clamp 경로를 유도
      const bigRows = Array.from({ length: 5000 }, (_, i) => ({
        id: i,
        v: `${'pad_'.repeat(20)}${i}`,
        t: `2026-05-${(i % 28) + 1}T00:00:00Z`,
      }));
      (client.executeAnalyticsQuery as ReturnType<typeof vi.fn>).mockResolvedValue({
        queryType: 'SELECT',
        columns: ['id', 'v', 't'],
        rows: bigRows,
        affectedRows: 0,
        executionTimeMs: 100,
        totalRows: 5000,
        truncated: false,
        error: null,
      });

      const result = await invokeTool(server, 'execute_analytics_query', {
        sql: 'SELECT id, v, t FROM big',
        maxRows: 10000,
      });

      const text = result.content[0].text;

      // (1) pretty-print 회귀 방지: compact JSON은 `{\n  "` 같은 들여쓰기 시퀀스를 포함하지 않는다.
      //     JSON.stringify(data, null, 2) 출력에는 항상 `\n  ` 패턴이 다수 나타나므로 부정 검증으로 충분.
      expect(text).not.toContain('\n  ');
      expect(text.startsWith('{"')).toBe(true);

      // (2) 임계치 정합성: clamp가 측정한 형식과 최종 출력 형식이 같으므로 80KB 이내여야 한다.
      expect(text.length).toBeLessThanOrEqual(80_000);

      // (3) truncated 메타가 동봉됐는지 (정상 clamp 경로 확인)
      const parsed = JSON.parse(text);
      expect(parsed.truncated).toBe(true);
      expect(parsed.returnedRows).toBeLessThan(5000);
    });

    it('clampAnalyticsResult unit: respects 80KB default threshold — regression #251', () => {
      // 디폴트 임계치(80KB) 적용을 명시 검증 (이전엔 200KB)
      const rows = Array.from({ length: 2000 }, (_, i) => ({
        a: 'x'.repeat(200),
        b: `pad_${i}_${'y'.repeat(50)}`,
        i,
      }));
      const r = { queryType: 'SELECT', columns: ['a', 'b', 'i'], rows, totalRows: 2000, truncated: false };
      const out = clampAnalyticsResult(r); // 디폴트 임계치 사용
      expect(out.truncated).toBe(true);
      expect(JSON.stringify(out).length).toBeLessThanOrEqual(80_000);
    });

    it('does not modify response when result is small', async () => {
      const smallResult = {
        queryType: 'SELECT', columns: ['id'], rows: [{ id: 1 }, { id: 2 }],
        affectedRows: 0, executionTimeMs: 3, totalRows: 2, truncated: false, error: null,
      };
      (client.executeAnalyticsQuery as ReturnType<typeof vi.fn>).mockResolvedValue(smallResult);
      const result = await invokeTool(server, 'execute_analytics_query', { sql: 'SELECT id FROM t' });
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.truncated).toBe(false);
      expect(parsed.rows).toHaveLength(2);
      expect(parsed.hint).toBeUndefined();
      expect(parsed.returnedRows).toBeUndefined();
    });

    it('clampAnalyticsResult unit: passes through small payloads unchanged', () => {
      const r = { queryType: 'SELECT', columns: ['a'], rows: [{ a: 1 }], totalRows: 1, truncated: false };
      expect(clampAnalyticsResult(r)).toBe(r);
    });

    it('clampAnalyticsResult unit: truncates and attaches meta when over budget', () => {
      const rows = Array.from({ length: 500 }, (_, i) => ({ a: 'x'.repeat(500), i }));
      const r = { queryType: 'SELECT', columns: ['a', 'i'], rows, totalRows: 500, truncated: false };
      const out = clampAnalyticsResult(r, 10_000); // 10KB 강제 임계치
      expect(out.truncated).toBe(true);
      expect(out.returnedRows).toBeLessThan(500);
      expect(out.totalRows).toBe(500);
      expect(out.hint).toBeDefined();
      expect(JSON.stringify(out).length).toBeLessThanOrEqual(10_000);
    });

    it('clampAnalyticsResult unit: empty rows returned unchanged', () => {
      const r = { queryType: 'SELECT', columns: [], rows: [], totalRows: 0, truncated: false };
      expect(clampAnalyticsResult(r, 100)).toBe(r);
    });

    // 이슈 #251 2차 회귀: 한국어 등 다바이트 문자에서 바이트 단위 임계치만으로는
    // SDK 토큰 한도(~25K)를 막을 수 없다. trace crosscheck-251r1-s2-biglimit.sse에서
    // 63KB compact JSON이 토큰 한도를 초과해 동일 회귀가 재발한 사례.
    // → 토큰 추정 + 보수적 바이트 임계치 + retry 루프로 한도 이내 보장.
    describe('Korean multibyte regression (#251 second pass)', () => {
      it('estimateTokens: Korean characters count more tokens than ASCII', () => {
        const ascii = 'a'.repeat(100);
        const korean = '가'.repeat(100);
        // 한글은 ASCII 대비 약 7배 이상의 토큰을 사용 (보수 추정 0.25 vs 1.8 tokens/char)
        expect(estimateTokens(korean)).toBeGreaterThan(estimateTokens(ascii) * 5);
      });

      it('estimateTokens: empty string returns 0', () => {
        expect(estimateTokens('')).toBe(0);
      });

      it('estimateTokens: monotonic — longer input means more tokens', () => {
        const short = '안녕하세요';
        const long = '안녕하세요'.repeat(50);
        expect(estimateTokens(long)).toBeGreaterThan(estimateTokens(short));
      });

      it('clamps Korean-heavy response below token threshold even when bytes alone would pass', async () => {
        // 한국어 customers 시나리오 시뮬레이션 (trace 실측 케이스 재현).
        // 행당 한글 비중이 높으면 바이트는 60KB 수준이어도 토큰 추정은 25K를 초과한다.
        const koreanRows = Array.from({ length: 600 }, (_, i) => ({
          고객번호: i,
          고객명: `홍길동${i}_김철수_이영희`,
          주소: `서울특별시 강남구 테헤란로 ${i}길 ${(i * 7) % 999}번지`,
          전화번호: `010-${String(i).padStart(4, '0')}-1234`,
          가입일자: `2026-${(i % 12) + 1}월-${(i % 28) + 1}일 가입`,
          비고: `장기우수회원 등급 ${i % 5}단계 — 누적 포인트 ${i * 137}점 적립 상태`,
        }));
        (client.executeAnalyticsQuery as ReturnType<typeof vi.fn>).mockResolvedValue({
          queryType: 'SELECT',
          columns: ['고객번호', '고객명', '주소', '전화번호', '가입일자', '비고'],
          rows: koreanRows,
          affectedRows: 0,
          executionTimeMs: 150,
          totalRows: 600,
          truncated: false,
          error: null,
        });

        const result = await invokeTool(server, 'execute_analytics_query', {
          sql: 'SELECT * FROM customers',
          maxRows: 10000,
        });
        const text = result.content[0].text;
        const parsed = JSON.parse(text);

        // (1) truncated 메타 첨부
        expect(parsed.truncated).toBe(true);
        expect(parsed.totalRows).toBe(600);
        expect(parsed.returnedRows).toBeLessThan(600);

        // (2) 핵심: 토큰 추정이 SDK 한도(25K) 이내 — 한국어 데이터에서도 안전 보장
        expect(estimateTokens(text)).toBeLessThanOrEqual(25_000);

        // (3) 바이트 임계치도 보수적으로 통과 (30KB)
        expect(text.length).toBeLessThanOrEqual(30_000);
      });

      it('clampAnalyticsResult unit: Korean-only payload below default token threshold', () => {
        const rows = Array.from({ length: 1000 }, (_, i) => ({
          이름: `테스트사용자_${i}`,
          내용: '가나다라마바사아자차카타파하'.repeat(8),
          상태: '활성_상태_정상_운영_중',
        }));
        const r = { queryType: 'SELECT', columns: ['이름', '내용', '상태'], rows, totalRows: 1000, truncated: false };
        const out = clampAnalyticsResult(r);
        expect(out.truncated).toBe(true);
        const serialized = JSON.stringify(out);
        // 디폴트 임계치(18K 토큰) 이내 — 한국어 다바이트 케이스에서도 보장
        expect(estimateTokens(serialized)).toBeLessThanOrEqual(18_000);
      });

      it('clampAnalyticsResult unit: respects explicit maxTokens override', () => {
        const rows = Array.from({ length: 500 }, (_, i) => ({ 한글값: '데이터'.repeat(20), idx: i }));
        const r = { queryType: 'SELECT', columns: ['한글값', 'idx'], rows, totalRows: 500, truncated: false };
        // 더 엄격한 5K 토큰 한도 적용
        const out = clampAnalyticsResult(r, 30_000, 5_000);
        expect(out.truncated).toBe(true);
        expect(estimateTokens(JSON.stringify(out))).toBeLessThanOrEqual(5_000);
      });
    });
  });

  // --- create_saved_query ---
  it('create_saved_query calls apiClient.createSavedQuery with correct args', async () => {
    const args = {
      name: '월별 추이',
      sqlText: "SELECT DATE_TRUNC('month', created_at) as month, COUNT(*) FROM events GROUP BY 1",
      description: '이벤트 월별 통계',
      folder: '주간보고',
      isShared: false,
    };
    const mockResp = { id: 1, ...args, chartCount: 0, createdAt: '2026-02-28T00:00:00Z', updatedAt: '2026-02-28T00:00:00Z' };
    (client.createSavedQuery as ReturnType<typeof vi.fn>).mockResolvedValue(mockResp);

    const result = await invokeTool(server, 'create_saved_query', args);

    expect(client.createSavedQuery).toHaveBeenCalledWith(args);
    expect(JSON.parse(result.content[0].text).id).toBe(1);
    expect(result.isError).toBeUndefined();
  });

  it('create_saved_query returns isError on failure', async () => {
    (client.createSavedQuery as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('name is required'),
    );

    const result = await invokeTool(server, 'create_saved_query', { name: '', sqlText: 'SELECT 1' });

    expect(result.isError).toBe(true);
  });

  // --- list_saved_queries ---
  it('list_saved_queries calls apiClient.listSavedQueries with no params', async () => {
    const mockList = { content: [{ id: 1, name: '쿼리1' }], totalElements: 1, totalPages: 1, number: 0, size: 20 };
    (client.listSavedQueries as ReturnType<typeof vi.fn>).mockResolvedValue(mockList);

    const result = await invokeTool(server, 'list_saved_queries', {});

    expect(client.listSavedQueries).toHaveBeenCalledWith({});
    expect(JSON.parse(result.content[0].text).totalElements).toBe(1);
    expect(result.isError).toBeUndefined();
  });

  it('list_saved_queries passes search and folder params', async () => {
    (client.listSavedQueries as ReturnType<typeof vi.fn>).mockResolvedValue({ content: [], totalElements: 0, totalPages: 0, number: 0, size: 20 });

    await invokeTool(server, 'list_saved_queries', { search: '월별', folder: '주간보고' });

    expect(client.listSavedQueries).toHaveBeenCalledWith({ search: '월별', folder: '주간보고' });
  });

  // --- run_saved_query ---
  it('run_saved_query calls apiClient.executeSavedQuery with queryId', async () => {
    const mockResult = {
      queryType: 'SELECT',
      columns: ['month', 'cnt'],
      rows: [{ month: '2026-01', cnt: 100 }],
      affectedRows: 0,
      executionTimeMs: 55,
      totalRows: 1,
      truncated: false,
      error: null,
    };
    (client.executeSavedQuery as ReturnType<typeof vi.fn>).mockResolvedValue(mockResult);

    const result = await invokeTool(server, 'run_saved_query', { queryId: 7 });

    expect(client.executeSavedQuery).toHaveBeenCalledWith(7);
    expect(JSON.parse(result.content[0].text).columns).toEqual(['month', 'cnt']);
    expect(result.isError).toBeUndefined();
  });

  it('run_saved_query returns isError when query not found', async () => {
    (client.executeSavedQuery as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Query not found'),
    );

    const result = await invokeTool(server, 'run_saved_query', { queryId: 999 });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Query not found');
  });

  // --- get_data_schema (PR-3: datasetIds 필수) ---
  it('get_data_schema calls apiClient.getDataSchema with datasetIds array', async () => {
    const mockSchema = {
      tables: [
        {
          tableName: 'fire_incidents',
          datasetName: '화재',
          datasetId: 11,
          columns: [{ columnName: 'incident_date', dataType: 'timestamp', displayName: '발생일시' }],
        },
      ],
    };
    (client.getDataSchema as ReturnType<typeof vi.fn>).mockResolvedValue(mockSchema);

    const result = await invokeTool(server, 'get_data_schema', { datasetIds: [11] });

    expect(client.getDataSchema).toHaveBeenCalledWith([11]);
    expect(JSON.parse(result.content[0].text)).toEqual(mockSchema);
    expect(result.isError).toBeUndefined();
  });

  it('get_data_schema accepts multiple dataset ids', async () => {
    (client.getDataSchema as ReturnType<typeof vi.fn>).mockResolvedValue({ tables: [] });

    await invokeTool(server, 'get_data_schema', { datasetIds: [11, 7] });

    expect(client.getDataSchema).toHaveBeenCalledWith([11, 7]);
  });

  // 부정 케이스 — Zod 스키마 차단 검증 (refs #267, #272)
  // invokeTool 헬퍼는 _registeredTools.handler 를 직접 호출하므로 SDK 의 Zod 검증을 건너뛴다.
  // 따라서 운영에서 빈/누락 호출을 SDK 가 차단하는지(즉 스키마 정의 자체)를 inputSchema 의
  // ZodArray 에 safeParse 를 호출해 단위 레벨로 확인한다.
  it('get_data_schema rejects empty datasetIds via Zod', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entry = (server.instance as any)._registeredTools['get_data_schema'];
    // SDK 가 raw shape 을 ZodObject 로 wrap 해 보관 — 객체 단위로 safeParse 검증.
    const result = entry.inputSchema.safeParse({ datasetIds: [] });
    expect(result.success).toBe(false);
  });

  it('get_data_schema rejects missing datasetIds via Zod', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entry = (server.instance as any)._registeredTools['get_data_schema'];
    const result = entry.inputSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it('get_data_schema returns isError on apiClient failure', async () => {
    (client.getDataSchema as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Internal Server Error'),
    );

    const result = await invokeTool(server, 'get_data_schema', { datasetIds: [11] });

    expect(result.isError).toBe(true);
  });

  // --- create_chart ---
  it('create_chart calls apiClient.createChart with correct args', async () => {
    const args = {
      name: '월별 화재 건수 막대차트',
      savedQueryId: 5,
      chartType: 'BAR' as const,
      config: { xAxis: 'month', yAxis: ['cnt'], groupBy: 'region', stacked: false },
      description: '월별 지역별 화재 건수',
      isShared: true,
    };
    const mockChart = {
      id: 10,
      ...args,
      savedQueryName: '월별 통계',
      createdBy: 1,
      createdByName: 'admin',
      createdAt: '2026-02-28T00:00:00Z',
      updatedAt: '2026-02-28T00:00:00Z',
    };
    (client.createChart as ReturnType<typeof vi.fn>).mockResolvedValue(mockChart);

    const result = await invokeTool(server, 'create_chart', args);

    expect(client.createChart).toHaveBeenCalledWith(args);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.id).toBe(10);
    expect(parsed.chartType).toBe('BAR');
    expect(result.isError).toBeUndefined();
  });

  it('create_chart returns isError on failure', async () => {
    (client.createChart as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('savedQueryId not found'),
    );

    const result = await invokeTool(server, 'create_chart', {
      name: '실패차트',
      savedQueryId: 999,
      chartType: 'LINE',
      config: { xAxis: 'date', yAxis: ['value'] },
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('savedQueryId not found');
  });

  // --- list_charts ---
  it('list_charts calls apiClient.listCharts with no params', async () => {
    const mockList = {
      content: [{ id: 1, name: '차트1', chartType: 'BAR', savedQueryId: 2, savedQueryName: 'q1', isShared: false, createdByName: 'admin', createdAt: '2026-02-28T00:00:00Z', updatedAt: '2026-02-28T00:00:00Z', description: null }],
      totalElements: 1,
      totalPages: 1,
      number: 0,
      size: 20,
    };
    (client.listCharts as ReturnType<typeof vi.fn>).mockResolvedValue(mockList);

    const result = await invokeTool(server, 'list_charts', {});

    expect(client.listCharts).toHaveBeenCalledWith({});
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.totalElements).toBe(1);
    expect(result.isError).toBeUndefined();
  });

  it('list_charts passes search param', async () => {
    (client.listCharts as ReturnType<typeof vi.fn>).mockResolvedValue({ content: [], totalElements: 0, totalPages: 0, number: 0, size: 20 });

    await invokeTool(server, 'list_charts', { search: '화재' });

    expect(client.listCharts).toHaveBeenCalledWith({ search: '화재' });
  });

  it('list_charts returns isError on failure', async () => {
    (client.listCharts as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Server Error'));

    const result = await invokeTool(server, 'list_charts', {});

    expect(result.isError).toBe(true);
  });

  it('list_charts 는 목록 응답(config·configWithheld 없음)을 그대로 전달하고 깨지지 않는다 (WD-733)', async () => {
    (client.listCharts as ReturnType<typeof vi.fn>).mockResolvedValue({
      content: [
        {
          id: 7, name: '공유 차트', description: null, chartType: 'BAR', savedQueryId: 3, savedQueryName: 'q',
          isShared: true, createdByName: 'u', createdAt: '2026-10-09T00:00:00Z', updatedAt: '2026-10-09T00:00:00Z',
        },
      ],
      totalElements: 1, totalPages: 1, number: 0, size: 20,
    });

    const result = await invokeTool(server, 'list_charts', {});

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.content[0].id).toBe(7);
    expect(parsed.content[0]).not.toHaveProperty('config');
  });

  // --- get_chart_data ---
  it('get_chart_data calls apiClient.getChartData with chartId', async () => {
    const mockChartData = {
      chart: {
        id: 3,
        name: '월별 통계',
        description: null,
        chartType: 'LINE',
        config: { xAxis: 'month', yAxis: ['cnt'] },
        savedQueryId: 5,
        savedQueryName: '월별 쿼리',
        isShared: false,
        createdBy: 1,
        createdByName: 'admin',
        createdAt: '2026-02-28T00:00:00Z',
        updatedAt: '2026-02-28T00:00:00Z',
      },
      queryResult: {
        queryType: 'SELECT',
        columns: ['month', 'cnt'],
        rows: [{ month: '2026-01', cnt: 42 }],
        affectedRows: 0,
        executionTimeMs: 30,
        totalRows: 1,
        truncated: false,
        error: null,
      },
    };
    (client.getChartData as ReturnType<typeof vi.fn>).mockResolvedValue(mockChartData);

    const result = await invokeTool(server, 'get_chart_data', { chartId: 3 });

    expect(client.getChartData).toHaveBeenCalledWith(3);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.chart.id).toBe(3);
    expect(parsed.queryResult.totalRows).toBe(1);
    expect(result.isError).toBeUndefined();
  });

  it('get_chart_data 는 denied 차트(config 빈 객체·configWithheld)를 그대로 전달한다 (WD-31②)', async () => {
    (client.getChartData as ReturnType<typeof vi.fn>).mockResolvedValue({
      chart: {
        id: 8, name: '숨김', description: null, chartType: 'BAR', config: {}, configWithheld: true, savedQueryId: 5,
        savedQueryName: null, isShared: true, createdBy: 1, createdByName: 'u',
        createdAt: '2026-10-09T00:00:00Z', updatedAt: '2026-10-09T00:00:00Z',
      },
      queryResult: {
        queryType: 'SELECT', columns: [], rows: [], affectedRows: 0, executionTimeMs: 0, totalRows: 0,
        truncated: false, error: null,
      },
      denied: true,
    });

    const result = await invokeTool(server, 'get_chart_data', { chartId: 8 });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.chart.configWithheld).toBe(true);
    expect(parsed.denied).toBe(true);
  });

  it('get_chart_data returns isError when chart not found', async () => {
    (client.getChartData as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Chart not found'),
    );

    const result = await invokeTool(server, 'get_chart_data', { chartId: 999 });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Chart not found');
  });

  // --- create_dashboard ---
  it('create_dashboard calls apiClient.createDashboard with correct args', async () => {
    const args = { name: '주간 보고서', description: '주간 화재 통계', isShared: true, autoRefreshSeconds: 30 };
    const mockDashboard = {
      id: 1,
      ...args,
      createdBy: 1,
      createdByName: 'admin',
      createdAt: '2026-02-28T00:00:00Z',
      updatedAt: '2026-02-28T00:00:00Z',
    };
    (client.createDashboard as ReturnType<typeof vi.fn>).mockResolvedValue(mockDashboard);

    const result = await invokeTool(server, 'create_dashboard', args);

    expect(client.createDashboard).toHaveBeenCalledWith(args);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.id).toBe(1);
    expect(parsed.name).toBe('주간 보고서');
    expect(result.isError).toBeUndefined();
  });

  it('create_dashboard works with name only', async () => {
    const mockDashboard = { id: 2, name: '간단 대시보드', description: null, isShared: false, autoRefreshSeconds: null, createdBy: 1, createdByName: 'admin', createdAt: '2026-02-28T00:00:00Z', updatedAt: '2026-02-28T00:00:00Z' };
    (client.createDashboard as ReturnType<typeof vi.fn>).mockResolvedValue(mockDashboard);

    await invokeTool(server, 'create_dashboard', { name: '간단 대시보드' });

    expect(client.createDashboard).toHaveBeenCalledWith({ name: '간단 대시보드' });
  });

  it('create_dashboard returns isError on failure', async () => {
    (client.createDashboard as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('name is required'));

    const result = await invokeTool(server, 'create_dashboard', { name: '' });

    expect(result.isError).toBe(true);
  });

  // --- add_chart_to_dashboard ---
  it('add_chart_to_dashboard calls apiClient.addDashboardWidget with defaults', async () => {
    const mockWidget = { id: 10, dashboardId: 1, chartId: 5, chartName: '차트A', positionX: 0, positionY: 0, width: 6, height: 4, createdAt: '2026-02-28T00:00:00Z', updatedAt: '2026-02-28T00:00:00Z' };
    (client.addDashboardWidget as ReturnType<typeof vi.fn>).mockResolvedValue(mockWidget);

    const result = await invokeTool(server, 'add_chart_to_dashboard', { dashboardId: 1, chartId: 5 });

    expect(client.addDashboardWidget).toHaveBeenCalledWith(1, { chartId: 5, positionX: 0, positionY: 0, width: 6, height: 4 });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.id).toBe(10);
    expect(result.isError).toBeUndefined();
  });

  it('add_chart_to_dashboard uses provided position and size', async () => {
    const mockWidget = { id: 11, dashboardId: 1, chartId: 7, chartName: '차트B', positionX: 6, positionY: 4, width: 4, height: 3, createdAt: '2026-02-28T00:00:00Z', updatedAt: '2026-02-28T00:00:00Z' };
    (client.addDashboardWidget as ReturnType<typeof vi.fn>).mockResolvedValue(mockWidget);

    await invokeTool(server, 'add_chart_to_dashboard', { dashboardId: 1, chartId: 7, positionX: 6, positionY: 4, width: 4, height: 3 });

    expect(client.addDashboardWidget).toHaveBeenCalledWith(1, { chartId: 7, positionX: 6, positionY: 4, width: 4, height: 3 });
  });

  it('add_chart_to_dashboard returns isError when chart not found', async () => {
    (client.addDashboardWidget as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Chart not found'));

    const result = await invokeTool(server, 'add_chart_to_dashboard', { dashboardId: 1, chartId: 999 });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Chart not found');
  });

  // --- list_dashboards ---
  it('list_dashboards calls apiClient.listDashboards with no params', async () => {
    const mockList = { content: [{ id: 1, name: '주간 보고서', description: null, isShared: false, autoRefreshSeconds: null, createdByName: 'admin', createdAt: '2026-02-28T00:00:00Z', updatedAt: '2026-02-28T00:00:00Z' }], totalElements: 1, totalPages: 1, number: 0, size: 20 };
    (client.listDashboards as ReturnType<typeof vi.fn>).mockResolvedValue(mockList);

    const result = await invokeTool(server, 'list_dashboards', {});

    expect(client.listDashboards).toHaveBeenCalledWith({});
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.totalElements).toBe(1);
    expect(result.isError).toBeUndefined();
  });

  it('list_dashboards passes search param', async () => {
    (client.listDashboards as ReturnType<typeof vi.fn>).mockResolvedValue({ content: [], totalElements: 0, totalPages: 0, number: 0, size: 20 });

    await invokeTool(server, 'list_dashboards', { search: '주간' });

    expect(client.listDashboards).toHaveBeenCalledWith({ search: '주간' });
  });

  it('list_dashboards returns isError on failure', async () => {
    (client.listDashboards as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Server Error'));

    const result = await invokeTool(server, 'list_dashboards', {});

    expect(result.isError).toBe(true);
  });

  // --- get_dashboard_detail (이슈 #583) ---
  it('get_dashboard_detail calls apiClient.getDashboardDetail with dashboardId', async () => {
    const mockDetail = {
      id: 49,
      name: '화재 현황',
      description: null,
      isShared: false,
      autoRefreshSeconds: null,
      widgets: [
        { id: 1, chartId: 3, chartName: '지역별 히트맵', chartType: 'HEATMAP', positionX: 0, positionY: 0, width: 12, height: 6 },
      ],
      widgetCount: 1,
      createdByName: 'admin',
      createdBy: 1,
      createdAt: '2026-02-28T00:00:00Z',
      updatedAt: '2026-02-28T00:00:00Z',
    };
    (client.getDashboardDetail as ReturnType<typeof vi.fn>).mockResolvedValue(mockDetail);

    const result = await invokeTool(server, 'get_dashboard_detail', { dashboardId: 49 });

    expect(client.getDashboardDetail).toHaveBeenCalledWith(49);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.widgets).toHaveLength(1);
    expect(parsed.widgets[0].positionX).toBe(0);
    expect(parsed.widgets[0].width).toBe(12);
    expect(result.isError).toBeUndefined();
  });

  it('get_dashboard_detail returns isError when dashboard not found', async () => {
    (client.getDashboardDetail as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Dashboard not found'));

    const result = await invokeTool(server, 'get_dashboard_detail', { dashboardId: 9999 });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Dashboard not found');
  });

  // --- 히트맵 겹친 값 계산 (WD-2022) ---
  describe.each(['create_chart', 'show_chart'])('%s 의 config.valueAggregation (WD-2022)', (toolName) => {
    // 도구 입력 스키마로 config 만 검증한다 — 핸들러 직접 호출은 스키마를 거치지 않는다.
    const parseConfig = (extra: Record<string, unknown>) =>
      server.instance._registeredTools[toolName].inputSchema.shape.config.safeParse({
        xAxis: 'month',
        yAxis: ['region'],
        ...extra,
      });

    it.each(['sum', 'avg', 'max', 'min', 'count'])('%s 를 받아 그대로 남긴다', (value) => {
      const result = parseConfig({ valueAggregation: value });
      expect(result.success).toBe(true);
      expect(result.data.valueAggregation).toBe(value);
    });

    it('생략할 수 있다', () => {
      const result = parseConfig({});
      expect(result.success).toBe(true);
      expect(result.data).not.toHaveProperty('valueAggregation');
    });

    it('다섯 값 밖(median)은 거절한다', () => {
      expect(parseConfig({ valueAggregation: 'median' }).success).toBe(false);
    });
  });

  it('create_chart 는 valueAggregation 을 API 요청 config 에 그대로 싣는다 (WD-2022)', async () => {
    // SDK 와 같이 입력 스키마를 거친 값을 핸들러에 넘긴다 — 스키마에 없는 키는 여기서 버려진다.
    const args = server.instance._registeredTools['create_chart'].inputSchema.parse({
      name: '지역·월 평균 기온',
      savedQueryId: 5,
      chartType: 'HEATMAP',
      config: { xAxis: 'month', yAxis: ['region'], valueColumn: 'temp', valueAggregation: 'avg' },
    });

    await invokeTool(server, 'create_chart', args);

    expect(client.createChart).toHaveBeenCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ valueAggregation: 'avg' }) }),
    );
  });

  // --- show_chart ---
  describe('show_chart', () => {
    it('should validate and return displayed result', async () => {
      // show_chart는 API 호출 없음 — nock 불필요
      const result = await invokeTool(server, 'show_chart', {
        sql: 'SELECT name, revenue FROM data."sales" ORDER BY revenue DESC LIMIT 10',
        chartType: 'BAR',
        config: { xAxis: 'name', yAxis: ['revenue'] },
        columns: ['name', 'revenue'],
        rows: [
          { name: 'Product A', revenue: 1000 },
          { name: 'Product B', revenue: 800 },
        ],
      });
      expect(result.isError).toBeFalsy();
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.displayed).toBe(true);
      expect(parsed.chartType).toBe('BAR');
      expect(parsed.rowCount).toBe(2);
    });

    it('should validate MAP chart with spatialColumn', async () => {
      const result = await invokeTool(server, 'show_chart', {
        sql: 'SELECT geom, name FROM data."locations"',
        chartType: 'MAP',
        config: { xAxis: '', yAxis: [], spatialColumn: 'geom' },
        columns: ['geom', 'name'],
        rows: [{ geom: '{"type":"Point","coordinates":[127,37]}', name: 'A' }],
      });
      expect(result.isError).toBeFalsy();
    });

    it('should accept new chart types (HISTOGRAM, BOXPLOT, TREEMAP, FUNNEL, RADAR, WATERFALL, GAUGE, CANDLESTICK, HEATMAP)', async () => {
      // 9종 신규 차트 타입이 Zod 검증을 통과하는지 확인
      const newTypes = ['HISTOGRAM', 'BOXPLOT', 'HEATMAP', 'TREEMAP', 'FUNNEL', 'RADAR', 'WATERFALL', 'GAUGE', 'CANDLESTICK'] as const;
      for (const chartType of newTypes) {
        const result = await invokeTool(server, 'show_chart', {
          sql: 'SELECT x, y FROM data."test"',
          chartType,
          config: { xAxis: 'x', yAxis: ['y'] },
          columns: ['x', 'y'],
          rows: [{ x: 'A', y: 100 }],
        });
        expect(result.isError, `chartType=${chartType} should not be an error`).toBeFalsy();
      }
    });

    it('should accept optional title and echo it in result (이슈 #203)', async () => {
      // title은 프론트엔드 인라인 차트 헤더에 표시되는 분석 제목.
      // 미전달 시 폴백, 전달 시 결과에 포함되어 클라이언트가 렌더링 시 사용한다.
      const result = await invokeTool(server, 'show_chart', {
        sql: 'SELECT category, count FROM data."incidents" GROUP BY category',
        title: '출동 유형별 비율',
        chartType: 'PIE',
        config: { xAxis: 'category', yAxis: ['count'] },
        columns: ['category', 'count'],
        rows: [
          { category: '화재', count: 10 },
          { category: '구조', count: 5 },
        ],
      });
      expect(result.isError).toBeFalsy();
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.displayed).toBe(true);
      expect(parsed.title).toBe('출동 유형별 비율');
    });

    it('should accept show_chart without title (폴백 동작 — 기존 호출 호환)', async () => {
      const result = await invokeTool(server, 'show_chart', {
        sql: 'SELECT 1',
        chartType: 'BAR',
        config: { xAxis: 'a', yAxis: ['b'] },
        columns: ['a', 'b'],
        rows: [{ a: 'x', b: 1 }],
      });
      expect(result.isError).toBeFalsy();
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.title).toBeUndefined();
    });

    it('should reject invalid chartType via Zod validation', async () => {
      const result = await invokeTool(server, 'show_chart', {
        sql: 'SELECT 1',
        chartType: 'INVALID_TYPE',
        config: { xAxis: 'x', yAxis: ['y'] },
        columns: ['x', 'y'],
        rows: [],
      });
      expect(result.isError).toBe(true);
    });
  });

  // --- tool registration ---
  it('all 13 analytics tools are registered in the MCP server', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const registeredTools = Object.keys((server.instance as any)._registeredTools);
    expect(registeredTools).toContain('execute_analytics_query');
    expect(registeredTools).toContain('create_saved_query');
    expect(registeredTools).toContain('list_saved_queries');
    expect(registeredTools).toContain('run_saved_query');
    expect(registeredTools).toContain('get_data_schema');
    expect(registeredTools).toContain('create_chart');
    expect(registeredTools).toContain('list_charts');
    expect(registeredTools).toContain('get_chart_data');
    expect(registeredTools).toContain('create_dashboard');
    expect(registeredTools).toContain('add_chart_to_dashboard');
    expect(registeredTools).toContain('list_dashboards');
    expect(registeredTools).toContain('get_dashboard_detail');
    expect(registeredTools).toContain('show_chart');
  });
});

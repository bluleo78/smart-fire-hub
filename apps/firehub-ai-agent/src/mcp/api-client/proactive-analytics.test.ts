import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import nock from 'nock';
import { FireHubApiClient } from '../api-client.js';

/**
 * proactive-api.ts / analytics-api.ts 커버리지 보강용 테스트.
 * 각 모듈의 모든 exported 메서드에 대해 happy-path HTTP 호출을 nock 으로 검증한다.
 * FireHubApiClient 를 거쳐 위임되므로, 위임 계층과 실제 API 모듈을 동시에 커버한다.
 */

const BASE_URL = 'http://localhost:8080/api/v1';
const TOKEN = 'test-token';
const USER_ID = 42;

describe('proactiveApi (via FireHubApiClient)', () => {
  let client: FireHubApiClient;

  beforeEach(() => {
    nock.cleanAll();
    client = new FireHubApiClient(BASE_URL, TOKEN, USER_ID);
  });

  afterEach(() => {
    nock.cleanAll();
  });

  it('listSmartJobs calls GET /proactive/jobs', async () => {
    const mock = [{ id: 1, name: 'job1' }];
    nock(BASE_URL).get('/proactive/jobs').reply(200, mock);
    const result = await client.listSmartJobs();
    expect(result).toEqual(mock);
  });

  it('createSmartJob calls POST /proactive/jobs', async () => {
    const body = { name: 'j', prompt: 'p', cronExpression: '0 9 * * *' };
    const mock = { id: 1, ...body };
    // config 누락 시에도 config 객체가 항상 주입되어야 한다 (#244).
    // WD-1480: 채널도 없으면 빈 객체가 아니라 기본 채널(CHAT)이 config.channels 로 들어간다.
    nock(BASE_URL)
      .post(
        '/proactive/jobs',
        (reqBody: Record<string, unknown>) =>
          reqBody.name === 'j' &&
          typeof reqBody.config === 'object' &&
          reqBody.config !== null &&
          JSON.stringify(reqBody.config) === JSON.stringify({ channels: ['CHAT'] }),
      )
      .reply(201, mock);
    const result = await client.createSmartJob(body);
    expect(result).toEqual(mock);
  });

  it('createSmartJob preserves explicit config when provided', async () => {
    const body = {
      name: 'j2',
      prompt: 'p',
      cronExpression: '0 9 * * *',
      config: { channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }] },
    };
    const mock = { id: 2, ...body };
    nock(BASE_URL)
      .post('/proactive/jobs', (reqBody: Record<string, unknown>) => {
        const cfg = reqBody.config as { channels?: unknown[] } | undefined;
        return cfg !== undefined && Array.isArray(cfg.channels) && cfg.channels.length === 1;
      })
      .reply(201, mock);
    const result = await client.createSmartJob(body);
    expect(result).toEqual(mock);
  });

  it('updateSmartJob calls PUT /proactive/jobs/:id', async () => {
    const mock = { id: 5, name: 'updated' };
    nock(BASE_URL)
      .put('/proactive/jobs/5', (reqBody: Record<string, unknown>) => reqBody.name === 'updated')
      .reply(200, mock);
    const result = await client.updateSmartJob(5, { name: 'updated' });
    expect(result).toEqual(mock);
  });

  // WD-192: 끄기만 하는 요청은 쓰기 권한 없이도 되는 전용 끄기 API 로 보낸다.
  it('updateSmartJob with only enabled=false calls POST /proactive/jobs/:id/disable', async () => {
    const scope = nock(BASE_URL).post('/proactive/jobs/5/disable').reply(204);
    const result = await client.updateSmartJob(5, { enabled: false });
    expect(result).toEqual({ id: 5, enabled: false, success: true });
    expect(scope.isDone()).toBe(true);
  });

  // 끄면서 다른 필드도 바꾸면 편집이므로 PUT 그대로(쓰기 권한 필요).
  it('updateSmartJob with enabled=false and other fields still calls PUT', async () => {
    const mock = { id: 5, name: 'x', enabled: false };
    nock(BASE_URL)
      .put('/proactive/jobs/5', (reqBody: Record<string, unknown>) => reqBody.enabled === false)
      .reply(200, mock);
    const result = await client.updateSmartJob(5, { name: 'x', enabled: false });
    expect(result).toEqual(mock);
  });

  it('deleteSmartJob calls DELETE /proactive/jobs/:id', async () => {
    nock(BASE_URL).delete('/proactive/jobs/7').reply(204);
    const result = await client.deleteSmartJob(7);
    expect(result).toEqual({ success: true });
  });

  it('executeSmartJob calls POST /proactive/jobs/:id/execute', async () => {
    const mock = { executionId: 123, status: 'RUNNING' };
    nock(BASE_URL).post('/proactive/jobs/9/execute').reply(200, mock);
    const result = await client.executeSmartJob(9);
    expect(result).toEqual(mock);
  });

  it('listReportTemplates calls GET /proactive/templates', async () => {
    const mock = [{ id: 1, name: 'tpl' }];
    nock(BASE_URL).get('/proactive/templates').reply(200, mock);
    const result = await client.listReportTemplates();
    expect(result).toEqual(mock);
  });

  // #632: page/size 쿼리 파라미터가 GET 요청에 그대로 실리는지 확인 (요약 응답 + 페이지네이션)
  it('listReportTemplates forwards page/size as query params', async () => {
    const mock = [{ id: 1, name: 'tpl', sectionCount: 2 }];
    nock(BASE_URL).get('/proactive/templates').query({ page: '1', size: '20' }).reply(200, mock);
    const result = await client.listReportTemplates({ page: 1, size: 20 });
    expect(result).toEqual(mock);
  });

  it('createReportTemplate calls POST /proactive/templates with flat payload (no structure wrapper) — #245', async () => {
    const body = {
      name: 'tpl',
      description: 'desc',
      style: 'concise',
      structure: {
        sections: [{ key: 's1', label: 'Section 1' }],
        output_format: 'markdown',
      },
    };
    const mock = { id: 1, name: 'tpl' };
    // 백엔드 CreateReportTemplateRequest는 sections를 최상위로 받는다. structure 래퍼와 output_format은 전송되면 안 된다.
    nock(BASE_URL)
      .post('/proactive/templates', (reqBody: Record<string, unknown>) => {
        const sections = reqBody.sections as Array<Record<string, unknown>> | undefined;
        return (
          reqBody.name === 'tpl' &&
          reqBody.description === 'desc' &&
          reqBody.style === 'concise' &&
          Array.isArray(sections) &&
          sections[0]?.key === 's1' &&
          reqBody.structure === undefined &&
          reqBody.output_format === undefined
        );
      })
      .reply(201, mock);
    const result = await client.createReportTemplate(body);
    expect(result).toEqual(mock);
  });

  it('createReportTemplate forwards sections.instruction to backend — #248', async () => {
    // #248 회귀 방지: tool_use input의 instruction이 백엔드까지 보존되어야 한다.
    const body = {
      name: '247-검증양식',
      structure: {
        sections: [
          { key: 'summary', label: '요약', type: 'text', required: true, instruction: '분석 대상의 전반적인 현황을 3~5문장으로 요약' },
          { key: 'result', label: '결과', type: 'text', required: true, instruction: '분석 결과를 항목별로 구체적으로 서술' },
        ],
        output_format: 'markdown',
      },
    };
    nock(BASE_URL)
      .post('/proactive/templates', (reqBody: Record<string, unknown>) => {
        const sections = reqBody.sections as Array<Record<string, unknown>> | undefined;
        return (
          Array.isArray(sections) &&
          sections.length === 2 &&
          sections[0]?.instruction === '분석 대상의 전반적인 현황을 3~5문장으로 요약' &&
          sections[1]?.instruction === '분석 결과를 항목별로 구체적으로 서술'
        );
      })
      .reply(201, { id: 16 });
    const result = await client.createReportTemplate(body);
    expect(result).toEqual({ id: 16 });
  });

  it('updateReportTemplate forwards sections.instruction to backend — #248', async () => {
    nock(BASE_URL)
      .put('/proactive/templates/7', (reqBody: Record<string, unknown>) => {
        const sections = reqBody.sections as Array<Record<string, unknown>> | undefined;
        return (
          Array.isArray(sections) &&
          sections[0]?.instruction === '핵심 지표를 표로 정리'
        );
      })
      .reply(200, { id: 7 });
    const result = await client.updateReportTemplate(7, {
      structure: {
        sections: [{ key: 'metrics', label: '지표', type: 'table', instruction: '핵심 지표를 표로 정리' }],
        output_format: 'markdown',
      },
    });
    expect(result).toEqual({ id: 7 });
  });

  it('createSmartJobWithTemplate creates template then job', async () => {
    const template = { id: 77, name: 'auto-tpl' };
    const job = { id: 88, name: 'auto-job', templateId: 77 };
    // 백엔드는 sections를 최상위로 받으므로 createSmartJobWithTemplate도 flat 페이로드를 보내야 한다. (#245)
    nock(BASE_URL)
      .post('/proactive/templates', (reqBody: Record<string, unknown>) => {
        const sections = reqBody.sections as Array<Record<string, unknown>> | undefined;
        return (
          reqBody.name === 'auto-tpl' &&
          Array.isArray(sections) &&
          sections[0]?.key === 's1' &&
          reqBody.structure === undefined
        );
      })
      .reply(201, template);
    nock(BASE_URL)
      .post('/proactive/jobs', (reqBody: Record<string, unknown>) => reqBody.templateId === 77)
      .reply(201, job);

    const result = (await client.createSmartJobWithTemplate({
      name: 'auto-job',
      prompt: 'do something',
      templateName: 'auto-tpl',
      templateStructure: {
        sections: [{ key: 's1', label: 'Section 1' }],
        output_format: 'markdown',
      },
    })) as { template: typeof template; job: typeof job };

    expect(result.template).toEqual(template);
    expect(result.job).toEqual(job);
  });

  it('createSmartJobWithTemplate with cronExpression keeps enabled unspecified', async () => {
    const template = { id: 1 };
    const job = { id: 2 };
    nock(BASE_URL).post('/proactive/templates').reply(201, template);
    // cronExpression 지정 시 enabled 필드는 payload 에 포함되지 않아야 한다
    nock(BASE_URL)
      .post('/proactive/jobs', (reqBody: Record<string, unknown>) => {
        return reqBody.cronExpression === '*/5 * * * *' && reqBody.enabled === undefined;
      })
      .reply(201, job);

    await client.createSmartJobWithTemplate({
      name: 'n',
      prompt: 'p',
      cronExpression: '*/5 * * * *',
      channels: ['EMAIL'],
      templateName: 't',
      templateStructure: {
        sections: [{ key: 'k', label: 'l' }],
        output_format: 'markdown',
      },
      templateStyle: 'concise',
    });
  });

  // WD-824 — 작업 이름에서 만든 자동 양식 이름이 겹치면(작업을 지워도 양식은 남는다) 번호를 붙여 다시 시도한다.
  const dupBody = {
    status: 409,
    error: 'Conflict',
    code: 'DUPLICATE_NAME',
    message: '이미 있는 리포트 양식 이름입니다.',
  };
  const smartJobArgs = {
    name: 'n',
    prompt: 'p',
    templateName: 'n 양식',
    templateStructure: { sections: [{ key: 'k', label: 'l' }], output_format: 'markdown' },
  };

  it('createSmartJobWithTemplate retries the template with a numbered name on 409 DUPLICATE_NAME (WD-824)', async () => {
    const names: string[] = [];
    nock(BASE_URL)
      .post('/proactive/templates', (b: Record<string, unknown>) => {
        names.push(b.name as string);
        return true;
      })
      .times(2)
      .reply(function () {
        return names.length === 1 ? [409, dupBody] : [201, { id: 70 }];
      });
    const jobScope = nock(BASE_URL).post('/proactive/jobs', (b: Record<string, unknown>) => b.templateId === 70).reply(201, { id: 9 });

    const result = (await client.createSmartJobWithTemplate(smartJobArgs)) as { job: { id: number } };

    expect(names).toEqual(['n 양식', 'n 양식 (2)']);
    expect(result.job.id).toBe(9);
    expect(jobScope.isDone()).toBe(true);
  });

  it('createSmartJobWithTemplate does not retry non-duplicate template errors (WD-824)', async () => {
    let calls = 0;
    nock(BASE_URL)
      .post('/proactive/templates', () => {
        calls += 1;
        return true;
      })
      .reply(400, { message: 'bad sections' });

    await expect(client.createSmartJobWithTemplate(smartJobArgs)).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('createSmartJobWithTemplate gives up after 20 duplicate attempts (WD-824)', async () => {
    let calls = 0;
    nock(BASE_URL)
      .post('/proactive/templates', () => {
        calls += 1;
        return true;
      })
      .times(25)
      .reply(409, dupBody);

    await expect(client.createSmartJobWithTemplate(smartJobArgs)).rejects.toThrow();
    expect(calls).toBe(20);
  });

  it('createSmartJobWithTemplate rolls back (deletes) the template when job creation fails (#603)', async () => {
    const template = { id: 55, name: 'orphan-candidate' };
    nock(BASE_URL).post('/proactive/templates').reply(201, template);
    // 2단계(작업 생성)가 400으로 실패하는 상황을 재현 — 미지원 채널 등
    nock(BASE_URL)
      .post('/proactive/jobs')
      .reply(400, { message: '지원하지 않는 전달 채널입니다: SMS (지원 채널: EMAIL, CHAT, WEBHOOK)' });
    // 보상 트랜잭션: 방금 생성한 템플릿(id=55)이 삭제되어야 한다
    const deleteScope = nock(BASE_URL).delete('/proactive/templates/55').reply(204);

    await expect(
      client.createSmartJobWithTemplate({
        name: 'n',
        prompt: 'p',
        templateName: 't',
        templateStructure: {
          sections: [{ key: 'k', label: 'l' }],
          output_format: 'markdown',
        },
      }),
    ).rejects.toThrow();

    expect(deleteScope.isDone()).toBe(true);
  });

  it('createSmartJobWithTemplate still throws the original error even if rollback delete itself fails', async () => {
    const template = { id: 56 };
    nock(BASE_URL).post('/proactive/templates').reply(201, template);
    nock(BASE_URL).post('/proactive/jobs').reply(400, { message: 'job creation failed' });
    // 롤백 삭제 자체가 실패하는 경우에도 원래 에러가 그대로 전파되어야 한다
    nock(BASE_URL).delete('/proactive/templates/56').reply(500);

    await expect(
      client.createSmartJobWithTemplate({
        name: 'n',
        prompt: 'p',
        templateName: 't',
        templateStructure: {
          sections: [{ key: 'k', label: 'l' }],
          output_format: 'markdown',
        },
      }),
    ).rejects.toThrow(/job creation failed|400/);
  });

  it('getReportTemplate calls GET /proactive/templates/:id', async () => {
    const mock = { id: 3, name: 'tpl' };
    nock(BASE_URL).get('/proactive/templates/3').reply(200, mock);
    const result = await client.getReportTemplate(3);
    expect(result).toEqual(mock);
  });

  it('updateReportTemplate calls PUT /proactive/templates/:id', async () => {
    const mock = { id: 3, name: 'renamed' };
    nock(BASE_URL)
      .put('/proactive/templates/3', (reqBody: Record<string, unknown>) => reqBody.name === 'renamed')
      .reply(200, mock);
    const result = await client.updateReportTemplate(3, { name: 'renamed' });
    expect(result).toEqual(mock);
  });

  it('updateReportTemplate flattens structure.sections into top-level sections — #245', async () => {
    const mock = { id: 5, name: 'tpl' };
    nock(BASE_URL)
      .put('/proactive/templates/5', (reqBody: Record<string, unknown>) => {
        const sections = reqBody.sections as Array<Record<string, unknown>> | undefined;
        return (
          reqBody.name === 'tpl' &&
          Array.isArray(sections) &&
          sections[0]?.key === 'summary' &&
          reqBody.structure === undefined &&
          reqBody.output_format === undefined
        );
      })
      .reply(200, mock);
    const result = await client.updateReportTemplate(5, {
      name: 'tpl',
      structure: {
        sections: [{ key: 'summary', label: '요약' }],
        output_format: 'markdown',
      },
    });
    expect(result).toEqual(mock);
  });

  it('deleteReportTemplate calls DELETE /proactive/templates/:id', async () => {
    nock(BASE_URL).delete('/proactive/templates/3').reply(204);
    const result = await client.deleteReportTemplate(3);
    expect(result).toEqual({ success: true });
  });

  it('listJobExecutions calls GET /proactive/jobs/:jobId/executions with params', async () => {
    const mock = [{ id: 1, status: 'SUCCESS' }];
    nock(BASE_URL)
      .get('/proactive/jobs/5/executions')
      .query({ limit: '10', offset: '0' })
      .reply(200, mock);
    const result = await client.listJobExecutions(5, { limit: 10, offset: 0 });
    expect(result).toEqual(mock);
  });

  it('getExecution calls GET /proactive/jobs/:jobId/executions/:executionId', async () => {
    const mock = { id: 42, status: 'SUCCESS' };
    nock(BASE_URL).get('/proactive/jobs/5/executions/42').reply(200, mock);
    const result = await client.getExecution(5, 42);
    expect(result).toEqual(mock);
  });
});

describe('analyticsApi (via FireHubApiClient)', () => {
  let client: FireHubApiClient;

  beforeEach(() => {
    nock.cleanAll();
    client = new FireHubApiClient(BASE_URL, TOKEN, USER_ID);
  });

  afterEach(() => {
    nock.cleanAll();
  });

  it('executeAnalyticsQuery calls POST /analytics/queries/execute', async () => {
    const mock = {
      queryType: 'SELECT',
      columns: ['id'],
      rows: [{ id: 1 }],
      affectedRows: 0,
      executionTimeMs: 5,
      totalRows: 1,
      truncated: false,
      error: null,
    };
    nock(BASE_URL)
      .post('/analytics/queries/execute', (body: Record<string, unknown>) => {
        return body.sql === 'SELECT 1' && body.maxRows === 100 && body.readOnly === true;
      })
      .reply(200, mock);
    const result = await client.executeAnalyticsQuery('SELECT 1', 100);
    expect(result).toEqual(mock);
  });

  it('createSavedQuery calls POST /analytics/queries', async () => {
    const body = { name: 'q', sqlText: 'SELECT 1' };
    const mock = { id: 1, ...body };
    nock(BASE_URL)
      .post('/analytics/queries', (reqBody: Record<string, unknown>) => reqBody.name === 'q')
      .reply(201, mock);
    const result = await client.createSavedQuery(body);
    expect(result).toMatchObject({ id: 1, name: 'q' });
  });

  it('listSavedQueries calls GET /analytics/queries with search params', async () => {
    const mock = { content: [], totalElements: 0, totalPages: 0, number: 0, size: 20 };
    nock(BASE_URL)
      .get('/analytics/queries')
      .query({ search: 'foo', folder: 'bar' })
      .reply(200, mock);
    const result = await client.listSavedQueries({ search: 'foo', folder: 'bar' });
    expect(result).toEqual(mock);
  });

  it('executeSavedQuery calls POST /analytics/queries/:id/execute', async () => {
    const mock = {
      queryType: 'SELECT',
      columns: [],
      rows: [],
      affectedRows: 0,
      executionTimeMs: 1,
      totalRows: 0,
      truncated: false,
      error: null,
    };
    nock(BASE_URL)
      .post('/analytics/queries/5/execute', (body: Record<string, unknown>) => body.readOnly === true)
      .reply(200, mock);
    const result = await client.executeSavedQuery(5);
    expect(result).toEqual(mock);
  });

  it('getDataSchema calls GET /analytics/queries/schema', async () => {
    const mock = { tables: [] };
    nock(BASE_URL).get('/analytics/queries/schema').reply(200, mock);
    const result = await client.getDataSchema();
    expect(result).toEqual(mock);
  });

  // refs #267 — datasetIds 배열을 콤마 join 으로 직렬화해야 한다. axios params 기본 직렬화는
  // 배열을 `datasetIds=1&datasetIds=2` 로 펴므로, analytics-api 가 명시적으로 `.join(',')` 변환해
  // 백엔드 Spring `@RequestParam List<Long>` 의 콤마 구분 단일 파라미터 컨벤션과 정렬된다.
  it('getDataSchema with single datasetId serializes as ?datasetIds=11', async () => {
    nock(BASE_URL)
      .get('/analytics/queries/schema')
      .query({ datasetIds: '11' })
      .reply(200, { tables: [] });
    await client.getDataSchema([11]);
    expect(nock.isDone()).toBe(true);
  });

  it('getDataSchema with multiple datasetIds serializes as ?datasetIds=11,7', async () => {
    nock(BASE_URL)
      .get('/analytics/queries/schema')
      .query({ datasetIds: '11,7' })
      .reply(200, { tables: [] });
    await client.getDataSchema([11, 7]);
    expect(nock.isDone()).toBe(true);
  });

  it('createChart calls POST /analytics/charts', async () => {
    const body = {
      name: 'c',
      savedQueryId: 1,
      chartType: 'BAR' as const,
      config: { xAxis: 'x', yAxis: ['y'] },
    };
    const mock = { id: 1, ...body };
    nock(BASE_URL)
      .post('/analytics/charts', (reqBody: Record<string, unknown>) => reqBody.name === 'c')
      .reply(201, mock);
    const result = await client.createChart(body);
    expect(result).toMatchObject({ id: 1, name: 'c' });
  });

  it('listCharts calls GET /analytics/charts', async () => {
    const mock = { content: [], totalElements: 0, totalPages: 0, number: 0, size: 20 };
    nock(BASE_URL).get('/analytics/charts').query({ search: 'foo' }).reply(200, mock);
    const result = await client.listCharts({ search: 'foo' });
    expect(result).toEqual(mock);
  });

  it('getChartData calls GET /analytics/charts/:id/data', async () => {
    const mock = {
      chart: { id: 1 },
      queryResult: { columns: [], rows: [] },
    };
    nock(BASE_URL).get('/analytics/charts/1/data').reply(200, mock);
    const result = await client.getChartData(1);
    expect(result).toEqual(mock);
  });

  it('createDashboard calls POST /analytics/dashboards', async () => {
    const body = { name: 'd' };
    const mock = { id: 1, ...body };
    nock(BASE_URL)
      .post('/analytics/dashboards', (reqBody: Record<string, unknown>) => reqBody.name === 'd')
      .reply(201, mock);
    const result = await client.createDashboard(body);
    expect(result).toMatchObject({ id: 1, name: 'd' });
  });

  it('listDashboards calls GET /analytics/dashboards', async () => {
    const mock = { content: [], totalElements: 0, totalPages: 0, number: 0, size: 20 };
    nock(BASE_URL).get('/analytics/dashboards').reply(200, mock);
    const result = await client.listDashboards();
    expect(result).toEqual(mock);
  });

  it('addDashboardWidget calls POST /analytics/dashboards/:id/widgets', async () => {
    const body = { chartId: 1, positionX: 0, positionY: 0, width: 4, height: 3 };
    const mock = { id: 10, dashboardId: 2, ...body };
    nock(BASE_URL)
      .post(
        '/analytics/dashboards/2/widgets',
        (reqBody: Record<string, unknown>) => reqBody.chartId === 1,
      )
      .reply(201, mock);
    const result = await client.addDashboardWidget(2, body);
    expect(result).toMatchObject({ id: 10, chartId: 1 });
  });
});

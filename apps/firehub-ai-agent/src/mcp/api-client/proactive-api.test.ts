import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import nock from 'nock';

import { FireHubApiClient } from '../api-client.js';
import { numberedTemplateName } from './proactive-api.js';

const BASE_URL = 'http://localhost:8080/api/v1';
const TOKEN = 'test-token';
const USER_ID = 42;

/** 자동 양식 이름 번호 후보(WD-824) — 웹 numberedGoalTemplateName 과 같은 모양이어야 한다. */
describe('numberedTemplateName', () => {
  it('1번째는 그대로, 2번째부터 번호를 붙인다', () => {
    expect(numberedTemplateName('A 양식', 1)).toBe('A 양식');
    expect(numberedTemplateName('A 양식', 2)).toBe('A 양식 (2)');
  });

  it('긴 이름은 이름 쪽을 잘라 「양식」 꼬리를 지킨다', () => {
    const name = numberedTemplateName(`${'가'.repeat(199)} 양식`, 2);
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name.endsWith(' 양식 (2)')).toBe(true);
  });

  // 서버 @Size(max=200)는 UTF-16 단위로 센다(WD-699). 이모지 1개는 2단위라 코드 포인트 기준으로 자르면 400 이 난다.
  it('100개 이모지 작업 이름도 UTF-16 200 안에 들고 마지막 이모지가 온전하다', () => {
    const name = numberedTemplateName(`${'😀'.repeat(100)} 양식`, 1);
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name.endsWith(' 양식')).toBe(true);
    const lastBeforeTail = name.charCodeAt(name.length - ' 양식'.length - 1);
    expect(lastBeforeTail >= 0xdc00 && lastBeforeTail <= 0xdfff).toBe(true);
  });

  it('100개 이모지 작업 이름의 2회차도 UTF-16 200 안에 들고 번호 꼬리를 지킨다', () => {
    const name = numberedTemplateName(`${'😀'.repeat(100)} 양식`, 2);
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name.endsWith(' 양식 (2)')).toBe(true);
  });

  it('자르는 자리가 이모지 쌍 가운데면 high surrogate 를 떼어 쌍을 가르지 않는다', () => {
    // 이름 쪽 방 193단위(200 - ' 양식 (2)' 7단위)에서 끝 단위가 high surrogate 이므로 한 단위 더 줄여 96개만 남긴다.
    const name = numberedTemplateName(`${'😀'.repeat(250)} 양식`, 2);
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name).toBe(`${'😀'.repeat(96)} 양식 (2)`);
  });

  it('자르는 자리의 공백은 지운다', () => {
    expect(numberedTemplateName(`${'a'.repeat(190)}${' '.repeat(9)} 양식`, 2)).toBe(`${'a'.repeat(190)} 양식 (2)`);
  });
});

/** createSmartJobWithTemplate 공개 메서드 경로에서도 양식 이름 길이가 서버 한도 안인지 확인한다(WD-834). */
describe('createSmartJobWithTemplate 양식 이름 길이 (WD-834)', () => {
  let client: FireHubApiClient;

  beforeEach(() => {
    nock.cleanAll();
    client = new FireHubApiClient(BASE_URL, TOKEN, USER_ID);
  });

  afterEach(() => {
    nock.cleanAll();
  });

  it('100개 이모지 작업 이름으로 만든 양식 POST 본문 name 은 UTF-16 200 이하다', async () => {
    const sentNames: string[] = [];
    // 본문 name 을 캡처만 하고 통과시킨다 — 길이 검증은 테스트 본문에서 한다.
    nock(BASE_URL)
      .post('/proactive/templates', (b: Record<string, unknown>) => {
        sentNames.push(b.name as string);
        return true;
      })
      .reply(201, { id: 3 });
    nock(BASE_URL).post('/proactive/jobs').reply(201, { id: 4 });

    await client.createSmartJobWithTemplate({
      name: 'n',
      prompt: 'p',
      templateName: `${'😀'.repeat(100)} 양식`,
      templateStructure: { sections: [{ key: 'k', label: 'l' }], output_format: 'markdown' },
    });

    expect(sentNames).toHaveLength(1);
    expect(sentNames[0].length).toBeLessThanOrEqual(200);
    expect(sentNames[0].endsWith(' 양식')).toBe(true);
  });
});

/** 자동 양식 이름이 남은 양식 이름을 건너뛰고, 소진되면 할 일을 안내한다(WD-837). */
describe('createSmartJobWithTemplate 자동 양식 이름 건너뛰기·소진 안내 (WD-837)', () => {
  let client: FireHubApiClient;
  const dupBody = { status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message: '이미 있는 이름' };
  const args = {
    name: 'n',
    prompt: 'p',
    templateName: 'X 양식',
    templateStructure: { sections: [{ key: 'k', label: 'l' }], output_format: 'markdown' },
  };
  /** 「X 양식」, 「X 양식 (2)」 … 「X 양식 (count)」 */
  const existingNames = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ name: i === 0 ? 'X 양식' : `X 양식 (${i + 1})` }));

  beforeEach(() => {
    nock.cleanAll();
    client = new FireHubApiClient(BASE_URL, TOKEN, USER_ID);
  });

  afterEach(() => {
    nock.cleanAll();
  });

  it('첫 409 뒤 목록을 한 번 읽어 남은 이름을 건너뛰고 비어 있는 번호로 만든다', async () => {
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
    const listScope = nock(BASE_URL)
      .get('/proactive/templates')
      .query({ page: '0', size: '200' })
      .reply(200, existingNames(20));
    nock(BASE_URL).post('/proactive/jobs').reply(201, { id: 9 });

    await client.createSmartJobWithTemplate(args);

    expect(names).toEqual(['X 양식', 'X 양식 (21)']);
    expect(listScope.isDone()).toBe(true);
  });

  it('목록 읽기가 실패하면(page 0 실패 포함) 빈 목록으로 순차 재시도하다 20번째에 소진 안내를 던진다', async () => {
    let calls = 0;
    nock(BASE_URL)
      .post('/proactive/templates', () => {
        calls += 1;
        return true;
      })
      .times(25)
      .reply(409, dupBody);
    nock(BASE_URL).get('/proactive/templates').query(true).reply(500, { message: 'boom' });

    await expect(client.createSmartJobWithTemplate(args)).rejects.toThrow(
      '자동 양식 이름을 정하지 못했습니다. 쓰지 않는 「X 양식」 양식을 지우거나 작업 이름을 바꾼 뒤 다시 만들어 주세요.',
    );
    expect(calls).toBe(20);
  });

  it('겹치지 않으면 목록을 읽지 않는다', async () => {
    nock(BASE_URL).post('/proactive/templates').reply(201, { id: 3 });
    nock(BASE_URL).post('/proactive/jobs').reply(201, { id: 4 });
    const listScope = nock(BASE_URL).get('/proactive/templates').query(true).reply(200, []);

    await client.createSmartJobWithTemplate(args);

    expect(listScope.isDone()).toBe(false);
  });
});

/** 양식 이름 읽기가 부분 실패에 읽은 이름을 지키고, 경계 뒤 빈 페이지를 읽지 않는다(WD-842). */
describe('양식 이름 읽기 부분 실패·경계 (WD-842)', () => {
  let client: FireHubApiClient;
  const dupBody = { status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message: '이미 있는 이름' };
  const args = {
    name: 'n',
    prompt: 'p',
    templateName: 'X 양식',
    templateStructure: { sections: [{ key: 'k', label: 'l' }], output_format: 'markdown' },
  };
  /** 「X 양식」(from=1), 「X 양식 (2)」 … 「X 양식 (to)」 */
  const namesRange = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => {
      const n = from + i;
      return { name: n === 1 ? 'X 양식' : `X 양식 (${n})` };
    });
  /** 첫 POST 409, 둘째 201 — 실제 보낸 이름을 sent 에 기록한다. */
  const mockCreate = (sent: string[]) => {
    nock(BASE_URL)
      .post('/proactive/templates', (b: Record<string, unknown>) => {
        sent.push(b.name as string);
        return true;
      })
      .times(2)
      .reply(function () {
        return sent.length === 1 ? [409, dupBody] : [201, { id: 70 }];
      });
    nock(BASE_URL).post('/proactive/jobs').reply(201, { id: 9 });
  };
  const listPage = (page: number) =>
    nock(BASE_URL).get('/proactive/templates').query({ page: String(page), size: '200' });

  beforeEach(() => {
    nock.cleanAll();
    client = new FireHubApiClient(BASE_URL, TOKEN, USER_ID);
  });

  afterEach(() => {
    nock.cleanAll();
  });

  it('201건이면 목록 요청은 2건이다', async () => {
    const sent: string[] = [];
    mockCreate(sent);
    listPage(0).reply(200, namesRange(1, 200));
    listPage(1).reply(200, namesRange(201, 201));
    const page2 = listPage(2).reply(200, []);

    await client.createSmartJobWithTemplate(args);

    expect(sent).toEqual(['X 양식', 'X 양식 (202)']);
    expect(page2.isDone()).toBe(false);
  });

  it('page 1 이 실패해도 page 0 이름으로 번호를 고른다', async () => {
    const sent: string[] = [];
    mockCreate(sent);
    listPage(0).reply(200, namesRange(1, 200));
    listPage(1).reply(500, { message: 'boom' });

    await client.createSmartJobWithTemplate(args);

    expect(sent).toEqual(['X 양식', 'X 양식 (201)']);
  });

  it('병렬 묶음에서 한 페이지가 실패해도 묶음의 나머지 페이지 이름으로 번호를 고른다', async () => {
    const sent: string[] = [];
    mockCreate(sent);
    listPage(0).reply(200, namesRange(1, 200));
    listPage(1).reply(200, namesRange(201, 400));
    listPage(2).reply(500, { message: 'boom' });
    // page 3 은 401~600 — 실패한 page 2 를 건너뛰고 page 3 이름이 반영돼야 601 이 고른다
    listPage(3).reply(200, namesRange(401, 600));
    for (const p of [4, 5]) {
      listPage(p).reply(200, Array.from({ length: 200 }, (_, i) => ({ name: `Y-${p}-${i}` })));
    }
    const page6 = listPage(6).reply(200, []);

    await client.createSmartJobWithTemplate(args);

    expect(sent).toEqual(['X 양식', 'X 양식 (601)']);
    expect(page6.isDone()).toBe(false);
  });

  it('짧은 페이지 뒤 페이지가 실패해도 짧은 페이지까지 이름으로 번호를 고른다', async () => {
    const sent: string[] = [];
    mockCreate(sent);
    listPage(0).reply(200, namesRange(1, 200));
    listPage(1).reply(200, namesRange(201, 400));
    listPage(2).reply(200, namesRange(401, 430));
    listPage(3).reply(500, { message: 'boom' });

    await client.createSmartJobWithTemplate(args);

    expect(sent).toEqual(['X 양식', 'X 양식 (431)']);
  });
});

/**
 * 스마트 작업 도구의 channels 인자 저장 위치(WD-1480).
 * 서버 요청 DTO 에는 최상위 channels 칸이 없어 그대로 보내면 버려지고 config 가 {} 로 저장된다 —
 * 도구가 channels 를 config.channels 로 옮겨 보내는지 요청 본문을 캡처해 확인한다.
 */
describe('createSmartJob·updateSmartJob channels → config.channels (WD-1480)', () => {
  let client: FireHubApiClient;
  const base = { name: 'J', prompt: 'p', cronExpression: '0 9 * * *' };

  beforeEach(() => {
    nock.cleanAll();
    client = new FireHubApiClient(BASE_URL, TOKEN, USER_ID);
  });

  afterEach(() => {
    nock.cleanAll();
  });

  /** 지정한 메서드·경로의 요청 본문을 캡처하는 nock 인터셉터를 건다. */
  function capture(method: 'post' | 'put', path: string, reply: object = { id: 1 }) {
    const holder: { body?: Record<string, unknown> } = {};
    nock(BASE_URL)[method](path, (b: Record<string, unknown>) => {
      holder.body = b;
      return true;
    }).reply(200, reply);
    return holder;
  }

  it('createSmartJob 은 channels ["EMAIL"] 을 config.channels 로 보내고 최상위 channels 는 보내지 않는다', async () => {
    const sent = capture('post', '/proactive/jobs');
    await client.createSmartJob({ ...base, channels: ['EMAIL'] });
    expect((sent.body?.config as Record<string, unknown>).channels).toEqual(['EMAIL']);
    expect('channels' in (sent.body ?? {})).toBe(false);
  });

  it('createSmartJob 은 channels 도 config.channels 도 없으면 ["CHAT"] 을 넣는다', async () => {
    const sent = capture('post', '/proactive/jobs');
    await client.createSmartJob({ ...base });
    expect(sent.body?.config).toEqual({ channels: ['CHAT'] });
  });

  it('createSmartJob 은 config.channels 가 이미 있으면 그것을 쓴다', async () => {
    const sent = capture('post', '/proactive/jobs');
    await client.createSmartJob({
      ...base,
      channels: ['EMAIL'],
      config: { channels: [{ type: 'WEBHOOK' }] },
    });
    expect((sent.body?.config as Record<string, unknown>).channels).toEqual([{ type: 'WEBHOOK' }]);
    expect('channels' in (sent.body ?? {})).toBe(false);
  });

  it('createSmartJob 은 다른 config 키를 보존한다', async () => {
    const sent = capture('post', '/proactive/jobs');
    await client.createSmartJob({ ...base, channels: ['EMAIL'], config: { advanced: true } });
    expect(sent.body?.config).toEqual({ advanced: true, channels: ['EMAIL'] });
  });

  it('updateSmartJob 은 channels 만 오면 GET 으로 읽은 기존 config 에 channels 만 바꿔 PUT 한다', async () => {
    nock(BASE_URL)
      .get('/proactive/jobs/7')
      .reply(200, { id: 7, config: { anomaly: { enabled: true }, channels: ['CHAT'] } });
    const sent = capture('put', '/proactive/jobs/7', { id: 7 });
    await client.updateSmartJob(7, { channels: ['EMAIL'] });
    expect(sent.body?.config).toEqual({ anomaly: { enabled: true }, channels: ['EMAIL'] });
    expect('channels' in (sent.body ?? {})).toBe(false);
  });

  /** GET 으로 기존 config 를 돌려주고, channels 만 바꾼 PUT 이 보낸 config 를 돌려준다. */
  async function putAfterGet(existingConfig: unknown, channels: string[]) {
    nock(BASE_URL).get('/proactive/jobs/7').reply(200, { id: 7, config: existingConfig });
    const sent = capture('put', '/proactive/jobs/7', { id: 7 });
    await client.updateSmartJob(7, { channels });
    return sent.body?.config;
  }

  /** 웹 편집기가 저장하는 객체형 channels(수신자·첨부·알 수 없는 키 포함) 예시. */
  const objectChannels = () => [
    { type: 'EMAIL', recipientEmails: ['boss@x.com'], attachPdf: true, futureKey: { a: 1 } },
    { type: 'CHAT', recipientUserIds: [5, 6] },
  ];
  const chatObj = { type: 'CHAT', recipientUserIds: [5, 6] };
  const emailObj = {
    type: 'EMAIL',
    recipientEmails: ['boss@x.com'],
    attachPdf: true,
    futureKey: { a: 1 },
  };

  // 기존 config → 새 channels → 기대 config. 합치기 규칙(type 별 유지·제거·추가, 형식 통일)을 한 표로 고정한다.
  it.each<[string, unknown, string[], unknown]>([
    [
      '객체형 기존 channels 를 type 별로 유지한다(수신자·첨부·알 수 없는 키 보존, 새 목록 순서)',
      { channels: objectChannels() },
      ['CHAT', 'EMAIL'],
      { channels: [chatObj, emailObj] },
    ],
    [
      '새 목록에 없는 type 의 객체를 뺀다',
      { channels: objectChannels() },
      ['CHAT'],
      { channels: [chatObj] },
    ],
    [
      '기존이 객체 목록이면 새 type 을 {type} 객체로 붙이고 문자열을 섞지 않는다',
      { channels: objectChannels() },
      ['CHAT', 'WEBHOOK'],
      { channels: [chatObj, { type: 'WEBHOOK' }] },
    ],
    [
      '기존이 객체·문자열 혼합이어도 객체 목록으로 통일한다',
      { channels: ['CHAT', { type: 'EMAIL', attachPdf: true }] },
      ['CHAT', 'EMAIL'],
      { channels: [{ type: 'CHAT' }, { type: 'EMAIL', attachPdf: true }] },
    ],
    [
      '기존이 문자열 목록이면 결과도 문자열 목록이다',
      { channels: ['CHAT', 'EMAIL'] },
      ['EMAIL', 'WEBHOOK'],
      { channels: ['EMAIL', 'WEBHOOK'] },
    ],
    [
      '기존 channels 가 배열이 아니면 새 문자열 목록을 그대로 쓴다',
      { advanced: true, channels: 'CHAT' },
      ['EMAIL'],
      { advanced: true, channels: ['EMAIL'] },
    ],
    [
      'type 없는 기존 항목뿐이면 기존을 무시하고 새 목록을 그대로 쓴다',
      { channels: [{ foo: 1 }, { type: 3 }] },
      ['EMAIL', 'CHAT'],
      { channels: ['EMAIL', 'CHAT'] },
    ],
    [
      '새 channels 의 중복 type 은 한 번만 넣는다(객체 목록일 때 문자열 항목은 객체로 통일)',
      { channels: ['CHAT', { type: 'EMAIL', recipientEmails: ['a@x.com'] }] },
      ['EMAIL', 'EMAIL', 'CHAT'],
      { channels: [{ type: 'EMAIL', recipientEmails: ['a@x.com'] }, { type: 'CHAT' }] },
    ],
    [
      '옛 소문자·공백 type 도 같은 type 으로 봐 수신자 설정을 지키고, 유지하는 항목의 type 은 정식 이름으로 보낸다',
      { channels: [{ type: ' email', recipientEmails: ['a@x.com'] }] },
      ['EMAIL'],
      { channels: [{ type: 'EMAIL', recipientEmails: ['a@x.com'] }] },
    ],
    [
      '같은 type 이 여럿이면(url 이 다른 WEBHOOK 둘) 남는 type 의 항목을 모두 유지한다',
      {
        channels: [
          { type: 'WEBHOOK', url: 'https://a.example/hook' },
          { type: 'CHAT' },
          { type: 'webhook', url: 'https://b.example/hook' },
        ],
      },
      ['WEBHOOK', 'EMAIL'],
      {
        channels: [
          { type: 'WEBHOOK', url: 'https://a.example/hook' },
          { type: 'WEBHOOK', url: 'https://b.example/hook' },
          { type: 'EMAIL' },
        ],
      },
    ],
    [
      '같은 type 이 문자열과 객체로 겹치면 설정이 든 객체를 남긴다',
      { channels: ['CHAT', { type: 'CHAT', recipientUserIds: [5] }] },
      ['CHAT'],
      { channels: [{ type: 'CHAT', recipientUserIds: [5] }] },
    ],
    ['기존 config 가 null 이어도 {channels} 로 저장한다', null, ['EMAIL'], { channels: ['EMAIL'] }],
  ])('updateSmartJob 은 %s', async (_name, existing, channels, expected) => {
    expect(await putAfterGet(existing, channels)).toEqual(expected);
  });

  it('updateSmartJob 은 GET 응답의 updatedAt 을 expectedUpdatedAt 으로 보낸다(낙관적 잠금)', async () => {
    nock(BASE_URL)
      .get('/proactive/jobs/7')
      .reply(200, { id: 7, updatedAt: '2026-12-12T06:34:58.292037', config: { channels: ['CHAT'] } });
    const sent = capture('put', '/proactive/jobs/7', { id: 7 });
    await client.updateSmartJob(7, { channels: ['EMAIL'] });
    expect(sent.body?.expectedUpdatedAt).toBe('2026-12-12T06:34:58.292037');
  });

  it('updateSmartJob 은 호출자가 준 expectedUpdatedAt 을 GET 응답 값보다 우선한다', async () => {
    nock(BASE_URL)
      .get('/proactive/jobs/7')
      .reply(200, { id: 7, updatedAt: '2026-12-12T06:34:58', config: {} });
    const sent = capture('put', '/proactive/jobs/7', { id: 7 });
    await client.updateSmartJob(7, { channels: ['EMAIL'], expectedUpdatedAt: '2026-12-12T01:00:00' });
    expect(sent.body?.expectedUpdatedAt).toBe('2026-12-12T01:00:00');
  });

  it('updateSmartJob 은 읽은 뒤 다른 곳에서 저장돼 서버가 409 로 거절하면 오류로 알린다', async () => {
    nock(BASE_URL)
      .get('/proactive/jobs/7')
      .reply(200, { id: 7, updatedAt: '2026-12-12T06:34:58', config: {} });
    nock(BASE_URL)
      .put('/proactive/jobs/7')
      .reply(409, { message: '다른 곳에서 먼저 저장했습니다. 새로 고친 뒤 다시 시도하세요' });
    await expect(client.updateSmartJob(7, { channels: ['EMAIL'] })).rejects.toThrow(/다른 곳에서 먼저 저장/);
  });

  it('updateSmartJob 은 config 와 channels 가 함께 오면 config.channels 가 없을 때만 채운다(GET 없음)', async () => {
    // GET 을 등록하지 않았으므로 호출되면 nock 이 연결을 막아 실패한다.
    const sent1 = capture('put', '/proactive/jobs/7', { id: 7 });
    await client.updateSmartJob(7, { channels: ['EMAIL'], config: { advanced: true } });
    expect(sent1.body?.config).toEqual({ advanced: true, channels: ['EMAIL'] });
    expect('channels' in (sent1.body ?? {})).toBe(false);
    expect('expectedUpdatedAt' in (sent1.body ?? {})).toBe(false); // GET 이 없으니 낙관적 잠금 값도 없다

    const sent2 = capture('put', '/proactive/jobs/7', { id: 7 });
    await client.updateSmartJob(7, {
      channels: ['EMAIL'],
      config: { channels: [{ type: 'WEBHOOK' }] },
    });
    expect(sent2.body?.config).toEqual({ channels: [{ type: 'WEBHOOK' }] });
  });

  it('updateSmartJob 은 channels 가 없으면 GET 없이 그대로 PUT 한다', async () => {
    const sent = capture('put', '/proactive/jobs/7', { id: 7 });
    await client.updateSmartJob(7, { name: 'N' });
    expect(sent.body).toEqual({ name: 'N' });
  });

  it('updateSmartJob 은 enabled:false 단독이면 POST /disable 로 보낸다', async () => {
    const scope = nock(BASE_URL).post('/proactive/jobs/7/disable').reply(200);
    const result = await client.updateSmartJob(7, { enabled: false });
    expect(scope.isDone()).toBe(true);
    expect(result).toEqual({ id: 7, enabled: false, success: true });
  });
});

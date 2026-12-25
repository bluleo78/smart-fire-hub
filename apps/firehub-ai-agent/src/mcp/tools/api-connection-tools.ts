import { z } from 'zod/v4';
import { descriptionParam } from './shared-schemas.js';
import type { FireHubApiClient } from '../api-client.js';
import type { ApiConnectionListParams } from '../api-client/connection-api.js';
import type { SafeToolFn, JsonResultFn } from '../firehub-mcp-server.js';

/**
 * 추가 인증 헤더 키 접두어(WD-753) — authConfig 의 `extraHeader:<헤더 이름>` 키. 서버 AuthConfigValidator.EXTRA_HEADER_PREFIX 와
 * 같은 값이어야 한다(다른 앱이라 상수를 공유하지 못해 여기 둔다). 도구 안내 문구와 더미 검사의 면제 판정이 이 한 값을 쓴다.
 */
export const EXTRA_HEADER_KEY_PREFIX = 'extraHeader:';

/** 접두어 판정용 소문자 모양(WD-772) — 접두어 글자가 모두 ASCII 라 소문자로 맞춰 비교해도 서버 regionMatches(ignoreCase) 와 같다. */
const EXTRA_HEADER_KEY_PREFIX_LOWER = EXTRA_HEADER_KEY_PREFIX.toLowerCase();

/**
 * 추가 인증 헤더 안내(WD-753) — 생성·수정 도구 설명에 똑같이 들어간다. 한 곳에 두어 두 설명이 어긋나지 않게 한다.
 * 서버 AuthConfigValidator 의 규칙(접두어 `extraHeader:`·최대 10개·값은 비밀)과 같이 고친다.
 */
const EXTRA_HEADER_GUIDE = `인증 헤더가 둘 이상 필요한 API 는 authConfig 에 "${EXTRA_HEADER_KEY_PREFIX}<헤더 이름>": "<값>" 키를 더합니다(모든 인증 방식, 최대 10개, 값은 비밀이라 조회 시 가려짐).`;

/**
 * 명백한 더미·placeholder 자격증명 토큰 패턴.
 * 모델이 "인증 없는 공개 API"를 처리할 때 임의로 합성하는 값을 차단하기 위한 서버측 가드.
 * 회귀 이슈 #255 (api-connection-manager 가짜 자격증명 합성) 참조.
 */
const PLACEHOLDER_AUTH_VALUES = new Set([
  'none',
  'null',
  'nil',
  'undefined',
  'dummy',
  'placeholder',
  'todo',
  'tbd',
  'n/a',
  'na',
  'xxx',
  'xxxx',
  'test',
  'sample',
  'example',
  'changeme',
  'change-me',
  'change_me',
  'your-token',
  'your_token',
  'your-api-key',
  'your_api_key',
  'fake',
  'no-auth',
  'noauth',
  'x-no-auth',
  '0',
  '000',
  '0000',
]);

/**
 * 더미/placeholder 값이 접두사로 포함된 변형 패턴.
 * (#619) 정확일치(Set) 검사만으로는 "dummyvalue12345", "testkey123"처럼
 * 더미 단어 뒤에 다른 문자가 붙은 변형이 그대로 통과해, LLM의 prompt-level
 * 판단(비결정적)에만 의존하게 되는 문제를 서버측에서 보강한다.
 * 접두사 매칭만 사용해 "attestation-key-xyz" 같은 정상 값의 중간에
 * 우연히 단어가 섞이는 오탐(false positive)은 배제한다.
 */
const PLACEHOLDER_PREFIXES = [
  'dummy',
  'placeholder',
  'test',
  'sample',
  'example',
  'fake',
  'mock',
  'changeme',
  'change-me',
  'change_me',
  'todo',
  'tbd',
  'fixme',
  'your-token',
  'your_token',
  'your-api-key',
  'your_api_key',
  'xxx',
];

/**
 * 반복/순차 패턴 문자열 여부를 판별한다 (예: "aaaaaaaa", "000000000", "123456789").
 * 실제 발급된 키는 통계적으로 균일하게 무작위이므로 이런 패턴은 거의 나오지 않는다 (#619).
 */
function isRepeatedOrSequentialPattern(value: string): boolean {
  if (value.length < 4) return false;
  // 단일 문자 반복 (예: "xxxxxxxx", "0000000000")
  if (/^(.)\1+$/.test(value)) return true;
  // 오름차순 연속 숫자 (예: "0123456789", "123456")
  const digits = '0123456789';
  if (/^\d+$/.test(value) && digits.includes(value)) return true;
  return false;
}

/**
 * 비밀이 아닌 식별자 필드 — 빈 값·정확일치 placeholder 만 거르고 접두사·반복·길이 검사는 건너뛴다.
 * (WD-681) BASIC 의 username 은 "testuser"·"jo" 처럼 실제로 쓰이는 아이디가 접두사·길이 규칙에 걸릴 수 있어,
 * 무작위 비밀(apiKey·token·password)과 같은 기준을 적용하면 정상 아이디를 막는 오탐이 생긴다.
 */
const NON_SECRET_IDENTITY_FIELDS = new Set(['username']);

/**
 * 추가 인증 헤더 값(`extraHeader:<이름>` 키)인지 — 빈 값·문자열 아님만 거르고 더미 비밀 규칙(정확일치 placeholder·접두사·반복/순차·3자
 * 미만)은 모두 건너뛴다(WD-753 리뷰). 추가 헤더에는 `X-Api-Version: 1`·`X-Env: test`·`X-Debug: none` 처럼 짧거나 사전 단어인
 * 실제 값이 흔해, 무작위 비밀(apiKey·token)의 기준을 걸면 정상 헤더를 AI 경로로 넣지 못한다. 값은 서버에서 비밀로 암호화되므로
 * 오류 메시지에는 값 원문을 싣지 않는다.
 *
 * 접두어는 대소문자를 가리지 않는다(WD-772) — 서버(AuthConfigValidator.isExtraHeaderKey)·Python 실행기가 `ExtraHeader:X-Id` 도
 * 추가 헤더로 보고 정식 `extraHeader:` 로 고쳐 저장·전송하므로, 여기서만 메인 비밀로 보고 더미 규칙(3자 미만 등)으로 막으면 어긋난다.
 * 접두어 글자가 모두 ASCII 라 앞 글자 수만큼 잘라 소문자로 맞춰 본다.
 */
function isExtraHeaderField(field: string): boolean {
  return (
    field.slice(0, EXTRA_HEADER_KEY_PREFIX.length).toLowerCase() === EXTRA_HEADER_KEY_PREFIX_LOWER
  );
}

/** 앞뒤 공백 제거 — 서버 TextRules.strip((?U)\s)에 맞춰 유니코드 White_Space 기준(JS trim() 은 U+0085·U+FEFF 에서 어긋남, WD-1162). */
const stripEdgeSpace = (v: string) => v.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

/**
 * authConfig가 명백히 placeholder/더미 값을 포함하는지 검증한다.
 * 빈 문자열·공백만·`none`/`dummy` 등 placeholder는 거부.
 * authType별 필수 필드(API_KEY: apiKey+headerName, BEARER: token, BASIC: username+password)도 함께 확인.
 * BASIC 의 password 는 apiKey·token 과 같은 비밀로 보고 모든 더미 검사를 그대로 적용한다(WD-681).
 * 조회 결과의 가린 값(****…)은 여기서 막지 않는다 — 서버가 저장값 유지/거절을 판정한다(WD-179).
 *
 * 회귀 방지: 모델이 사용자에게 더미 값을 권유하거나 자가 보정으로 빈 문자열을
 * 채워 호출하는 경로를 MCP 스키마 레벨에서 차단한다 (#255).
 */
export function assertAuthConfigNotPlaceholder(
  authType: string | undefined,
  authConfig: Record<string, string> | undefined,
): void {
  if (!authConfig) return; // update에서 authConfig 미제공 시는 통과

  // 1) 빈/공백/placeholder 값 거부 — 모든 필드 공통(추가 인증 헤더는 빈 값·문자열 아님만 검사)
  for (const [field, value] of Object.entries(authConfig)) {
    // 추가 인증 헤더(WD-753): 빈 값·문자열 아님만 거르고 더미 비밀 규칙은 건너뛴다 — 오류에 값 원문을 싣지 않는다
    if (isExtraHeaderField(field)) {
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error(
          `authConfig.${field}(추가 인증 헤더)의 값이 비었거나 문자열이 아닙니다. 사용자에게 이 헤더의 실제 값을 받아 문자열로 보내세요 — 빈 값·더미 값으로 우회 등록 금지 (#255).`,
        );
      }
      continue;
    }
    if (typeof value !== 'string') {
      throw new Error(
        `authConfig.${field}는 문자열이어야 합니다. 사용자에게 실제 인증 정보를 다시 요청하세요. (#255 더미 자격증명 합성 방지)`,
      );
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw new Error(
        `authConfig.${field}가 빈 값입니다. "인증 없는 공개 API"는 지원되지 않습니다 — 사용자에게 실제 API_KEY·BEARER 토큰 또는 BASIC 아이디·비밀번호를 요구하세요. 빈 문자열/더미 값으로 우회 등록 금지 (#255).`,
      );
    }
    const normalized = trimmed.toLowerCase();
    if (PLACEHOLDER_AUTH_VALUES.has(normalized)) {
      throw new Error(
        `authConfig.${field}="${value}"는 명백한 placeholder 값입니다. 사용자에게 실제 인증 정보를 받기 전에는 등록할 수 없습니다 — 더미 권유·자가 보정 금지 (#255).`,
      );
    }
    // 비밀이 아닌 아이디(username)는 여기까지만 검사한다 — 아래 규칙은 무작위 비밀용이라 실제 아이디를 오탐한다 (WD-681)
    if (NON_SECRET_IDENTITY_FIELDS.has(field)) continue;
    // 접두사 기반 변형 패턴 차단 — "dummyvalue12345", "testkey123" 등 (#619)
    const matchedPrefix = PLACEHOLDER_PREFIXES.find((p) => normalized.startsWith(p));
    if (matchedPrefix) {
      throw new Error(
        `authConfig.${field}="${value}"는 더미 패턴("${matchedPrefix}"로 시작)으로 보입니다. 사용자에게 실제 인증 정보를 받기 전에는 등록할 수 없습니다 — 더미 권유·자가 보정 금지 (#619).`,
      );
    }
    // 반복/순차 패턴 차단 — "xxxxxxxx", "000000000", "123456789" 등 (#619)
    if (isRepeatedOrSequentialPattern(normalized)) {
      throw new Error(
        `authConfig.${field}="${value}"는 반복/순차 패턴으로 실제 발급된 키로 보이지 않습니다. 사용자에게 실제 인증 정보를 재확인하세요 (#619).`,
      );
    }
    // 너무 짧은 값(< 3자) — 의도된 더미일 가능성 높음
    if (trimmed.length < 3) {
      throw new Error(
        `authConfig.${field}가 너무 짧습니다(${trimmed.length}자). 실제 인증 값인지 사용자에게 재확인하세요 (#255).`,
      );
    }
  }

  // 2) authType별 필수 필드 확인 (수정 시 authType이 같이 제공된 경우만 강제)
  if (authType === 'API_KEY') {
    if (!authConfig.apiKey || !authConfig.headerName) {
      throw new Error(
        'API_KEY 인증은 authConfig.{apiKey, headerName} 두 필드가 모두 필요합니다.',
      );
    }
  } else if (authType === 'BEARER') {
    if (!authConfig.token) {
      throw new Error('BEARER 인증은 authConfig.token이 필요합니다.');
    }
  } else if (authType === 'BASIC') {
    // BASIC 은 아이디·비밀번호 둘 다 있어야 Authorization: Basic 헤더를 만들 수 있다 (WD-681)
    if (!authConfig.username || !authConfig.password) {
      throw new Error(
        'BASIC 인증은 authConfig.{username, password} 두 필드가 모두 필요합니다. baseUrl 에 아이디:비밀번호@ 를 넣지 말고 이 두 필드로 보내세요.',
      );
    }
  }
}

export function registerApiConnectionTools(
  apiClient: FireHubApiClient,
  safeTool: SafeToolFn,
  jsonResult: JsonResultFn,
) {
  return [
    safeTool(
      'list_api_connections',
      '저장된 API 연결 목록을 조회합니다. 응답은 { content, totalElements, totalPages } 페이지이며, 이름 중복·존재 확인은 search 로 한다',
      {
        page: z.number().int().min(0).optional().describe('페이지 번호 (0부터 시작)'),
        size: z.number().int().min(1).max(100).optional().describe('페이지 크기 (기본 20, 최대 100)'),
        search: z.string().optional().describe('이름 검색어 (부분 일치)'),
      },
      async (args: ApiConnectionListParams) => {
        const result = await apiClient.listApiConnections(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'get_api_connection',
      'API 연결 상세 정보를 조회합니다 (인증 값은 마스킹됨)',
      {
        id: z.number().describe('API 연결 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.getApiConnection(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'create_api_connection',
      '새 API 연결을 생성합니다. baseUrl은 필수, healthCheckPath는 선택. 인증 정보는 AES-256-GCM 암호화되어 저장됩니다. 아이디·비밀번호 인증은 authType BASIC + authConfig { username, password } 로 보내고, baseUrl 에 사용자 정보(아이디:비밀번호@)를 넣지 마세요. ' + EXTRA_HEADER_GUIDE,
      {
        name: z.string().describe('연결 이름 (예: Make.com API)'),
        description: descriptionParam('API 연결'),
        authType: z.enum(['API_KEY', 'BEARER', 'BASIC']).describe('인증 유형 (API_KEY, BEARER, BASIC=아이디·비밀번호)'),
        authConfig: z
          .record(z.string(), z.string())
          .describe(
            '인증 설정 — API_KEY: { placement, headerName/paramName, apiKey }, BEARER: { token }, BASIC: { username, password }',
          ),
        baseUrl: z
          .string()
          .url()
          .describe(
            '호출 대상 서비스의 기본 URL (예: https://api.make.com/v2, trailing slash 불필요). 사용자 정보(아이디:비밀번호@)는 넣지 말고 BASIC 의 username·password 로 보내세요.',
          ),
        healthCheckPath: z
          .string()
          .regex(/^\//)
          .optional()
          .describe('주기적 상태 점검 경로 (예: /health). 생략 시 점검 미수행.'),
      },
      async (args) => {
        // 빈/더미 자격증명 합성 차단 (#255 회귀 방지)
        assertAuthConfigNotPlaceholder(args.authType, args.authConfig);
        const result = await apiClient.createApiConnection(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'update_api_connection',
      // WD-179: authConfig 는 통째로 교체된다. 조회 결과의 가린 값(****…)을 그대로 보내면 서버가 저장값을 유지하고,
      // 그 밖의 ****… 값(지어낸 값·다른 연결 값)은 서버가 400 으로 거절한다. 클라이언트에서 ****… 를 막지 않는 이유:
      // 비밀은 그대로 두고 placement/paramName 같은 다른 필드만 바꾸는 유일한 경로가 「가린 값 그대로 보내기」이기 때문이다.
      'API 연결을 수정합니다. authConfig를 제공하면 인증 정보 전체가 교체됩니다(빠진 필드는 지워짐). baseUrl/healthCheckPath도 변경 가능. 인증 정보를 바꾸지 않으면 authConfig를 생략하세요. 가려진 값(****…)을 새 값처럼 지어내 보내지 마세요 — get_api_connection 결과의 가린 값과 정확히 같을 때만 기존 값이 유지되고, 그 외의 ****… 값은 거절됩니다. 비밀 값을 바꾸려면 사용자에게 실제 값을 받으세요. BASIC 은 authConfig { username, password } 이며 password 도 가린 값 규칙이 같습니다. 조회한 baseUrl 이 아이디:****@ 처럼 가려져 있으면 옛 연결의 사용자 정보이므로 고치려 하지 말고, baseUrl 을 바꾸지 않을 때는 생략하세요. 쿼리 값이 ?access_token=**** 처럼 가려진 것도 실제 값이 아니니 스텝의 url·customUrl 에 복사하지 말고 연결(apiConnectionId)을 쓰세요. ' + EXTRA_HEADER_GUIDE,
      {
        id: z.number().describe('API 연결 ID'),
        name: z.string().optional().describe('연결 이름'),
        description: descriptionParam('API 연결'),
        authType: z.string().optional().describe('인증 유형 (API_KEY, BEARER, BASIC 중 하나)'),
        authConfig: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            '인증 설정 — API_KEY: { placement, headerName/paramName, apiKey }, BEARER: { token }, BASIC: { username, password }',
          ),
        baseUrl: z
          .string()
          .url()
          .optional()
          .describe('기본 URL 변경. 사용자 정보(아이디:비밀번호@)는 넣지 말고 BASIC 의 username·password 로 보내세요.'),
        healthCheckPath: z
          .string()
          .regex(/^\//)
          .optional()
          .describe('상태 점검 경로 변경 (/ 로 시작)'),
      },
      async (args) => {
        const { id, ...data } = args;
        // authConfig가 제공된 경우 더미 값 차단 (#255 회귀 방지)
        assertAuthConfigNotPlaceholder(data.authType, data.authConfig);
        const result = await apiClient.updateApiConnection(id, data);
        // WD-1162: 서버가 같은 이름 충돌로 저장 이름을 유지한 경우(공백 차이일 때만)에 note 를 붙인다.
        const savedName = (result as { name?: unknown } | undefined)?.name;
        if (
          data.name !== undefined &&
          typeof savedName === 'string' &&
          savedName !== data.name &&
          savedName !== stripEdgeSpace(data.name) &&
          stripEdgeSpace(savedName) === stripEdgeSpace(data.name)
        ) {
          return jsonResult({
            ...(result as Record<string, unknown>),
            note: `같은 이름의 연결이 있어 앞뒤 공백을 다듬지 않고 저장된 이름 「${savedName}」을 유지했습니다.`,
          });
        }
        return jsonResult(result);
      },
    ),

    safeTool(
      'test_api_connection',
      '저장된 API 연결의 상태를 즉시 점검합니다. healthCheckPath(또는 baseUrl)로 GET 요청 후 2xx 여부로 UP/DOWN 판정합니다. 결과는 DB에 반영되어 이후 list에 노출됩니다.',
      {
        id: z.number().describe('API 연결 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.testApiConnection(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'delete_api_connection',
      'API 연결을 삭제합니다',
      {
        id: z.number().describe('API 연결 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.deleteApiConnection(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'get_api_connection_references',
      '이 API 연결을 사용하는 파이프라인(API_CALL 스텝의 api_connection_id 참조)을 조회합니다. delete_api_connection 호출 전 영향 범위 확인 필수 — totalCount>0이면 반드시 참조 파이프라인 이름/개수를 사용자에게 고지할 것 (#605).',
      { id: z.number().describe('API 연결 ID') },
      async (args: { id: number }) => {
        const result = await apiClient.getApiConnectionReferences(args.id);
        return jsonResult(result);
      },
    ),
  ];
}

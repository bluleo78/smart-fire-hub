/**
 * Java `String.trim()` 뒤 빈 문자열이 되는지 — 모든 글자가 U+0020 이하이면 그렇다. JS `trim()` 은 유니코드 공백(U+00A0·U+3000·U+FEFF 등)까지
 * 잘라 서버와 판정이 어긋나므로 쓰지 않는다. 서버(TriggerService.isBlankEntry)와 공백 판정을 맞추기 위해서다(WD-882).
 */
function isJavaBlank(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x20) return false;
  }
  return true;
}

/**
 * 편집 창에 불러올 API 트리거 config 에서 공백뿐인 allowedIps 원소를 뺀 새 객체를 돌려준다 (WD-882).
 * 서버는 Java trim 뒤 비는 원소를 무시한다(TriggerService.isBlankEntry, WD-868) — 그런 값이 남은 옛 트리거를
 * 그대로 보이면 빈 칩이 생기고, 저장 때 그 값을 되돌려 보낸다. 남기는 원소는 trim 하지 않고 그대로 둔다.
 *
 * 문자열이 아닌 원소(null 등)가 하나라도 있으면 거르지 않고 config 를 그대로 돌려준다 — 서버는 그런 목록을 모든 호출 거절(fail closed)로
 * 다루고 저장도 거부하므로, 여기서 조용히 빼면 「모두 막힘」 트리거가 「제한 없음」으로 보이고 저장 한 번에 열려 버린다.
 * allowedIps 가 배열이 아니거나 없으면(WD-109) config 를 그대로 돌려준다.
 */
export function withoutBlankAllowedIps(config: Record<string, unknown>): Record<string, unknown> {
  const ips = config.allowedIps;
  if (!Array.isArray(ips) || !ips.every((ip): ip is string => typeof ip === 'string')) return config;
  return { ...config, allowedIps: ips.filter((ip) => !isJavaBlank(ip)) };
}

/**
 * IPv4 단독 주소 또는 IPv4 CIDR 표기법 검증 정규식 (ApiTriggerForm.tsx 에서 옮겨 왔다 — WD-1193).
 * 각 옥텟은 0~255, CIDR 프리픽스는 0~32만 허용한다. 입력 중 검증(추가 버튼)과 제출 시점 검증이
 * 같은 규칙을 쓰도록 단일 정의로 여기에 둔다.
 */
export const IP_CIDR_REGEX =
  /^(25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)){3}(\/([0-9]|[12]\d|3[0-2]))?$/;

/**
 * IP 입력 형식 오류 문구 — 기존 추가 버튼이 보여 주던 오류 메시지와 바이트 단위로 같은 문자열이다(WD-1193).
 * 입력 중·제출 시점 어디서 검증해도 사용자가 똑같은 문구를 보게 하기 위한 단일 상수.
 */
export const IP_INPUT_ERROR = '올바른 IPv4 주소 또는 CIDR 표기법을 입력하세요 (예: 192.168.1.1 또는 10.0.0.0/24)';

/**
 * 입력 한 줄의 IP 형식을 검사한다. trim 후 빈 값은 「입력 안 함」으로 보아 null,
 * 형식 오류는 IP_INPUT_ERROR, 통과도 null — 호출부가 빈 값(아무것도 안 함)과 형식 오류(메시지 표시)를
 * 구분해 처리해야 하기 때문에 빈 값을 오류로 세지 않는다.
 */
export function ipFormatError(ip: string): string | null {
  const value = ip.trim();
  if (!value) return null;
  return IP_CIDR_REGEX.test(value) ? null : IP_INPUT_ERROR;
}

/**
 * 대화상자 제출 시점(만들기·저장의 validate·제출)에 pending 입력을 allowedIps 목록에 반영한 config 와 오류를 돌려준다 (WD-1193).
 * Enter 키·「추가」 버튼은 이 함수가 아니라 ApiTriggerForm.handleAddIp 를 탄다 — 거기서는 중복을 오류로 알리고, 여기서는 조용히 버린다.
 * trim 한 값을 쓰고, 빈 입력은 {config, error: null} / 형식 오류는 {config(불변), error: IP_INPUT_ERROR} /
 * 이미 있는 값은 중복 추가 없이 {config(불변), error: null} / 신규는 목록 끝에 append 한 새 config 를 준다.
 * 원본 config 를 절대 변형하지 않는다 — React state 를 직접 고치면 렌더링·되돌리기가 깨지므로
 * 항상 새 객체로 돌려주고, 오류·중복일 때는 참조를 그대로 남겨 불필요한 리렌더를 막는다.
 */
export function flushPendingAllowedIp<C extends { allowedIps?: unknown }>(
  config: C,
  pending: string,
): { config: C; error: string | null } {
  const formatError = ipFormatError(pending);
  if (formatError) return { config, error: formatError };
  const value = pending.trim();
  if (!value) return { config, error: null };
  const current = Array.isArray(config.allowedIps) ? config.allowedIps : [];
  if (current.includes(value)) return { config, error: null };
  return { config: { ...config, allowedIps: [...current, value] }, error: null };
}

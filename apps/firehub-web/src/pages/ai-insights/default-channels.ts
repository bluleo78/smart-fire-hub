import { CHANNEL_TYPE_LABELS, UNSUPPORTED_DELIVERY_CHANNELS } from '@/lib/validations/proactive-job';

/** 호출마다 새 객체를 만든다 — 중첩 배열까지 공유되어 한 화면의 변경이 다른 화면으로 번지는 일을 막기 위해서다. */
function defaultChannels(): unknown[] {
  return [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }];
}

/** 알려진 채널 type 인지 — Object 프로토타입 키(constructor 등)는 제외하려고 hasOwn 을 쓴다. */
function isKnownType(type: string): boolean {
  return Object.hasOwn(CHANNEL_TYPE_LABELS, type);
}

/** 목록이면 지정한 타입의 원소만 남기고, 목록이 아니면 빈 목록을 돌려준다. */
function pickList(value: unknown, kind: 'number' | 'string'): unknown[] {
  return Array.isArray(value) ? value.filter((v) => typeof v === kind) : [];
}

/**
 * 채널 항목 하나를 서버 `ProactiveConfigParser` 처럼 읽는다 — 문자열(구 형식)·type 을 가진 객체(신 형식)만 읽고,
 * type 은 trim·대문자로 정규화한다. 읽을 수 없거나 type 이 빈 항목은 빈 배열(= 버림)을 돌려준다.
 *
 * <p>WD-1489 규칙 — 서버가 읽는 방식과 같게 맞춰 목록·개요·편집 폼이 「실제로 어디로 가는가」를 똑같이 보이게 한다.
 * <ul>
 *   <li>모르는 type(CHANNEL_TYPE_LABELS 에 없는 값)은 서버가 어느 채널로도 보내지 않으므로 버린다.</li>
 *   <li>수신자 필드(recipientUserIds·recipientEmails)는 서버 parseUserIds·parseEmails 처럼 읽는다 —
 *       목록이 아니면 빈 목록, 목록이면 숫자(userIds)·문자열(emails) 원소만 남긴다. 목록이 아닌 값을 수신자 수로 세는 일을 막는다.</li>
 * </ul>
 */
function normalizeChannelItem(item: unknown): unknown[] {
  if (typeof item === 'string') {
    const type = item.trim().toUpperCase();
    // 모르는 type 은 서버가 어느 채널로도 보내지 않으므로 숨긴다 (WD-1489)
    return isKnownType(type) ? [type] : [];
  }
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const rawType = (item as { type?: unknown }).type;
    // 서버는 type 이 null 이 아니면 문자열로 바꿔 읽는다(맵 항목)
    if (rawType === undefined || rawType === null) return [];
    const type = String(rawType).trim().toUpperCase();
    if (!isKnownType(type)) return [];
    const normalized: Record<string, unknown> = { ...(item as object), type };
    // 수신자 필드는 서버 parseUserIds·parseEmails 처럼 — 목록이 아니면 빈 목록, 목록이면 숫자·문자열만 (WD-1489)
    if ('recipientUserIds' in normalized) normalized.recipientUserIds = pickList(normalized.recipientUserIds, 'number');
    if ('recipientEmails' in normalized) normalized.recipientEmails = pickList(normalized.recipientEmails, 'string');
    return [normalized];
  }
  return [];
}

/**
 * 스마트 작업의 전달 채널 목록을 화면 표시용으로 읽는다 (WD-1485).
 *
 * <p>서버는 channels 가 없음·null·빈 배열이면 채팅(CHAT) 한 곳으로 보낸다(WD-1480).
 * 반면 배열이 아닌 값(문자열·맵)은 서버가 필터 없음으로 읽는 형식 오류라 기본값으로 보지 않는다(WD-1479).
 * 화면도 같은 판정을 써야 「실제로 어디로 가는가」가 목록·상세·편집 폼에 그대로 보이므로 한 곳에 모은다.
 *
 * <p>비어 있지 않은 목록은 서버 읽기 규칙(WD-1471·1478·1479)대로 정규화한다 — type 은 trim 후 대문자로 읽고,
 * type 이 없거나 문자열·객체가 아닌 항목, type 이 빈 항목은 읽을 항목이 아니라 버린다. 남는 항목이 하나도 없으면 서버가
 * 어느 채널에도 보내지 않으므로(WD-1478) 「채널 없음」(빈 목록, 기본값 아님)이다 — 채팅 기본값으로 채우지 않는다.
 *
 * <p>WD-1489: 모르는 type 의 항목은 서버가 어느 채널로도 보내지 않으므로 버리고, 수신자 필드는 서버가 읽는 방식대로
 * (목록이 아니면 빈 목록, 목록이면 숫자·문자열 원소만) 정리한다 — 화면이 서버와 다르게 세지 않게 하려는 것이다.
 *
 * @returns channels 는 화면이 그릴 채널 목록, isDefault 는 서버 기본값으로 채웠는지 여부
 */
export function resolveChannelList(config: Record<string, unknown> | null | undefined): {
  channels: unknown[];
  isDefault: boolean;
} {
  const raw = config?.channels;
  // 키 없음·null·빈 배열 — 서버가 기본 채널(채팅)로 보내는 경우
  if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) {
    return { channels: defaultChannels(), isDefault: true };
  }
  if (Array.isArray(raw)) return { channels: raw.flatMap(normalizeChannelItem), isDefault: false };
  // 배열이 아닌 값은 표시할 채널이 없는 것으로 읽는다
  return { channels: [], isDefault: false };
}

/**
 * 저장된 채널 중 실제로 보내는 채널(CHAT·EMAIL)이 하나도 없는지 판정한다 (WD-1492).
 *
 * <p>기본값(channels 없음·null·빈 목록)은 서버가 채팅으로 보내므로 false 다. 기본값이 아닌데 정규화 후
 * CHAT·EMAIL 항목이 없으면(Slack·카카오·웹훅뿐이거나 읽을 항목이 없음) 서버가 어느 쪽으로도 보내지 않아 true —
 * 편집 화면이 「저장하면 채팅으로 전달」 경고 배너를 띄우는 근거다.
 */
export function hasNoDeliverableChannel(config: Record<string, unknown> | null | undefined): boolean {
  const { channels, isDefault } = resolveChannelList(config);
  if (isDefault) return false;
  return !channels.some((ch) => {
    const type = channelTypeOf(ch);
    return type === 'CHAT' || type === 'EMAIL';
  });
}

/**
 * 저장된 채널에 Slack·카카오(저장 검증이 막는 미지원 채널)가 하나라도 있는지 판정한다 (WD-1492 리뷰 후속).
 *
 * <p>배너 문구가 「해제해야 저장됩니다」를 덧붙일지 정하는 근거다. 채널 type 추출을 hasNoDeliverableChannel 과
 * 같은 channelTypeOf 로 해 배너가 type 추출을 복사하지 않고 이 도우미를 부르게 한 곳에 모은다.
 */
export function hasUnsupportedChannel(config: Record<string, unknown> | null | undefined): boolean {
  return resolveChannelList(config).channels.some((ch) => {
    const type = channelTypeOf(ch);
    return typeof type === 'string' && (UNSUPPORTED_DELIVERY_CHANNELS as ReadonlySet<string>).has(type);
  });
}

/** 채널 항목(구 형식 문자열·신 형식 객체)에서 type 을 꺼낸다 — 읽을 수 없으면 undefined. */
function channelTypeOf(ch: unknown): unknown {
  return typeof ch === 'string' ? ch : (ch as { type?: unknown } | null)?.type;
}

/**
 * 스마트 작업의 전달 채널 목록을 화면 표시용으로 읽는다 (WD-1485).
 *
 * <p>서버는 channels 가 없음·null·빈 배열이면 채팅(CHAT) 한 곳으로 보낸다(WD-1480).
 * 반면 배열이 아닌 값(문자열·맵)은 서버가 필터 없음으로 읽는 형식 오류라 기본값으로 보지 않는다(WD-1479).
 * 화면도 같은 판정을 써야 「실제로 어디로 가는가」가 목록·상세·편집 폼에 그대로 보이므로 한 곳에 모은다.
 *
 * @returns channels 는 화면이 그릴 채널 목록, isDefault 는 서버 기본값으로 채웠는지 여부
 */
/** 호출마다 새 객체를 만든다 — 중첩 배열까지 공유되어 한 화면의 변경이 다른 화면으로 번지는 일을 막기 위해서다. */
function defaultChannels(): unknown[] {
  return [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }];
}

/** 설정(config)에서 전달 채널을 읽어 표시용 목록과 기본값 여부를 돌려준다. */
export function resolveChannelList(config: Record<string, unknown> | null | undefined): {
  channels: unknown[];
  isDefault: boolean;
} {
  const raw = config?.channels;
  // 키 없음·null·빈 배열 — 서버가 기본 채널(채팅)로 보내는 경우
  if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) {
    return { channels: defaultChannels(), isDefault: true };
  }
  if (Array.isArray(raw)) return { channels: raw, isDefault: false };
  // 배열이 아닌 값은 표시할 채널이 없는 것으로 읽는다
  return { channels: [], isDefault: false };
}

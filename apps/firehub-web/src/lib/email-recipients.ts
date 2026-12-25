/**
 * 이메일 수신자 계산 규칙(WD-299) — 편집 화면의 중복 검사와 「N명에게 전달됩니다」가 같은 규칙을 쓰게 한 곳에 둔다.
 * 서버 발송(EmailDeliveryChannel.distinctAddresses)도 같은 규칙으로 한 사람에게 한 통만 보낸다.
 */
import { z } from 'zod';

/** 이메일 주소 비교용 정규화 — 메일 주소는 대소문자를 가리지 않으므로 앞뒤 공백을 빼고 소문자로 맞춘다 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

const EMAIL_FORMAT_ERROR = '올바른 이메일 형식이 아닙니다';

/**
 * 외부 이메일 형식 검사 — 입력 칸과 저장 스키마가 같이 쓴다(WD-1937).
 * 둘이 다른 검사를 쓰면 칸을 통과해 태그가 된 주소(끝에 쉼표 등)가 말없이 저장을 막는다.
 */
export const externalEmailSchema = z.string().email(EMAIL_FORMAT_ERROR);

/** 등록 사용자와 겹친 주소의 이유 — 등록 사용자를 조회하지 못한 동안에는 풀렸는지 알 수 없어 따로 가린다(WD-1934) */
export const REGISTERED_EMAIL_ERROR = '등록 사용자로 이미 선택된 주소입니다';

/**
 * 외부 이메일로 넣을 수 없는 이유 — 넣을 수 있으면 빈 문자열.
 * 입력 칸(넣을 때·목록이 바뀔 때)과 저장이 같은 판정을 쓰게 한 곳에 둔다(WD-1934).
 * 문구는 좁은 화면에서도 한 줄이어야 한다 — 두 줄이 되면 칸의 높이가 바뀌어 아래 버튼이 밀린다.
 */
export function externalEmailError(raw: string, externalEmails: string[], registeredEmails: string[]): string {
  if (!externalEmailSchema.safeParse(raw.trim()).success) return EMAIL_FORMAT_ERROR;
  // 대소문자만 다른 주소도 같은 받는 사람이다(WD-299)
  const key = normalizeEmail(raw);
  if (externalEmails.some((e) => normalizeEmail(e) === key)) return '이미 추가된 이메일입니다';
  if (registeredEmails.some((e) => normalizeEmail(e) === key)) return REGISTERED_EMAIL_ERROR;
  return '';
}

/**
 * 이메일 채널의 실제 받는 사람 수 — 등록 사용자 수에, 등록 사용자 주소와 겹치지 않는 외부 이메일 수를 더한다.
 * 외부 이메일끼리도 대소문자만 다르면 한 사람으로 센다.
 */
export function countEmailRecipients(
  userIds: number[],
  externalEmails: string[],
  registeredEmails: string[],
): number {
  const seen = new Set(registeredEmails.map(normalizeEmail));
  let external = 0;
  for (const email of externalEmails) {
    const key = normalizeEmail(email);
    if (seen.has(key)) continue;
    seen.add(key);
    external += 1;
  }
  return userIds.length + external;
}

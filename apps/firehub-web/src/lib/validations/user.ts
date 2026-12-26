import { z } from 'zod';

import { PASSWORD_MAX_BYTES_MESSAGE, PASSWORD_POLICY, withinPasswordMaxBytes } from '../temp-password';
import { hasVisibleText } from '../text-rules';

export const updateProfileSchema = z.object({
  // 이름은 1자 이상 50자 이하 — DB 컬럼(user.name VARCHAR(50))·멤버 추가 폼과 같은 상한 (WD-125).
  // 100자로 두면 51~100자가 화면 검증을 통과한 뒤 저장 때 서버가 거부했다.
  // 앞뒤 공백은 잘라서 검사·저장한다 — 공백만이면 이름 칸에서 막는다(멤버 추가 스키마와 같은 규칙, WD-275).
  // 폭 없는 문자는 trim 이 남기고 서버는 거절하므로 「보이는 글자」로 필수를 판정한다 (WD-2073)
  name: z.string().trim().refine(hasVisibleText, '이름을 입력하세요').max(50, '이름은 50자 이하여야 합니다'),
  email: z.string().email('유효한 이메일을 입력하세요').optional().or(z.literal('')),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '현재 비밀번호를 입력하세요'),
  // 백엔드 ChangePasswordRequest.newPassword의 @Pattern 규칙과 동기화 (#521) — 대문자/소문자/숫자 각 1자 이상 필요
  newPassword: z
    .string()
    .min(8, '새 비밀번호는 8자 이상이어야 합니다')
    // 서버 ChangePasswordRequest 와 같은 상한 — 프로필·강제 변경 공용 (WD-270).
    // 상한은 글자 수가 아니라 UTF-8 72바이트 — BCrypt 가 앞 72바이트만 쓴다 (WD-605)
    .refine(withinPasswordMaxBytes, `새 ${PASSWORD_MAX_BYTES_MESSAGE}`)
    .regex(PASSWORD_POLICY, '대문자, 소문자, 숫자를 모두 포함해야 합니다'),
  confirmPassword: z.string().min(1, '비밀번호 확인을 입력하세요'),
}).refine(data => data.newPassword === data.confirmPassword, {
  message: '비밀번호가 일치하지 않습니다',
  path: ['confirmPassword'],
});

/**
 * 강제 비밀번호 변경(WD-2) — 일반 변경 규칙 + "임시 비밀번호 재사용 금지".
 * 길이 상한은 changePasswordSchema 에서 물려받는다(WD-270).
 */
export const forcedPasswordChangeSchema = changePasswordSchema
  .refine((data) => data.newPassword !== data.currentPassword, {
    message: '새 비밀번호는 임시 비밀번호와 달라야 합니다',
    path: ['newPassword'],
  });

export type UpdateProfileFormData = z.infer<typeof updateProfileSchema>;
export type ChangePasswordFormData = z.infer<typeof changePasswordSchema>;

/** 멤버 추가(WD-2). 비밀번호 정책은 서버 AddMemberRequest 와 동일(PASSWORD_POLICY 단일 원본). 오류 문구는 "…은/는 필수입니다" 규칙. */
export const addMemberSchema = z.object({
  // 50 = "user".username·name 컬럼 길이(V1). 서버 AddMemberRequest 와 동일.
  email: z
    .string()
    .trim()
    .min(1, '이메일은 필수입니다')
    .max(50, '이메일은 50자 이하여야 합니다')
    .email('올바른 이메일 형식이 아닙니다'),
  // 보이는 글자가 없는 이름은 서버가 거절한다 (WD-2073)
  name: z.string().trim().refine(hasVisibleText, '이름은 필수입니다').max(50, '이름은 50자 이하여야 합니다'),
  temporaryPassword: z
    .string()
    .min(8, '비밀번호는 8자 이상이어야 합니다')
    // 상한은 UTF-8 72바이트 — 서버 AddMemberRequest 와 같다 (WD-605)
    .refine(withinPasswordMaxBytes, PASSWORD_MAX_BYTES_MESSAGE)
    .regex(PASSWORD_POLICY, '대문자, 소문자, 숫자를 모두 포함해야 합니다'),
  roleIds: z.array(z.number()),
});
export type AddMemberFormData = z.infer<typeof addMemberSchema>;

/**
 * 기존 계정 추가 검증(WD-751) — 이메일 확인 결과가 기존 계정이면 이름·임시 비밀번호 칸을 숨기고 보내지도 않으므로 검사하지 않는다.
 * 숨긴 칸에 남은 값(새 계정이라 생각하고 미리 쓴 것)이 형식 오류로 제출을 막지 않게 한다. 폼 값 타입은 새 계정 폼과 같다.
 */
export const addExistingMemberSchema = addMemberSchema.extend({
  name: z.string(),
  temporaryPassword: z.string(),
});

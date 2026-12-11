/**
 * 화면 테스트용 인증 컨텍스트 기본값(WD-1429) — 로그인된 일반 사용자(USER, 테넌트 1).
 * AuthContextValue 의 모든 필드를 채워 두어, 화면 테스트가 필드 누락으로 깨지지 않게 한다.
 * 필드를 바꿀 일이 있으면 renderScreen 의 `auth` 옵션으로 덮어쓴다.
 */
import { vi } from 'vitest';

import type { AuthContextValue } from '@/hooks/auth-context-value';

import { createRole, createTokenResponse, createUser } from '../../e2e/factories/auth.factory';

export const testAuthValue: AuthContextValue = {
  user: createUser(),
  roles: [createRole()],
  isLoading: false,
  isAuthenticated: true,
  login: vi.fn().mockResolvedValue(undefined),
  signup: vi.fn().mockResolvedValue(undefined),
  logout: vi.fn().mockResolvedValue(undefined),
  hasRole: vi.fn().mockReturnValue(false),
  isAdmin: false,
  refreshUser: vi.fn().mockResolvedValue(undefined),
  refreshSession: vi.fn().mockResolvedValue(undefined),
  applySavedProfile: vi.fn(),
  activeTenantId: 1,
  tenantOptions: createTokenResponse().memberships,
  unavailableWorkspaces: [],
  selectTenant: vi.fn().mockResolvedValue(undefined),
  mustChangePassword: false,
  completePasswordChange: vi.fn().mockResolvedValue(undefined),
};

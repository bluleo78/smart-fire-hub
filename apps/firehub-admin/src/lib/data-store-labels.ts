import type { DataStoreBackend, DataStoreProvisionMode } from '@/types/platform';

/**
 * 데이터셋 저장소 백엔드 표시 이름(WD-73). 생성 폼의 선택지와 테넌트 상세 카드가 같은 문구를 쓰도록 한곳에 둔다.
 * 서버 enum 이 늘면 타입 검사가 여기를 고치라고 알려 준다. 응답에 모르는 값이 오면 호출부가 enum 문자열을 그대로 보인다.
 */
export const BACKEND_LABELS: Record<DataStoreBackend, string> = {
  POSTGRESQL: 'PostgreSQL',
  TIBERO: 'Tibero',
  MYSQL: 'MySQL',
};

/** 외부 저장소 계정 프로비저닝 방식 표시 이름. */
export const MODE_LABELS: Record<DataStoreProvisionMode, string> = {
  DBA_AUTO: 'DBA 계정으로 자동 생성',
  SCRIPT: 'DBA가 스크립트로 생성',
};

/**
 * 테넌트 생성 폼의 기본 백엔드. 폼 기본값과 선택지의 "(기본)" 표시가 같은 값을 보도록 한곳에 둔다.
 * 상세 카드에는 "(기본)"을 붙이지 않는다(이미 정해진 값이라 의미 없다).
 */
export const DEFAULT_BACKEND: DataStoreBackend = 'POSTGRESQL';

/** 외부 저장소 백엔드별 기본 포트(문자열 — 폼 입력이 문자열이다). Tibero 8629, MySQL 3306. */
const EXTERNAL_PORTS = { TIBERO: '8629', MYSQL: '3306' } as const;

/**
 * 백엔드를 고를 때 포트 칸을 채우는 기본 포트 조회표(WD-1514). 기본 포트가 없는 백엔드(PostgreSQL)는 키가 없다 —
 * 호출부가 조회 결과가 있을 때만 포트를 바꾸도록 가드한다.
 */
export const DEFAULT_PORTS: Partial<Record<DataStoreBackend, string>> = EXTERNAL_PORTS;

/** 외부 저장소 백엔드의 기본 포트. */
export function defaultPortFor(backend: keyof typeof EXTERNAL_PORTS): string {
  return EXTERNAL_PORTS[backend];
}

/**
 * SID(database)·테이블스페이스 입력을 쓰는 백엔드인지(Tibero 만 true). MySQL 은 스키마 이름을 서버가 정해 두 칸이 없다(WD-1514).
 * 폼 표시·검증·요청 변환이 같은 판정을 보도록 한곳에 둔다.
 */
export function usesSid(backend: DataStoreBackend): boolean {
  return backend === 'TIBERO';
}

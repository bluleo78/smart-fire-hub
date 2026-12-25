import { useQueryClient } from '@tanstack/react-query';
import { startTransition, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { FilterSelect } from '@/components/FilterSelect';
import { PageHeading } from '@/components/PageHeading';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { linkedAriaProps } from '@/components/ui/form-field-aria';
import { Input } from '@/components/ui/input';
import { SearchInput } from '@/components/ui/search-input';
import { SearchableSelect, type SearchableSelectOption } from '@/components/ui/searchable-select';
import { SimplePagination } from '@/components/ui/simple-pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useAuditLogs } from '@/hooks/queries/useAuditLogs';
import { useMyPermissions } from '@/hooks/queries/useMyPermissions';
import { useUsers } from '@/hooks/queries/useUsers';
import { useAuth } from '@/hooks/useAuth';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { useLastPageInfo } from '@/hooks/useLastPageInfo';
import { useListRetryFocus } from '@/hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { isForbiddenError, isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';
import { formatDateTime, formatIpAddress } from '@/lib/formatters';
import { parseNonNegativeInt } from '@/lib/pagination';
import { clampToMaxLength, MAX_SEARCH_QUERY_LENGTH } from '@/lib/validations/search-query';
import type { AuditLogResponse } from '@/types/auditLog';
import type { UserResponse } from '@/types/auth';

import { escapeInvisibleForDisplay, escapeInvisibleInText } from './audit-metadata-display';

/**
 * 사용자 → 사용자 필터 옵션 (WD-1404·WD-1413).
 * 라벨은 숨은 글자를 \uXXXX 로 보이고(WD-1056), 검색은 원래 이름·아이디로도 되게 keywords 로 넘긴다(WD-1404 리뷰).
 * 서버는 이름·아이디·이메일로 찾지만 SearchableSelect 가 라벨·keywords 로 한 번 더 걸러내므로 이메일도 keywords 에 넣는다(WD-1413).
 */
function toUserOption(u: UserResponse): SearchableSelectOption {
  return {
    value: String(u.id),
    label: `${escapeInvisibleInText(u.name)} (${escapeInvisibleInText(u.username)})`,
    keywords: [u.name, u.username, u.email ?? ''],
  };
}

/**
 * 액션 유형 옵션 목록
 * - 백엔드(AuditLogService.log) 호출부에서 사용 중인 enum 전수: CREATE/UPDATE/DELETE/LOGIN/LOGOUT/IMPORT/EXECUTE/CANCEL/DATA_EXPORT/STATUS_CHANGE
 *   + 온톨로지 도메인의 ONTOLOGY_* 4종 + 요소 단위 편집 10종.
 * - #109 회귀: DATA_EXPORT, STATUS_CHANGE 매핑 누락 보강.
 * - ONTOLOGY_* 는 OntologyService가 처음부터 기록해 왔지만 매핑이 없어 영문 raw로 노출되고 있었다.
 *   상태 전이를 ONTOLOGY_UPDATE에서 ONTOLOGY_STATUS_CHANGE로 분리하면서 함께 보강한다.
 * - #637 회귀: "지식 모델 요소 단위 편집" 이니셔티브(S1~S3)에서 OntologyElementService가
 *   기록하기 시작한 타입/관계/속성/도메인 세분화 actionType 10종이 매핑에서 누락돼 영문 raw로 노출되던 문제.
 *   신규 actionType 추가 시 apps/firehub-api에서 `grep -rn "ONTOLOGY_" --include=*.java`로
 *   실제 audit() 호출부 전수를 대조해 이 배열을 갱신해야 한다.
 */
const GENERAL_ACTION_TYPES = [
  { value: 'CREATE', label: '생성' },
  { value: 'UPDATE', label: '수정' },
  { value: 'DELETE', label: '삭제' },
  { value: 'LOGIN', label: '로그인' },
  { value: 'LOGOUT', label: '로그아웃' },
  // WD-290: 로그인 연속 실패로 인한 계정 잠금(AuthService)·비밀번호 변경(UserService.changePassword).
  // 로그인 실패는 별도 액션이 아니라 LOGIN + 결과 FAILURE(metadata.reason)로 남는다.
  { value: 'ACCOUNT_LOCKED', label: '계정 잠금' },
  { value: 'PASSWORD_CHANGE', label: '비밀번호 변경' },
  { value: 'IMPORT', label: '임포트' },
  { value: 'EXECUTE', label: '실행' },
  // WD-153: 파이프라인 실행 취소(PipelineExecutionService 취소 요청) 감사 기록
  { value: 'CANCEL', label: '취소' },
  { value: 'DATA_EXPORT', label: '데이터 내보내기' },
  { value: 'STATUS_CHANGE', label: '상태 변경' },
  { value: 'ONTOLOGY_CREATE', label: '지식 모델 생성' },
  { value: 'ONTOLOGY_UPDATE', label: '지식 모델 편집' },
  { value: 'ONTOLOGY_STATUS_CHANGE', label: '지식 모델 상태 변경' },
  { value: 'ONTOLOGY_DELETE', label: '지식 모델 삭제' },
  { value: 'ONTOLOGY_TYPE_ADD', label: '엔티티 타입 추가' },
  { value: 'ONTOLOGY_TYPE_UPDATE', label: '엔티티 타입 수정' },
  { value: 'ONTOLOGY_TYPE_DELETE', label: '엔티티 타입 삭제' },
  { value: 'ONTOLOGY_RELATION_ADD', label: '관계 추가' },
  { value: 'ONTOLOGY_RELATION_UPDATE', label: '관계 수정' },
  { value: 'ONTOLOGY_RELATION_DELETE', label: '관계 삭제' },
  { value: 'ONTOLOGY_PROPERTY_ADD', label: '속성 추가' },
  { value: 'ONTOLOGY_PROPERTY_UPDATE', label: '속성 수정' },
  { value: 'ONTOLOGY_PROPERTY_DELETE', label: '속성 삭제' },
  { value: 'ONTOLOGY_DOMAIN_UPDATE', label: '도메인 수정' },
];

/**
 * 데이터셋 보안 액션(WD-17·WD-44) — apps/firehub-api securitylevel 패키지의 감사 호출부 전수.
 * - DATASET_ACCESS_DENIED·DATASET_ACCESS 는 SecurityAuditRecorder 상수(거부 1건 / 감사 등급 데이터셋 접근 1건).
 * - 내보내기 거부는 별도 액션이 아니라 DATASET_ACCESS_DENIED(metadata.action=EXPORT)로 남는다.
 */
const DATASET_SECURITY_ACTION_TYPES = [
  { value: 'DATASET_ACCESS_DENIED', label: '데이터셋 접근 거부' },
  { value: 'DATASET_ACCESS', label: '감사 등급 데이터 접근' },
  { value: 'DATASET_SECURITY_LEVEL_CHANGE', label: '보안 등급 변경' },
  { value: 'DATASET_SECURITY_LEVEL_AUTO_RAISE', label: '보안 등급 자동 상향' },
  { value: 'DATASET_ACCESS_GRANT_ADD', label: '허용 목록 추가' },
  { value: 'DATASET_ACCESS_GRANT_REMOVE', label: '허용 목록 제거' },
];

/**
 * 보안 설정 액션 — 등급 정의(SecurityLevelService)·역할 열람 등급(RoleClearanceService) 변경과
 * AI 공급자 호스팅 위치 선언 변경(HostingChangeAuditor, WD-49).
 * - 호스팅 위치 선언은 security:settings 권한이 필요한 보안 결정이고, 등급의 AI 정책(외부 AI 금지 등)이 실제로 걸리는지를 바꾼다 —
 *   그래서 등급 정책과 같은 그룹에 둔다. 화면 용어(설정 › 호스팅 위치)를 그대로 쓴다.
 */
const SECURITY_SETTINGS_ACTION_TYPES = [
  { value: 'SECURITY_LEVEL_CREATE', label: '보안 등급 생성' },
  { value: 'SECURITY_LEVEL_UPDATE', label: '보안 등급 수정' },
  { value: 'SECURITY_LEVEL_DELETE', label: '보안 등급 삭제' },
  { value: 'SECURITY_LEVEL_REORDER', label: '보안 등급 순서 변경' },
  { value: 'SECURITY_LEVEL_DEFAULT_CHANGE', label: '기본 보안 등급 변경' },
  { value: 'ROLE_CLEARANCE_CHANGE', label: '역할 열람 등급 변경' },
  { value: 'AI_PROVIDER_HOSTING_CHANGE', label: 'AI 호스팅 위치 변경' },
];

/**
 * 멤버 관리 액션(WD-2·WD-3, UserService.audit) — 워크스페이스 멤버 추가·멤버십 정지/재활성화·제거.
 * - 기록은 되고 있었지만 매핑이 없어 영문 raw 로 보이고 필터로 찾을 수 없었다(WD-49).
 * - 문구는 사용자 관리 화면의 토스트·배지("멤버십이 정지되었습니다", "워크스페이스에서 제거")와 맞춘다.
 */
const MEMBER_ACTION_TYPES = [
  { value: 'MEMBER_ADD', label: '멤버 추가' },
  { value: 'MEMBER_SUSPEND', label: '멤버십 정지' },
  { value: 'MEMBER_REACTIVATE', label: '멤버십 재활성화' },
  { value: 'MEMBER_REMOVE', label: '멤버 제거' },
  // WD-1132: 워크스페이스 소유권 이전(웹 넘기기·콘솔 지정). 라벨이 없으면 원문 코드가 노출되고 필터로 고를 수 없다.
  { value: 'OWNER_TRANSFER', label: '소유권 이전' },
];

/**
 * 역할·권한 액션(WD-117) — UserService.setUserRoles(사용자 역할 교체)·RoleService(역할 생성·수정·삭제·권한 교체).
 * - ROLE_ASSIGN 은 resource=user(대상 사용자), 나머지는 resource=role(대상 역할)로 남는다.
 * - 누가 ADMIN 을 줬는지·역할 권한을 바꿨는지 추적하는 핵심 보안 기록이라 멤버 관리와 따로 묶는다.
 * - '역할 열람 등급 변경'(ROLE_CLEARANCE_CHANGE)은 보안 등급 정책이라 「보안 설정」 그룹에 그대로 둔다.
 */
const ROLE_ACTION_TYPES = [
  { value: 'ROLE_ASSIGN', label: '사용자 역할 변경' },
  { value: 'ROLE_CREATE', label: '역할 생성' },
  { value: 'ROLE_UPDATE', label: '역할 수정' },
  { value: 'ROLE_DELETE', label: '역할 삭제' },
  { value: 'ROLE_PERMISSIONS_UPDATE', label: '역할 권한 변경' },
];

/**
 * 스마트 작업 관리 액션(WD-192) — ProactiveJobAdminService(proactive:admin)가 남의 작업을 끄거나 삭제할 때 남긴다.
 * - resource=proactive_job, resourceId=작업 id. 작성자 본인의 생성·수정·켜기/끄기·삭제는 같은 resource 에 일반 액션
 *   (CREATE/UPDATE/STATUS_CHANGE/DELETE)으로 남는다(WD-464) — 리소스 필터 「스마트 작업」 하나로 함께 보인다.
 */
const PROACTIVE_ADMIN_ACTION_TYPES = [
  { value: 'PROACTIVE_JOB_ADMIN_DISABLE', label: '스마트 작업 관리자 끄기' },
  { value: 'PROACTIVE_JOB_ADMIN_DELETE', label: '스마트 작업 관리자 삭제' },
];

/**
 * 분석 자산 관리 액션(WD-199) — AnalyticsAdminService(analytics:admin)가 남의 대시보드·차트·저장 쿼리를 공유 해제하거나 삭제할 때 남긴다.
 * - resource=dashboard/chart/saved_query, resourceId=자산 id. 작성자 본인의 생성·수정·공유 켜기/끄기·삭제는 같은 resource 에
 *   일반 액션(CREATE/UPDATE/STATUS_CHANGE/DELETE)으로 남는다(WD-464).
 */
const ANALYTICS_ADMIN_ACTION_TYPES = [
  { value: 'ANALYTICS_DASHBOARD_ADMIN_UNSHARE', label: '대시보드 관리자 공유 해제' },
  { value: 'ANALYTICS_DASHBOARD_ADMIN_DELETE', label: '대시보드 관리자 삭제' },
  { value: 'ANALYTICS_CHART_ADMIN_UNSHARE', label: '차트 관리자 공유 해제' },
  { value: 'ANALYTICS_CHART_ADMIN_DELETE', label: '차트 관리자 삭제' },
  { value: 'ANALYTICS_QUERY_ADMIN_UNSHARE', label: '쿼리 관리자 공유 해제' },
  { value: 'ANALYTICS_QUERY_ADMIN_DELETE', label: '쿼리 관리자 삭제' },
];

/**
 * 액션 필터 드롭다운 그룹 — 항목이 30개를 넘어 성격별로 나눠 찾기 쉽게 한다.
 * 라벨 매핑(ACTION_LABEL_MAP)은 그룹과 무관하게 평면 목록(ACTION_TYPES)에서 만든다.
 */
const ACTION_GROUPS = [
  { label: '일반', items: GENERAL_ACTION_TYPES },
  { label: '멤버 관리', items: MEMBER_ACTION_TYPES },
  { label: '역할·권한', items: ROLE_ACTION_TYPES },
  { label: '데이터셋 보안', items: DATASET_SECURITY_ACTION_TYPES },
  { label: '보안 설정', items: SECURITY_SETTINGS_ACTION_TYPES },
  { label: '스마트 작업 관리', items: PROACTIVE_ADMIN_ACTION_TYPES },
  { label: '분석 자산 관리', items: ANALYTICS_ADMIN_ACTION_TYPES },
];

/** 전체 액션 유형(평면) — 라벨 매핑용 */
const ACTION_TYPES = ACTION_GROUPS.flatMap((g) => g.items);

/** 액션 필터 옵션 — 「전체 액션」 + 그룹별 항목(그룹 제목은 FilterSelect 가 그룹이 바뀔 때 한 번 그린다). 모듈 상수라 렌더마다 새로 만들지 않는다 */
const ACTION_FILTER_OPTIONS = [
  { value: 'all', label: '전체 액션' },
  ...ACTION_GROUPS.flatMap((g) => g.items.map((t) => ({ ...t, group: g.label }))),
];

/**
 * 접근 거부·감사 등급 접근 metadata 값 → 한글 라벨(WD-44).
 * - action: AccessDenialAction enum, kind: SecurityAuditRecorder.AccessKind enum,
 *   reason: DatasetAccessPolicy/DatasetAccessGuard 의 거부 코드 전수.
 * - 모르는 코드(향후 추가)는 원문 그대로 보인다.
 */
const ACCESS_ACTION_LABELS: Record<string, string> = {
  VIEW: '조회',
  SQL: 'SQL',
  PIPELINE: '파이프라인',
  DATASET_REFS: '데이터셋 참조',
  EXPORT: '내보내기',
  AI: 'AI',
};
const ACCESS_KIND_LABELS: Record<string, string> = {
  ROW_VIEW: '행 조회',
  SQL: 'SQL',
  PIPELINE: '파이프라인',
  AI: 'AI',
};
const ACCESS_REASON_LABELS: Record<string, string> = {
  CLEARANCE_INSUFFICIENT: '열람 등급 부족',
  NOT_ON_ALLOWLIST: '허용 목록에 없음',
  EXPORT_DENIED: '내보내기 금지 등급',
  EXPORT_PERMISSION_REQUIRED: '제한 데이터 내보내기 권한 필요',
  AI_DENIED: 'AI 사용 금지 등급',
  AI_EXTERNAL_DENIED: '외부 AI 사용 금지 등급',
  SHARE_DENIED: '외부 공유 금지 등급',
  LEVEL_UNKNOWN: '등급 확인 불가',
};

/** metadata 값을 라벨 맵으로 바꾼다 — 없으면 원문 폴백. */
function labelOf(map: Record<string, string>, value: unknown): string {
  const raw = String(value);
  return map[raw] ?? raw;
}

/**
 * 접근 요약 항목 — DATASET_ACCESS_DENIED·DATASET_ACCESS 행만 대상.
 * 관리자가 Metadata JSON 을 읽지 않아도 동작·종류·사유·테이블을 한 줄로 보게 한다. 항목이 없으면 빈 배열.
 */
function accessSummaryParts(log: AuditLogResponse): string[] {
  if (log.actionType !== 'DATASET_ACCESS_DENIED' && log.actionType !== 'DATASET_ACCESS') return [];
  const m = log.metadata;
  if (!m) return [];
  return [
    m.action ? `동작: ${labelOf(ACCESS_ACTION_LABELS, m.action)}` : null,
    m.kind ? `종류: ${labelOf(ACCESS_KIND_LABELS, m.kind)}` : null,
    m.reason ? `사유: ${labelOf(ACCESS_REASON_LABELS, m.reason)}` : null,
    m.tableName ? `테이블: ${String(m.tableName)}` : null,
  ].filter((v): v is string => v !== null);
}

/** metadata 의 문자열 배열 값 — 배열이 아니거나 비면 빈 배열(요약에서 그 항목을 뺀다). */
function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

/** ROLE_UPDATE 의 바뀐 칸 요약(WD-117). 값이 없으면 「(없음)」으로 보인다 — 설명을 지운 변경도 읽히게. */
function roleUpdateSummaryParts(before: unknown, after: unknown): string[] {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  const show = (v: unknown) => (v == null || v === '' ? '(없음)' : String(v));
  return (
    [
      ['name', '이름'],
      ['description', '설명'],
    ] as const
  )
    .filter(([key]) => (b[key] ?? null) !== (a[key] ?? null))
    .map(([key, label]) => `${label}: ${show(b[key])} → ${show(a[key])}`);
}

/**
 * 역할·권한 변경 요약 항목(WD-117) — ROLE_ASSIGN(역할 이름)·ROLE_PERMISSIONS_UPDATE(권한 코드)·ROLE_UPDATE(바뀐 칸) 행만 대상.
 * metadata.added/removed 를 "추가: … · 제거: …" 한 줄로 보여, 관리자가 JSON 을 읽지 않아도 무엇이 바뀌었는지 알게 한다.
 * 비어 있는 쪽은 생략하고, 둘 다 비면 빈 배열(필드 자체를 숨김).
 */
function roleChangeSummaryParts(log: AuditLogResponse): string[] {
  const m = log.metadata;
  if (!m) return [];
  // ROLE_UPDATE 는 before/after 스냅샷({name, description})을 남긴다 — 바뀐 칸만 "이름: A → B" 로 보인다.
  if (log.actionType === 'ROLE_UPDATE') return roleUpdateSummaryParts(m.before, m.after);
  if (log.actionType !== 'ROLE_ASSIGN' && log.actionType !== 'ROLE_PERMISSIONS_UPDATE') return [];
  const added = stringList(m.added);
  const removed = stringList(m.removed);
  return [
    added.length > 0 ? `추가: ${added.join(', ')}` : null,
    removed.length > 0 ? `제거: ${removed.join(', ')}` : null,
  ].filter((v): v is string => v !== null);
}

/**
 * 리소스 유형 옵션 목록
 * - 백엔드 호출부(AuthService/PipelineExecutionService/DatasetService/DataImportService/DataExportService/ApiConnectionNotifier)에서
 *   실제 사용 중인 resource 값: auth/api_connection/pipeline/dataset.
 * - 「데이터 임포트」(data_import)·「시스템」(system)은 뺐다(WD-465). 서버 어디에서도 그 값으로 기록하지 않는다 — 임포트는
 *   DataImportService 가 resource=dataset·action=IMPORT 로 남기고(옛 data_import 테이블도 V7 이 dataset 으로 옮겼다),
 *   "system" 은 행위자 없는 경로의 username 일 뿐 resource 값이 아니다. 고르면 항상 빈 목록이 나와 기록이 없는 것처럼 보였다.
 * - #109 회귀: auth/api_connection 매핑 누락으로 영문 raw 값 노출되던 문제 해소.
 * - role(RoleService — 역할 생성·수정·삭제·권한 교체, resourceId=역할 ID)·user(UserService — 멤버 관리·역할 교체 ROLE_ASSIGN,
 *   resourceId=대상 사용자 ID)도 사용 중이다(WD-117).
 * - security_level(SecurityLevelService — 등급 정의 생성·수정·삭제·순서·기본 등급),
 *   query_result(QueryResultExportService — 쿼리 결과 서버 내보내기, resourceId=실행 기록 ID)도 사용 중이다.
 * - pipeline_trigger(TriggerService — 트리거 생성·수정·켜기/끄기·삭제, resourceId=트리거 ID, metadata.pipelineId 로 소속 파이프라인)도
 *   사용 중이다(WD-462).
 * - report_template(ReportTemplateService — 리포트 양식 생성·수정·삭제, resourceId=양식 ID)·dataset_category
 *   (DatasetCategoryService — 카테고리 생성·수정·삭제, resourceId=카테고리 ID)도 사용 중이다(WD-464).
 * - 신규 action/resource 추가 시 apps/firehub-api 에서 `auditLogService.log(`·`audit.record(` 호출부 전수를 대조한다.
 *   운영자 평면 감사(tenant·TENANT_*·플랫폼 계정 조치)는 tenant_id 가 NULL 이라 이 화면(테넌트 감사)에는 나오지 않는다.
 */
const RESOURCES = [
  { value: 'auth', label: '인증' },
  { value: 'user', label: '사용자' },
  { value: 'role', label: '역할' },
  { value: 'dataset', label: '데이터셋' },
  // PipelineService(생성·수정·삭제, WD-462)·PipelineExecutionService(실행·취소) — resourceId=파이프라인 ID
  { value: 'pipeline', label: '파이프라인' },
  // TriggerService(트리거 생성·수정·켜기/끄기 STATUS_CHANGE·삭제, WD-462) — 테이블 이름 관례, resourceId=트리거 ID
  { value: 'pipeline_trigger', label: '트리거' },
  { value: 'api_connection', label: 'API 연결' },
  { value: 'ontology', label: '지식 모델' },
  { value: 'security_level', label: '보안 등급' },
  { value: 'query_result', label: '쿼리 결과' },
  // HostingChangeAuditor.RESOURCE — resourceId 는 슬롯 이름(CHAT/CLASSIFY/EMBEDDING)이다(WD-49).
  { value: 'ai_provider_hosting', label: 'AI 호스팅 위치' },
  // ProactiveJobAdminService.AUDIT_RESOURCE — 관리자 끄기·삭제(WD-192)·작성자 생성·수정·켜기/끄기·삭제(WD-464)
  { value: 'proactive_job', label: '스마트 작업' },
  // AnalyticsAssetKind.table() — 관리자 공유 해제·삭제(WD-199)·작성자 생성·수정·공유 켜기/끄기·삭제(WD-464)
  { value: 'dashboard', label: '대시보드' },
  { value: 'chart', label: '차트' },
  { value: 'saved_query', label: '저장 쿼리' },
  // ProactiveAuditRecorder.RESOURCE_TEMPLATE — 리포트 양식 생성·수정·삭제(WD-464)
  { value: 'report_template', label: '리포트 양식' },
  // DatasetCategoryAuditRecorder.RESOURCE_CATEGORY — 데이터셋 카테고리 생성·수정·삭제(WD-464)
  { value: 'dataset_category', label: '데이터셋 카테고리' },
  // SettingsAuditRecorder — AI 자격증명 등록·수정·삭제(resourceId=슬롯 CHAT/CLASSIFY), AI 설정(모델·시스템 프롬프트·턴 등)
  // 수정, SMTP 설정 등록·수정·삭제(WD-465). 바뀐 항목 이름(metadata.changedFields)만 있고 키·비밀번호·프롬프트 값은 없다.
  { value: 'ai_credential', label: 'AI 자격증명' },
  { value: 'ai_settings', label: 'AI 설정' },
  { value: 'smtp_settings', label: 'SMTP 설정' },
  // SettingsAuditRecorder.RESOURCE_EMBEDDING_SETTINGS — 임베딩 설정 등록·수정(resourceId=embedding, WD-469).
  // 바뀐 항목 이름(provider·model·baseUrl·apiKey·hosting)만 있고 API 키 값은 없다.
  { value: 'embedding_settings', label: '임베딩 설정' },
  // ChannelSettingsService — 알림 채널 사용 켜기/끄기(STATUS_CHANGE, resourceId=채널 EMAIL/KAKAO/SLACK)(WD-465)
  { value: 'user_channel_preference', label: '알림 채널 설정' },
];

/** 결과 필터 옵션 목록 */
const RESULTS = [
  { value: 'SUCCESS', label: '성공' },
  { value: 'FAILURE', label: '실패' },
];

/**
 * 액션 유형 enum → 한글 라벨 매핑 (#109)
 * - 테이블 컬럼/상세 다이얼로그가 영문 raw 값을 그대로 표시하던 문제 해소.
 * - 알 수 없는(미래 추가) enum은 raw 값을 fallback으로 노출 + 콘솔 경고.
 */
const ACTION_LABEL_MAP: Record<string, string> = ACTION_TYPES.reduce(
  (acc, t) => ({ ...acc, [t.value]: t.label }),
  {} as Record<string, string>,
);

/** 리소스 enum → 한글 라벨 매핑 (#109) */
const RESOURCE_LABEL_MAP: Record<string, string> = RESOURCES.reduce(
  (acc, r) => ({ ...acc, [r.value]: r.label }),
  {} as Record<string, string>,
);

/** 액션 enum 값을 한글 라벨로 변환. 매핑 없으면 raw 반환 + 경고. */
function formatAuditAction(action: string | null | undefined): string {
  if (!action) return '-';
  const label = ACTION_LABEL_MAP[action];
  if (!label) {
    console.warn(`[AuditLog] Unknown actionType: ${action}`);
    return action;
  }
  return label;
}

/** 리소스 enum 값을 한글 라벨로 변환. 매핑 없으면 raw 반환 + 경고. */
function formatAuditResource(resource: string | null | undefined): string {
  if (!resource) return '-';
  const label = RESOURCE_LABEL_MAP[resource];
  if (!label) {
    console.warn(`[AuditLog] Unknown resource: ${resource}`);
    return resource;
  }
  return label;
}

/**
 * 날짜 문자열(YYYY-MM-DD)을 브라우저 로컬 자정/하루 끝의 절대 시각(ISO 8601, Z)으로 변환.
 * - 서버는 오프셋을 존중해 그 순간을 저장 TZ 벽시계로 바꿔 비교한다(WD-11) — 오프셋 없이 보내면 서버 저장 TZ 로
 *   해석돼 브라우저 하루와 어긋날 수 있다.
 * - endDate 는 하루의 끝(23:59:59.999 로컬)으로 설정해 inclusive 범위를 구현한다.
 */
function toIsoDateTime(dateStr: string, endOfDay = false): string {
  // YYYY-MM-DD를 로컬 타임존 기준 시작/끝 시각으로 파싱 후 UTC ISO 문자열로 변환
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = endOfDay
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);
  return date.toISOString();
}

/**
 * 감사 로그 상세 보기 다이얼로그
 * - 테이블 행 클릭 시 표시: description 전문, IP, actionTime 등 전체 필드를 보여준다.
 */
function AuditLogDetailDialog({
  log,
  open,
  onClose,
}: {
  log: AuditLogResponse | null;
  open: boolean;
  onClose: () => void;
}) {
  if (!log) return null;
  const summaryParts = accessSummaryParts(log);
  const changeSummaryParts = roleChangeSummaryParts(log);

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      {/* WD-416: 이 창에는 설명 문구(DialogDescription)가 없다 — 기본 aria-describedby 가 없는 요소를 가리키지 않게 연결을 끊는다. */}
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>감사 로그 상세</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {/* 기본 정보 행 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-muted-foreground mb-1 text-xs">시간</p>
              <p className="font-medium">{formatDateTime(log.actionTime)}</p>
            </div>
            <div>
              <p className="text-muted-foreground mb-1 text-xs">사용자</p>
              {/* 사용자 입력 문자열 — 숨은 글자를 보이게(WD-1056 — 원문용, 탭·이모지는 그대로) */}
              <p className="font-medium">{escapeInvisibleInText(log.username)}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-muted-foreground mb-1 text-xs">액션</p>
              <p>{formatAuditAction(log.actionType)}</p>
            </div>
            <div>
              <p className="text-muted-foreground mb-1 text-xs">리소스</p>
              {/* 사용자 입력 문자열(리소스 ID) — 숨은 글자를 보이게(WD-1056 — 원문용, 탭·이모지는 그대로) */}
              <p>{formatAuditResource(log.resource)}{log.resourceId ? ` (${escapeInvisibleInText(log.resourceId)})` : ''}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-muted-foreground mb-1 text-xs">결과</p>
              <Badge variant={log.result === 'SUCCESS' ? 'default' : 'destructive'}>
                {log.result === 'SUCCESS' ? '성공' : '실패'}
              </Badge>
            </div>
            <div>
              <p className="text-muted-foreground mb-1 text-xs">IP 주소</p>
              <p title={log.ipAddress ?? undefined}>{formatIpAddress(log.ipAddress)}</p>
            </div>
          </div>

          {/* 설명 전문: truncate 없이 전체 표시 */}
          <div>
            <p className="text-muted-foreground mb-1 text-xs">설명</p>
            <p className="bg-muted rounded-md p-3 whitespace-pre-wrap break-words">
              {/* 사용자 입력 문자열 — 숨은 글자를 보이게(WD-1056 — 원문용, 탭·이모지는 그대로). null 이면 기존 대체값 */}
              {log.description != null ? escapeInvisibleInText(log.description) : '-'}
            </p>
          </div>

          {/* 접근 요약(WD-44) — 접근 거부·감사 등급 접근 행에서 metadata 를 한국어 한 줄로. 항목이 없으면 숨김. metadata 값(테이블 이름 등)의 숨은 글자는 Metadata 상자처럼 \uXXXX 로 보인다(WD-1031) */}
          {summaryParts.length > 0 && (
            <div>
              <p className="text-muted-foreground mb-1 text-xs">접근 요약</p>
              <p data-testid="audit-access-summary">{escapeInvisibleForDisplay(summaryParts.join(' · '))}</p>
            </div>
          )}

          {/* 변경 요약(WD-117) — 역할 교체·역할 권한 교체 행에서 추가·제거분을 한 줄로. 항목이 없으면 숨김. 역할 이름·설명의 숨은 글자는 \uXXXX 로 보인다(WD-1031) */}
          {changeSummaryParts.length > 0 && (
            <div>
              <p className="text-muted-foreground mb-1 text-xs">변경 요약</p>
              <p data-testid="audit-change-summary">{escapeInvisibleForDisplay(changeSummaryParts.join(' · '))}</p>
            </div>
          )}

          {/* 에러 메시지 (실패인 경우) */}
          {log.errorMessage && (
            <div>
              <p className="text-muted-foreground mb-1 text-xs">에러 메시지</p>
              <p className="bg-muted text-destructive rounded-md p-3 whitespace-pre-wrap break-words">
                {/* 사용자 입력 문자열 — 숨은 글자를 보이게(WD-1056 — 원문용, 탭·이모지는 그대로) */}
                {escapeInvisibleInText(log.errorMessage)}
              </p>
            </div>
          )}

          {/*
            User Agent 표시
            - 브라우저/OS 추적용 — 누가 어떤 디바이스에서 액션했는지 식별
            - 긴 문자열을 break-all 로 줄바꿈 처리, monospace 로 가독성 확보
            - userAgent 가 null/empty 인 경우 섹션 자체를 숨김 (시각 노이즈 방지)
          */}
          {log.userAgent && (
            <div>
              <p className="text-muted-foreground mb-1 text-xs">User Agent</p>
              <p className="bg-muted rounded-md p-3 font-mono text-xs break-all">
                {/* 사용자 입력 문자열 — 숨은 글자를 보이게(WD-1056 — 원문용, 탭·이모지는 그대로) */}
                {escapeInvisibleInText(log.userAgent)}
              </p>
            </div>
          )}

          {/*
            Metadata(JSON payload) 표시
            - 변경 전/후 값, 요청 파라미터 등 변경 감사의 핵심 데이터
            - JSON.stringify(..., null, 2) 로 들여쓰기, monospace + 스크롤
            - max-h-64 + overflow-auto 로 긴 payload 도 다이얼로그를 깨뜨리지 않게 함
            - metadata 가 null 이거나 빈 객체이면 섹션 자체를 숨김
          */}
          {log.metadata && Object.keys(log.metadata).length > 0 && (
            <div>
              <p className="text-muted-foreground mb-1 text-xs">Metadata</p>
              {/* WD-416: 높이가 잘려 스크롤되는 상자는 키보드로도 닿아야 한다 — Tab 으로 포커스를 받고(tabIndex=0) 화살표·PageDown 으로 아래 내용을 본다.
                  포커스를 받는 스크롤 영역은 이름이 있어야 하므로 role=region + aria-label 을 준다. */}
              <pre
                tabIndex={0}
                role="region"
                aria-label="변경 내용(Metadata)"
                className="bg-muted rounded-md p-3 font-mono text-xs max-h-64 overflow-auto whitespace-pre focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {/* WD-1031: RLO·ZWSP 같은 숨은 글자는 \uXXXX 텍스트로 보이게 한다(저장 값은 그대로). */}
                {escapeInvisibleForDisplay(JSON.stringify(log.metadata, null, 2))}
              </pre>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 페이지 크기 선택지·기본값 — SimplePagination 의 크기 선택과 같은 값. 주소의 size 는 이 목록 안의 값만 받는다 */
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const DEFAULT_PAGE_SIZE = 20;

/** patchParams 가 받는 값 — 키 이름이 곧 주소 쿼리 키다 */
type AuditUrlPatch = Partial<
  Record<'q' | 'userId' | 'action' | 'resource' | 'result' | 'from' | 'to' | 'page' | 'size', string | number>
>;

/** 날짜 범위(YYYY-MM-DD, 빈 값은 미지정) */
type DateRange = { from: string; to: string };

/** 두 날짜가 모두 있고 시작이 끝보다 늦은가 */
function isInvertedRange(from: string, to: string): boolean {
  return Boolean(from && to && from > to);
}

/**
 * 주소의 날짜 범위를 화면이 쓰는 값으로 읽는다 — 렌더와 날짜 핸들러가 같은 규칙을 쓰도록 한곳에 둔다.
 * - 형식이 틀리거나 없는 날짜(2026-13-40)는 ''(미지정).
 * - WD-1252 리뷰 후속: 주소로 들어온 시작 > 끝 범위는 다른 잘못된 주소 값처럼 기본(빈 값)으로 읽는다.
 *   다만 화면에서 날짜를 고치다 생긴 역전(#541)은 칸을 비우지 않고 안내로 보여야 하므로, 날짜 칸으로 마지막에 쓴 범위(edited)와 같으면 그대로 읽는다
 *   (한 번 고쳤다고 끄면 뒤에 링크·뒤로 가기로 들어온 역전 주소까지 안내로 보이게 된다).
 */
function readEffectiveRange(params: URLSearchParams, edited: DateRange | null): DateRange {
  const from = readDateParam(params.get('from'));
  const to = readDateParam(params.get('to'));
  const isEdited = edited?.from === from && edited.to === to;
  return isInvertedRange(from, to) && !isEdited ? { from: '', to: '' } : { from, to };
}

/**
 * 주소의 날짜 값(YYYY-MM-DD)을 읽는다 — 형식이 틀리거나 달력에 없는 날짜(2026-13-40, 2026-02-30)는 ''(미지정).
 * 잘못된 값이 toIsoDateTime 에서 Invalid Date 가 되어 toISOString 이 예외를 던지는 것을 막는다.
 */
function readDateParam(raw: string | null): string {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
  const [y, m, d] = raw.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const valid = date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
  return valid ? raw : '';
}

/** 주소 값이 허용 목록에 있으면 그대로, 없으면 ''(전체)로 읽는다 — 손으로 고친 주소가 서버에 이상한 값을 보내지 않게 */
function readOptionParam(raw: string | null, options: readonly { value: string }[]): string {
  return raw !== null && options.some((o) => o.value === raw) ? raw : '';
}

/** 감사 로그 목록 페이지 — 날짜 범위 필터 + 행 클릭 상세 보기 */
export default function AuditLogListPage() {
  // WD-1252: 필터·기간·검색어·쪽·크기는 주소 쿼리(?q·userId·action·resource·result·from·to·page·size)를 단일 진실 소스로 둔다 —
  // 새로고침·링크 공유·뒤로 가기에도 보던 조건이 남게(사용자 목록 WD-283 과 같은 규칙). 같은 값을 useState 로 다시 들지 않는다.
  // 잘못된 주소 값은 기본값으로 "읽기만" 하고 주소를 고쳐 쓰지는 않는다(범위 밖 쪽 되돌림만 예외).
  const [searchParams, setSearchParams] = useSearchParams();
  /** 검색 입력칸은 주소 값에 바로 묶고(로컬 상태와 어긋나지 않게), 조회만 디바운스한다. 서버 상한(WD-1111)으로 자른다 */
  const search = (searchParams.get('q') ?? '').slice(0, MAX_SEARCH_QUERY_LENGTH);
  const debouncedSearch = useDebounceValue(search, 300);
  // 확정 검색어: 비우기는 즉시 반영하고, 새 검색어는 디바운스 값이 입력을 따라온 뒤에만 확정한다.
  // (초기화 직후 옛 디바운스 값이 다시 조회에 쓰이지 않게 하며, 입력 중에는 직전 조회·목록을 그대로 둔다.)
  const [confirmedSearch, setConfirmedSearch] = useState(search);
  const querySearch = !search ? '' : debouncedSearch === search ? search : confirmedSearch;
  if (querySearch !== confirmedSearch) setConfirmedSearch(querySearch); // 렌더 중 상태 보정
  /** 입력값이 아직 조회에 반영되지 않은 디바운스 대기 구간 */
  const isSearchPending = search !== querySearch;
  /**
   * 사용자 필터 (#89): 빈 문자열이면 전체, 양의 정수 문자열이면 해당 user_id 정확 일치.
   * Select value는 string 만 허용하므로 number 변환은 API 호출 시 수행.
   */
  const userIdRaw = searchParams.get('userId') ?? '';
  const userId = /^[1-9]\d*$/.test(userIdRaw) ? userIdRaw : '';
  // 목록에 없는 액션·리소스·결과 값은 '' (전체)로 읽는다
  const actionType = readOptionParam(searchParams.get('action'), ACTION_TYPES);
  const resource = readOptionParam(searchParams.get('resource'), RESOURCES);
  const result = readOptionParam(searchParams.get('result'), RESULTS);
  /** 날짜 칸으로 마지막에 쓴 범위 — 화면에서 만든 역전 범위를 주소로 들어온 역전과 가른다(readEffectiveRange) */
  const [editedRange, setEditedRange] = useState<DateRange | null>(null);
  // 날짜 핸들러가 다시 그려지기 전에 연달아 불려도(주소 갱신은 전환으로 늦게 그려진다) 마지막으로 쓴 범위를 알도록 같은 값을 ref 에도 둔다
  const editedRangeRef = useRef<DateRange | null>(null);
  /** 기억한 범위를 ref·state 에 함께 쓴다 — state 는 라우터의 주소 갱신과 같은 전환으로 바꿔 "새 범위 + 옛 주소" 로 그린 중간 렌더를 막는다 */
  const rememberEditedRange = (range: DateRange | null) => {
    editedRangeRef.current = range;
    startTransition(() => setEditedRange(range));
  };
  /** 날짜 범위 필터(YYYY-MM-DD) */
  const { from: startDate, to: endDate } = readEffectiveRange(searchParams, editedRange);
  const page = parseNonNegativeInt(searchParams.get('page'), 0);
  /** 페이지당 표시 건수: 허용 목록 밖 값은 기본 20 */
  const sizeParsed = parseNonNegativeInt(searchParams.get('size'), DEFAULT_PAGE_SIZE);
  const pageSize = PAGE_SIZE_OPTIONS.includes(sizeParsed) ? sizeParsed : DEFAULT_PAGE_SIZE;

  /**
   * 주소 쿼리 갱신 — 빈 값·첫 페이지(0)·기본 크기(20)는 키를 지워 주소를 깔끔히 두고, 기록을 쌓지 않게 replace 한다.
   * 바탕은 지금 주소창(window.location.search)이다 — setSearchParams 의 prev 는 마지막 "렌더" 시점 값이라, 다시 그려지기 전에
   * 연달아 쓰면(종료일 → 시작일 입력 등) 앞선 변경을 잃는다. 라우터는 history 를 곧바로 바꾸므로 주소창은 늘 마지막 쓰기를 담는다.
   */
  const patchParams = useCallback(
    (patch: AuditUrlPatch) => {
      const next = new URLSearchParams(window.location.search);
      for (const [key, value] of Object.entries(patch)) {
        const isDefault = value === '' || (key === 'page' && value === 0) || (key === 'size' && value === DEFAULT_PAGE_SIZE);
        if (isDefault) next.delete(key);
        else next.set(key, String(value));
      }
      setSearchParams(next, { replace: true });
    },
    [setSearchParams],
  );
  const setPage = (next: number) => patchParams({ page: next });

  /** 상세 보기 다이얼로그 상태 */
  const [selectedLog, setSelectedLog] = useState<AuditLogResponse | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  // 사용자 조회 권한(user:read) — 드롭다운 노출·옵션 로드뿐 아니라 주소의 userId 필터 적용 여부도 결정한다.
  const { isAdmin } = useAuth();
  const { permissions } = useMyPermissions();
  // WD-1252 리뷰 후속: ADMIN 은 권한 코드와 상관없이 사용자를 읽을 수 있다(가드도 ADMIN 은 권한 코드 없이 들인다).
  // 권한 코드만 보면 오프라인으로 들어온 ADMIN(WD-1234 — 권한을 모른 채 화면이 열림)에게 주소의 userId 가 빈 값으로 읽혀
  // 연결되는 순간 거르지 않은 목록 요청이 먼저 나가고, 재조회 실패·재시도마다 필터가 켜졌다 꺼졌다 했다.
  // 비 ADMIN 은 가드가 권한을 받은 뒤에만 이 화면을 그리므로 권한 코드로 충분하다.
  const canReadUsers = isAdmin || permissions.has('user:read');
  // WD-1252: 사용자 필터 드롭다운은 user:read 가 있어야 보인다. 권한 없는 사람이 공유받은 `?userId=5` 주소를 열면
  // 필터가 API 에만 걸리고 화면엔 보이지 않아 풀 수도 없으므로, 권한이 없으면 주소 값을 "적용하지 않는 것"으로 읽는다(주소는 고쳐 쓰지 않음).
  const effectiveUserId = canReadUsers ? userId : '';

  // WD-15: 결과에 실제로 반영된 조건 기준 — 검색어는 디바운스된 값으로 본다(입력 중 300ms 동안 문구가 앞서가지 않게).
  const hasAnyFilter = Boolean(querySearch || effectiveUserId || actionType || resource || result || startDate || endDate);
  /** 필터와 쪽을 초기화한다. 빈 결과에서는 사용자가 고른 페이지 크기를 유지한다. */
  const resetAllFilters = (resetPageSize: boolean) => {
    // 화면에서 만든 범위 기억도 비운다 — 안 비우면 뒤에 같은 역전 주소로 돌아왔을 때 기본(빈 값) 대신 안내로 읽힌다
    rememberEditedRange(null);
    patchParams({
      q: '', userId: '', action: '', resource: '', result: '', from: '', to: '',
      page: 0,
      ...(resetPageSize && { size: DEFAULT_PAGE_SIZE }),
    });
  };

  /** 검색어 변경 — 첫 쪽으로 되돌린다 */
  const handleSearchChange = (value: string) => {
    patchParams({ q: value, page: 0 });
  };

  /**
   * 날짜 범위 역전 검사 (#541)
   * - date input은 세그먼트(연/월/일) 단위로 개별 편집이 가능해 브라우저의 min/max 네이티브 제약이
   *   편집 도중 우회될 수 있다. 시작일 > 종료일인 상태가 실제로 만들어질 수 있으므로 렌더 시점에
   *   직접 검사해, 역전된 경우 API 호출을 보류하고 "결과 없음"과 구분되는 안내를 노출한다.
   */
  const isDateRangeInverted = isInvertedRange(startDate, endDate);
  // 역전 오류 문구(<p role="alert">)의 id (WD-1574)
  // - 두 날짜 칸이 aria-invalid·aria-describedby 로 이 문구를 가리켜, 낭독기가 칸에 포커스할 때
  //   「오류 상태」와 사유를 함께 읽게 한다. useId 라 페이지 안에서 겹치지 않는다.
  const dateRangeErrorId = useId();
  // 두 칸이 같은 연결 규칙을 쓰도록 FormField 공용 도우미(linkedAriaProps, WD-660)로 한 번 만든다 — 역전이 아니면 두 속성 모두 없다.
  const dateRangeAria = linkedAriaProps({ error: isDateRangeInverted ? dateRangeErrorId : undefined });

  const auditParams = {
    search: querySearch || undefined,
    // userId 필터 (#89): "all"/'' → undefined, 숫자 문자열은 number 변환
    userId: effectiveUserId ? Number(effectiveUserId) : undefined,
    actionType: actionType || undefined,
    resource: resource || undefined,
    result: result || undefined,
    // 날짜 범위를 ISO datetime으로 변환하여 API에 전달
    startDate: startDate ? toIsoDateTime(startDate) : undefined,
    endDate: endDate ? toIsoDateTime(endDate, true) : undefined,
    size: pageSize,
  };
  // WD-1386: 검색어를 치면 주소는 q 와 page=0 으로 바로 바뀌지만 조회는 디바운스(300ms) 동안 옛 검색어(debouncedSearch)다.
  // 그대로 page 를 넘기면 그 사이 "옛 검색어 + 첫 쪽" 낭비 요청이 나가므로, 검색어가 확정되기 전에는 마지막으로 확정된 쪽을 조회에 쓴다
  // (옛 검색어 조회 키가 그대로 유지돼 추가 요청이 없다). 확정되면 주소의 page(디바운스 중 쪽 버튼으로 옮겼으면 그 쪽)를 따라간다.
  // 표시·범위 판정은 주소 page 를 그대로 쓴다.
  // 디바운스 중 다른 필터(결과·기간 등)를 바꾸면 옛 쪽을 붙잡지 않고 주소 page(0)로 조회한다 — 새 필터에 없는 옛 쪽을 받아
  // 「조건에 맞는 감사 로그가 없습니다」가 잠깐 보이지 않게(그래서 검색어를 뺀 나머지 조건을 확정 쪽과 함께 기억한다).
  // 손 머지(WD-1349 확정 검색어와 합침): 「확정」은 조회에 실제로 쓰는 querySearch 가 입력을 따라왔는지로 본다 —
  // 검색어를 비우면 querySearch 가 바로 '' 가 되므로 그때는 옛 쪽을 붙잡지 않고 주소 page 로 조회한다.
  const searchSettled = !isSearchPending;
  const otherFiltersKey = JSON.stringify({ ...auditParams, search: undefined });
  const [settled, setSettled] = useState({ page, otherFiltersKey });
  // 렌더 중 상태 보정(이전 값과 비교하는 공식 패턴) — ref 를 렌더 중 읽고 쓰지 않는다
  if (searchSettled && (settled.page !== page || settled.otherFiltersKey !== otherFiltersKey)) {
    setSettled({ page, otherFiltersKey });
  }
  const queryPage = !searchSettled && settled.otherFiltersKey === otherFiltersKey ? settled.page : page;
  const {
    data: logs,
    isLoading,
    isPending,
    isError,
    isFetching,
    isPaused,
    error: logsError,
    isPlaceholderData,
    refetch,
  } = useAuditLogs({
    ...auditParams,
    page: queryPage,
    // 날짜 범위가 역전된 상태에서는 무의미한 조회이므로 API 호출 자체를 보류한다
    enabled: !isDateRangeInverted,
  });
  // 디바운스 대기 중에는 이전 검색어의 낡은 오류를 숨긴다.
  const hasVisibleLoadError = isError && !isSearchPending;
  // 오프라인 멈춤 판정(공용 useOfflinePaused, WD-966·WD-982·WD-971): 받은 목록 없음 또는 쪽 이동 placeholder + paused 가 실제 오프라인이면 offline(안내),
  // 데이터 없이 온라인인데 paused(탭 숨김으로 재시도 멈춤)면 waiting(스켈레톤). offline 이면 흐림·inert 없이 안내를 보인다
  const { waiting, offline } = useOfflinePaused({ data: logs, isPaused, isPlaceholderData });

  // 복구 버튼이 사라질 때 표에 초점을 남기고, 오프라인 대기에는 쪽 이동 중의 흐림·inert 를 적용하지 않는다.
  const { tableProps, bodyProps, retryAction, recurringActionRef, focusTableForRefetch } = useListRetryFocus({
    isPending,
    isPlaceholderData: isPlaceholderData && !offline,
    isError: hasVisibleLoadError,
    isFetching,
    isPaused,
    // 이 표는 재조회 실패 시 캐시된 행 대신 오류 행을 그리므로 재시도도 열어 둔다.
    data: hasVisibleLoadError ? undefined : logs,
    hasCachedData: Boolean(logs),
    error: logsError,
    refetch,
  });
  const loadRetryAction = isRetryableLoadError(logsError) ? retryAction : undefined;
  // 필터를 걸지 않았어도 기본값과 다른 페이지나 크기로 조회에 실패했다면 초기화할 수 있다.
  const hasResettablePagination = hasVisibleLoadError && (page !== 0 || pageSize !== DEFAULT_PAGE_SIZE);
  const resetFiltersAction = (hasAnyFilter || hasResettablePagination) && !isForbiddenError(logsError) ? (
    <Button
      // 오류 행과 빈 행에 따로 그려지므로, 초점을 가진 채 행이 바뀌면 새 버튼으로 초점이 넘어간다(WD-1349 리뷰 후속)
      ref={recurringActionRef}
      variant="outline"
      size="sm"
      onClick={() => {
        // 초기화로 버튼이 사라지기 전에 초점을 표로 옮긴다.
        focusTableForRefetch();
        resetAllFilters(isError);
      }}
    >
      필터 초기화
    </Button>
  ) : undefined;

  // 크기(size)는 기억 초기화 키에서 뺀다 (WD-1025): 크기만 바뀌면 쪽 정보 기억을 남겨 SimplePagination 이 사라졌다 다시 마운트되지 않게 한다
  // (크기 선택의 초점 보존). 전체 건수는 크기와 무관하다. 다른 조회 조건이 바뀌면 기존대로 비운다.
  const { totalElements } = useLastPageInfo(logs, { ...auditParams, size: undefined });
  // 쪽 수는 기억한 건수를 지금 크기로 나눠 센다 — 응답이 없는 동안(크기 변경 대기·오프라인·실패)에도 옛 크기 기준의
  // 없는 쪽 버튼(예: 45건·50개씩인데 3쪽)이 남지 않는다(WD-1025 code-review). 응답이 있으면 서버 totalPages 와 같다.
  const totalPages = totalElements === undefined ? 0 : Math.ceil(totalElements / pageSize);

  // 캐시 정리용 클라이언트 — 범위 밖 되돌리기 때 낡은 목록 캐시를 비우는 데 쓴다
  const queryClient = useQueryClient();

  // 범위 밖 쪽(총 건수가 줄어 마지막 쪽 뒤로 밀림)은 빈 목록을 「조건에 맞는 감사 로그가 없습니다」로
  // 오해하지 않게 마지막 유효 쪽으로 옮긴다 — 사용자 목록(WD-283)·데이터셋 목록(WD-146)과 같은 처리.
  // isPlaceholderData 일 때는 판정하지 않는다 — 쪽을 옮기는 동안 이전 쪽 data 를 유지하는 WD-932 placeholder 는
  // 지금 쪽의 totalPages 를 아직 모르는데, 그 값으로 범위 밖을 잡으면 진행 중인 이동이 되돌려진다(WD-982).
  // WD-1386: 검색어 디바운스 중에는 logs 가 확정 쪽(queryPage) 결과라 주소 page 와 맞지 않으므로 판정하지 않는다
  const pageOutOfRange = searchSettled && !!logs && !isPlaceholderData && page > 0 && page >= Math.max(logs.totalPages, 1);
  useEffect(() => {
    if (!pageOutOfRange || !logs) return;
    // 되돌아갈 쪽의 캐시를 비운다 — 무효화(stale 표시)만 하면 캐시에 남은 낡은 총 건수(예: 「총 25건」)가
    // 그대로 그려져 스크린리더가 먼저 낭독하므로, 지워 버려 되돌아간 쪽이 이전 쪽 결과를 자리표시자로 받고
    // 곧바로 새 총 건수를 다시 읽게 한다(캐시가 남아 있으면 자리표시자 대신 낡은 값이 나온다).
    // 키 전체를 지우는 것은 의도적이다 — 줄어든 뒤라면 이전에 본 쪽·필터 조합은 무엇이든 줄어들기 전 값이다.
    queryClient.removeQueries({ queryKey: ['auditLogs'] });
    // 범위 밖 쪽을 마지막 유효 쪽으로 바로잡는다 — 주소의 page 키를 고쳐 쓴다(사용자 목록·데이터셋 목록도 같은 되돌림).
    patchParams({ page: Math.max(logs.totalPages - 1, 0) });
  }, [pageOutOfRange, logs, queryClient, patchParams]);

  /**
   * 표를 스켈레톤으로 그려야 하는 때.
   * - `isLoading`: 지금 쪽을 아직 받아오지 않았다.
   * - `pageOutOfRange`: 범위 밖 쪽 — 되돌리는 동안.
   * - 자리표시자가 빈 목록: 위 되돌림으로 캐시를 비운 뒤라, 남아 있던 자리표시자(범위 밖 응답의 빈 목록)가
   *   잠깐이라도 「감사 로그가 없습니다」로 그려지면 안 된다 — 되돌아온 쪽의 새 결과가 올 때까지 스켈레톤.
   *   자리표시자에 든 총 건수는 범위 밖 응답이 준 값이라 이미 줄어든 뒤 값이므로 낭독돼도 낡지 않다.
   */
  const showSkeleton = (isError && isSearchPending) || isLoading || pageOutOfRange || (!!logs && isPlaceholderData && logs.content.length === 0);

  /**
   * 사용자 필터 검색 상태 (WD-1413)
   * - userSearch: 팝업 검색 칸에 친 값. 팝업이 닫히면 SearchableSelect 가 '' 로 알려 와 다시 열면 처음 목록(첫 100명)이 보인다.
   * - 서버 검색은 입력이 멈춘 뒤(300ms)에만 보낸다 — 글자마다 GET /users 를 쏘지 않게(UserCombobox 와 같은 값).
   *   trim 한 값을 디바운스한다 — 공백만 친 입력은 질의가 그대로라 「검색 중...」도 요청도 만들지 않는다.
   * - 검색 칸이 비면(팝업을 닫거나 다 지움) 디바운스를 기다리지 않고 질의도 바로 비운다(WD-1413 리뷰) —
   *   공용 useDebounceValue 는 옛 값을 300ms 쥐고 있어, 닫았다 곧바로 열어 다른 말을 치면 앞 검색어 결과가 잠깐 보였다.
   * - knownUser: 주소의 userId 사용자로 마지막에 본 항목(라벨·keywords 포함). 직접 고른 사용자든 주소로 들어온 사용자(?userId=5)든
   *   목록에서 한 번 보았으면 기억해, 검색어를 바꿔 결과 밖으로 밀려나도(새 검색 로딩 중 포함) 칸 라벨이 「사용자 #id」로 바뀌지 않게 한다.
   */
  const [userSearch, setUserSearch] = useState('');
  const [debouncedUserSearch, setDebouncedUserSearch] = useState('');
  useEffect(() => {
    const q = userSearch.trim();
    if (q === '') return;
    const timer = setTimeout(() => setDebouncedUserSearch(q), 300);
    return () => clearTimeout(timer);
  }, [userSearch]);
  /** 검색 칸 입력 — 비었으면 디바운스된 질의도 바로 비워 첫 100명 조회로 돌아간다 */
  const handleUserSearchChange = (rawNext: string) => {
    // WD-1413 리뷰: 서버가 1,000자 초과 검색어를 400 으로 거절하고 아주 긴 붙여넣기는 URL 길이 초과로도 실패하므로 같은 상한으로 자른다
    // (입력 칸 maxLength 는 IME 조합 종료·붙여넣기 경로에서 지켜지지 않을 수 있어 여기서도 자른다)
    const next = clampToMaxLength(rawNext, MAX_SEARCH_QUERY_LENGTH);
    setUserSearch(next);
    if (next.trim() === '') setDebouncedUserSearch('');
  };
  const [knownUser, setKnownUser] = useState<SearchableSelectOption | null>(null);

  /**
   * 사용자 필터 dropdown 옵션 로드 (#89)
   * - GET /users 는 user:read — 감사 로그 화면은 audit:read 만으로 열리므로(WD-121) 권한이 있을 때만 읽고,
   *   없으면 필터 자체를 숨긴다(고를 사용자가 없는 드롭다운은 쓸모가 없고, 확실히 403 일 요청도 보내지 않는다).
   * - 한 번에 100명까지 불러온다(WD-1404: 목록은 검색형 선택이 걸러 보임). 검색어가 없으면 첫 100명이고,
   *   검색어를 치면 서버가 이름·아이디·이메일 부분 일치로 찾은 100명까지를 돌려줘 100명을 넘는 사용자도 고를 수 있다(WD-1413).
   */
  const userQuery = debouncedUserSearch;
  const {
    data: usersPage,
    isFetching: usersFetching,
    isError: usersError,
    refetch: refetchUsers,
  } = useUsers(
    { search: userQuery || undefined, size: 100 },
    // WD-1413 리뷰: 검색어를 더 칠 때마다 직전 결과를 새 결과가 올 때까지 보여 옵션이 비었다 차는 깜빡임을 막는다.
    // 검색어를 비운(첫 100명) 조회에는 쓰지 않는다 — 닫았다 열었을 때 앞 검색어 결과가 처음 목록 자리에 보이면 안 된다.
    { enabled: canReadUsers, keepPreviousResults: userQuery !== '' },
  );
  /** 서버 검색 중 — 입력이 디바운스를 기다리거나 요청이 진행 중이면 빈 목록 자리에 「검색 중...」을 보인다 */
  const userSearching = userSearch.trim() !== userQuery || usersFetching;

  // 주소의 userId 사용자가 지금 목록에 있으면 그 항목을 기억한다(WD-1413 리뷰) — 렌더 중 상태 맞추기(React 권장 패턴):
  // 값이 같으면 다시 넣지 않아 한 번만 다시 그린다. 주소로 들어온 사용자도 첫 목록에서 본 라벨을 검색 중에 잃지 않는다.
  const listedUser = userId ? usersPage?.content.find((u) => String(u.id) === userId) : undefined;
  if (listedUser && knownUser?.value !== userId) {
    setKnownUser(toUserOption(listedUser));
  }

  /**
   * 사용자 필터 옵션 (WD-1404): 「전체 사용자」 + 주소의 userId 가 불러온 목록 밖이면 「사용자 #<id>」 + 사용자 목록.
   * 빈 칸 대신 걸린 필터를 알 수 있게 하고, 매 렌더 새 배열이 만들어지지 않게 useMemo 로 묶는다.
   */
  const userOptions = useMemo(() => {
    const users = usersPage?.content ?? [];
    const opts: SearchableSelectOption[] = [{ value: 'all', label: '전체 사용자' }];
    // 목록을 아직 못 받았거나(로딩·실패) 목록 밖이면 걸린 필터가 「전체 사용자」로 보이지 않게 항목을 따로 넣는다(WD-1404 리뷰).
    // WD-1413: 고르거나 목록에서 본 적 있는 사용자면 그 라벨을 그대로 쓴다(검색어를 바꿔 결과 밖으로 밀려나도 칸 라벨 유지) —
    // 한 번도 보지 못한 userId(첫 100명 밖 사용자로 주소를 직접 연 경우)만 「사용자 #<id>」.
    if (userId && !users.some((u) => String(u.id) === userId)) {
      opts.push(knownUser?.value === userId ? knownUser : { value: userId, label: `사용자 #${userId}` });
    }
    for (const u of users) opts.push(toUserOption(u));
    return opts;
  }, [usersPage, userId, knownUser]);

  /** 드롭다운 필터 변경 — 'all' 은 미지정('')으로 바꾸고 첫 쪽으로 되돌린다 */
  const handleFilterChange = (key: 'userId' | 'action' | 'resource' | 'result') => (value: string) => {
    patchParams({ [key]: value === 'all' ? '' : value, page: 0 });
  };

  /**
   * 사용자 필터 선택 — 고른 항목을 knownUser 로 기억한다('all' 은 기억을 비운다)(WD-1413). 주소 갱신은 handleFilterChange 가 한다.
   * 고르면 팝업이 닫혀 질의가 첫 100명으로 바로 돌아가므로, 검색 결과에서 고른 사용자는 여기서 기억해야 라벨을 잃지 않는다.
   */
  const handleUserChange = (value: string | undefined) => {
    const next = value ?? 'all';
    setKnownUser(next === 'all' ? null : (userOptions.find((o) => o.value === next) ?? null));
    handleFilterChange('userId')(next);
  };

  /**
   * 날짜 필터 변경 시 첫 쪽으로 되돌린다.
   * - 반대쪽 값은 렌더 시점 값(startDate/endDate)이 아니라 지금 주소창을 화면 규칙(readEffectiveRange)으로 읽은 값이다 —
   *   렌더 값을 쓰면 다시 그려지기 전에 두 칸을 연달아 고칠 때 앞서 고친 칸이 옛 값으로 되돌아간다(리뷰 지적).
   *   같은 규칙이라 빈 값으로 읽던 주소의 역전 범위·형식이 틀린 값은 고치는 순간 지워지고, 칸에 없던 날짜가 되살아나지 않는다.
   */
  const handleDateChange = (key: 'from' | 'to') => (e: React.ChangeEvent<HTMLInputElement>) => {
    const current = readEffectiveRange(new URLSearchParams(window.location.search), editedRangeRef.current);
    const range = { ...current, [key]: e.target.value };
    patchParams({ ...range, page: 0 });
    rememberEditedRange(range);
  };

  /** 행 클릭 → 상세 보기 다이얼로그 열기 */
  const handleRowClick = (log: AuditLogResponse) => {
    setSelectedLog(log);
    setDetailOpen(true);
  };

  return (
    <div className="space-y-6">
      <PageHeading>감사 로그</PageHeading>

      <div className="flex flex-wrap items-center gap-4">
        {/*
          WD-1544: 검색 칸(flex-1, basis 0)은 스스로 최소 폭을 주장하지 못해 1440px·AI 패널 열림에서
          127px 까지 줄고 placeholder 「설명으로 검색...」 이 잘렸다. min-w-60(240px) 을 지키면 폭이 모자랄 때
          기간 필터가 다음 줄로 내려가고(WD-1206 데이터셋 검색과 같은 값) 검색 칸은 max-w-sm(384px) 까지 자란다.
        */}
        <SearchInput
          className="min-w-60"
          placeholder="설명으로 검색..."
          value={search}
          onChange={handleSearchChange}
          // WD-1111: 서버가 1,000자 초과 검색어를 400 으로 거절하므로 입력 단계에서 같은 상한을 건다
          maxLength={MAX_SEARCH_QUERY_LENGTH}
        />

        {/*
          사용자 필터 (#89, WD-1404)
          - free-text 검색은 username 부분 일치라 동명이인/오타 노이즈 발생 → user_id 정확 일치 필터 추가.
          - WD-1404: Radix Select 는 닫혀 있어도 항목을 모두 그리고 열 때 항목마다 위치를 재어, 옵션 수(최대 100명)에 비례해 열기·선택이 멈췄다.
            앱의 검색형 선택(SearchableSelect, cmdk)으로 바꿨다 — 열 때 그리는 항목 수는 같지만 항목이 가벼워 운영 빌드 4x 측정에서
            옵션 3개짜리 「결과」 필터와 같은 수준이 됐다. 이름·아이디로 걸러 찾을 수 있고 동명이인도 아이디로 구분한다.
          - aria-label로 스크린리더 사용자가 필터 의도를 알 수 있도록 한다.
        */}
        {canReadUsers && (
          <SearchableSelect
            value={userId || 'all'}
            onChange={handleUserChange}
            options={userOptions}
            // WD-1413: 검색어를 서버로 보내 100명 밖 사용자도 찾는다(걸러내기는 SearchableSelect 가 한 번 더 한다)
            onSearchChange={handleUserSearchChange}
            loading={userSearching}
            // WD-1413 리뷰: 검색 실패(네트워크·5xx)를 「일치하는 사용자가 없습니다」로 보이지 않고 오류·다시 시도로 알린다
            error={usersError}
            errorText="사용자 목록을 불러오지 못했습니다."
            onRetry={() => void refetchUsers()}
            aria-label="사용자 필터"
            label="사용자 필터"
            placeholder="전체 사용자"
            searchPlaceholder="이름·아이디로 검색..."
            // WD-1413 리뷰: 검색 칸에도 서버 검색어 상한을 건다
            searchMaxLength={MAX_SEARCH_QUERY_LENGTH}
            emptyText="일치하는 사용자가 없습니다."
            className="w-[180px]"
            contentClassName="w-80"
          />
        )}

        {/* 폭 180px — '감사 등급 데이터 접근' 같은 긴 라벨이 잘리지 않게. 그래도 잘리면 title 로 전체 라벨을 보인다 */}
        <FilterSelect
          value={actionType || 'all'}
          onValueChange={handleFilterChange('action')}
          aria-label="액션 유형 필터"
          placeholder="액션 유형"
          title={actionType ? formatAuditAction(actionType) : '전체 액션'}
          className="w-[180px]"
          options={ACTION_FILTER_OPTIONS}
        />

        <FilterSelect
          value={resource || 'all'}
          onValueChange={handleFilterChange('resource')}
          aria-label="리소스 필터"
          // 방어용 대체 문구 — URL 의 알 수 없는 값은 '전체 …' 로 정규화돼 보통 보이지 않는다
          placeholder="리소스"
          className="w-[140px]"
          options={[{ value: 'all', label: '전체 리소스' }, ...RESOURCES]}
        />

        <FilterSelect
          value={result || 'all'}
          onValueChange={handleFilterChange('result')}
          aria-label="결과 필터"
          // 방어용 대체 문구 — URL 의 알 수 없는 값은 '전체 …' 로 정규화돼 보통 보이지 않는다
          placeholder="결과"
          className="w-[120px]"
          options={[{ value: 'all', label: '전체 결과' }, ...RESULTS]}
        />

        {/*
          날짜 범위 필터: 시작일 ~ 종료일
          max-sm:flex-wrap — 150px 고정 Input 2개 + `~`가 min-content 325px 덩어리라
          320px(가용 272px)에서 <main>을 29px 넘겼다(#357, WCAG SC 1.4.10).
          폭을 flex-1로 줄이면 123px가 되어 date input 내부 텍스트(mm/dd/yyyy)가 잘리므로,
          줄바꿈으로 해결한다. max-sm 한정이라 sm 이상 데스크톱 표현은 그대로다.
        */}
        <div className="flex items-center gap-2 max-sm:flex-wrap">
          <Input
            type="date"
            aria-label="시작 날짜"
            className="w-[150px]"
            value={startDate}
            max={endDate || undefined}
            {...dateRangeAria}
            onChange={handleDateChange('from')}
          />
          <span className="text-muted-foreground text-sm">~</span>
          <Input
            type="date"
            aria-label="종료 날짜"
            className="w-[150px]"
            value={endDate}
            min={startDate || undefined}
            {...dateRangeAria}
            onChange={handleDateChange('to')}
          />
        </div>
      </div>

      {/*
        날짜 범위 역전 인라인 경고 (#541)
        - date input의 min/max 속성은 달력 UI에서만 강제되고 세그먼트 타이핑 편집으로는 우회될 수 있어,
          "감사 로그가 없습니다"라는 일반 빈 상태와 구분되는 명시적 안내가 필요하다.
        - WD-1574: 이 문구에 id 를 달아 두 날짜 칸의 aria-describedby 가 가리키게 한다(aria-invalid 와 짝).
      */}
      {isDateRangeInverted && (
        <p id={dateRangeErrorId} role="alert" className="text-sm text-destructive">
          날짜 범위가 올바르지 않습니다. 시작일은 종료일 이전이어야 합니다.
        </p>
      )}

      <div className="rounded-md border">
        <Table aria-label="감사 로그" {...tableProps}>
          <TableHeader>
            <TableRow>
              <TableHead>시간</TableHead>
              <TableHead>사용자</TableHead>
              <TableHead>액션</TableHead>
              <TableHead>리소스</TableHead>
              <TableHead>설명</TableHead>
              <TableHead>결과</TableHead>
              <TableHead>IP</TableHead>
            </TableRow>
          </TableHeader>
          {/* inert: 이동 중 낡은 행은 마우스뿐 아니라 키보드(Tab·Enter)로도 상세를 열 수 없게 한다.
              포커스는 nav 버튼에서 이동을 시작하므로 inert 영역 안에 있지 않아 포커스가 빠지지 않는다. */}
          <TableBody {...bodyProps}>
            {isDateRangeInverted ? (
              // 날짜 범위 역전 상태 — "결과 없음"과 구분되는 전용 메시지 (#541)
              <TableEmptyRow colSpan={7} message="날짜 범위가 올바르지 않아 조회할 수 없습니다." />
            ) : showSkeleton || waiting ? (
              <TableSkeletonRows columns={7} rows={5} />
            ) : offline ? (
              // 오프라인 쪽 이동 대기는 흐림·inert 없이 안내를 보인다(WD-982, useOfflinePaused)
              <TableEmptyRow colSpan={7} message={offlineListMessage('감사 로그')} />
            ) : hasVisibleLoadError ? (
              // 403 은 권한 안내, 그 밖은 서버 사유·기본 문구 — 다른 목록과 같은 공용 규칙(WD-990).
              <TableErrorRow
                colSpan={7}
                {...listLoadErrorProps(logsError, '감사 로그')}
                action={(loadRetryAction || resetFiltersAction) && (
                  <div className="flex flex-wrap justify-center gap-x-2 [&>button]:mt-3">
                    {loadRetryAction}
                    {resetFiltersAction}
                  </div>
                )}
              />
            ) : logs && logs.content.length > 0 ? (
              logs.content.map((log) => (
                // 행 클릭 시 상세 보기 다이얼로그를 열어 truncate된 description 전문을 표시한다
                <TableRow
                  key={log.id}
                  className="row-hover cursor-pointer"
                  onClick={() => handleRowClick(log)}
                >
                  <TableCell className="whitespace-nowrap text-sm">
                    {/* 키보드 접근성(WD-396): 행 클릭은 마우스로만 열리므로 일시 칸을 상세 버튼으로 둔다 — Tab 으로 닿고 Enter 로
                        상세(메타데이터·오류 내용)를 연다. 누가·무엇을은 같은 행의 칸이 읽어 주므로 이름은 「일시 상세 보기」로 둔다.
                        클릭은 행 onClick 과 겹쳐 두 번 열리지 않게 번지지 않게 막는다. */}
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      aria-label={`${formatDateTime(log.actionTime)} 상세 보기`}
                      className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRowClick(log);
                      }}
                    >
                      {formatDateTime(log.actionTime)}
                    </button>
                  </TableCell>
                  {/* 사용자 입력 문자열 — 숨은 글자를 보이게(WD-1056 — 원문용, 탭·이모지는 그대로) */}
                  <TableCell className="font-medium">{escapeInvisibleInText(log.username)}</TableCell>
                  <TableCell>{formatAuditAction(log.actionType)}</TableCell>
                  <TableCell>{formatAuditResource(log.resource)}</TableCell>
                  {/* 사용자 입력 문자열 — 숨은 글자를 보이게(WD-1056 — 원문용, 탭·이모지는 그대로). null 이면 기존 대체값 */}
                  <TableCell className="max-w-xs truncate">{log.description != null ? escapeInvisibleInText(log.description) : '-'}</TableCell>
                  <TableCell>
                    <Badge variant={log.result === 'SUCCESS' ? 'default' : 'destructive'}>
                      {log.result === 'SUCCESS' ? '성공' : '실패'}
                    </Badge>
                  </TableCell>
                  <TableCell
                    className="text-sm text-muted-foreground"
                    title={log.ipAddress ?? undefined}
                  >
                    {formatIpAddress(log.ipAddress)}
                  </TableCell>
                </TableRow>
              ))
            ) : (
              // WD-15: admin 과 같은 빈 상태 — 필터가 걸린 빈 결과는 "기록 없음" 과 구분하고 한 번에 되돌릴 행동을 준다.
              // searchKeyword 분기(검색 초기화)는 쓰지 않는다: 같은 동작에 라벨이 둘로 갈리고, 날짜·셀렉트까지 지워 라벨과 어긋난다.
              <TableEmptyRow
                colSpan={7}
                message={hasAnyFilter ? '조건에 맞는 감사 로그가 없습니다.' : '감사 로그가 없습니다.'}
                emptyAction={resetFiltersAction}
              />
            )}
          </TableBody>
        </Table>
      </div>

      {/* WD-982 리뷰 후속: 응답을 받았으면(0건 결과 포함, totalPages 0) 「페이지당」 줄을 남겨 크기를 바꿀 수 있게 한다. 날짜 역순은 조회 보류라 data 가 남아 있어도 제외한다.
          WD-982: 기억한 쪽 수가 있을 때만 그린다 — 다음 쪽 실패·이동 중에는 기억값으로 남아 이전 쪽으로 돌아갈 수 있고,
          첫 로딩·날짜 역순·첫 조회 실패(기억 0)에는 「페이지당」 줄만 홀로 보이지 않는다. 쪽 수가 1 이하면 컴포넌트가 스스로 숨긴다 */}
      {(totalPages > 0 || (!!logs && !isDateRangeInverted)) && (
        <SimplePagination
          page={page}
          totalPages={totalPages}
          onPageChange={setPage}
          totalElements={totalElements}
          pageSize={pageSize}
          onPageSizeChange={(size) => patchParams({ size, page: 0 })}
        />
      )}

      {/* 감사 로그 상세 보기 다이얼로그 */}
      <AuditLogDetailDialog
        log={selectedLog}
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
      />
    </div>
  );
}

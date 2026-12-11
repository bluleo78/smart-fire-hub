package com.smartfirehub.platform.repository;

import com.smartfirehub.platform.dto.TenantLabel;
import com.smartfirehub.platform.dto.TenantMemberResponse;
import com.smartfirehub.platform.dto.TenantSummaryResponse;
import java.util.List;
import java.util.Optional;

/**
 * 플랫폼 운영 콘솔용 테넌트(tenant 테이블)와 멤버십(membership) 저장·조회 리포지토리.
 *
 * <p>구현은 {@code JooqPlatformTenantRepository}(jOOQ/PostgreSQL) 이다 — WD-485.
 */
public interface PlatformTenantRepository {

  /** 테넌트 행을 만들고 id 를 돌려준다. slug 중복은 UNIQUE 제약이 잡는다. */
  long insertTenant(String slug, String name);

  /**
   * 초기 Owner 멤버십을 만든다. 이미 있으면 아무것도 하지 않는다(멱등).
   *
   * <p>{@code membership_unique(user_id, tenant_id)} 가 있어 ON CONFLICT 로 멱등하게 만든다 — 운영자가 생성을 재시도해도
   * 터지지 않아야 한다.
   */
  void insertOwnerMembership(long tenantId, long userId);

  /** slug 가 이미 쓰이고 있는지. UNIQUE 위반을 500 이 아니라 400 으로 돌려주기 위해 미리 본다. */
  boolean slugExists(String slug);

  /** 테넌트가 있는지. 존재만 확인하는 호출처가 멤버 수 집계까지 하는 {@link #findById} 를 부르지 않게 한다. */
  boolean existsById(long tenantId);

  /**
   * 테넌트의 slug·이름만 읽는다(멤버 수 집계 없음). 없으면 empty.
   *
   * <p>감사 details 처럼 라벨만 필요한 곳이 멤버 수를 세는 {@link #findById} 를 부르지 않게 한다 — 행 잠금 안에서 불필요한 집계 쿼리를 늘리지 않기
   * 위해서다(WD-1180).
   */
  Optional<TenantLabel> findLabelById(long tenantId);

  /** 전체 테넌트 목록(id 오름차순) + 멤버 수 집계. */
  List<TenantSummaryResponse> findAll();

  /** 테넌트 하나. 없으면 empty — 호출처가 404 로 바꾼다. */
  Optional<TenantSummaryResponse> findById(long tenantId);

  /**
   * 테넌트 상태를 바꾸고 바뀐 행 수를 돌려준다. 0 이면 없는 테넌트이거나 이미 그 상태다.
   *
   * <p>{@code status <> ?} 조건이 동시 요청을 가른다(WD-322): 두 트랜잭션이 함께 들어오면 뒤 요청은 앞 요청의 행 잠금을 기다렸다가 커밋된 새
   * 상태로 조건을 다시 평가해 0 행이 된다(PostgreSQL READ COMMITTED). 호출자는 0 이면 감사를 남기지 않는다.
   */
  int updateStatus(long tenantId, String status);

  /**
   * 호출 트랜잭션 안에서 테넌트 행을 공유 잠금으로 읽어 status 를 돌려준다. 없으면 empty (WD-1326).
   *
   * <p>멤버 추가가 "정지되지 않았다"는 판단을 커밋까지 유지하게 하려는 것이다. 공유 잠금({@code FOR SHARE})은 정지 UPDATE 의 행 잠금과 서로
   * 충돌해 둘 중 하나가 상대 커밋을 기다리므로 정지-후-추가 경합이 사라진다. 한편 공유 잠금끼리는 PostgreSQL 에서 충돌하지 않아 같은 테넌트에 대한
   * 동시 멤버 추가는 서로 막지 않는다. Tibero 는 공유 잠금이 없어 {@code FOR UPDATE} 로 대신한다. 트랜잭션 밖에서 부르면 잠금이 즉시 풀려
   * 의미가 없으므로 반드시 쓰기 트랜잭션 안에서 호출한다.
   */
  Optional<String> lockStatus(long tenantId);

  /**
   * 테넌트의 멤버 목록.
   *
   * <p>{@code "user"} 는 예약어라 인용이 필요하다. 도메인 권한(테넌트 평면 role)은 읽지 않는다 — 그것은 RLS 아래에 있고 운영자에게는 컨텍스트가
   * 없다.
   *
   * <p>전역 계정 활성({@code u.is_active})도 함께 읽는다 — 멤버십이 ACTIVE 여도 운영자가 비활성화한 계정은 로그인할 수 없다(WD-313).
   */
  List<TenantMemberResponse> findMembers(long tenantId);
}

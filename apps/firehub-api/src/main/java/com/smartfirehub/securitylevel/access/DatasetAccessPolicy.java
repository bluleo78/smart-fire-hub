package com.smartfirehub.securitylevel.access;

/**
 * 데이터셋 접근 판정 — 순수 함수(스펙 §4.1). DB·Spring 을 모른다.
 *
 * <p>왜 순수 함수인가: 같은 규칙이 상세(이 함수), 목록(SQL 조각 — {@code JooqDatasetVisibility#condition}), SQL 경로에서
 * 쓰인다. 규칙의 정본을 한 곳에 두고 조합 매트릭스로 고정해야 SQL 조각과의 일치 테스트가 의미를 갖는다.
 */
public final class DatasetAccessPolicy {

  /** '권한 필요' 등급 내보내기 권한(스펙 §2.6). S4 가 강제 경로에 연결한다. */
  public static final String EXPORT_RESTRICTED_PERMISSION =
      com.smartfirehub.securitylevel.SecurityPermissions.EXPORT_RESTRICTED;

  private DatasetAccessPolicy() {}

  /** VIEW 만 묻는 단축형 — 목록 SQL 조각과의 일치 테스트가 이것을 기준으로 삼는다. */
  public static boolean canView(
      int userRank, boolean onAllowlist, boolean tenantAdmin, LevelPolicy level) {
    return decide(
            new AccessInput(
                userRank,
                onAllowlist,
                tenantAdmin,
                level,
                DatasetAction.VIEW,
                java.util.Set.of(),
                null))
        .allowed();
  }

  /** 스펙 §2.5: VIEW 를 먼저 판정하고, 통과한 경우에만 행위별 정책을 본다. */
  public static Decision decide(AccessInput in) {
    LevelPolicy level = in.level();
    if (level == null) {
      // 등급을 모르는 데이터셋은 볼 수 없다(fail-closed).
      return Decision.deny("LEVEL_UNKNOWN", null, null);
    }
    Long levelId = level.id();
    if (in.userRank() < level.rank()) {
      return Decision.deny("CLEARANCE_INSUFFICIENT", levelId, "rank");
    }
    if (level.allowlistRequired()
        && !in.onAllowlist()
        && !(level.adminBypass() && in.tenantAdmin())) {
      return Decision.deny("NOT_ON_ALLOWLIST", levelId, "allowlist_required");
    }
    return switch (in.action()) {
      case VIEW -> Decision.allow(levelId);
      case EXPORT -> decideExport(in, level);
      case AI -> decideAi(in, level);
      case SHARE ->
          level.sharePolicy() == LevelPolicy.SharePolicy.ALLOW
              ? Decision.allow(levelId)
              : Decision.deny("SHARE_DENIED", levelId, "share_policy");
    };
  }

  /**
   * EXPORT 정책만의 판정(VIEW 는 이미 통과한 경우, 스펙 §4.4). 목록 행·상세의 exportAllowed 플래그와 결정 함수가 같은 규칙을 쓰게 한 곳에
   * 둔다.
   */
  public static boolean exportPolicyAllows(
      LevelPolicy.ExportPolicy p, java.util.Set<String> permissions) {
    return switch (p) {
      case ALLOW -> true;
      case PERMISSION -> permissions != null && permissions.contains(EXPORT_RESTRICTED_PERMISSION);
      case DENY -> false;
    };
  }

  private static Decision decideExport(AccessInput in, LevelPolicy level) {
    if (exportPolicyAllows(level.exportPolicy(), in.permissions())) {
      return Decision.allow(level.id());
    }
    // 거부 사유 코드는 정책별로 구분한다 — 응답 문구(권한 필요/불가)와 감사 사유가 이 코드로 갈린다.
    return level.exportPolicy() == LevelPolicy.ExportPolicy.PERMISSION
        ? Decision.deny("EXPORT_PERMISSION_REQUIRED", level.id(), "export_policy")
        : Decision.deny("EXPORT_DENIED", level.id(), "export_policy");
  }

  private static Decision decideAi(AccessInput in, LevelPolicy level) {
    return switch (level.aiPolicy()) {
      case ALL -> Decision.allow(level.id());
      // hosting 이 null 이면 외부로 간주한다 — 호출자가 위치를 모르면 보수적으로 막는다.
      case SELF_HOSTED_ONLY ->
          in.hosting() == ProviderHosting.SELF_HOSTED
              ? Decision.allow(level.id())
              : Decision.deny("AI_EXTERNAL_DENIED", level.id(), "ai_policy");
      case DENY -> Decision.deny("AI_DENIED", level.id(), "ai_policy");
    };
  }

  /**
   * 등급 정책만으로 본 AI 허용(사용자 없음 — 임베딩·SQL 조각과 같은 규칙). hosting 이 null 이면 decideAi 처럼 외부로 본다. decideAi 와의
   * 일치는 DatasetAccessPolicyTest 가 고정한다.
   */
  public static boolean aiAllowedForLevel(LevelPolicy level, ProviderHosting hosting) {
    return switch (level.aiPolicy()) {
      case ALL -> true;
      case SELF_HOSTED_ONLY -> hosting == ProviderHosting.SELF_HOSTED;
      case DENY -> false;
    };
  }

  /**
   * 등급을 from 에서 to 로 바꾸면 새로 볼 수 있는 사람이나 AI 가 생기는가(WD-2065). 순위가 올라도 허용 목록이 필요 없어지거나, 허용 목록 등급에서 관리자
   * 우회가 켜지거나, AI·공유 정책이 느슨해지면 넓어진 것이다. 내보내기 정책은 열람 범위를 바꾸지 않아 보지 않는다.
   */
  public static boolean widens(LevelPolicy from, LevelPolicy to) {
    return to.rank() < from.rank()
        || allowlistTier(to) < allowlistTier(from)
        // 정책 enum 은 느슨한 것부터 적혀 있다 — 순서가 앞이면 느슨해진 것이다.
        || to.aiPolicy().compareTo(from.aiPolicy()) < 0
        || to.sharePolicy().compareTo(from.sharePolicy()) < 0;
  }

  /**
   * 내용이 지워진 데이터셋의 기록에 남길 등급으로 a 가 b 보다 엄한가(WD-2065). 지워진 기록은 허용 목록에 없는 것으로 판정하므로 허용 목록 등급은 아무도(우회가
   * 켜져 있으면 관리자만) 못 본다 — 그래서 순위보다 이것을 먼저 비교한다. AI 는 지워진 기록의 원문을 언제나 받지 못하므로 AI·공유 정책은 보지 않는다.
   */
  public static boolean stricterForDeleted(LevelPolicy a, LevelPolicy b) {
    int byAllowlist = Integer.compare(allowlistTier(a), allowlistTier(b));
    return byAllowlist != 0 ? byAllowlist > 0 : a.rank() > b.rank();
  }

  /** 허용 목록에 없는 사람에게 얼마나 닫혀 있는가 — 0 순위만 본다, 1 관리자만, 2 아무도 못 본다. */
  private static int allowlistTier(LevelPolicy level) {
    if (!level.allowlistRequired()) {
      return 0;
    }
    return level.adminBypass() ? 1 : 2;
  }

  /** 등급 정책만으로 본 공유 허용(GraphRAG 적재·리포트 발송 판정의 등급 부분). */
  public static boolean shareAllowedForLevel(LevelPolicy level) {
    return level.sharePolicy() == LevelPolicy.SharePolicy.ALLOW;
  }
}

package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.DataTableNames;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * MySQL 식별자 규칙(WD-1511): 백틱 인용 + 64자 제한 + 파생 객체(색인) 이름의 결정적 축약.
 *
 * <p>Tibero 와 달리 이름을 대문자로 바꾸지 않는다 — 테이블·컬럼은 메타데이터 이름(소문자) 그대로, 스키마(database)는 호출자가 준 값을 그대로 인용한다(예:
 * {@code ExternalStoreConnections.schemaOf(tenantId)} 의 대문자). 이름 형식은 {@link DataTableNames} 가 이미
 * {@code [a-z][a-z0-9_]*} 로 제한하므로 여기서는 인용 안전성(백틱·NUL 거부)과 파생 이름 길이만 책임진다.
 */
public final class MysqlNames {

  /** MySQL 식별자(테이블·컬럼·색인 이름) 최대 길이 — 문자 수 기준 64. */
  public static final int MAX_IDENTIFIER_LENGTH = 64;

  /** 한도를 넘는 파생 이름을 줄일 때 남기는 앞부분 길이 — 53 + '_' + 해시 10 = 64. */
  private static final int KEPT_PREFIX_LENGTH = 53;

  /** 줄인 이름 끝에 붙이는 해시 길이. */
  private static final int HASH_LENGTH = 10;

  /**
   * 스테이징 테이블 이름 모양 {@code stg_<24 16진>} — Tibero 와 같은 접두 규칙이다. 소문자만 쓰므로(MySQL 은 이름을 그대로 둔다) 메타데이터
   * 이름 규칙({@code [a-z][a-z0-9_]*})과 그대로 맞고, 대문자 변형은 스테이징으로 보지 않는다.
   */
  private static final Pattern STAGING_SHAPED = Pattern.compile("stg_[0-9a-f]{24}");

  private MysqlNames() {}

  /**
   * 식별자를 백틱으로 인용한다.
   *
   * <p>우리 식별자에는 백틱·NUL 이 있을 수 없으므로 이스케이프하지 않고 거부한다 — 인용을 깨고 나오는 SQL 주입을 원천 차단하기 위해서다.
   *
   * @throws InvalidTableNameException 이름에 백틱 또는 NUL 이 있을 때
   */
  public static String quote(String identifier) {
    if (identifier.indexOf('`') >= 0 || identifier.indexOf('\0') >= 0) {
      throw new InvalidTableNameException("식별자에 백틱이나 NUL 문자를 쓸 수 없습니다");
    }
    return "`" + identifier + "`";
  }

  /** 스키마 한정 이름 {@code `SCHEMA`.`table`} — 둘 다 받은 그대로(대소문자 유지) 인용한다. */
  public static String qualified(String schema, String table) {
    return quote(schema) + "." + quote(table);
  }

  /**
   * 테넌트 database 이름 {@code GENIA_T{id}}(WD-1513) — 프로비저닝 계획({@code MysqlAccountPlan.schemaName()})과
   * 같은 규칙(OWNER 계정 이름)이다. 풀을 열지 않고 이름만 필요한 곳(SQL 검증기의 허용 스키마)이 쓴다.
   */
  public static String tenantDatabase(long tenantId) {
    return DataStoreAccountRole.OWNER.usernameFor(tenantId);
  }

  /** 컬럼 필드 색인 이름 {@code ix_<table>_<col>}(64자 초과 시 축약). */
  public static String fieldIndex(String table, String col) {
    return shorten("ix_" + table + "_" + col);
  }

  /** PK 유일 색인 이름 {@code ux_<table>_pk}(64자 초과 시 축약). */
  public static String pkIndex(String table) {
    return shorten("ux_" + table + "_pk");
  }

  /** {@code _updated_at} 색인 이름 {@code ix_<table>__updated_at}(64자 초과 시 축약). */
  public static String updatedAtIndex(String table) {
    return shorten("ix_" + table + "__updated_at");
  }

  /**
   * 64자를 넘는 이름을 「앞 53자 + {@code _} + 원래 이름 MD5 앞 10자」로 줄인다. 같은 입력엔 항상 같은 이름이라 DROP·재생성이 결정적이고, 앞부분이
   * 같은 긴 이름끼리도 해시로 구분된다.
   */
  private static String shorten(String name) {
    if (name.length() <= MAX_IDENTIFIER_LENGTH) {
      return name;
    }
    return name.substring(0, KEPT_PREFIX_LENGTH)
        + "_"
        + DataTableNames.md5Hex(name).substring(0, HASH_LENGTH);
  }

  /** 스테이징 테이블 이름 {@code stg_<24hex>} — 호출마다 달라야 하므로 랜덤 UUID 기반(소문자). */
  public static String stagingTableName() {
    return "stg_"
        + UUID.randomUUID().toString().replace("-", "").substring(0, 24).toLowerCase(Locale.ROOT);
  }

  /** 스테이징 이름 모양인가. null 이면 false. 고아 정리·삭제·임시 적재 관문이 같은 판정을 쓴다. */
  public static boolean isStagingName(String name) {
    return name != null && STAGING_SHAPED.matcher(name).matches();
  }

  /**
   * 스테이징 이름이 아니면 {@link InvalidTableNameException}. 실제 데이터 테이블을 지우거나 이 경로로 쓰는 일이 없게 하는 관문이다(Tibero
   * {@code TiberoNames.requireStagingName} 과 같다).
   */
  public static void requireStagingName(String name) {
    if (!isStagingName(name)) {
      throw new InvalidTableNameException("'" + name + "' 은(는) MySQL 임시(스테이징) 테이블 이름이 아닙니다");
    }
  }
}

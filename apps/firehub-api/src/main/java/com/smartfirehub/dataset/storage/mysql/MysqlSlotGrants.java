package com.smartfirehub.dataset.storage.mysql;

import java.sql.Connection;
import java.sql.SQLException;
import java.util.Set;

/**
 * Python 읽기 슬롯 권한 동기화(WD-1516)가 쓰는 MySQL 쪽 공개 진입점. {@link MysqlCatalog} 가 패키지 전용이라 슬롯 동기화 ({@code
 * securitylevel.pythonread})가 닿을 수 있는 최소 면만 여기서 연다 — 표 목록과 GRANT/REVOKE 문장 조립.
 */
public final class MysqlSlotGrants {

  private MysqlSlotGrants() {}

  /** 스키마에 실제로 있는 표(소문자). {@code onlyTable} 이 null 이 아니면 그 이름만. */
  public static Set<String> tableNames(Connection c, String schema, String onlyTable)
      throws SQLException {
    return MysqlCatalog.tableNames(c, schema, onlyTable);
  }

  /** 슬롯 계정에 표 SELECT 를 준다. 표가 없으면 MySQL 이 1146 으로 거부하므로 있는 표에만 낸다. */
  public static String grantSelect(String schema, String table, String slotUser) {
    return "GRANT SELECT ON "
        + MysqlNames.qualified(schema, table)
        + " TO "
        + MysqlNames.quote(slotUser)
        + "@'%'";
  }

  /**
   * 슬롯 계정의 표 SELECT 를 회수한다. {@code IF EXISTS} 로 없는 권한을, {@code IGNORE UNKNOWN USER} 로 없는 계정을 오류 없이
   * 넘긴다(MySQL 8.0.30+). 표가 이미 지워진 이름(고아 권한)도 오류 없이 회수된다 — MySQL 은 DROP·RENAME 때 표 GRANT 를 지우지 않으므로
   * 이 성질에 기댄다.
   */
  public static String revokeSelect(String schema, String table, String slotUser) {
    return "REVOKE IF EXISTS SELECT ON "
        + MysqlNames.qualified(schema, table)
        + " FROM "
        + MysqlNames.quote(slotUser)
        + "@'%' IGNORE UNKNOWN USER";
  }
}

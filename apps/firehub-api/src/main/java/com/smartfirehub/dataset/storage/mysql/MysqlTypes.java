package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.service.ColumnPhysicalType;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * 논리 컬럼 타입 → MySQL DDL 타입 매핑과 색인 키 길이 판정(WD-1511). Tibero 의 {@code TiberoDialect.columnDdl} 에 해당한다.
 *
 * <p>문자열은 테이블 옵션 {@code utf8mb4 / utf8mb4_0900_bin} 아래에서 문자 단위로 센다 — 대소문자·끝 공백을 구분(NO PAD)해 PG 와 같은
 * 키 의미를 갖게 하기 위해서다.
 */
public final class MysqlTypes {

  /**
   * 색인 키에 통째로 넣을 수 있는 문자열 최대 길이(문자). InnoDB 키 한도 3072바이트 ÷ utf8mb4 4바이트 = 768. 이보다 긴 열은 필드 색인에
   * 접두({@code col(768)})만 걸고, PK 유일 색인은 해시(SHA2) 함수 키로 건다.
   */
  public static final int KEY_PREFIX_CHARS = 768;

  /** InnoDB 색인 키 전체 바이트 한도(여러 열을 합친 값). */
  public static final int MAX_KEY_BYTES = 3072;

  /**
   * 함수 키 {@code SHA2(col,256)} 한 부분이 키에서 차지하는 바이트. SHA2 는 연결 문자셋(utf8mb4)의 {@code VARCHAR(64)} 를
   * 돌려주므로 64자 × 4바이트다.
   */
  private static final int HASH_KEY_BYTES = 64 * 4;

  private MysqlTypes() {}

  /**
   * PK 유일 색인 키 후보 한 열 — 키 크기 계산에 필요한 논리 타입·길이만 담는다.
   *
   * @param name 컬럼 이름
   * @param logicalType 논리 타입(TEXT, VARCHAR, INTEGER …)
   * @param maxLength VARCHAR 길이(null 이면 기본값)
   */
  public record KeyColumn(String name, String logicalType, Integer maxLength) {}

  /**
   * 열 하나가 색인 키에 <b>그대로</b> 들어갈 때 차지하는 바이트(InnoDB 키 한도 {@link #MAX_KEY_BYTES} 와 비교하는 값). 문자열은
   * utf8mb4 라 문자당 4바이트, DECIMAL 은 MySQL 의 9자리당 4바이트 묶음 저장 크기. TEXT(LONGTEXT) 는 통째로 키에 넣을 수 없으므로 한도를
   * 넘는 값({@link #MAX_KEY_BYTES}+1)을 돌려준다.
   */
  public static int keyBytes(String logicalType, Integer maxLength) {
    return switch (normalize(logicalType)) {
      case "TEXT" -> MAX_KEY_BYTES + 1;
      case "VARCHAR" -> DataStoreBackend.MYSQL.effectiveVarcharLength(maxLength) * 4;
      case "DECIMAL", "NUMERIC" ->
          decimalBytes(ColumnPhysicalType.DECIMAL_PRECISION - ColumnPhysicalType.DECIMAL_SCALE)
              + decimalBytes(ColumnPhysicalType.DECIMAL_SCALE);
      case "BOOLEAN" -> 1;
      case "DATE" -> 3;
      // INTEGER·BIGINT(8), DATETIME(6)(5+3=8) 와 알 수 없는 타입(안전한 상한)
      default -> 8;
    };
  }

  /** DECIMAL 한 쪽(정수부 또는 소수부)의 저장 바이트 — 9자리마다 4바이트, 남은 자리는 표대로. */
  private static int decimalBytes(int digits) {
    int[] leftover = {0, 1, 1, 2, 2, 3, 3, 4, 4};
    return (digits / 9) * 4 + leftover[digits % 9];
  }

  /**
   * 이 키 열 목록이 해시 키를 써야 하는지 판정한다 — 열마다가 아니라 <b>키 전체</b>로 본다. 한 열이 768자를 넘는 긴 문자열이면 그 열은 항상 해시이고, 그
   * 값을 {@link #HASH_KEY_BYTES} 로 셌을 때 전체가 {@link #MAX_KEY_BYTES} 를 넘으면 모든 문자열 열을 해시로 바꾼다(짧은
   * VARCHAR(255) 네 개만 합쳐도 4080바이트라 1071 로 실패하던 문제).
   *
   * @return 이 키에서 해시({@code SHA2}) 로 걸 열 이름(소문자) 집합 — 비면 모두 그대로
   */
  public static Set<String> hashedKeyColumns(List<KeyColumn> columns) {
    int total = 0;
    for (KeyColumn k : columns) {
      total +=
          isLongString(k.logicalType(), k.maxLength())
              ? HASH_KEY_BYTES
              : keyBytes(k.logicalType(), k.maxLength());
    }
    boolean hashAllStrings = total > MAX_KEY_BYTES;
    Set<String> out = new HashSet<>();
    for (KeyColumn k : columns) {
      boolean string = isString(k.logicalType());
      if (string && (hashAllStrings || isLongString(k.logicalType(), k.maxLength()))) {
        out.add(k.name().toLowerCase(Locale.ROOT));
      }
    }
    return out;
  }

  /** 문자열 계열(TEXT·VARCHAR)인가 — 해시 키로 바꿀 수 있는 열. */
  public static boolean isString(String logicalType) {
    String type = normalize(logicalType);
    return "TEXT".equals(type) || "VARCHAR".equals(type);
  }

  /**
   * 논리 타입을 MySQL 컬럼 타입으로 바꾼다.
   *
   * @param logicalType TEXT, VARCHAR, INTEGER, DECIMAL, BOOLEAN, DATE, TIMESTAMP (대소문자 무시)
   * @param maxLength VARCHAR 길이(null 이면 기본 255)
   * @throws IllegalArgumentException 알 수 없는 타입, VARCHAR 길이가 1~4000 밖
   * @throws DataStoreFeatureUnsupportedException GEOMETRY(MySQL 저장소 미지원)
   */
  public static String columnDdl(String logicalType, Integer maxLength) {
    return switch (normalize(logicalType)) {
      case "TEXT" -> "LONGTEXT";
      case "VARCHAR" -> {
        int n = DataStoreBackend.MYSQL.effectiveVarcharLength(maxLength);
        // 길이 오류 안내는 PG·Tibero 와 같은 한국어 문장을 쓴다 — 상한만 MySQL 값(4000).
        ColumnPhysicalType.requireVarcharLengthWithin(DataStoreBackend.MYSQL.maxVarcharLength(), n);
        yield "VARCHAR(" + n + ")";
      }
      case "INTEGER", "BIGINT" -> "BIGINT";
      case "DECIMAL", "NUMERIC" ->
          "DECIMAL("
              + ColumnPhysicalType.DECIMAL_PRECISION
              + ","
              + ColumnPhysicalType.DECIMAL_SCALE
              + ")";
      case "BOOLEAN" -> "TINYINT(1)";
      case "DATE" -> "DATE";
      case "TIMESTAMP" -> "DATETIME(6)";
      case "GEOMETRY" ->
          throw new DataStoreFeatureUnsupportedException(DataStoreBackend.MYSQL, "GEOMETRY 컬럼");
      default ->
          throw new IllegalArgumentException(
              ColumnPhysicalType.unknownDataTypeMessage(logicalType));
    };
  }

  /**
   * 색인 키 한도({@link #KEY_PREFIX_CHARS})를 넘길 수 있는 문자열 열인가 — TEXT(LONGTEXT) 이거나 VARCHAR 실효 길이가 768 초과.
   * 이런 열은 필드 색인에 접두를, PK 유일 색인에 해시 함수 키를 써야 한다.
   */
  public static boolean isLongString(String logicalType, Integer maxLength) {
    String type = normalize(logicalType);
    if ("TEXT".equals(type)) {
      return true;
    }
    return "VARCHAR".equals(type)
        && DataStoreBackend.MYSQL.effectiveVarcharLength(maxLength) > KEY_PREFIX_CHARS;
  }

  /** 타입 문자열 정규화 — 앞뒤 공백 제거 후 대문자({@link Locale#ROOT}), null 은 빈 문자열. */
  private static String normalize(String logicalType) {
    return logicalType == null ? "" : logicalType.trim().toUpperCase(Locale.ROOT);
  }
}

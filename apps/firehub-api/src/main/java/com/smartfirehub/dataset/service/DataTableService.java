package com.smartfirehub.dataset.service;

import com.smartfirehub.dataset.dto.ColumnStatsResponse;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.exception.ColumnModificationException;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.rowsearch.IndexRef;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.dataset.storage.DataTableNames;
import com.smartfirehub.dataset.storage.DataTableStore;
import com.smartfirehub.dataset.storage.ReservedColumnNames;
import com.smartfirehub.global.tenant.TenantContext;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

/**
 * 데이터셋 테이블 DDL 파사드 — 테넌트 저장소 백엔드에 위임(WD-72).
 *
 * <p>호출부는 이 클래스만 알면 된다. 실제 SQL 은 {@link DataStoreResolver} 가 현재 테넌트 기준으로 고른 {@link DataTableStore}
 * 구현이 실행하며, 호출자의 트랜잭션에 그대로 참여한다. 이름 검증({@link #validateName})처럼 백엔드와 무관한 순수 검증과, 기본 인자만 채워 다른 오버로드로
 * 넘기는 편의 오버로드는 여기에 남긴다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DataTableService {

  private final DataStoreResolver resolver;

  /**
   * 새로 만드는 테이블명의 최대 길이(WD-95).
   *
   * <p>PostgreSQL 은 식별자를 63바이트에서 조용히 자른다({@link DataTableNames} 이 ASCII 만 허용하므로 글자 수 = 바이트 수). 상한이
   * 없으면 앞 63자가 같은 두 이름이 같은 물리 테이블이 돼 고아 회수 DROP 이 남의 데이터를 지우고, 63자 넘는 컬럼명은 조회 결과 키가 메타데이터와 어긋난다.
   * 테이블은 63 이 아니라 56 인데, 이름이 V125 와 같은 규약으로 고정된 {@code ix_<table>_upd}(+7)까지 63 안에 들어와야 하기 때문이다.
   */
  public static final int MAX_TABLE_NAME_LENGTH = 56;

  /** 새로 만드는 컬럼명의 최대 길이 — 근거는 {@link #MAX_TABLE_NAME_LENGTH}. */
  public static final int MAX_COLUMN_NAME_LENGTH = 63;

  /**
   * REPLACE 적재용 임시 테이블 접두어 — 사용자 테이블명으로는 예약한다({@link #rejectReservedTableName}). 이름 조립은 {@link
   * #newTempTableName}(실행마다 새 이름)과 {@link #legacyTempTableName}(옛 고정 이름 정리용) 단독.
   */
  public static final String TEMP_TABLE_PREFIX = "rtmp_";

  /** 행 변경 시각 시스템 컬럼 — 파이프라인 증분 처리({{last_run_at}})의 기준. 트리거가 관리한다. */
  public static final String UPDATED_AT_COLUMN = DataTableStore.UPDATED_AT_COLUMN;

  /** 사용자가 컬럼명으로 쓸 수 없는 시스템 예약 컬럼. 생성·컬럼 추가·결과 숨김이 모두 이 집합을 따른다. */
  public static final Set<String> SYSTEM_COLUMNS = DataTableStore.SYSTEM_COLUMNS;

  /** 이름이 {@code [a-z][a-z0-9_]*} 패턴인지 검증한다(백엔드 무관). 어긋나면 {@link InvalidTableNameException}. */
  public void validateName(String name) {
    DataTableNames.validate(name);
  }

  /**
   * <b>새로 만드는</b> 테이블명 검증 — 형식({@link #validateName}) + 길이 상한({@link #MAX_TABLE_NAME_LENGTH}) + 시스템
   * 예약 접두어({@link #rejectReservedTableName}). 물리 테이블을 만들지 않는 DOCUMENT/FILE 데이터셋도 이 이름 공간을 쓰므로 같은
   * 검사를 받는다.
   *
   * <p>새 이름이 생기는 경로(생성·복제)에서만 쓴다. 기존 이름을 다루는 경로는 {@link #validateName} 만 쓴다 — 상한 전에 만들어진 긴 이름 데이터셋이
   * 계속 동작해야 한다.
   */
  public void validateNewTableName(String tableName) {
    validateName(tableName);
    if (tableName.length() > MAX_TABLE_NAME_LENGTH) {
      throw new InvalidTableNameException(
          "테이블명은 최대 " + MAX_TABLE_NAME_LENGTH + "자까지 쓸 수 있습니다(입력 " + tableName.length() + "자)");
    }
    rejectReservedTableName(tableName);
  }

  /**
   * <b>새로 만드는</b> 컬럼명 검증 — 형식({@code [a-z][a-z0-9_]*}) → 길이 상한({@link #MAX_COLUMN_NAME_LENGTH}) →
   * 현재 테넌트 백엔드의 예약어({@link DataTableStore#reservedColumnNames()}) 순서로 본다. 생성·추가·이름 변경에서만 쓴다. 순서 규칙은
   * {@link #checkNewColumnName} 하나에 있고, 여기서는 위반 종류를 이 경로의 문구로 바꿔 던지기만 한다.
   */
  public void validateNewColumnName(String columnName) {
    NewColumnNameViolation violation = checkNewColumnName(columnName, true, resolver);
    if (violation == null) {
      return;
    }
    // default 없는 switch 식 — 위반 종류가 늘면 컴파일러가 빠진 분기를 알리고, 모든 분기가 예외를 직접 만든다.
    throw switch (violation.kind()) {
      // 형식 문구는 공용 검증기(DataTableNames.validate)의 것과 글자 하나 다르지 않게 쓴다 — 다른 호출처와 같은 문장이다.
      case FORMAT -> DataTableNames.invalidNameException(columnName);
      case LENGTH ->
          new InvalidTableNameException(
              "필드명은 최대 "
                  + MAX_COLUMN_NAME_LENGTH
                  + "자까지 쓸 수 있습니다(입력 "
                  + columnName.length()
                  + "자)");
      case RESERVED -> new InvalidTableNameException(violation.reservedMessage());
    };
  }

  /** 새 컬럼명 위반 종류 — 문구는 호출처(데이터셋 DDL·파이프라인 스텝 저장)마다 달라 종류만 공유한다. */
  public enum NewColumnNameViolationKind {
    FORMAT,
    LENGTH,
    RESERVED
  }

  /**
   * 새 컬럼명 위반 — {@code reservedMessage} 는 {@link NewColumnNameViolationKind#RESERVED} 일 때만 있고, 그
   * 백엔드의 예약어 목록을 담은 단일 문구({@link DataTableStore#reservedColumnNameMessage(String)})다.
   */
  public record NewColumnNameViolation(NewColumnNameViolationKind kind, String reservedMessage) {}

  /**
   * 새 컬럼명의 순서 규칙 단일 구현(WD-635) — 데이터셋 컬럼 생성·추가·이름 변경({@link #validateNewColumnName})과 파이프라인 스텝 출력
   * 컬럼 저장 검증({@code PipelineService})이 같이 쓴다. 위반이 없으면 null.
   *
   * <ol>
   *   <li>형식 — 테넌트 무관. 형식에 걸린 이름이 어느 백엔드 예약어의 대소문자·형식 변형({@code _updated_at}·{@code ID}·{@code
   *       XMIN})이고 테넌트 컨텍스트가 있으면, 이 백엔드에서 예약어인지 저장소에 물어 「예약어」라는 정확한 이유를 준다(백엔드마다 안내 목록이 다르다). 테넌트가
   *       없으면 묻지 않고 일반 형식 위반으로 끝낸다 — 형식이 틀린 이름이 테넌트 오류로 실패하지 않게 한다.
   *   <li>길이 — 테넌트 무관(예약어는 모두 짧아 이 순서가 예약어 안내를 가리지 않는다).
   *   <li>백엔드별 예약어 — 현재 테넌트 저장소의 목록(PG 는 xmin 등 포함, WD-564). 형식이 맞는 이름의 판정이라 테넌트가 없으면 조용한 기본값 없이
   *       실패한다.
   * </ol>
   *
   * @param checkReserved false 면 예약어를 보지 않는다(파이프라인 지정 출력 데이터셋 — 시스템 컬럼이 물리적으로 있어 적재가 가능하다)
   * @param resolver 현재 테넌트 백엔드 저장소를 얻는 리졸버(예약어 판정에만 쓴다)
   */
  public static NewColumnNameViolation checkNewColumnName(
      String columnName, boolean checkReserved, DataStoreResolver resolver) {
    if (!DataTableNames.isValid(columnName)) {
      if (checkReserved
          && TenantContext.get() != null
          && ReservedColumnNames.contains(ReservedColumnNames.ANY_BACKEND, columnName)) {
        NewColumnNameViolation reserved = reservedInCurrentBackend(columnName, resolver);
        if (reserved != null) {
          return reserved;
        }
      }
      return new NewColumnNameViolation(NewColumnNameViolationKind.FORMAT, null);
    }
    if (columnName.length() > MAX_COLUMN_NAME_LENGTH) {
      return new NewColumnNameViolation(NewColumnNameViolationKind.LENGTH, null);
    }
    return checkReserved ? reservedInCurrentBackend(columnName, resolver) : null;
  }

  /** 현재 테넌트 백엔드에서 예약 컬럼명이면 그 백엔드 안내 문구를 담은 위반, 아니면 null. 테넌트 컨텍스트가 필요하다. */
  private static NewColumnNameViolation reservedInCurrentBackend(
      String columnName, DataStoreResolver resolver) {
    DataTableStore store = resolver.tableStore();
    return store.isReservedColumnName(columnName)
        ? new NewColumnNameViolation(
            NewColumnNameViolationKind.RESERVED, store.reservedColumnNameMessage(columnName))
        : null;
  }

  /**
   * <b>새로 만드는</b> 컬럼 정의 전체 검증 — 이름({@link #validateNewColumnName})과 데이터 타입(VARCHAR 길이 포함).
   *
   * <p>{@link #createTable} 이 고아 회수 DROP 전에 부르고, "옛 것을 지우고 새로 만드는" 호출부(파이프라인 TEMP 재생성)도 지우기 전에 부른다.
   */
  public void validateNewColumns(List<DatasetColumnRequest> columns) {
    for (DatasetColumnRequest col : columns) {
      // WD-587: 요청 경계(@Valid)를 거치지 않는 호출부(파이프라인 TEMP 생성·복제 등)도 null 을 역참조해 500 이 나지 않도록
      // 같은 한국어 문구의 400 으로 막는다.
      if (col == null) {
        throw new InvalidTableNameException(DatasetColumnRequest.COLUMN_REQUIRED_MESSAGE);
      }
      if (col.columnName() == null || col.columnName().isBlank()) {
        throw new InvalidTableNameException(DatasetColumnRequest.COLUMN_NAME_REQUIRED_MESSAGE);
      }
      if (col.dataType() == null || col.dataType().isBlank()) {
        throw new InvalidTableNameException(DatasetColumnRequest.DATA_TYPE_REQUIRED_MESSAGE);
      }
      validateNewColumnName(col.columnName());
      // 타입 오류(알 수 없는 타입·VARCHAR 길이 범위)도 DDL 조립 전에 낸다. WD-636: 파사드의 PG 사본 대신 현재 테넌트 저장소가
      // 검사한다 — 백엔드별 상한(Tibero 4000)이 DDL 전에 같은 문구로 적용된다.
      validateColumnType(col.dataType(), col.maxLength());
    }
    // WD-603: 필드 수 상한 — 넘으면 DDL 이 "tables can have at most 1600 columns" 로 실패해 500 이 됐다. 생성·복제·TEMP
    // (재)생성은 전체 목록을 넘기므로 여기서 한 번에 막는다(필드 추가는 기존 수를 아는 validateColumnCountForAdd 가 맡는다).
    if (!columns.isEmpty()) {
      requireWithinColumnLimit(columns.size(), "요청 " + columns.size() + "개");
    }
  }

  /**
   * 현재 테넌트 백엔드에서 사용자가 만들 수 있는 필드 수 상한(WD-603) — 테이블 컬럼 한도({@link
   * DataTableStore#maxTableColumns()})에서 앱 시스템 컬럼 수를 뺀다. 시스템 컬럼은 사용자에게 보이지 않으므로 안내 숫자도 이 값을 쓴다.
   */
  int maxUserColumns() {
    return resolver.tableStore().maxTableColumns() - DataTableStore.SYSTEM_COLUMN_NAMES.size();
  }

  /**
   * 필드 하나를 더 추가해도 상한 안인지 검사한다(WD-603). 카탈로그 저장·DDL 전에, 같은 데이터셋 필드 변경을 직렬화하는 잠금 뒤 읽은 기존 필드 수로 부른다 —
   * 잠금 전 수로 보면 동시 추가 둘이 함께 통과할 수 있다.
   *
   * @param existingCount 지금 데이터셋의 사용자 필드 수
   */
  public void validateColumnCountForAdd(int existingCount) {
    requireWithinColumnLimit(existingCount + 1, "지금 " + existingCount + "개");
  }

  /**
   * 결과 필드 수가 사용자 필드 상한({@link #maxUserColumns()}) 안인지 검사한다(WD-603). 생성(요청 목록)·추가(기존 + 1) 두 검사가 같은
   * 문구 「필드는 최대 N개까지 만들 수 있습니다(detail)」를 내도록 한곳에 둔다.
   *
   * @param resultingCount DDL 이 성공하면 테이블에 생길 사용자 필드 수
   * @param detail 괄호 안에 보일 현재 상황(예: "요청 M개", "지금 K개")
   */
  private void requireWithinColumnLimit(int resultingCount, String detail) {
    int limit = maxUserColumns();
    if (resultingCount > limit) {
      throw new ColumnModificationException("필드는 최대 " + limit + "개까지 만들 수 있습니다(" + detail + ")");
    }
  }

  /**
   * 데이터 타입(VARCHAR 길이 포함)만 현재 테넌트 저장소 규칙으로 검사한다(WD-636) — DDL 은 실행하지 않는다. 새 컬럼 검증({@link
   * #validateNewColumns})과, 다른 DDL(이름 변경 등)보다 먼저 타입 오류를 내야 하는 필드 타입 변경 경로가 쓴다.
   */
  public void validateColumnType(String dataType, Integer maxLength) {
    // 정준 타입 판정은 백엔드와 무관하게 여기서 먼저 한다 — Tibero DDL 은 별칭(BIGINT·NUMERIC)도 받아 줘 저장소에만 맡기면 앱이 모르는
    // 타입 이름이 저장된다. 저장소는 백엔드 한도(VARCHAR 상한·GEOMETRY 지원)만 본다.
    ColumnPhysicalType.requireKnownDataType(dataType);
    validateKnownColumnTypeLimits(dataType, maxLength);
  }

  /**
   * 정준 타입임을 호출자가 이미 확인한 타입의 한도(VARCHAR 길이·GEOMETRY 지원)만 검사한다(WD-655). 필드 수정({@code
   * DatasetService.updateColumn})처럼 정준 타입을 앞에서 따로 확인하는 경로가 쓴다.
   *
   * <p><b>테넌트가 있으면</b> 그 저장소가 판정한다. 저장소 검사가 범위 검사를 포함하므로, 범위 밖 길이의 문구도 그 저장소 상한(Tibero 4000)을 보여 준다
   * — 순수 검사를 먼저 하면 Tibero 테넌트의 길이 0 이 「1~10000」 문구로 나간다.
   *
   * <p><b>테넌트가 없으면</b> 저장소와 무관한 순수 검사만 하고 끝낸다. 저장소는 테넌트로 고르는데, 컨텍스트 없이 고르면 {@code
   * IllegalStateException}(500)이 나서 올바른 입력까지 500 으로 끝났기 때문이다. VARCHAR 길이는 1~{@link
   * ColumnPhysicalType#WIDEST_VARCHAR_LENGTH}(모든 저장소 상한 중 가장 넓은 값) 밖이면 어느 저장소도 받지 않으므로 400 이다.
   * 저장소마다 갈리는 판정(Tibero 4001~10000, GEOMETRY)은 테넌트 안에서 실제 DDL 을 만들 때 그 저장소가 다시 막는다.
   */
  public void validateKnownColumnTypeLimits(String dataType, Integer maxLength) {
    if (TenantContext.get() != null) {
      resolver.tableStore().validateColumnType(dataType, maxLength);
      return;
    }
    if ("VARCHAR".equals(dataType)) {
      ColumnPhysicalType.requireVarcharLengthWithin(
          ColumnPhysicalType.WIDEST_VARCHAR_LENGTH,
          maxLength != null ? maxLength : ColumnPhysicalType.DEFAULT_VARCHAR_LENGTH);
    }
  }

  /**
   * 현재 테넌트의 데이터 저장소 종류(WD-655) — 저장소마다 다른 값(길이 미지정 VARCHAR 의 실제 길이 등)을 서비스가 판정할 때 쓴다. 테넌트 컨텍스트가 없으면
   * 예외다.
   */
  public DataStoreBackend currentBackend() {
    return resolver.currentBackend();
  }

  /** 실행마다 다른 임시 테이블 이름의 난수 부분 길이(hex 글자 수, 48비트). */
  static final int TEMP_TABLE_RANDOM_HEX = 12;

  /** 임시 테이블 이름의 난수 부분 생성기 — 보안 용도는 아니지만 스레드 안전하고 예측이 어렵다. */
  private static final SecureRandom TEMP_TABLE_RANDOM = new SecureRandom();

  /**
   * REPLACE 적재 <b>한 번</b>이 쓸 새 임시 테이블 이름 — {@code rtmp_<난수 12 hex>_<원본 이름의 MD5 32 hex>} = 항상
   * 50자(WD-151).
   *
   * <p><b>왜 실행마다 다른가.</b> 예전에는 출력마다 고정된 이름({@link #legacyTempTableName})을 DROP IF EXISTS 후 다시 만들었다.
   * 같은 출력에 REPLACE 두 건이 겹치면 동시 CREATE 가 {@code pg_type_typname_nsp_index} 중복으로 깨지거나, 뒤 실행이 앞 실행의 임시
   * 테이블을 지우고 다시 만들었고, 실패한 실행의 정리(DROP)가 아직 적재 중인 다른 실행의 임시 테이블을 지웠다. 이름이 실행마다 다르면 생성·적재·정리가 서로 닿지
   * 않는다. 맞바꿈은 한 트랜잭션(원본 DROP + RENAME)이고 PostgreSQL 의 ACCESS EXCLUSIVE 잠금이 겹친 맞바꿈을 차례로 세우므로, 둘 다
   * 성공하고 나중에 끝난 실행이 이긴다(REPLACE 의 의미 그대로).
   *
   * <p><b>왜 난수가 MD5 앞에 있는가.</b> {@code LIKE ... INCLUDING ALL} 은 인덱스 이름을 PostgreSQL 기본 규칙({@code
   * <테이블>_<컬럼>_idx})으로 새로 짓는데, 63바이트를 넘으면 긴 쪽의 <b>끝</b>부터 자른다. 난수가 끝에 있으면 컬럼명이 20자 남짓만 돼도 난수가 잘려 두
   * 실행의 인덱스 이름이 같아지고, 동시에 만들면 같은 종류의 중복 오류가 다시 난다. 앞에 두면 잘리는 것은 MD5 쪽이고 난수는 남는다.
   *
   * <p><b>길이.</b> 50자 — 시퀀스 {@code <tmp>_id_seq}(57자), 시스템 PK {@code <tmp>_pkey}(55자)까지 63바이트 안이라
   * 잘리지 않는다. 원본 이름에 접미사를 붙이지 않는 이유는 예전과 같다: {@code <table>_tmp} 는 긴 테이블에서 원본 이름 자체로 잘릴 수 있고 실제 데이터셋
   * 이름과 겹칠 수 있다. 사용자 테이블은 {@code rtmp_} 로 시작할 수 없으므로({@link #rejectReservedTableName}) 어떤 데이터셋과도
   * 겹치지 않는다.
   *
   * <p><b>남는 임시 테이블.</b> 실행이 맞바꿈·정리 전에 죽으면(프로세스 종료 등) 그 실행의 임시 테이블이 남는다. 이름이 실행마다 달라 다른 실행이 지울 수 없다
   * — 살아 있는 실행의 것인지 알 방법이 없어 자동으로 쓸지 않는다. 데이터셋이 아니고 SQL 스텝에서 참조할 수도 없어(예약 접두어) 디스크만 차지한다. 확인된 실행이
   * 없을 때 운영자가 {@code SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   * WHERE n.nspname = '<데이터 스키마>' AND c.relkind = 'r' AND c.relname LIKE 'rtmp\_%'} 로 찾아 DROP
   * 한다(시퀀스는 테이블 소유라 함께 지워진다).
   */
  public static String newTempTableName(String tableName) {
    byte[] random = new byte[TEMP_TABLE_RANDOM_HEX / 2];
    TEMP_TABLE_RANDOM.nextBytes(random);
    return TEMP_TABLE_PREFIX
        + HexFormat.of().formatHex(random)
        + "_"
        + DataTableNames.md5Hex(tableName);
  }

  /**
   * WD-151 이전의 출력별 고정 임시 테이블 이름 {@code rtmp_<md5>}(37자). 새 실행은 이 이름을 쓰지 않는다 — 옛 버전이 남긴 잔재를 {@code
   * createTempTable} 이 지우는 데만 쓴다(새 코드에서는 살아 있는 실행이 이 이름을 쓸 수 없으므로 지워도 안전하다).
   */
  public static String legacyTempTableName(String tableName) {
    return TEMP_TABLE_PREFIX + DataTableNames.md5Hex(tableName);
  }

  /**
   * {@code tempName} 이 {@code tableName} 의 REPLACE 임시 테이블 이름({@link #newTempTableName} 모양)인지 확인한다 —
   * 아니면 {@link InvalidTableNameException}. 맞바꿈(원본 DROP 후 RENAME)과 정리(DROP)는 받은 이름을 그대로 쓰므로, 인자가
   * 뒤바뀌거나 잘못 넘어와도 실제 데이터셋 테이블이나 다른 출력의 임시 테이블을 지우지 않게 하는 마지막 관문이다. 정확한 모양({@code rtmp_<12
   * hex>_<md5(tableName)>})만 통과한다.
   */
  public static void requireTempTableOf(String tableName, String tempName) {
    String expected =
        "^"
            + TEMP_TABLE_PREFIX
            + "[0-9a-f]{"
            + TEMP_TABLE_RANDOM_HEX
            + "}_"
            + DataTableNames.md5Hex(tableName)
            + "$";
    if (tempName == null || !tempName.matches(expected)) {
      throw new InvalidTableNameException(
          "'" + tempName + "' 은(는) 테이블 '" + tableName + "' 의 REPLACE 임시 테이블 이름이 아닙니다");
    }
  }

  /**
   * {@code name} 이 어느 테이블의 REPLACE 임시 테이블 이름 모양({@link #newTempTableName} — {@code rtmp_<12
   * hex>_<md5 32 hex>})인지만 본다. 어느 원본의 것인지는 모를 때(임시 테이블에 직접 쓰는 경로가 이름만 받는다) 쓰는 느슨한 판정이며, 파괴
   * 연산(맞바꿈·DROP)은 {@link #requireTempTableOf} 를 쓴다. 옛 고정 이름({@link
   * #legacyTempTableName})·보관본({@link #REBUILD_BACKUP_PREFIX})은 아니다.
   */
  public static boolean isTempTableName(String name) {
    return name != null
        && name.matches(
            "^" + TEMP_TABLE_PREFIX + "[0-9a-f]{" + TEMP_TABLE_RANDOM_HEX + "}_[0-9a-f]{32}$");
  }

  /** 러너 TEMP 재생성 보관본 이름 접두(WD-238) — 예약 접두 {@link #TEMP_TABLE_PREFIX} 아래라 사용자 테이블과 겹치지 않는다. */
  public static final String REBUILD_BACKUP_PREFIX = TEMP_TABLE_PREFIX + "bak_";

  /**
   * 열 구성이 바뀐 러너 TEMP 를 다시 만드는 동안 옛 테이블을 보관할 이름 — {@code rtmp_bak_<원본 이름의 MD5 32 hex>}(41자, WD-238).
   *
   * <p><b>왜 원본마다 고정인가.</b> 서버가 스텝 도중 죽어 보관본이 남으면(되돌리기·정리 전) 다음 재생성이 이 이름으로 찾아 지운다 — 난수 이름이면 찾을 방법이
   * 없다. 같은 TEMP 를 동시에 다시 만드는 두 실행은 뒤 실행이 남은 보관본을 지우므로 앞 실행의 되돌리기는 실패를 로그로만 남긴다(겹친 재생성은 원래도 나중 실행이
   * 이긴다). REPLACE 임시 테이블({@link #newTempTableName}·{@link #legacyTempTableName})과는 모양이 달라 {@link
   * #requireTempTableOf} 를 통과하지 못하고, REPLACE 의 옛 이름 잔재 정리도 이 이름을 지우지 않는다.
   *
   * <p>운영자 수동 확인: {@code SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid =
   * c.relnamespace WHERE n.nspname = '<데이터 스키마>' AND c.relkind = 'r' AND c.relname LIKE
   * 'rtmp\_bak\_%'} — 실행 중인 스텝이 없을 때 남은 것은 지워도 된다(데이터셋 메타는 이미 새 열 구성을 가리킨다).
   */
  public static String rebuildBackupTableName(String tableName) {
    return REBUILD_BACKUP_PREFIX + DataTableNames.md5Hex(tableName);
  }

  /** {@code backupName} 이 {@code tableName} 의 재생성 보관본 이름인지 확인한다 — 아니면 거부해 실제 테이블을 지우거나 덮지 않게 한다. */
  public static void requireRebuildBackupOf(String tableName, String backupName) {
    if (backupName == null || !backupName.equals(rebuildBackupTableName(tableName))) {
      throw new InvalidTableNameException(
          "'" + backupName + "' 은(는) 테이블 '" + tableName + "' 의 재생성 보관본 이름이 아닙니다");
    }
  }

  /**
   * 러너 TEMP 테이블을 보관본으로 옮기고 그 이름을 돌려준다(WD-238). 호출자 트랜잭션에 참여한다 — 같은 트랜잭션에서 원래 이름으로 새 테이블을 만든다. 남은
   * 보관본(서버가 도중에 죽은 이전 실행)은 먼저 지운다 — 데이터셋 메타가 이미 그 실행의 새 열 구성이라 되돌릴 근거가 없다.
   *
   * <p>{@code metaFingerprint} 는 재생성 전 컬럼 메타 지문이다(WD-256) — Tibero 는 보관본에 기록해 크래시 뒤 {@link
   * #reconcileRebuildBackup} 이 재생성 커밋 여부를 가린다. PG 는 쓰지 않는다.
   *
   * @return 옮긴 테이블의 OID(보관본 이름은 {@link #rebuildBackupTableName}) — 되돌리기·버리기에 그대로 넘긴다
   */
  public long moveToRebuildBackup(String tableName, String metaFingerprint) {
    DataTableNames.validate(tableName);
    String backupName = rebuildBackupTableName(tableName);
    // 남은 보관본 DROP 과 원본 RENAME 은 기존 테이블 둘을 한 트랜잭션에서 잠근다 — 동기화 잠금을 먼저 잡는다(WD-629, 잠금 순서 규칙).
    lockTenantGrantSyncForDdl();
    if (resolver.tableStore().dropRebuildBackup(tableName, backupName, null)) {
      log.warn("테이블 {} 의 남은 재생성 보관본 {} 을 지웠습니다(이전 실행이 마무리 전에 멈춘 흔적)", tableName, backupName);
    }
    return resolver.tableStore().moveToRebuildBackup(tableName, backupName, metaFingerprint);
  }

  /**
   * 크래시로 남은 재생성 보관본을 맞춘다(WD-256) — 테넌트 저장소에 맡긴다. PG 는 아무것도 하지 않고 {@code NONE}(인터페이스 기본 구현).
   *
   * @param metaFingerprint 현재 컬럼 메타 지문
   */
  public DataTableStore.RebuildBackupState reconcileRebuildBackup(
      String tableName, String metaFingerprint) {
    DataTableNames.validate(tableName);
    return resolver.tableStore().reconcileRebuildBackup(tableName, metaFingerprint);
  }

  /**
   * 실패한 재생성을 되돌린다 — 새 테이블을 지우고 보관본을 원래 이름으로 되돌린다(WD-238). 보관본이 없거나 이 실행이 옮긴 테이블(OID)이 아니면 아무것도 지우지
   * 않고 예외.
   */
  public void restoreRebuildBackup(String tableName, String backupName, long expectedOid) {
    DataTableNames.validate(tableName);
    requireRebuildBackupOf(tableName, backupName);
    resolver.tableStore().restoreRebuildBackup(tableName, backupName, expectedOid);
  }

  /** 재생성 보관본이 있으면 지우고 지웠는지 돌려준다(WD-238) — 스텝 성공 뒤(이 실행이 옮긴 OID 만), 데이터셋 삭제 때(null — 무조건) 쓴다. */
  public boolean dropRebuildBackup(String tableName, String backupName, Long expectedOid) {
    DataTableNames.validate(tableName);
    requireRebuildBackupOf(tableName, backupName);
    return resolver.tableStore().dropRebuildBackup(tableName, backupName, expectedOid);
  }

  /**
   * 시스템이 쓰는 테이블 이름 공간을 사용자 테이블 이름에서 예약한다 — 행 검색 색인({@code fh_search_{datasetId}})과 REPLACE 임시
   * 테이블({@link #TEMP_TABLE_PREFIX}).
   */
  private void rejectReservedTableName(String tableName) {
    for (String prefix : List.of(IndexRef.TABLE_PREFIX, TEMP_TABLE_PREFIX)) {
      if (tableName.startsWith(prefix)) {
        throw new InvalidTableNameException("'" + prefix + "' 로 시작하는 이름은 시스템 예약어입니다: " + tableName);
      }
    }
  }

  public void createTable(String tableName, List<DatasetColumnRequest> columns) {
    // 검증은 전부 백엔드 DDL(고아 회수 DROP 포함)보다 먼저다 — 실패할 요청이 DROP 을 일으키지 않게 한다.
    validateNewTableName(tableName);
    validateNewColumns(columns);
    resolver.tableStore().createTable(tableName, columns);
  }

  public void addColumn(String tableName, DatasetColumnRequest column) {
    // 테이블은 기존 이름이라 형식만, 컬럼은 새 이름이라 생성과 같은 검증(예약어·길이·타입)을 한다.
    validateName(tableName);
    validateNewColumns(List.of(column));
    resolver.tableStore().addColumn(tableName, column);
  }

  public void setColumnIndex(String tableName, String columnName, boolean indexed) {
    setColumnIndex(tableName, columnName, indexed, null);
  }

  public void setColumnIndex(
      String tableName, String columnName, boolean indexed, String columnType) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    DataTableNames.validate(columnName);
    resolver.tableStore().setColumnIndex(tableName, columnName, indexed, columnType);
  }

  public void recreatePrimaryKeyIndex(String tableName, List<String> pkColumnNames) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    for (String pkCol : pkColumnNames) {
      DataTableNames.validate(pkCol);
    }
    resolver.tableStore().recreatePrimaryKeyIndex(tableName, pkColumnNames);
  }

  public void createPrimaryKeyIndexConcurrently(String tableName, List<String> pkColumnNames) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    for (String pkCol : pkColumnNames) {
      DataTableNames.validate(pkCol);
    }
    resolver.tableStore().createPrimaryKeyIndexConcurrently(tableName, pkColumnNames);
  }

  public void dropTable(String tableName) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    resolver.tableStore().dropTable(tableName);
  }

  /**
   * 여러 기존 데이터 테이블을 한 트랜잭션에서 지우기·바꾸기 전에 테넌트 PYTHON 읽기 권한 동기화 잠금을 먼저 잡는다(WD-629). 그 트랜잭션의 첫 데이터 테이블
   * 잠금보다 먼저 불러야 한다 — 근거는 {@link DataTableStore#lockTenantGrantSyncForDdl}.
   */
  public void lockTenantGrantSyncForDdl() {
    resolver.tableStore().lockTenantGrantSyncForDdl();
  }

  /**
   * 구조 변경 전에 테이블의 구조 잠금을 배타로 잡는다(WD-670). 데이터셋 행 FOR UPDATE 바로 뒤·테넌트 동기화 잠금보다 먼저 부른다 — 근거·대기 규칙은
   * {@link DataTableStore#lockStructureExclusive}. 보통은 {@code DatasetDataWriteLock} 을 거쳐 부른다.
   */
  public void lockStructureExclusive(String tableName) {
    DataTableNames.validate(tableName);
    resolver.tableStore().lockStructureExclusive(tableName);
  }

  /**
   * REPLACE 적재용 임시(staging) 테이블을 <b>이번 실행 전용 이름</b>({@link #newTempTableName})으로 만들고 그 이름을
   * 돌려준다(WD-151). 호출자는 적재·{@link #finishReplace}·{@link #swapTable}·{@link #dropTempTable} 에 이 이름을
   * 그대로 넘긴다 — 이름을 다시 계산할 방법이 없다(난수).
   */
  public String createTempTable(String tableName) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    return resolver.tableStore().createTempTable(tableName);
  }

  /**
   * REPLACE 적재를 마무리한다 — <b>쓴 행이 있을 때만</b> 맞바꾸고, 없으면 임시 테이블만 버린다.
   *
   * <p>"빈 결과는 기존 데이터를 파괴하지 않는다"는 제품 결정이다. 이 판단이 실행기마다 흩어져 있던 탓에 네 호출부 중 둘이 무조건 {@link #swapTable} 을
   * 불렀고, 2026-09-18 운영에서 AI 분류가 전량 실패해 0행이 나오자 빈 임시 테이블이 원본을 덮어 10건이 사라졌다(#685). API_CALL 경로 둘은 같은
   * 결함이 아직 터지지 않은 상태였다 — API 가 빈 페이지를 돌려주면 똑같이 지워진다.
   *
   * <p>정책을 {@code swapTable} 안에 숨기지 않는 이유: 그러면 "swap" 이라는 이름이 거짓말이 되고, DDL 원시연산 안에 제품 결정이 묻힌다. 결정은
   * 이름이 있는 자리에 둔다.
   *
   * <p>부분 실패(일부 배치만 성공)는 여기서 구분하지 않는다 — 성공한 행이 있으면 맞바꾼다. 그것이 {@code onError=CONTINUE} 를 고른 쪽의 선택이다.
   *
   * @param tempName {@link #createTempTable} 이 돌려준 이번 실행의 임시 테이블 이름
   * @param rowsWritten 임시 테이블에 실제로 적재된 행 수
   */
  public void finishReplace(String tableName, String tempName, long rowsWritten) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    DataTableStore store = resolver.tableStore();
    store.requireTempTable(tableName, tempName);
    store.finishReplace(tableName, tempName, rowsWritten);
  }

  /**
   * 사용자 INSERT·UPDATE·증분 대상 테이블들의 행 트리거를 쓰기 전에 보장한다(WD-77). PG 는 아무것도 하지 않는다(저장소 기본 구현). Tibero 는
   * 테이블 여럿을 한 접속에서 확인·생성하며, 트리거 권한이 없는 테넌트는 운영자 안내가 든 422 가 난다.
   */
  public void ensureRowTriggers(java.util.Collection<String> tableNames) {
    resolver.tableStore().ensureRowTriggers(tableNames);
  }

  /**
   * APPEND 적재를 마무리한다 — 임시 테이블의 행을 원본을 비우지 않고 옮기고 임시 테이블을 버린다(WD-77, Tibero 전용 경로). PG 는 출력 테이블에 직접
   * 적재하므로 이 메서드를 부르지 않는다(PG 저장소 구현은 예외를 던진다).
   */
  public void finishAppend(String tableName, String tempName, long rowsWritten) {
    DataTableNames.validate(tableName);
    DataTableStore store = resolver.tableStore();
    store.requireTempTable(tableName, tempName);
    store.finishAppend(tableName, tempName, rowsWritten);
  }

  /** 원본을 이번 실행의 임시 테이블({@code tempName})로 맞바꾼다. 이름이 그 테이블의 임시 테이블 모양이 아니면 거부한다. */
  public void swapTable(String tableName, String tempName) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    DataTableStore store = resolver.tableStore();
    store.requireTempTable(tableName, tempName);
    store.swapTable(tableName, tempName);
  }

  /**
   * 이번 실행의 임시(staging) 테이블이 있으면 버린다. 실패 시 원본 데이터를 보존하기 위해 호출한다. 다른 실행의 임시 테이블은 이름이 달라 닿지 않는다. 이름이 그
   * 테이블의 임시 테이블 모양이 아니면 거부한다 — 실제 테이블을 지우는 일이 없게 한다.
   */
  public void dropTempTable(String tableName, String tempName) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    DataTableStore store = resolver.tableStore();
    store.requireTempTable(tableName, tempName);
    store.dropTempTable(tableName, tempName);
  }

  public void renameColumn(String tableName, String oldName, String newName) {
    validateName(tableName);
    validateName(oldName);
    // 새 컬럼명 — 생성과 같은 길이 상한을 본다.
    validateNewColumnName(newName);
    resolver.tableStore().renameColumn(tableName, oldName, newName);
  }

  public void renameIndex(String tableName, String oldColName, String newColName) {
    validateName(tableName);
    validateName(oldColName);
    // 새 컬럼명 — renameColumn 보다 먼저 불리므로 여기서도 상한을 봐 인덱스만 바뀐 채 실패하지 않게 한다.
    validateNewColumnName(newColName);
    resolver.tableStore().renameIndex(tableName, oldColName, newColName);
  }

  public void alterColumnType(
      String tableName, String columnName, String dataType, Integer maxLength) {
    alterColumnType(tableName, columnName, dataType, maxLength, null);
  }

  public void alterColumnType(
      String tableName,
      String columnName,
      String dataType,
      Integer maxLength,
      String currentDataType) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    DataTableNames.validate(columnName);
    resolver
        .tableStore()
        .alterColumnType(tableName, columnName, dataType, maxLength, currentDataType);
  }

  public void setColumnNullable(String tableName, String columnName, boolean nullable) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    DataTableNames.validate(columnName);
    resolver.tableStore().setColumnNullable(tableName, columnName, nullable);
  }

  public void dropColumn(String tableName, String columnName) {
    // 테넌트 해석 전에 이름부터 검증한다(기존 동작 유지).
    DataTableNames.validate(tableName);
    DataTableNames.validate(columnName);
    resolver.tableStore().dropColumn(tableName, columnName);
  }

  public void cloneTable(
      String sourceTable,
      String targetTable,
      List<String> userColumns,
      List<DatasetColumnResponse> columnDefs) {
    validateName(sourceTable);
    // 복제본 테이블명만 새 이름이다 — 원본·컬럼은 기존 이름이라 형식만 본다.
    validateNewTableName(targetTable);
    for (String col : userColumns) {
      validateName(col);
    }
    resolver.tableStore().cloneTable(sourceTable, targetTable, userColumns, columnDefs);
  }

  public List<ColumnStatsResponse> getColumnStats(
      String tableName, List<DatasetColumnResponse> columns) {
    DataTableNames.validate(tableName);
    return resolver.tableStore().getColumnStats(tableName, columns);
  }
}

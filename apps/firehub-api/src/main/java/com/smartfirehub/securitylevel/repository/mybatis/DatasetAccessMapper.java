package com.smartfirehub.securitylevel.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import com.smartfirehub.securitylevel.repository.mybatis.DatasetAccessRows.ClearanceRoleRow;
import com.smartfirehub.securitylevel.repository.mybatis.DatasetAccessRows.DeletedTableRow;
import com.smartfirehub.securitylevel.repository.mybatis.DatasetAccessRows.FactRow;
import com.smartfirehub.securitylevel.repository.mybatis.DatasetAccessRows.StepDatasetRow;
import java.util.List;
import org.apache.ibatis.annotations.Param;

/**
 * 데이터셋 접근 사실·자격 원자료 MyBatis 매퍼(WD-711). SQL 은 {@code
 * mybatis/securitylevel/DatasetAccessMapper.xml}. 문장 1:1 바인딩만 한다 — 테넌트는 정책(RLS)이 맡고, 정책 없는
 * membership·사용자 조인과 자격 원자료만 인자로 받은 tenantId 를 명시한다.
 *
 * <p>chunks 는 InChunks(500 개) 조각, roleIds 는 호출자 자격의 보유 역할(몇 개뿐이라 조각내지 않는다 — 가시성 조각과 같은 규칙).
 */
@PlatformMapper
public interface DatasetAccessMapper {

  /** 데이터셋의 현재 테이블 이름·등급을 삭제 기록으로 복사한다(WD-2043, tenant_id 는 열 DEFAULT). */
  void insertDeletedTable(@Param("datasetId") long datasetId);

  /** 테이블 이름 조각의 삭제 기록(등급이 지워진 기록은 등급 열이 비어 있다). */
  List<DeletedTableRow> selectDeletedTables(@Param("chunks") List<List<String>> chunks);

  /** 스텝 실행의 기록 중 id 조각에 든 데이터셋 행을 지운다(WD-2065 — 다시 넣기 전 단계). */
  void deleteStepDatasets(
      @Param("stepExecutionId") long stepExecutionId, @Param("chunks") List<List<Long>> chunks);

  /** id 조각에 든 데이터셋의 현재 이름·등급을 스텝 실행 기록으로 복사한다. 넣은 행 수를 돌려준다(tenant_id 는 열 DEFAULT). */
  int insertStepDatasets(
      @Param("stepExecutionId") long stepExecutionId, @Param("chunks") List<List<Long>> chunks);

  /** 데이터셋의 스텝 실행 기록을 superseded 로 바꾼다(지정 스텝 실행 제외, null 이면 전부). 바꾼 행 수를 돌려준다. */
  int supersedeStepDatasets(
      @Param("datasetId") long datasetId,
      @Param("exceptStepExecutionId") Long exceptStepExecutionId,
      @Param("superseded") boolean superseded);

  /** 데이터셋의 스텝 실행 기록에 남은 등급 id(중복 없음, 등급이 지워진 기록 제외). */
  List<Long> selectStepDatasetLevelIds(@Param("datasetId") long datasetId);

  /** 데이터셋의 스텝 실행 기록 중 등급이 fromLevelId 인 것을 toLevelId 로 바꾼다. */
  int replaceStepDatasetLevel(
      @Param("datasetId") long datasetId,
      @Param("fromLevelId") long fromLevelId,
      @Param("toLevelId") long toLevelId);

  /** 실행 하나의 스텝 실행 데이터셋 기록(등급이 지워진 기록은 등급 열이 비어 있다). */
  List<StepDatasetRow> selectStepDatasets(@Param("executionId") long executionId);

  /** id 조각에 든 데이터셋의 판정 사실(userId·roleIds 로 허용 목록 여부를 함께 계산). */
  List<FactRow> selectFactsByIds(
      @Param("chunks") List<List<Long>> chunks,
      @Param("userId") long userId,
      @Param("roleIds") List<Long> roleIds);

  /** 테이블 이름 조각에 든 데이터셋의 판정 사실. */
  List<FactRow> selectFactsByTableNames(
      @Param("chunks") List<List<String>> chunks,
      @Param("userId") long userId,
      @Param("roleIds") List<Long> roleIds);

  /**
   * 주어진 역할(조각)의 허용 항목 중 허용 목록 필요 등급이면서 호출자가 볼 수 없는 데이터셋을 가진 역할 id(중복 없음).
   *
   * @param rank 호출자 rank(NO_RANK 면 Integer.MIN_VALUE — 모든 등급이 초과)
   * @param tenantAdmin 시스템 ADMIN 이면 admin_bypass 등급은 허용 목록 없이 볼 수 있다
   */
  List<Long> selectRoleIdsWithAllowlistNotViewable(
      @Param("chunks") List<List<Long>> chunks,
      @Param("rank") int rank,
      @Param("userId") long userId,
      @Param("roleIds") List<Long> roleIds,
      @Param("tenantAdmin") boolean tenantAdmin);

  /** 사용자 1명의 자격 원자료 행(이 테넌트 ACTIVE 멤버십 + 활성 계정의 이 테넌트 역할). */
  List<ClearanceRoleRow> selectClearanceRows(
      @Param("userId") long userId, @Param("tenantId") long tenantId);

  /** 여러 사용자(조각)의 자격 원자료 행 — {@link #selectClearanceRows} 와 같은 조인. */
  List<ClearanceRoleRow> selectClearanceRowsByUsers(
      @Param("chunks") List<List<Long>> chunks, @Param("tenantId") long tenantId);

  /** 주어진 역할(조각)을 가진 사용자의 자격 원자료 행 — {@link #selectClearanceRows} 와 같은 조인(WD-1410). */
  List<ClearanceRoleRow> selectClearanceRowsByRoles(
      @Param("chunks") List<List<Long>> chunks, @Param("tenantId") long tenantId);

  /** 시스템 ADMIN 역할(이름 ADMIN + is_system)을 가진 사용자의 자격 원자료 행 — 같은 조인(WD-1410). */
  List<ClearanceRoleRow> selectClearanceRowsSystemAdmins(@Param("tenantId") long tenantId);
}

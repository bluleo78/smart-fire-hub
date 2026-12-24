package com.smartfirehub.ontology.tablesync.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import com.smartfirehub.securitylevel.repository.mybatis.MyBatisDatasetVisibility.AiPolicyValues;
import org.apache.ibatis.annotations.Param;

/**
 * 표 그래프 반영 정책 MyBatis 매퍼(WD-1833). SQL 은 {@code mybatis/ontology/TableGraphSyncPolicyMapper.xml}.
 */
@PlatformMapper
public interface TableGraphSyncPolicyMapper {

  /** 이 테넌트의 그 데이터셋 등급이 AI 전송과 공유를 모두 허용하면 1, 아니면 0. */
  long countAllowed(
      @Param("datasetId") long datasetId,
      @Param("tenantId") long tenantId,
      @Param("aiPolicy") AiPolicyValues aiPolicy,
      @Param("sharePolicyAllow") String sharePolicyAllow);
}

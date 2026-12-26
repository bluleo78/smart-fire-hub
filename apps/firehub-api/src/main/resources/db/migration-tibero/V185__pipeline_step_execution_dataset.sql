-- V185: 스텝 실행이 다룬 데이터셋 기록 (WD-2065) — PG V185 와 짝(MigrationParityTest). 열의 뜻은 PG V185 머리말 참고.
--
-- 이 마이그레이션 전의 실행은 채우지 않는다. 테넌트 테이블이라 tenant_id DEFAULT 와 DBMS_RLS 정책을 여기서 함께 건다.
-- Tibero DDL 은 암묵 커밋이라 중간 실패 뒤 다시 돌려도 안전하게 사전 뷰로 존재를 본 뒤 만드는 멱등 블록으로 쓴다. 실서버 미검증.
DECLARE
  n NUMBER;
BEGIN
  SELECT COUNT(*) INTO n FROM USER_TABLES WHERE TABLE_NAME = 'PIPELINE_STEP_EXECUTION_DATASET';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'CREATE TABLE pipeline_step_execution_dataset ('
      || ' tenant_id NUMBER(19) NOT NULL,'
      || ' step_execution_id NUMBER(19) NOT NULL,'
      || ' dataset_id NUMBER(19) NOT NULL,'
      || ' table_name VARCHAR2(100 CHAR) NOT NULL,'
      || ' security_level_id NUMBER(19),'
      || ' superseded NUMBER(1) DEFAULT 0 NOT NULL,'
      || ' CONSTRAINT pipeline_step_execution_dataset_pkey PRIMARY KEY (step_execution_id, dataset_id),'
      || ' CONSTRAINT pipeline_step_execution_dataset_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenant(id) ON DELETE CASCADE,'
      || ' CONSTRAINT step_exec_dataset_step_execution_id_fkey FOREIGN KEY (step_execution_id) REFERENCES pipeline_step_execution(id) ON DELETE CASCADE,'
      || ' CONSTRAINT step_exec_dataset_security_level_id_fkey FOREIGN KEY (security_level_id) REFERENCES security_level(id) ON DELETE SET NULL)';
  END IF;

  SELECT COUNT(*) INTO n FROM USER_INDEXES WHERE INDEX_NAME = 'IDX_STEP_EXEC_DATASET_LEVEL';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'CREATE INDEX idx_step_exec_dataset_level ON pipeline_step_execution_dataset (security_level_id)';
  END IF;

  SELECT COUNT(*) INTO n FROM USER_INDEXES WHERE INDEX_NAME = 'IDX_STEP_EXEC_DATASET_DATASET';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'CREATE INDEX idx_step_exec_dataset_dataset ON pipeline_step_execution_dataset (dataset_id)';
  END IF;
END;
/

-- tenant_id DEFAULT 와 정책 — V156.1 의 set_default·add_policy 와 같은 모양의 지역 프로시저로 부른다. TiberoTenantPolicyParityTest 가
-- 이 호출 모양(set_default('<테이블>')·add_policy('<테이블>', ...))을 읽어 PG 테넌트 테이블과 대조한다. 같은 DEFAULT 로 다시 MODIFY 해도
-- 오류가 없고 정책은 사전 뷰로 존재를 보므로 다시 돌려도 안전하다.
DECLARE
  PROCEDURE set_default(p_table VARCHAR2) IS
  BEGIN
    EXECUTE IMMEDIATE 'ALTER TABLE ' || p_table
      || ' MODIFY (tenant_id DEFAULT SYS_CONTEXT(''${tenantContext}'',''TENANT_ID''))';
  END set_default;

  PROCEDURE add_policy(p_table VARCHAR2, p_policy VARCHAR2, p_function VARCHAR2) IS
    v_count NUMBER;
  BEGIN
    SELECT COUNT(*) INTO v_count
      FROM USER_POLICIES
     WHERE OBJECT_NAME = p_table
       AND POLICY_NAME = p_policy;
    IF v_count = 0 THEN
      DBMS_RLS.ADD_POLICY(
        object_schema   => '${ownerSchema}',
        object_name     => p_table,
        policy_name     => p_policy,
        function_schema => '${ownerSchema}',
        policy_function => p_function,
        statement_types => 'SELECT,INSERT,UPDATE,DELETE',
        update_check    => TRUE,
        static_policy   => FALSE);
    END IF;
  END add_policy;
BEGIN
  set_default('pipeline_step_execution_dataset');
  add_policy('PIPELINE_STEP_EXECUTION_DATASET', 'PIPELINE_STEP_EXECUTION_DATASET_TENANT_ISOLATION', 'FH_TENANT_POLICY');
END;
/

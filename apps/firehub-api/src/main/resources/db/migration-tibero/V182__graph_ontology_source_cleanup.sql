-- V182: 삭제한 표 데이터셋의 지식그래프 정리 예정 (WD-2041) — PG V182 과 짝(MigrationParityTest). 열의 뜻과 바뀐 삭제 규칙은 PG V182 머리말 참고.
--
-- Tibero DDL 은 암묵 커밋이라 중간 실패 뒤 다시 돌릴 수 있게 사전 뷰(USER_TAB_COLUMNS·USER_INDEXES)로 존재를 본 뒤 바꾸는 멱등 블록으로 쓴다.
-- 부분 인덱스가 없어 같은 이름의 일반 인덱스를 만든다. 실서버 미검증.
DECLARE
  n NUMBER;
BEGIN
  SELECT COUNT(*) INTO n FROM USER_TAB_COLUMNS WHERE TABLE_NAME = 'GRAPH_ONTOLOGY_SOURCE' AND COLUMN_NAME = 'CLEANUP_DUE_AT';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE graph_ontology_source ADD (cleanup_due_at TIMESTAMP)';
  END IF;

  SELECT COUNT(*) INTO n FROM USER_TAB_COLUMNS WHERE TABLE_NAME = 'GRAPH_ONTOLOGY_SOURCE' AND COLUMN_NAME = 'CLEANUP_ATTEMPTS';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE graph_ontology_source ADD (cleanup_attempts NUMBER(10) DEFAULT 0 NOT NULL)';
  END IF;

  SELECT COUNT(*) INTO n FROM USER_INDEXES WHERE INDEX_NAME = 'IDX_GRAPH_ONTOLOGY_SOURCE_CLEANUP';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'CREATE INDEX idx_graph_ontology_source_cleanup ON graph_ontology_source (cleanup_due_at)';
  END IF;
END;
/

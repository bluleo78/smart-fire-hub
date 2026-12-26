-- V182: 삭제한 표 데이터셋의 지식그래프 정리 예정 (WD-2041) — Tibero V182 과 짝(MigrationParityTest).
--
-- 왜: 표 데이터셋을 지워도 그 데이터셋이 만든 노드·관계는 Neo4j 에 남고, 출처 행 때문에 일반 사용자는 남은 그래프를 못 본다.
-- 삭제 트랜잭션은 여기에 "언제 정리할지"만 적고, 워커가 때가 된 것을 집어 그래프를 지운 뒤 확인된 출처 행을 지운다.
--
-- 바뀐 규칙: V135 머리말은 출처 행을 "삽입만 한다"(온톨로지 삭제 CASCADE 로만 사라진다)고 적었다. 이제 예외가 하나 있다 —
-- 표 데이터셋이 삭제되고 그래프 정리가 확인되면 그 행을 지운다. 그 밖(재연결·매핑 삭제·문서 데이터셋 삭제)은 그대로 남긴다.
-- (V135 파일은 체크섬 때문에 고치지 않는다.)
--
-- 열:
--   cleanup_due_at   — 다음 정리 시도 시각. null 이면 정리 대상이 아니다.
--   cleanup_attempts — 시도 횟수. 물러남(1분부터 배로, 최대 1시간) 계산의 기준.
SET LOCAL lock_timeout = '3s';

ALTER TABLE graph_ontology_source ADD COLUMN IF NOT EXISTS cleanup_due_at timestamptz;
ALTER TABLE graph_ontology_source ADD COLUMN IF NOT EXISTS cleanup_attempts int NOT NULL DEFAULT 0;

-- 워커가 때가 된 행을 찾는 인덱스 — 대부분의 행은 예정이 없으므로 부분 인덱스로 작게 둔다.
CREATE INDEX IF NOT EXISTS idx_graph_ontology_source_cleanup
  ON graph_ontology_source (cleanup_due_at) WHERE cleanup_due_at IS NOT NULL;

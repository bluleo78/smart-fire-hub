from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from functools import lru_cache


# 분석 조회(/execute/query 비스트리밍) 문장 제한의 대체값(초, WD-641). Settings 필드와 서비스 함수의 키워드 기본값이 이 한 상수를 쓴다.
QUERY_STATEMENT_TIMEOUT_DEFAULT_SECONDS = 30


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EXECUTOR_", env_file=".env", extra="ignore")

    # Database
    db_host: str = "localhost"
    db_port: int = 5432
    db_name: str = "firehub"
    db_user: str = "pipeline_executor"
    db_password: str = "pipeline_exec_pwd"  # V32/V70 마이그레이션의 기본값과 일치 (로컬 dev 편의)

    # Auth — 기본값 없음: 미설정 시 Pydantic ValidationError로 기동 실패
    internal_service_token: str

    # 테넌트별 파이프라인 롤 비밀번호 파생 secret.
    # **기본값을 두지 않는다** — 미설정 시 기동이 실패한다(EXECUTOR_ROLE_PASSWORD_SECRET).
    # Java 쪽은 프로파일이 있어서 dev 기본값(application.yml)과 prod 필수(application-prod.yml,
    # `${PIPELINE_ROLE_PASSWORD_SECRET}` 무기본값)를 나눌 수 있지만, 이 Settings 에는 프로파일
    # 분기가 없다. 즉 "dev 편의 기본값" 을 하나 두면 prod 가 그 값을 **조용히 물려받는다** —
    # 그러면 모든 배포가 같은 예측 가능한 비밀번호로 테넌트 롤에 접속하게 되어 이 밴드의 격리가
    # 무의미해진다. 그래서 로컬에서도 반드시 명시하게 만든다(Java dev 기본값과 같은 값을 넣어야
    # 비밀번호가 맞는다: tenant-pipeline-role-dev-secret).
    role_password_secret: str

    # nsjail
    nsjail_enabled: bool = False
    nsjail_time_limit: int = 1800
    nsjail_rlimit_as: int = 512
    nsjail_rlimit_nproc: int = 64
    nsjail_path: str = "/usr/sbin/nsjail"
    # 샌드박스 안 스크립트를 돌릴 uid/gid(WD-408). nsjail 이 안·밖 모두 이 값으로 매핑한다 — 매핑이 없으면 안의 uid 0 이 실행기
    # 컨테이너 root 가 된다. 65534 는 nobody/nogroup 이다. 실행별 폴더(샌드박스 /tmp)도 이 소유로 바꾼다.
    nsjail_sandbox_uid: int = 65534
    nsjail_sandbox_gid: int = 65534
    # 샌드박스(uid nsjail_sandbox_uid)의 내부망 egress 차단(WD-365). 기동 때 iptables-nft 규칙을 건다 — NET_ADMIN 권한이 없거나
    # 도구가 없으면 Python 실행을 거절한다. nsjail 이 꺼져 있으면 무시한다. 끄면 내부망 연결이 막히지 않으니 임시 우회용으로만 쓴다.
    sandbox_egress_filter: bool = True

    # Python execution
    python_timeout: int = 1800
    python_packages_dir: str = "/usr/local/lib/python3.11/dist-packages"

    # PG 문장 단위 제한. 요청에 timeout_seconds 가 없으면 api 의 SQL 응답 대기(60초)보다 먼저 본문을 취소한다.
    # 기본값은 여기 한 곳뿐이다 — 서비스 함수는 기본값을 갖지 않고 라우터가 이 설정값을 넘긴다.
    sql_statement_timeout_seconds: int = Field(50, gt=0)
    # 선행 문장(REPLACE 의 출력 잠금·비우기 DELETE) **합계** 시간 상한(WD-262). 선행 문장은 사용자 시간 제한(timeout_seconds)을 받지
    # 않고 이 예산을 받는다 — 첫 선행 문장 시작부터 재서 문장마다 남은 시간을 statement_timeout 으로 건다. db-executor 의
    # app.sql.pre-statement-timeout-seconds(기본 1800)와 같은 의미·같은 기본값이며, api 의 app.executor.pre-statement-timeout-seconds
    # (api 가 선행 문장이 있는 요청의 HTTP 대기를 이만큼 늘린다)와 **같은 값**이어야 한다. 0 은 PG 에서 '제한 없음' 이라 1 이상만 받는다.
    sql_pre_statement_timeout_seconds: int = Field(1800, gt=0)
    # 분석 조회(/execute/query 비스트리밍) 문장 제한의 대체값(초, WD-641). 요청에 timeout_seconds 가 **없을 때만** 쓴다(예: 이 필드를
    # 보내지 않는 구버전 api, 또는 api 의 3인자 executeQuery 호출부). 요청에 값이 있으면 이 설정은 보지 않으므로, 조회 제한을 정하거나
    # 줄이는 운영 손잡이가 아니다. 구버전 api 의 시간 초과 안내 문구(「30초」)·응답 대기(35초)와 맞도록 30초로 둔다.
    # 환경변수 EXECUTOR_QUERY_STATEMENT_TIMEOUT_SECONDS.
    query_statement_timeout_seconds: int = Field(QUERY_STATEMENT_TIMEOUT_DEFAULT_SECONDS, gt=0)
    # 적재는 execute_values 의 각 페이지 문장에 이 제한을 건다(db-executor 적재 기본 1800초와 맞춤).
    load_statement_timeout_seconds: int = Field(1800, gt=0)

    # Connection pool — 레거시 공유 롤(pipeline_executor) 풀. 현재는 readiness 프로브 전용이며
    # 실행 경로는 전부 테넌트별 풀을 쓴다. 이 풀과 레거시 롤은 P3-b2 에서 함께 은퇴한다.
    db_pool_min: int = 2
    db_pool_max: int = 10

    # 테넌트별 커넥션 풀. 풀 개수 상한을 두는 이유: 테넌트가 늘 때마다 풀이 무한히 늘면
    # PostgreSQL max_connections 를 고갈시킨다(스위트를 겹쳐 돌릴 때 이미 겪은 실패 형태).
    # 풀당 커넥션 수는 작게 두고, 개수는 LRU 로 상한을 지킨다.
    tenant_pool_min: int = 1
    tenant_pool_max: int = 4
    tenant_pool_limit: int = 8

    # 데이터셋 저장소 기술자 조회(WD-75). 백엔드(PG/Tibero) 선택은 요청 페이로드가 아니라
    # api 의 기술자 조회로만 정한다 — api 주소·캐시 TTL·조회 타임아웃이 그 설정이다.
    # 기본값은 compose·k8s 공통 api 서비스 주소(서비스명 api, 포트 8080) — api 가 executor 를 http://executor:8000 으로
    # 부르는 것과 같은 관례다. 배포 설정에 값이 빠져도 PG 실행이 깨지지 않게 한다. 로컬 개발(api 5010)은 env 로 덮어쓴다.
    api_base_url: str = "http://api:8080"
    data_store_cache_ttl_seconds: float = 60.0
    data_store_lookup_timeout_seconds: float = 5.0

    # db-executor(Tibero 전담) 연결(스펙 §3.4). Python 실행기는 Tibero 에 직접 접속하지 않고, Tibero 테넌트의 적재는
    # db-executor 의 /execute/load 로만 보낸다(원격 적재 — 후속 작업이 쓴다). 적재 토큰은 그 창구 하나만 허용되며
    # db-executor 의 DB_EXECUTOR_LOAD_TOKEN 과 같은 값이다. 비어 있으면 원격 적재를 쓸 수 없다.
    db_executor_base_url: str = ""
    db_executor_load_token: str = ""
    # 원격 적재 요청 한 번(페이지·청크 하나)의 HTTP 응답 대기 상한(초). httpx 기본 5초면 실제 적재가 끊긴다.
    # 같은 값(내림)을 db-executor 에 timeout_seconds 로 보내 두 쪽이 함께 포기하게 한다(최종 리뷰 I3).
    db_executor_load_timeout_seconds: float = 600.0


@lru_cache
def get_settings() -> Settings:
    return Settings()

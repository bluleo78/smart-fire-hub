# 배포 가이드

배포 스크립트: `./scripts/deploy.sh [api|executor|web|ai-agent|channel|admin|db|minio|all]`

> `all` = **api + executor + web + ai-agent + channel** (운영 5개 앱 전부, **db·minio·admin은 제외**).
> `all` 정의는 **3곳**에서 동기화 필요: `scripts/deploy.sh`, `scripts/update.sh`, 본 문서.
> 운영 docker-compose 서비스명이 빌드 키와 다른 경우(`channel` → `firehub-channel`)는 두 스크립트의 `prod_service_name()` 헬퍼가 흡수한다.
> `db`, `minio`는 stateful/변경이 드문 서비스로 재기동 시 데이터·서비스 전체에 영향을 주므로 `all`에서 제외 — 각각 `./scripts/deploy.sh db`, `./scripts/deploy.sh minio`로 개별 배포만 가능.
> `minio`는 **public 이미지**(`cgr.dev/chainguard/minio:latest` — MinIO 공식 공개 이미지 배포 중단으로 Chainguard 빌드를 사용, latest 만 무료 제공이라 pull 시 버전이 오를 수 있음)라 빌드/push 없이 `docker compose pull minio && docker compose up -d --force-recreate minio`만 수행한다 (`db`가 자체 Dockerfile로 빌드하는 것과 다름).
> `admin`(firehub-admin, 플랫폼 슈퍼관리자 콘솔)은 stateful은 아니지만 **권한상승 경로를 배포 수준에서도 분리**하는 설계 의도(참조: 멀티 테넌시 P7-c) 때문에 의도적으로 `all`에서 제외했다 — 항상 `./scripts/deploy.sh admin`으로 명시적으로만 배포한다.

## firehub-admin (플랫폼 슈퍼관리자 콘솔)

- 빌드 컨텍스트는 web/ai-agent와 동일하게 **프로젝트 루트**(`docker build -f apps/firehub-admin/Dockerfile .`) — 이미지 태그는 `admin`.
- 백엔드 API(`/api/platform/**`)는 firehub-api가 이미 제공하며 별도 서비스가 아니다. firehub-admin 이미지 자체 nginx.conf가 `/api/` 를 컨테이너 네트워크의 `api:8080`으로 프록시하므로, 운영 compose에는 볼륨 마운트나 별도 env 없이 이미지 그대로 등록하면 된다(web처럼 게이트웨이용 `./nginx.conf`를 덮어쓸 필요 없음).
- 운영 포트: `ADMIN_PORT`(기본 `8889`, `.env`) → 컨테이너 80. web과 동일하게 전체 공개 바인딩.
- 첫 배포 전 확인: `docker compose up -d admin` 실행 후 `http://<host>:${ADMIN_PORT:-8889}` 접속, 운영자 로그인 화면이 뜨는지 확인.
- **새 설치본의 첫 운영자 계정(WD-749)**: 설치 직후(사용자 0명) admin 로그인 화면에 「첫 운영자 계정 만들기」가 보인다. 거기서 가입하면 그 계정이 플랫폼 SUPER_ADMIN(기본 워크스페이스 ADMIN·USER 겸)이 되고 바로 콘솔에 들어간다. 먼저 가입한 사람이 운영자가 되므로 **가입을 마치기 전에는 외부에 노출하지 않는다**. 사용자가 한 명이라도 있으면 진입점이 보이지 않고 `POST /api/platform/auth/signup` 은 403 `SIGNUP_DISABLED` 다(web 첫 가입과 같은 잠금·판정 — 둘 중 한 곳에서만 성공). SQL 로 `platform_user_role` 을 직접 넣던 우회는 더 이상 필요 없다.

## Docker 빌드 규칙 (중요)

각 앱의 Dockerfile은 **서로 다른 build context**를 사용한다. 잘못된 context로 빌드하면 소스가 누락된다.

| App | Build Context | 빌드 명령 |
|-----|---------------|----------|
| **firehub-api** | `apps/firehub-api/` (자체 디렉토리) | `docker build apps/firehub-api/` |
| **firehub-web** | `.` (프로젝트 루트) | `docker build -f apps/firehub-web/Dockerfile .` |
| **firehub-ai-agent** | `.` (프로젝트 루트) | `docker build -f apps/firehub-ai-agent/Dockerfile .` |
| **firehub-channel** | `.` (프로젝트 루트, WD-799 부터) | `docker build -f apps/firehub-channel/Dockerfile .` (루트 lockfile·`pnpm.overrides` 로 `--frozen-lockfile` 설치) |
| **db (postgres)** | `.` (프로젝트 루트) | `docker build -f docker/postgres/Dockerfile .` (이미지 태그는 `postgres`, 빌드 키는 `db`) |

- **firehub-api**: Dockerfile 내부에서 `COPY src/ src/` 상대 경로 → context가 `apps/firehub-api/`여야 함
- **firehub-web/ai-agent/channel**: `COPY apps/firehub-web/ ...` 절대 경로 → context가 프로젝트 루트(`.`)여야 함
- **절대로** `docker build -f apps/firehub-api/Dockerfile .`으로 빌드하지 않는다 (소스 누락)
- 빌드 캐시는 buildx 가 자동 사용 (525849d 이후). 캐시를 강제로 무시할 필요가 있을 때만 `--no-cache` 추가.
- `deploy.sh` 는 모든 빌드에 `--pull` 을 준다(WD-794) — 빌더 캐시에 남은 옛 베이스 이미지(`nginx:alpine`·`node`·postgis 등)를 쓰지 않고 태그의 최신 digest 를 받아, 베이스의 보안 수정이 운영 이미지에 들어가게 한다. 베이스가 그대로면 레이어 캐시는 그대로 쓴다. 손으로 빌드할 때도 `--pull` 을 붙인다.
- web·admin(nginx)·db 는 베이스 태그 뒤에 나온 OS 패키지 수정까지 `apk/apt upgrade` 로 받는다. 이 층은 `OS_PATCH_DATE` 빌드 인자가 바뀔 때만 다시 돌므로(값은 캐시 무효화 키일 뿐) `deploy.sh` 가 빌드 날짜를 넘긴다(손 빌드도 `--build-arg OS_PATCH_DATE=$(date +%F)`). 인자 없이 빌드해도 upgrade 는 한다 — 처음 빌드하거나 층 캐시가 없으면 받고, 있으면 그때 받은 층을 다시 쓴다.
- db(`docker/postgres/Dockerfile`)의 기본값은 「패치함」(`OS_PATCH=apply`)이다(WD-798) — 운영 compose 의 `db`, `scripts/work-loop/compose.shared.yml`, 손 빌드 모두 upgrade(~15분)를 한다. 시험은 기본으로 운영 이미지(OS 패치 포함)를 digest 로 받아 쓴다(WD-1433, 아래). `OS_PATCH=skip` 은 **Dockerfile 을 바꾼 브랜치의 직접 빌드와 `-PtestPostgresImage=build` 에만 쓰인다**: Gradle(`apps/firehub-api/build.gradle.kts` 의 `TestPostgresImage`)이 이때만 이 인자로 빌드해 upgrade 를 기다리지 않는다. 그래서 직접 빌드한 시험 이미지는 PostGIS(3.6.1, hold — skip 경로에도 걸린다)·pgvector 판은 운영과 같지만 PG 마이너(16.x)·GEOS·PROJ 같은 라이브러리는 운영 이미지가 더 새로울 수 있다. web·admin 은 시험에서 빌드하지 않고 `apk upgrade` 가 몇 초라 늘 돈다.
- db 이미지의 `/usr/local/bin/gosu` 는 베이스 것을 쓰지 않고 `golang:<고정 판>-trixie` 스테이지에서 gosu 1.20 소스(태그 커밋 확인)로 다시 빌드해 덮어쓴다(WD-833 — 베이스·상위 릴리스 gosu 가 go1.24.6 빌드라 Go stdlib CVE 가 남았다). Go 판은 재현성 때문에 패치 판까지 고정하므로 `--pull` 로는 오르지 않는다 — trivy 가 gosu 의 stdlib CVE 를 다시 잡으면 Dockerfile 의 golang 태그를 수정판으로 올린다. 이 스테이지 때문에 db 를 **직접 빌드할 때**(Dockerfile 을 바꾼 브랜치의 시험 이미지·`-PtestPostgresImage=build`; 고정 digest 를 받는 시험은 해당 없음)는 github.com(clone)·proxy.golang.org(모듈)에 닿아야 한다.
- 시험 이미지는 Gradle 이 포크를 띄우기 전에 **한 번** 준비해 이름을 시험 JVM 에 시스템 속성(`smartfirehub.testPostgresImage`)으로 넘긴다(WD-1433). 고정 파일 `docker/postgres/test-image.properties`(키 `image`=운영 레지스트리 이미지의 index digest, `dockerfileSha256`=그 이미지를 만든 Dockerfile 의 SHA-256)를 읽어 판단한다. Dockerfile 의 SHA-256 이 고정값과 **같으면** `image` 를 digest 로 받고(로컬에 이미 있으면 받기를 건너뜀, 로그 「…이 이미 있어 받기를 건너뜁니다」), **다르면**(Dockerfile 을 바꾼 브랜치) 아래처럼 직접 빌드한다(로그 「Dockerfile 이 고정값(test-image.properties)과 달라 시험용 이미지를 직접 빌드합니다」). 받기 실패는 빌드로 넘어가지 않고 원인과 탈출구를 담은 `GradleException` 으로 멈춘다. 고정 파일이나 키가 없어도 같은 오류다. 오프라인·레지스트리 장애에는 `-PtestPostgresImage=build` 로 늘 직접 빌드한다(`build` 외의 값은 이미지가 필요한 태스크 — 시험·`generateJooq` — 가 돌 때 오류로 알린다. `compileJava`·`bootRun` 은 막지 않는다). 받기 권한: `ghcr.io/bluleo78/smart-fire-hub/postgres` 는 **공개 패키지라 `docker login` 없이 익명으로 받는다**(2026-12-11 확인 — 로그인 없이 받은 익명 토큰으로 고정 digest manifest HEAD 200, 토큰 없이는 401). 패키지를 비공개로 돌리면 시험·`generateJooq` 를 돌리는 모든 곳(개발자·AI 파드)에 `docker login ghcr.io`(read:packages 토큰)가 필요해진다. 받기가 끝났는데 이미지가 없으면(받기 스트림 안의 레이어·검증·인증 오류) 그 오류 문구와 탈출구로 멈춘다. 고정 파일의 `image` 는 `<이름>@sha256:<64자리 16진수>` 형식만 받는다(태그 금지).
- 직접 빌드하는 시험 이미지 이름은 `firehub-test-postgres:<Dockerfile SHA-256 앞 12자>` 다. 그 이름의 이미지가 **이미 있으면 빌드를 건너뛴다**(로그 「…이 이미 있어 빌드를 건너뜁니다」). 없을 때만 빌드하는데, Dockerfile 이 바뀐 직후라도 바뀌지 않은 층은 층 캐시를 써 그 아래만 다시 돈다(첫 빌드는 베이스 받기·pgvector 설치로 몇 분, 층 캐시가 다 있으면 몇 초). 시험은 Gradle 로만 돌린다 — 속성 없이(IDE 의 JUnit 직접 실행 등) 돌리면 `PostgresTestContainer` 가 「Gradle 로 실행하세요」 오류를 낸다.
- Dockerfile 을 바꿔 직접 빌드할 때마다 옛 해시 이미지가 하나씩 남고, 받은 digest 이미지(`ghcr.io/bluleo78/smart-fire-hub/postgres@sha256:…`)도 고정값이 바뀔 때마다 쌓인다(`docker image ls` 로 보고 `docker image rm`). 가끔 정리한다: `docker image ls firehub-test-postgres` 로 보고, 지금 해시(`sha256sum docker/postgres/Dockerfile | cut -c1-12`)가 아닌 태그를 `docker image rm firehub-test-postgres:<옛 해시>` 로 지운다(다른 워크트리·클론이 옛 Dockerfile 로 시험 중이면 그 해시는 남긴다 — 지워도 다음 실행이 다시 빌드할 뿐이다).

### 시험 이미지 고정값 갱신 (WD-1433)

운영 db 이미지를 새로 올린 뒤(`deploy.sh`) `docker/postgres/test-image.properties` 의 두 값을 함께 갱신한다.

1. `docker buildx imagetools inspect ghcr.io/bluleo78/smart-fire-hub/postgres:latest` 출력의 Digest(index)를 구한다. 가능하면 그 이미지의 생성 시각이 아래 2 의 배포한 커밋 시각 이후인지도 확인한다(`docker buildx imagetools inspect --format '{{json .Image}}'` 의 created 등).
2. 해시는 지금 작업 트리가 아니라 **`deploy.sh` 가 실제로 빌드한 커밋**의 Dockerfile 에서 구한다: `git show <배포한 커밋>:docker/postgres/Dockerfile | sha256sum` — 그래야 digest 와 해시가 같은 Dockerfile 을 가리킨다.
3. 두 값을 `image=ghcr.io/bluleo78/smart-fire-hub/postgres@sha256:<Digest>`, `dockerfileSha256=<해시>` 로 test-image.properties 에 적는다.
4. api 전체 시험을 돌려 받기 경로(로그 「…을 받습니다」 또는 「…이 이미 있어 받기를 건너뜁니다」)로 통과하는지 본다. 「…직접 빌드합니다」 가 나오면 해시가 맞지 않은 것이다.

**고정 digest 의 태그 없는 버전을 지우지 않는다.** 다음 `deploy.sh` 가 `latest` 를 새 이미지로 옮기면 고정 digest 는 GitHub Packages 에서 「태그 없는 버전」이 된다. 그 버전을 지우면(손 정리·untagged 버전 정리 자동화 포함) 고정값을 아직 갱신하지 않은 모든 브랜치의 시험·`generateJooq` 가 404 로 멈춘다. 오래된 버전을 정리할 때는 저장소의 `main`·열린 PR 브랜치들의 `test-image.properties` 가 가리키는 digest 를 남긴다.

`docker/postgres/Dockerfile` 을 바꾸는 PR 은 머지·배포 뒤 이 갱신까지 해야 다른 브랜치가 다시 받기로 돌아온다. 그 전에는 해시가 어긋나 모든 브랜치가 직접 빌드한다.

## 운영 환경

- 이미지 레지스트리: `ghcr.io/bluleo78/smart-fire-hub/{api,web,ai-agent}:latest`
- 운영 디렉토리: `~/prod/smart-fire-hub/` — **로컬 머신** (`$HOME/prod/smart-fire-hub/`). SSH 불필요.
- 배포 후: `docker compose up -d --force-recreate {app}`

### postgres 베이스를 PostGIS 3.6·debian 13 으로 옮긴 뒤 첫 `db` 배포 (필수 — WD-794)

`docker/postgres/Dockerfile` 의 베이스가 `imresamu/postgis:16-3.5`(debian 12, glibc 2.36, PostGIS 3.5.3)에서
`imresamu/postgis:16-3.6.1-trixie`(debian 13, glibc 2.41, PostGIS 3.6.1) 위에 `apt-get upgrade` 를 얹은 것으로 바뀌었다(trivy CRITICAL 30 → 6, 수정판 있는 CRITICAL 26 → 1). 옛 태그는 2025-09 뒤로 갱신되지 않아
`--pull` 로도 보안 수정을 받지 못했기 때문이다. PG 는 16 그대로라 데이터 디렉터리는 그대로 열리지만, **두 가지를 손으로 맞춰야 한다**:

- **콜레이션**: glibc 가 바뀌어 기본 콜레이션(`en_US.utf8`)으로 만든 text 인덱스의 정렬 순서가 어긋날 수 있다. 기동하면 DB 마다
  `database "…" has a collation version mismatch (2.36 → 2.41)` 경고가 난다. 인덱스를 다시 만들지 않으면 그 인덱스를 쓰는 조회·유일성 검사가 조용히 틀릴 수 있다.
- **PostGIS 확장**: 라이브러리는 3.6.1 인데 카탈로그의 확장은 3.5.3 이다(`postgis_full_version()` 에 `need upgrade`).

절차(점검 시간에, api·executor·db-executor 를 멈춘 채):

1. 스냅샷: 위 「DB 마이그레이션 배포 전 스냅샷」대로 `pg_dumpall` 을 떠 둔다. **확장을 3.6 으로 올린 뒤에는 옛 이미지로 되돌릴 수 없다** — 되돌림은 이 덤프로 한다.
2. 새 이미지로 db 를 다시 띄운다. 운영 compose 의 `db` 가 무엇을 쓰는지 먼저 본다 — 저장소의 `docker-compose.prod.yml` 처럼 `build:` 만 있으면
   `deploy.sh db` 의 `docker compose pull db` 는 받을 것이 없고 `up --force-recreate` 는 옛 로컬 이미지를 그대로 쓴다. 그 경우
   `docker compose build --pull --build-arg OS_PATCH_DATE=$(date +%F) db` 뒤 `docker compose up -d --force-recreate db` 로 띄운다.
   `image: ghcr.io/…/postgres:latest` 를 쓰면 `./scripts/deploy.sh db` 로 된다. 어느 쪽이든 `docker compose exec db cat /etc/debian_version` 이 `13.x` 인지 확인한다(12.x 면 옛 이미지다 — 3번으로 가지 않는다).
3. 접속할 수 있는 DB 마다(`SELECT datname FROM pg_database WHERE datallowconn` 이 내는 것 전부 — 운영 DB·`postgres`·`template1`·postgis 이미지가 만든 `template_postgis` 등) 그 DB 에 접속해 실행한다:
   ```sql
   SELECT postgis_extensions_upgrade();   -- postgis 가 있는 DB 만. postgis_topology·tiger_geocoder 까지 3.6.1 로 올린다
   REINDEX DATABASE <db>;                  -- 그 DB 의 사용자 인덱스 전부(크기에 비례해 걸린다)
   ALTER DATABASE <db> REFRESH COLLATION VERSION;
   ```
   접속할 수 없는 `template0` 은 다른 DB 에서 `ALTER DATABASE template0 REFRESH COLLATION VERSION;` 만 실행한다 — 사용자 인덱스가 없어 재색인은 필요 없지만, 버전을 맞추지 않으면 `TEMPLATE template0` 으로 새로 만드는 DB 마다 같은 경고가 따라온다.
4. 확인: `SELECT postgis_full_version();` 에 `need upgrade` 가 없고, `docker compose logs db` 에 새 `collation version mismatch` 경고가 없다.

- 분리 설치(Tibero 플랫폼)의 데이터 저장소 PG·Helm 의 `db` 도 이 이미지를 쓰면 같은 절차다.
- 재색인으로 고쳐지지 않는 콜레이션 의존 객체(text 범위 파티션 경계·text 정렬에 기대는 CHECK 등)는 지금 스키마에 없다(마이그레이션에 범위 파티션 없음, WD-794 확인) — 새로 만들면 이 절차에 더한다.
- 개발 PC: `pnpm db:up`(`docker compose up`)은 이미 만든 로컬 이미지를 다시 빌드하지 않는다 — 먼저 `docker compose build --pull db db-test` 로 새 이미지를 만든 뒤 `pnpm db:up` 한다. 새 이미지로 옛 데이터를 열면 위와 같은 경고가 난다. 데이터가 필요하면 위 3번을 실행하고, 필요 없으면 `pnpm db:down` 뒤 바인드 마운트 폴더 `./db-data`·`./db-test-data` 를 지우고 다시 띄운다(`pnpm db:reset` 의 `down -v` 는 이름 있는 볼륨만 지워 이 폴더는 그대로 남는다). 개발 빌드도 인자 없이는 apt upgrade 를 한다(WD-798 — 처음 한 번 ~15분, 그 뒤는 층 캐시). 급하면 `docker compose build --pull --build-arg OS_PATCH=skip db db-test` 로 건너뛸 수 있다(위 「Docker 빌드 규칙」).
- work-loop 공유 바탕 Postgres(`work-loop-firehub-postgres:local`, `scripts/work-loop-stack.sh`)는 이미지를 다시 빌드하지 않아 머지 뒤에도 옛 PostGIS 3.5 로 남는다. 새 이미지로 바꾸려면 사람이 그 스크립트의 `shared-down` 으로 내린 뒤 이미지를 지우고 다시 띄운다(남은 저장소 DB 가 있으면 `shared-down` 이 거부한다 — 그 목록을 보고 정한다).
- 확인 기록: 옛 이미지로 만든 볼륨(텍스트·gist·hnsw 인덱스)을 새 이미지로 열어 위 절차를 돌려 경고가 사라지고 공간·벡터 조회가 그대로인 것을 봤다(WD-794).
- 베이스 태그는 PostGIS 판(`16-3.6.1-trixie`)까지 고정했고 postgis 패키지는 `apt-mark hold` 다 — PostGIS 판을 올리는 것은 이 절차가 다시 필요한 일이라 Dockerfile·허용목록을 함께 바꾸는 별도 작업으로 한다. PG 마이너(16.x)는 `apt-get upgrade` 로 따라 오른다(데이터 디렉터리 호환).
- `apps/firehub-api/src/main/resources/sql-validator/postgis-safe-functions.txt` 는 PostGIS 판이 바뀌면 다시 생성해야 한다(`PostgisSafeFunctionsConformanceTest` 가 어긋남을 잡는다) — 3.6 에서 3개가 늘었다.

### DB 마이그레이션 배포 전 스냅샷 (필수 — V122 이상)

Flyway 는 community edition 이라 **undo 가 없다** — 한번 적용된 마이그레이션은 forward-only 다.
`V122__ai_credential.sql`(2026-09-19 이슈 #693, 테넌트별 AI 설정 2단계)부터 이 성질이 실제로
되돌릴 수 없는 데이터를 만든다 — opencode 자격증명(`providerId`/`baseURL`/`reasoningEffort`)은
옛 3키(`ai.api_key`/`ai.cli_oauth_token`/`ai.agent_type`) 어디에도 없던 값이라, 마이그레이션
이후 화면에서 테넌트가 저장하면 그 값을 복원할 방법이 **스냅샷 말고는 없다.**

**`api` 배포(`./scripts/deploy.sh api` 또는 `all`) 전에 매번**:

1. 운영 DB 에서 먼저 확인한다(로컬 `tenant_settings` 는 0행이라 규모를 알 수 없다):
   ```sql
   SELECT tenant_id, array_agg(key ORDER BY key) FROM tenant_settings WHERE key LIKE 'ai.%' GROUP BY tenant_id;
   SELECT count(*) FROM tenant_settings WHERE key='ai.agent_type' AND value='opencode';
   -- 플랫폼 평면(system_settings)도 반드시 같이 본다 — V122 가드는 이제 이 값도 읽는다
   -- (전체 브랜치 리뷰 C1). 배포측 PVC(opencode.jsonc)가 플랫폼 기본값을 opencode 로 강하게
   -- 시사하므로, 여기를 빼먹으면 진짜로 막아야 할 상태를 놓친다.
   SELECT value FROM system_settings WHERE key='ai.agent_type';
   ```
   두 번째 질의가 0 이 아니거나, 세 번째 질의가 `opencode` 이거나 `sdk`/`cli`/`cli-api` 중
   어느 것도 아니면(빈 문자열·오타 포함) **배포하지 않는다** — V122 는 두 평면 모두에서 이런
   값을 만나면 `RAISE EXCEPTION` 으로 자멸하도록 설계돼 있고(마이그레이션 파일 헤더 참고), 그
   상태로 배포를 강행하면 `api` 컨테이너가 부팅 시 Flyway 단계에서 그대로 실패한다 — 이것은
   배포를 막아야 할 신호이지, 넘어가서 될 경고가 아니다. 특히 플랫폼 값이 이 조건에 걸리면
   그 값을 상속하는 **모든** 테넌트가 영향을 받는다 — 테넌트 하나가 아니라 전체가 막힌다.
2. 배포 직전 **`tenant_settings` 와 `system_settings` 두 테이블 전체를 스냅샷**한다:
   ```bash
   pg_dump -h <host> -U <user> -d smartfirehub \
     -t tenant_settings -t system_settings \
     -f "snapshot-pre-v122-$(date +%Y%m%d%H%M%S).sql"
   ```
3. 무엇이 복구되고 무엇이 안 되는지: `sdk`/`cli`/`cli-api` 자격증명(암호문 그대로)은 새 `ai.credential`
   문서 형태로 옮겨진 뒤에도 스냅샷 없이 옛 3키에서 재구성 가능하다. **`opencode` 의 payload
   (providerId/baseURL/reasoningEffort)는 스냅샷 없이는 영영 복구 불가**하다 — 자세한 이유는
   `apps/firehub-api/src/main/resources/db/migration/V122__ai_credential.sql` 헤더 주석 참고.

### SMTP 테넌트 전용 전환 (V128, 이슈 #712)

`V128__drop_platform_smtp_settings.sql` 은 `system_settings` 의 `smtp.%` 행(플랫폼 SMTP 6키)을
**복사 없이 삭제**한다. 이후 메일 발송은 각 워크스페이스가 저장한 SMTP(`tenant_settings`)만 쓰고,
플랫폼 값으로 폴백하지 않는다(테넌트 컨텍스트 없는 배경 발송 포함).

- **api + web + admin 을 반드시 함께 배포한다.** 옛 web 은 삭제된 `DELETE /api/v1/settings/overrides/{key}`
  를 부르고(404), 옛 admin 은 `PUT /api/platform/settings` 에 `smtp.*` 를 실어 보내 400 을 받는다.
- **영향**: 자기 SMTP 를 등록하지 않은 워크스페이스는 배포 직후부터 알림 메일·프로액티브 리포트 메일이
  실패한다(의도 — 오류 문구가 "워크스페이스 설정 › 이메일에서 등록"을 안내한다).
- **배포 전 확인(운영 DB)**:
  ```sql
  -- 1) 지워질 플랫폼 값 — 필요한 워크스페이스가 다시 입력할 수 있게 기록해 둔다(비밀번호는 암호문).
  SELECT key, value FROM system_settings WHERE key LIKE 'smtp.%' ORDER BY key;
  -- 2) 이미 자기 SMTP 를 가진 워크스페이스(이들은 영향 없음)
  SELECT tenant_id, array_agg(key ORDER BY key) FROM tenant_settings WHERE key LIKE 'smtp.%' GROUP BY tenant_id;
  -- 3) 메일 채널을 쓰는 워크스페이스 중 2) 에 없는 곳 = 배포 직후 메일이 멈추는 곳
  ```
  1) 에 실제 호스트가 있고 3) 이 비어 있지 않으면, 배포 전에 해당 워크스페이스 관리자에게 알리거나
  배포 직후 그 워크스페이스 설정 › 이메일에서 SMTP 를 등록한다. V128 은 되돌릴 수 없으므로 위
  "배포 전 스냅샷"(`system_settings` 포함)을 반드시 먼저 뜬다.
- 로컬 main 기준 운영 DB 는 V122 에 머물러 있어(2026-09-21 실측) V123~V127 과 V128 이 한 번에
  적용된다 — #706 의 V126/V127 노트(아래 OpenCode 절)와 함께 확인한다.

### 옛 AI 평면 3키 삭제 (V129, 이슈 #699)

`V129__drop_legacy_tenant_ai_keys.sql` 은 `tenant_settings` 의 `ai.api_key` / `ai.cli_oauth_token` /
`ai.agent_type` 행을 지운다. V122 가 이 값을 `ai.credential`(JSON 문서)로 옮긴 뒤 아무도 읽지 않는
사본이라 동작 변화는 없다. V129 자체에는 배포 순서 제약이 없다(첫 운영 배포는 V128 규칙을 따른다).

- **V122 이전 코드로 되돌릴 여지가 사라진다.** 운영은 V122 가 적용된 채 `ai.credential` 로 돌고 있고, 옛 3키
  행도 아직 남아 있어 지금은 V122 이전 이미지로 돌아가도 그 행을 읽는다. V129 가 그 행을 지우므로, 이후 되돌리려면
  위 "배포 전 스냅샷"(`tenant_settings` 포함)으로 복원해야 한다.
- 배포 전 확인(운영 DB) — **RLS 때문에 런타임 계정(`app_tenant`)으로 조회하면 0행이 나온다.** 마이그레이션을
  돌리는 테이블 소유 계정(`POSTGRES_USER`, 기본 `app`)으로 실행한다:
  ```sql
  -- 옛 3키를 가진 워크스페이스 중 ai.credential 이 없는 곳 — 0행이어야 한다(V122 가 같은 단언으로 보장했다).
  SELECT DISTINCT tenant_id FROM tenant_settings
   WHERE key IN ('ai.api_key', 'ai.cli_oauth_token', 'ai.agent_type')
     AND tenant_id NOT IN (SELECT tenant_id FROM tenant_settings WHERE key = 'ai.credential');
  ```

### 임베딩 차원별 테이블 + 테넌트 전용 임베딩 설정 (V131, 이슈 #713·#392)

`V131__embedding_dimension_tables.sql` 은 `document_chunk`/`dataset_embedding` 의 `embedding`·`embedding_model`
컬럼을 `document_chunk_vec_1024`/`document_chunk_vec_1536`/`dataset_embedding_vec_1024`/`dataset_embedding_vec_1536`
네 테이블로 옮긴 뒤 **옛 컬럼을 DROP 한다(비가역)**. `system_settings` 의 `embedding.*` 4행도 지운다
(테넌트로 복사하지 않는다 — 의도).

- **api + web + admin 을 함께 배포한다.** `./scripts/deploy.sh all` 은 `api + executor + web + ai-agent + channel`
  만 묶고 **admin 은 의도적으로 뺀다**(위 "운영 환경" 표 참고) — **`./scripts/deploy.sh admin` 을 따로** 실행해야
  한다. 빠뜨리면 옛 admin 이미지가 이미 삭제된 `/api/platform/settings` 를 계속 부른다(#706·#713 로 제거됨).
  ai-agent 는 이번 마이그레이션과 무관해 무변경(2026-09-28 `grep -rn "1024\|1536" apps/firehub-ai-agent/src`
  결과 벡터 차원 가정 없음 — `/admin/embedding/embed` 계약 `{model, dimension, embeddings}` 그대로).
- **배포 직후 모든 테넌트가 "임베딩 미설정"이다** → `임베딩이 설정되지 않았습니다 (설정 > 임베딩)` 문구가 뜨고
  문서 검색·데이터셋 의미 검색·데이터셋 행 검색의 HYBRID 의미 부분이 멈춘다(`degraded`). 테넌트마다 설정 › 임베딩
  화면에서 Ollama · bge-m3 · 기존 Base URL 을 저장해야 정상화된다. 현재 모델 벡터는 이미 `_vec_1024` 에 있으므로
  저장 후 재임베딩은 모델이 NULL(`<unknown>`, 옛 스키마에 `embedding_model` 이 없던 시절 적재분)이던 벡터만 돈다.
- **Ollama 주소 허용 목록은 이미 배선돼 있다 — prod `.env` 변경 불필요.** `app.embedding.ollama-allowed-base-urls`
  (`apps/firehub-api/src/main/resources/application.yml:89`)는
  `${EMBEDDING_OLLAMA_ALLOWED_BASE_URLS:http://host.docker.internal:11434}` 로 기본값이 이미 운영이 쓰는 주소와
  같다(`EmbeddingTargetGuard` 가 이 값과 **정확히 일치**하는 사설망 주소만 통과시킨다 — SSRF 가드). 아래 사전
  점검 1) 의 `embedding.base_url` 이 이 기본값과 다를 때만 운영 compose 의 api `environment:` 에
  `EMBEDDING_OLLAMA_ALLOWED_BASE_URLS` 를 추가한다(`.env` 만으로는 컨테이너에 주입되지 않는다, 2026-08-31 전례).
- **JobRunr 에 옛 `DocumentChunkReembedService.reembedDataset` 잡이 남아 있으면 배포 후 실패한다.** 이 클래스는
  이번 브랜치에서 삭제됐다(`com.smartfirehub.document.service.DocumentChunkReembedService`, main 에는 존재).
  `reembedAll()` 이 `jobScheduler.enqueue(...)` 로만 넣었을 뿐 recurring 등록은 없으므로 `jobrunr_jobs`
  큐(옛 클래스 참조)만 보면 된다 — `jobrunr_recurring_jobs` 테이블에는 애초에 `jobsignature` 컬럼이 없다
  (`V85__jobrunr_tables.sql`: `id, version, jobasjson, createdat` 뿐이라 조회할 필요도 없다).
  상태별 조치: **ENQUEUED/PROCESSING** 은 배포 전 옛 api 이미지가 클래스를 가진 채로 마저 처리되길
  기다린다(급하면 배포를 잠깐 미룬다). **SCHEDULED**(재시도 대기)는 배포 전에 `DELETE` 한다 — 배포 후엔
  옛 클래스를 못 찾아 영구 실패한다. 이미 **FAILED**(재시도 소진)로 끝난 것은 무해하니 그대로 둬도 된다.
  대시보드는 꺼져 있으므로(`jobrunr.dashboard.enabled: false` — JobRunr 8 부터 접두가 `jobrunr.` 다. 옛 `org.jobrunr.` 는 경고 없이 무시된다) SQL 로만 확인·정리한다.
- **배포 전 확인(운영 DB, 소유자 롤 `app` 으로 — `app_tenant` 는 RLS 때문에 0행)**:
  ```sql
  -- 0) 최신 마이그레이션이 V130 인가
  SELECT version, success FROM flyway_schema_history ORDER BY installed_rank DESC LIMIT 3;
  -- 0-1) 옛 재임베딩 잡 — ENQUEUED/PROCESSING 은 옛 api 가 마저 처리하게 두고, SCHEDULED 는 DELETE,
  --     FAILED(재시도 소진)는 무해하니 무시해도 된다
  SELECT id, state, scheduledat FROM jobrunr_jobs
   WHERE jobasjson LIKE '%DocumentChunkReembedService%'
     AND state NOT IN ('SUCCEEDED', 'DELETED');
  -- 1) 지워질 플랫폼 값 — 테넌트가 다시 입력할 값이다(baseUrl 이 기본값과 다르면 위 허용목록에 추가)
  SELECT key, value FROM system_settings WHERE key LIKE 'embedding.%' ORDER BY key;
  -- 2) 옮겨질 벡터 규모와 차원(전부 1024 여야 한다 — 아니면 V131 이 RAISE 로 멈춘다)
  SELECT count(*), count(*) FILTER (WHERE vector_dims(embedding) <> 1024) FROM document_chunk WHERE embedding IS NOT NULL;
  SELECT count(*), count(*) FILTER (WHERE vector_dims(embedding) <> 1024) FROM dataset_embedding WHERE embedding IS NOT NULL;
  -- 3) 모델 NULL 벡터(설정 저장 뒤 재임베딩 대상)
  SELECT count(*) FROM document_chunk WHERE embedding IS NOT NULL AND embedding_model IS NULL;
  SELECT count(*) FROM dataset_embedding WHERE embedding IS NOT NULL AND embedding_model IS NULL;
  ```
- **배포 직전 DB 전체 덤프 필수**(컬럼 DROP 은 스냅샷 말고 복구 수단이 없다 — V122 절의 테이블 한정 덤프와
  달리 여기는 전체 덤프다):
  ```bash
  pg_dump -h <host> -U app -d smartfirehub -f "snapshot-pre-v131-$(date +%Y%m%d%H%M%S).sql"
  ```
- **배포 순서**: `./scripts/deploy.sh api` → `./scripts/deploy.sh web` → `./scripts/deploy.sh admin`
  (V131 적용 확인: `flyway_schema_history` 최신 = 131, success=t). V131 은 네 벡터 테이블을 만들고
  `INSERT INTO ... SELECT`(백필) 한 뒤 각 테이블에 HNSW 인덱스(`CREATE INDEX ... USING hnsw`)를 만들고
  나서야 옛 컬럼을 `DROP` 한다 — 벡터 건수가 크면 백필 + HNSW 빌드가 시간이 걸릴 수 있다. `api` 기동이
  느려도 곧바로 헬스체크 실패로 판단하지 말고 Flyway 로그를 먼저 본다.
- **라이브 검증**: 테넌트 설정 저장 → 재임베딩 카드 `bge-m3 · 1024차원`·진행률 100% → 문서 검색, 채팅의
  find_datasets, 데이터셋 행 검색(HYBRID 가 degraded 아님) 확인.
  **실데이터 규모에서 HNSW 인덱스가 실제로 쓰이는지 EXPLAIN 으로 확인한다** — 테스트는 소수 행이라
  `EmbeddingVectorTablesMigrationTest`/검색 테스트가 `enable_sort=off` 로 HNSW 를 강제했을 뿐, 운영 규모에서
  플래너가 실제로 HNSW 를 고르는지는 이번 계획에서 검증하지 못했다. `app_tenant` 롤로(RLS 를 실제로 태우기
  위해 `app` 으로 하지 않는다 — 전 테넌트 합계를 보는 사전 점검은 RLS 를 우회하는 `app`, 운영 검색과 같은
  RLS 조건이 붙은 계획을 봐야 하는 이 EXPLAIN 은 `app_tenant` 라 롤이 서로 반대다) 실 테넌트 컨텍스트에서, 실제 검색 SQL(`DocumentChunkRepository.semanticSql`)과
  같은 모양으로 확인한다 — 벡터 1024차원 리터럴은 손으로 못 치므로 psql `\gset` 로 실제 행에서 뽑아 쓴다:
  ```sql
  BEGIN;
  SET LOCAL app.tenant_id = '<실 테넌트 id>';
  SET LOCAL hnsw.iterative_scan = relaxed_order;
  SET LOCAL hnsw.ef_search = 200;
  SELECT embedding::text AS qv, embedding_model AS qm
    FROM document_chunk_vec_1024 WHERE tenant_id = '<실 테넌트 id>' LIMIT 1 \gset
  EXPLAIN ANALYZE
  SELECT c.id, 1 - (v.embedding <=> :'qv'::vector) AS score
    FROM document_chunk_vec_1024 v
    JOIN document_chunk c ON c.id = v.chunk_id
    JOIN document_file df ON df.id = c.document_file_id
   WHERE df.status = 'COMPLETED' AND v.embedding_model = :'qm'
   ORDER BY v.embedding <=> :'qv'::vector
   LIMIT 20;
  ROLLBACK;
  ```
  플랜에 `Index Scan using ... hnsw` 가 나와야 한다 — `Seq Scan` + `Sort` 로 떨어지면 통계 재계산
  (`ANALYZE document_chunk_vec_1024;`)이나 `ef_search` 조정을 검토한다. 확인 후 #713, #392 닫기.

### 테넌트 멤버 추가 · 공개 가입 폐쇄 (V132, WD-2)

- **api + web 동시 배포 필수.** 새 응답 필드(`TokenResponse.mustChangePassword`, `ErrorResponse.code`), 403 `PASSWORD_CHANGE_REQUIRED`, `GET /auth/signup-status` 를 웹이 처리해야 한다. api 만 먼저 나가면 구 웹의 로그인 화면이 가입 링크를 계속 보여 주고(제출 시 403), 임시 비밀번호 사용자는 원인 표시 없는 403 만 본다. ai-agent 는 이번에 바뀌지 않는다(admin-manager 의 `set_user_active` 안내 문구는 후속 이슈).
- V132 는 `"user".must_change_password BOOLEAN NOT NULL DEFAULT false` 한 컬럼 추가 — 기존 행 무영향, 잠금 짧음. 배포 전 스냅샷 규칙(V122 이상)은 그대로 따른다.
- **배포 즉시 운영의 공개 가입이 닫힌다**(사용자가 이미 있으므로). 이후 계정은 각 워크스페이스 관리자가 사용자 관리 > 멤버 추가로 만든다. 기존 계정은 영향 없음.
- **새 설치본(PG·Tibero)의 첫 가입자는 기본 워크스페이스 ADMIN 에 더해 플랫폼 SUPER_ADMIN 을 받아 운영자 콘솔 관리자가 된다(WD-748)** — 사람이 가입하기 전에 노출하지 않는다. 사용자가 이미 있는 기존 설치본에는 이 경로가 닿지 않는다. 그중 운영자(`platform_user_role`)가 한 명도 없는 설치본(V82 가 빈 DB 에서 돈 PG 설치본, V155 기준선으로 시작한 Tibero 설치본)은 V166 이 기본 워크스페이스의 가장 먼저 만든 활성 ADMIN 한 명을 SUPER_ADMIN 으로 올린다 — 아래 「V166 운영자 없는 기존 설치본 SUPER_ADMIN 보정」 절. 운영자가 이미 있는 설치본(V82 승격 등)에는 영향 없음.
- **admin 첫 가입(WD-749)**: 새 공개 경로 `GET /api/platform/auth/bootstrap-status`·`POST /api/platform/auth/signup`(가입 즉시 플랫폼 로그인, 로그인 IP 게이트 적용). admin 화면이 이 경로를 부르므로 **api + admin 동시 배포**. 사용자가 있는 기존 설치본에서는 진입점이 보이지 않아 동작 변화 없음.
- 사용자 상세의 "활성" 스위치 의미가 바뀐다: 전역 계정 비활성화 → **이 워크스페이스 멤버십 정지**. 배포 후 **전역 계정 비활성화 수단이 없다**(운영자 콘솔 후속 이슈). 기존에 전역 `is_active=false` 로 막아 둔 계정은 그대로 막혀 있다.
- 정지는 그 테넌트 권한을 즉시 0 으로 만든다(권한 조회가 ACTIVE 멤버십을 조인) — 진행 중 세션도 다음 요청부터 403.
- 정지·제거의 "마지막 활성 ADMIN" 판정은 테넌트별 advisory lock 으로 직렬화된다(동시 요청으로 ADMIN 이 0명이 되는 것을 방지).
- 비밀번호 변경(`PUT /users/me/password`) 시 그 사용자의 **모든 refresh 세션**(다른 기기·운영자 콘솔 포함)이 폐기되고 호출자에게만 새 refresh 쿠키가 발급된다. 새 비밀번호가 현재(임시) 비밀번호와 같으면 400 으로 거부된다.
- 프로필 수정(`PUT /users/me`)·비밀번호 변경(`PUT /users/me/password`)은 워크스페이스 선택 없이 인증만으로 동작한다(임시 비밀번호 사용자가 `/change-password` 에서 막히지 않도록).
- 배포 직전 고아 확인(0 이 아니면 그 사용자는 배포 즉시 권한을 잃는다 — 중단 후 상의): **소유자 롤로 실행**(`docker exec <db> psql -U app -d smartfirehub`) — 런타임 롤 `app_tenant` 는 RLS(NOBYPASSRLS)라 `user_role` 이 0행으로 보여 쿼리가 공허하게 0 이 된다. 먼저 대조군 `SELECT count(*) FROM user_role;` 이 **0 보다 커야** 하고, 그 다음 `SELECT count(*) FROM user_role ur JOIN role r ON r.id=ur.role_id WHERE NOT EXISTS (SELECT 1 FROM membership m WHERE m.user_id=ur.user_id AND m.tenant_id=r.tenant_id AND m.status='ACTIVE');` 가 0 이어야 한다. 2026-10-02 소유자(app) 실측: dev user_role 18건 중 고아 0, prod 4건 중 고아 0
- 배포 후 확인: (1) `curl -s https://<host>/api/v1/auth/signup-status` → `{"open":false}`; (2) 관리자 계정으로 멤버 추가 → 새 계정 로그인 → `/change-password` 강제 → 변경 후 진입; (3) 정지한 멤버가 다른 워크스페이스로는 로그인되는지.

### 전역 계정 비활성화 · WD-2 후속 (#784~#788, 마이그레이션 없음)

- **api → admin → web·ai-agent 순서(같은 배포 창).** admin 은 `./scripts/deploy.sh admin` 으로 명시 배포(`all` 에 없음). admin 이 api 보다 먼저 나가면 "계정" 화면이 `/api/platform/accounts` 404 를 띄운다.
- 권한 조회가 `user.is_active` 를 조인한다 — 운영자 콘솔에서 비활성화한 사용자는 권한이 필요한 요청이 즉시 403, refresh 세션은 전부 폐기된다. 비활성 사용자 명의의 예약 실행 중 권한을 검사하는 스텝(Python·AI)과 ai-agent 대행 호출도 거부된다(SQL 스텝 등은 계속 돈다).
- 기존에 전역 `is_active=false` 로 막혀 있던 계정이 있으면 배포 즉시 권한 조회에서도 0 이 된다(원래 로그인 불가라 실영향 없음). 확인: `SELECT count(*) FROM "user" WHERE is_active=false;`
- 감사 로그(`ACCOUNT_DEACTIVATE`/`ACCOUNT_REACTIVATE`)는 tenant NULL 로 기록되어 현재 감사 화면에는 보이지 않는다.
- 배포 후 확인: admin "계정" 메뉴에서 검색 → 테스트 계정 비활성화 → 그 계정 로그인 거부 → 재활성화 후 로그인.

### 전역 비활성 표시 · 플랫폼 감사 로그 (WD-3~WD-9, 마이그레이션 없음)

- **api → admin → web 순서(같은 배포 창).** admin 은 `./scripts/deploy.sh admin` 으로 명시 배포. admin 이 api 보다 먼저 나가면 "감사 로그" 화면이 `/api/platform/audit-logs` 404 를 띄운다. web 의 `accountActive` 는 optional 이라 순서가 어긋나도 깨지지 않고 배지만 안 보인다.
- 플랫폼 감사 로그는 `tenant_id IS NULL` 행만 보인다(운영자 계정 조치 + 워크스페이스가 정해지지 않은 로그인·실패). 테넌트 생성·정지 감사는 아직 기록되지 않는다(후속).
- 배포 후 확인: admin "감사 로그" 메뉴에서 앞 절의 비활성화/재활성화 기록이 보이는지, web 사용자 관리에서 비활성화한 계정에 '계정 비활성(운영자)' 배지가 붙는지.

### 감사 시각 기준 · 테넌트 생명주기 감사 (WD-11~WD-16, 마이그레이션 없음)

- **배포 대상은 api + admin + ai-agent + web.** 마이그레이션은 없다(V133 예약 안 함).
- **api + admin 은 반드시 같은 배포 창에 동시 배포한다.** 플랫폼 감사 API 의 from/to 가 날짜(`yyyy-MM-dd`)에서 오프셋 필수 절대 시각으로 바뀌었다. 신 api 는 날짜만 담긴 구 admin 요청을 400 으로 거부하고, 구 api 는 신 admin 이 보내는 오프셋 값을 400 으로 거부한다 — 어느 쪽이든 한쪽만 나가면 admin 감사 로그의 기간 필터가 깨진다(기간 없는 목록은 동작). admin 은 `./scripts/deploy.sh admin` 으로 명시 배포.
- **ai-agent 는 api 와 동시에 또는 api 다음에 배포한다.** 감사 도구가 KST(+09:00) 오프셋을 붙여 보내므로 구 api 에는 맞지 않는다. web 은 응답 actionTime 에 오프셋이 붙어도 기존 파서가 존중해 호환된다.
- 테넌트 생성·정지·활성화가 tenant NULL 감사(TENANT_CREATE/SUSPEND/ACTIVATE)로 남는다. 배포 전 기록은 소급되지 않는다.
- WD-14 일괄 포맷(api Java 전체) 커밋은 런타임에 영향이 없다.
- 배포 후 확인:
  - admin 감사 로그에서 KST 오늘 날짜로 필터 → 오늘 새벽(00~09시 KST) 기록이 오늘로 잡히고 표시 시각이 KST 인지.
  - 테스트 테넌트를 정지·활성화한 뒤 감사 로그에 "테넌트 정지/활성화" 가 이름·slug 와 함께 보이는지.
  - admin 테넌트 목록·상세의 생성일이 KST 로 맞게 보이는지.

### 운영자 계정 생성 · 계정 전체 목록 (WD-46·WD-47, 마이그레이션 없음)

- **api + admin 은 반드시 같은 배포 창에 동시 배포한다.** `GET /api/platform/accounts` 응답이 배열에서 `PageResponse` 로 바뀌었다 — 한쪽만 나가면 admin "계정" 화면이 깨진다. admin 은 `./scripts/deploy.sh admin` 으로 명시 배포. web·ai-agent 는 영향 없음.
- 새 `POST /api/platform/accounts`(권한 `platform:tenant:create`)로 만든 계정은 멤버십이 없고 첫 로그인 시 비밀번호 변경이 강제된다. 감사 `ACCOUNT_CREATE`(tenant NULL).
- 배포 후 확인: admin "계정" 첫 진입에 전체 목록·페이지·소속 열이 보이는지 → 테넌트 생성에서 없는 이메일 검색 → "새 계정 만들기" → Owner 자동 선택 → 생성. 확인용 계정·테넌트는 정리한다.

### V133·V134 데이터셋 보안 등급 S1+S2 + 후속 수정 (계획 2026-10-07·2026-10-08 · 배포일은 배포 시점에 갱신)

- **api + web 동시 배포 필수.** S1(ID·목록 통제)과 S2(SQL 경로 통제)는 한 묶음으로만 배포한다 — 둘을 나누면 SQL 경로(애드혹·/query·차트·파이프라인)로 우회된다. web 만 배포하면 새 API 404.
- **배포 전 웹 단위 테스트를 수동으로 돌린다**: `cd apps/firehub-web && pnpm test:unit` — 커밋 훅은 vitest 를 돌리지 않는다(이 앱의 `pnpm test` 는 아무것도 하지 않는 자리표시자다).
- executor·ai-agent 는 재배포 불필요. executor 는 변경 없음. ai-agent 는 `src/mcp/api-client/analytics-api.ts` 의 **TypeScript 타입만** 바뀌었다(`Chart.savedQueryName` 을 `string | null` 로, `ChartData.denied?` 추가) — 이 필드를 읽는 런타임 코드가 없고 타입은 빌드 시 지워지므로 실행 동작이 같다.
- 마이그레이션 V133: 전 테넌트에 4등급 시드 + 기존 데이터셋·역할=내부, 시스템 ADMIN=기밀 백필 → **배포 직후 가시성은 배포 전과 같다**(내부 이하는 허용 목록 없음).
- 마이그레이션 V134(후속 수정, 같은 릴리스): GraphRAG 검수 항목 유일 인덱스 `uq_graph_review_item` 을 `(tenant_id, item_type, dedupe_key)` 에서 `(tenant_id, item_type, dataset_id, dedupe_key) NULLS NOT DISTINCT` 로 교체한다(인덱스 이름 유지). `NULLS NOT DISTINCT` 는 **PostgreSQL 15 이상** 문법이다 — 운영 DB 가 PG16 인지 배포 전에 확인한다(`select version()`). 새 키는 옛 키의 상위 집합이라 기존 행이 위반할 수 없다(아래 사전 확인 쿼리로 확인).
- 다음 마이그레이션은 V135(아래 V135 절)·V136(아래 V136 절)이다. **다음 신규 마이그레이션 번호 = V138**(V135 절과 같은 값 — 새 마이그레이션을 더하면 두 곳을 함께 갱신한다).
- **번호 확인**(V133·V134 작성 당시 기록): 2026-10-08 기준 main 의 최신 마이그레이션은 V132 였고 이 브랜치의 V133·V134 는 맞는 번호였다. **병합 직전에 실제 main 의 마이그레이션 목록을 다시 확인한다**(번호 충돌 전례 — V122). 배포 전 스냅샷 규칙(V122 이상)은 그대로 따른다.
- 아래 확인 쿼리는 전부 **소유자 롤로 실행**한다(`docker exec <db> psql -U app -d smartfirehub`) — 런타임 롤 `app_tenant` 는 RLS 라 행이 0 으로 보여 확인이 공허해진다.
- 배포 전 확인:
  - `select max(version::int) from flyway_schema_history` 가 132 인지.
  - V134 사전 확인: `SELECT tenant_id, item_type, dataset_id, dedupe_key, count(*) FROM graph_review_item GROUP BY 1,2,3,4 HAVING count(*) > 1` 가 0행인지(새 키는 구 인덱스의 상위 집합이라 0행이어야 정상 — 행이 나오면 구 인덱스가 깨진 것이므로 중단 후 상의).
  - 역할이 하나도 없는 활성 사용자는 어떤 데이터셋도 볼 수 없다(fail-closed) — `select u.id from "user" u join membership m on m.user_id=u.id and m.status='ACTIVE' where not exists (select 1 from user_role ur where ur.user_id=u.id and ur.tenant_id=m.tenant_id)` 가 0행인지.
  - 파이프라인 TEMP 판정: `source_pipeline_step_id` 가 있는 데이터셋은 스텝 TEMP 로 신뢰된다 — `SELECT id, table_name, created_by FROM dataset WHERE source_pipeline_step_id IS NOT NULL AND table_name NOT LIKE 'ptmp\_%'` 가 0행이어야 한다(아니면 중단 후 상의).
  - **FILE 데이터셋 저장 경로(prefix) 점검**(필수 — 결과가 0행이 아니면 중단 후 상의): 이번 배포부터 prefix 는 서버가 `datasets/<데이터셋 id>/` 로만 만들고 클라이언트 지정은 400 `FILE_PREFIX_NOT_ALLOWED` 로 거부된다. 그 전에 사용자가 직접 지정한 prefix 가 다른 데이터셋(다른 테넌트 포함) 경로를 덮고 있으면, 그 데이터셋 화면에서 남의 파일 목록·다운로드 URL 이 계속 발급된다. 두 쿼리 모두 소유자 롤로 실행한다(RLS 를 넘어 **모든 테넌트**를 봐야 한다). `LIKE` 를 쓰지 않는다 — prefix 의 `_` 가 와일드카드로 오탐을 낸다.
    - 서버 형식이 아닌 prefix(앞으로 생길 `datasets/<새 id>/` 와도 겹칠 수 있다): `SELECT c.dataset_id, d.tenant_id, c.bucket, c.prefix FROM file_dataset_config c JOIN dataset d ON d.id = c.dataset_id WHERE c.prefix <> 'datasets/' || c.dataset_id || '/'`
    - 같은 버킷에서 서로의 접두어가 되는 쌍: `SELECT a.dataset_id AS a_id, b.dataset_id AS b_id, a.bucket, a.prefix AS a_prefix, b.prefix AS b_prefix FROM file_dataset_config a JOIN file_dataset_config b ON a.bucket = b.bucket AND a.dataset_id < b.dataset_id WHERE starts_with(a.prefix, b.prefix) OR starts_with(b.prefix, a.prefix)`
    - 첫 쿼리에 행이 나오면 해당 데이터셋의 객체를 `datasets/<id>/` 로 옮기고(MinIO 복사) `file_dataset_config.prefix` 를 갱신하거나, 데이터셋 소유자와 정리 방법을 정한다 — 자동 이동은 하지 않는다.
  - (권장) 아래 "파이프라인 실행 주체" 변화에 걸릴 대상 — 생성자에게 ACTIVE 멤버십·역할이 없는 예약/API 트리거, 데이터셋이 아닌 data 스키마 테이블(`stg_import_*` 등)을 읽는 SQL 스텝 — 을 미리 찾아 둔다.
- 배포 후 확인: `select tenant_id, count(*) from security_level group by 1` 이 모든 테넌트 4, `select count(*) from dataset where security_level_id is null` = 0, `select count(*) from role where max_security_level_id is null` = 0, `select max(version::int) from flyway_schema_history` = 134, `select indexdef from pg_indexes where indexname = 'uq_graph_review_item'` 에 `dataset_id` 와 `NULLS NOT DISTINCT` 가 들어 있는지.
- **동작 변화**(관리자 공지에 포함):
  - 파이프라인은 실행 주체(run-as) 자격으로 판정된다. 실행 주체에게 그 테넌트의 ACTIVE 멤버십(또는 역할·활성 계정)이 없으면 SQL 스텝이 **실패한다** — 퇴사·제외된 생성자의 예약/API 트리거 포함.
  - 스텝 SQL 이 데이터셋이 아닌 테이블(`stg_import_*`·고아 테이블 등)을 읽으면 실행 시·다음 저장 시 **거부된다**(존재 은닉, fail-closed).
  - 분석(애드혹·/query·저장 쿼리)에서 숨김·다른 스키마·존재하지 않는 테이블은 예전의 200 + error 대신 **403 `DATASET_SQL_ACCESS_DENIED`**. 차트·대시보드 위젯은 200 + `denied:true`(위젯 단위).
  - PG 어휘 모호 형태(중첩 블록 주석, 백슬래시 든 E-문자열, 태그 달러 인용, `//`·백틱·q-인용 등)는 **400 으로 거부**된다 — 애드혹·파이프라인 SQL 모두.
  - 이상탐지 메트릭이 조회자(작업 소유자)가 볼 수 없는 데이터셋을 참조하면 그 메트릭은 **건너뛴다**(로그 경고).
  - 파이프라인 출력 쓰기 규칙:
    - 사용자가 지정한 출력 데이터셋에 쓰는(DML·REPLACE) 스텝은 실행 주체에게 그 출력의 VIEW 가 있어야 한다 — 없으면 실행이 **실패한다**(숨김 데이터셋을 덮어써 비우는 것을 막기 위함).
    - 재사용되는 러너 TEMP 가 실행 주체가 볼 수 없는 등급으로 이미 올라가 있으면 실행이 **실패한다**(관리자가 TEMP 등급을 내려야 다시 돈다).
    - 입력보다 낮은 등급의 출력에 쓰면(쓰기 하향) 실행이 **실패한다** — 자동 상향은 러너 TEMP 출력만이며, 일반 자동 상향은 S4 까지 없다.
    - **API_CALL·PYTHON 스텝**도 사용자가 지정한 출력 데이터셋에 쓰려면 볼 수 있어야 한다: 저장 시 편집자가 못 보면 403 `DATASET_SQL_ACCESS_DENIED`, 실행 시 실행 주체가 못 보면 출력 비우기(REPLACE)·적재 전에 **실패한다**(구분 불가 메시지). 저장 판정에서 빠지는 것은 **그 파이프라인 자신의** 러너 TEMP(편집 화면이 되돌려 보내는 출력 폴백)뿐이다 — 다른 파이프라인의 TEMP 를 출력으로 새로 지정하면 TEMP 예외 없이 판정돼, 볼 수 없으면 없는 id 와 같은 403 으로 지정할 수 없다. 이미 저장된 지정 출력도 같은 값을 다시 보내면 다시 판정된다(아래 알려진 한계). 등급 전파·하향 판정은 없다(외부 API 데이터·PYTHON 입력 미판정).
    - 러너 TEMP 의 스키마가 바뀌어 다시 만들 때(SQL·AI_CLASSIFY·**API_CALL·PYTHON**), 실행 주체가 기존 TEMP 를 볼 수 없으면 지우기 전에 **실패한다**(다른 실행 주체의 결과를 지우지 않음). API_CALL·PYTHON 이 기존 러너 TEMP 를 재사용할 때도 실행 주체가 볼 수 있어야 한다.
  - **AI_CLASSIFY 스텝**도 SQL 스텝과 같은 규칙으로 판정된다: 저장 시 편집자, 실행 시 실행 주체가 입력 데이터셋(명시 입력·의존 스텝 출력 자동 해석분 모두)을 볼 수 있어야 하고, 아니면 저장 403 `DATASET_SQL_ACCESS_DENIED` / 실행 **실패**(구분 불가 메시지). 삭제된 입력 데이터셋도 예전처럼 건너뛰지 않고 같은 거부로 **실패**한다. 출력은 SQL SELECT 스텝과 같다 — 러너 TEMP 는 입력 최대 등급으로 상향(허용 목록 등급이면 실행 주체 시드), 사용자가 지정한 출력은 실행 주체가 볼 수 있어야 하고 입력보다 낮으면 `SQL_WRITE_DOWNGRADE` 로 실패한다.
  - **FILE 데이터셋** 생성 폼의 "경로 프리픽스" 입력이 없어졌다 — 저장 경로는 서버가 `datasets/<id>/` 로 만든다(API 로 prefix 를 보내면 400 `FILE_PREFIX_NOT_ALLOWED`).
  - **GraphRAG 검수 인박스**: 출처 데이터셋을 볼 수 없는 검수 항목은 목록에서 빠지고, 근거·승인·거부는 404 `REVIEW_ITEM_NOT_FOUND` 다. 없는 항목도 이제 400 이 아니라 같은 404 다(숨김 항목과 구분되지 않게).
  - 파이프라인 SQL 스텝·컬럼 탐지는 사용자 SQL 을 JDBC 이스케이프 처리 없이 그대로 보낸다 — `{fn …}`·`{d '…'}` 같은 JDBC 이스케이프 표기는 이제 PG 문법 오류로 **실패**한다(애드혹 SQL 과 같은 동작). jsonb `?` 연산자는 이제 파이프라인 SQL 에서도 동작한다.
  - 정책 칩(내보내기·AI·공유)은 S1 에선 **표시만** — 강제는 S3/S4. 사용자가 "막혀 있다"고 오해하지 않도록 공지에 명시.
  - **이름·존재 노출 차단(후속 수정)**:
    - 홈 화면의 데이터셋 개수(전체·원본·파생)·최근 임포트·주의 항목·활동 피드·상태(health) 집계는 조회자가 볼 수 없는 데이터셋을 **뺀다**(사용자마다 숫자가 다를 수 있다).
    - 파이프라인 스텝의 입력·출력 데이터셋, 저장 쿼리의 연결 데이터셋이 숨김이면 응답의 **이름이 null** 이다(id 는 유지 — 편집 후 저장해도 참조가 보존된다). 웹은 자물쇠와 함께 "열람 권한 없음" 으로 표시한다.
    - 저장 시 **새로 지정한** 숨김 데이터셋 id 는 없는 id 와 같은 응답이다 — 파이프라인 입력·출력(생성·수정 모두), 저장 쿼리의 연결 데이터셋, 데이터셋 변경 트리거의 감시 데이터셋. 이미 저장돼 있던 id 를 그대로 다시 보내는 것은 통과한다(왕복 보존).
    - 다른 파이프라인의 러너 TEMP 를 API_CALL·PYTHON 출력으로 새로 지정할 때도 TEMP 예외 없이 판정한다(위 출력 쓰기 규칙).
    - 데이터셋 변경 SSE 는 같은 테넌트에서 그 데이터셋을 볼 수 있는 사용자에게만, API 연결 상태 SSE 는 같은 테넌트 사용자에게만 간다(예전에는 **모든 테넌트**에 방송됐다).
    - 차트·대시보드 위젯의 `denied` 응답에서 `config`(컬럼명 포함)와 저장 쿼리 이름이 빠진다(빈 객체·null).
    - **API 가져오기**(`POST /datasets/{id}/api-import`): 숨김 데이터셋은 없는 데이터셋과 같은 404 다(데이터셋 ID 경로 인터셉터 — 권한 유무와 무관하게 숨김·없음 응답이 같음을 라우트 열거 TC 로 고정).
  - **GraphRAG 검수 후속**:
    - 검수 대기 등록(POST)은 `datasetId` 가 **필수**다(없으면 400). 볼 수 없는 데이터셋이면 404, 그 데이터셋에 속하지 않은 청크를 근거로 대면 400.
    - 검수 결정 조회에서 숨김 데이터셋의 결정은 `none`(결정 없음)으로 답한다.
    - `GET /graph-ingests/stale`(재적재 필요 목록, 채팅 도구)이 조회자가 볼 수 없는 데이터셋을 뺀다.
    - 같은 이름(dedupe 키)의 검수 항목이 이제 **데이터셋마다 따로** 생긴다(V134) — 인박스에 같은 이름 항목이 여러 건 보일 수 있고, 승인·거부도 데이터셋별로 한다.
  - **실행 기록 오류 원문 가림**(WD-27): 파이프라인 실행 상세의 스텝 오류·로그 원문(PG 오류에 숨김 테이블명·행 값이 실릴 수 있음)은 조회자가 그 스텝이 다루는 데이터셋(출력·명시 입력·SQL 참조 테이블·`{{#N}}` 이 가리키는 스텝 출력)을 **전부** 볼 수 있을 때만 보인다. 아니면 오류는 "이 스텝의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다." 로 바뀌고 로그는 비며 응답에 `errorMasked: true` 가 붙는다. 판정할 데이터셋이 없는 스텝(출력 없는 PYTHON 등)의 원문은 **실행 주체와 테넌트 관리자**에게만 보인다. 실행 단위 오류는 실행의 스텝 중 하나라도 조회자가 못 보면 "이 실행의 상세 오류는 …" 으로 가린다. 웹은 가렸을 때 "아래 오류 정보를 참고…" 안내를 숨긴다. 저장본은 지우지 않는다(조회 시점 판정).
  - **AI 리포트(proactive) 컨텍스트**의 홈 통계·활동은 **작업 소유자 자격**으로 걸러진다 — 같은 리포트라도 소유자에 따라 숫자가 다를 수 있다.
  - **허용 목록 동시 추가**: 같은 대상을 동시에 추가해도 멱등이다(예전에는 코드 없는 일반 409).
  - **보안 등급 이름 경합**: 같은 이름으로 동시에 등급을 만들거나 이름을 바꾸면 예전의 코드 없는 일반 409 대신 409 `SECURITY_LEVEL_NAME_DUPLICATE` 로 답한다(사전 검사와 같은 코드).
- **알려진 한계**(후속 — 괄호 안은 workplace WD 이슈 키):
  - **남은 이름 노출**(WD-31): 숨김 데이터셋의 **테이블명**이 다음 경로에는 남는다(내용·행은 아님).
    - 파이프라인 스텝 SQL 원문(`scriptContent`)·저장 쿼리 SQL 원문(`sqlText`) 안의 테이블명 — **허용(결정, 2026-10-09 WD-31③)**: 원문을 고치면 실행이 바뀌므로 가리지 않는다.
    - PYTHON 슬롯 롤도 `pg_catalog`·`information_schema` 로 테이블 **이름**은 볼 수 있다(SELECT 권한 없이도, WD-29 잔여).
    - 데이터셋 생성·복제의 **테이블명** 중복 — **허용(결정, 2026-10-22 WD-155 B안)**: 테이블명은 data 스키마의 물리 테이블 이름이라 워크스페이스 전체에서 하나뿐이어야 한다. 숨긴 데이터셋의 테이블명을 정확히 맞히면 「이 테이블명은 사용할 수 없습니다」로 막히므로 「쓸 수 없는 이름」이라는 사실은 알 수 있다(받은 값은 문구에 싣지 않고, 보이는 데이터셋과 겹친 경우와 같은 문구). 데이터셋 **이름**은 V142 에서 해결 — 아래 V142 절.
    - 숨긴 데이터셋만 연결된 카테고리는 목록에서 비어 보여도 삭제가 막힌다(WD-155) — 문구에 「목록에 보이지 않는 데이터셋이 연결되어 있을 수 있다」를 안내한다.
    - ~~차트 `config`~~ → V137 에서 해결: 저장 쿼리를 볼 수 없는 조회자에게 `config:null, configWithheld:true`(빌더 편집 잠금). 아래 V137 절의 알려진 한계 참고.
    - ~~API 가져오기 기본 이름~~ → V137 에서 해결: 기본값 `API Import #<datasetId>`. **기존 파이프라인·트리거 이름은 이관하지 않는다**(배포 전에 만든 `<데이터셋 이름> API Import` 이름은 그대로 남는다 — 필요하면 소유자가 이름을 바꾼다). 감사 로그 설명의 데이터셋명은 허용 — 감사 로그는 `audit:read` 위임자도 보지만, ADMIN 이 아니면 볼 수 없는 데이터셋(등급·허용 목록)의 행과 어느 데이터셋인지 특정할 수 없는 행(삭제된 데이터셋, 매핑되지 않은 테이블의 SQL 거부처럼 id 가 없는 행)은 목록에서 빠진다. AI 대행 조회는 ADMIN 도 같은 판정(등급 AI 정책 포함)을 받는다(WD-289). 데이터셋이 아닌 리소스 행(파이프라인·등급 삭제 등) 안의 데이터셋 id·이름은 아직 가리지 않는다.
  - **실행 기록 원문 판정의 시점**(WD-27 잔여): 실행 단위·스텝 원문 공개는 **현재** 스텝 정의와 **현재** 등급으로 판정한다 — 실행 뒤 스텝 정의를 바꾸거나 등급을 내리면 과거 실행의 원문이 그 시점 기준으로는 못 볼 조회자에게 보일 수 있다. 판정 중 DB 예외가 나면 500 으로 끝난다(원문은 나가지 않는다).
  - **편집기 숨김 표시의 상한**(WD-31): 파이프라인 편집기·트리거 폼의 "열람 권한 없음" 잠금 표시는 데이터셋 목록(최대 1만 건) 안에서만 정확하다 — 1만 건을 넘는 테넌트에서는 볼 수 있는 데이터셋도 잠금으로 보일 수 있다(서버 판정에는 영향 없음).
  - **API_CALL·PYTHON 지정 출력은 같은 값 재전송도 판정한다**(WD-31): SQL 스텝과 달리 이미 저장된 지정 출력을 그대로 다시 보내도 편집자의 VIEW 를 본다 — 그 출력을 볼 자격을 잃은 편집자는 그 파이프라인을 저장할 수 없다(다른 편집자가 저장하거나 출력을 바꾼다).
  - **PYTHON 입력 읽기**(WD-29): V137 배포 **전까지** PYTHON 스텝의 입력 읽기는 SQL 관문을 거치지 않는 알려진 우회 경로다(출력 쓰기는 막혔다). 이 우회로 숨김 데이터를 읽은 PYTHON 스텝이 공개 출력에 쓰면, 그 스텝의 로그·오류 원문이 출력을 볼 수 있는 조회자에게 보일 수 있다(실행 기록 원문 판정이 입력을 모르기 때문). **V137 부터** DB 권한(등급별 슬롯 롤)으로 막는다(아래 V137 절). 남은 한계:
    - 허용 목록 등급 데이터는 PYTHON 에서 **아무도** 읽지 못한다(허용 목록은 사용자 단위라 롤로 표현할 수 없다, 보수적).
    - 테이블 이름 노출(위 "남은 이름 노출").
    - 실행 중이던 스크립트도 PostgreSQL 이 **매 쿼리마다** 권한을 보므로 시작 시점 권한이 고정되지 않는다. 데이터셋 등급을 올려 GRANT 가 줄면 다음 쿼리부터 막힌다(안전). 등급 **정의** 변경(추가·수정·삭제·순서)은 같은 슬롯 롤을 넓힐 수 있어, 재동기화가 새 GRANT 를 커밋하기 **전에** 그 테넌트 슬롯 롤의 세션을 모두 끊는다 — 실행 중 PYTHON 스텝은 "실행 중 보안 등급 구성이 바뀌어 Python 읽기 연결을 끊었습니다. 다시 실행하세요." 로 실패한다(아래 V137 절).
  - **GraphRAG 에 이미 적재된 내용과 등급 상향**(WD-28): 문서 적재·`graphrag_project_table`(표 투영)로 Neo4j 에 들어간 엔티티·관계·속성(표 행 값 포함)이 대상이다. 검수 인박스의 원문 근거는 V133·V134 배포에서 막혔다.
    - **V135 배포 전까지**: 데이터셋을 나중에 '민감'·'기밀'로 올려도 ai-agent 의 그래프 조회·채팅 검색으로 계속 노출된다(스펙 §7.5). **운영 절차**: 등급을 올리기 전에 그 데이터셋이 GraphRAG 에 적재됐는지(소유자 롤로 `SELECT * FROM dataset_graph_ingest WHERE dataset_id = <id>`) 확인하고, 적재돼 있으면 그래프에서 해당 데이터셋 유래 노드를 수동으로 정리한 뒤 올린다.
    - **V135 배포 후**: 출처 데이터셋을 볼 수 없는 사용자에게는 그 온톨로지의 그래프 읽기가 통째로 막히므로(아래 V135 절) 등급 상향 전 수동 정리는 필요 없다. 단 출처가 기록되지 않은 온톨로지는 게이트가 막지 못하므로(V135 절 알려진 한계), 그 경우에만 위 수동 정리를 한다. 삭제된 데이터셋이 출처인 온톨로지는 테넌트 관리자만 읽는다(V135 절).
  - ~~접근 거부 감사는 S4 로 이연~~ → V136 절에서 해결(WD-30·WD-44).
  - ~~러너 TEMP 허용 목록은 늘어나기만 한다~~ → V136 절에서 매 실행 재계산(WD-30).
  - 허용 목록의 사용자 항목은 `"user"` 행 삭제 시 함께 지워진다(`ON DELETE CASCADE`). **제품 코드에는 사용자 하드 삭제 경로가 없다**(멤버 제거·정지·전역 비활성은 행을 남긴다) — 그래서 역할 삭제와 달리 "유일 항목" 가드를 두지 않았다. 운영에서 사용자 행을 **수동으로** 지울 때는 먼저 `SELECT g.dataset_id FROM dataset_access_grant g JOIN dataset d ON d.id = g.dataset_id JOIN security_level l ON l.id = d.security_level_id WHERE g.user_id = <id> AND l.allowlist_required AND (SELECT count(*) FROM dataset_access_grant x WHERE x.dataset_id = g.dataset_id) = 1` (소유자 롤) 가 0행인지 확인한다. 같은 이유로, 유일 허용 항목인 사용자를 워크스페이스에서 **제거·정지**하면 그 데이터셋은 관리자 우회(admin_bypass) 외에는 아무도 못 본다 — 관리자가 허용 목록에 다른 항목을 추가해 복구한다(가드는 후속 판단).
  - **검수 결정은 데이터셋을 넘어 재사용된다**: V134 이후 검수 항목은 데이터셋마다 따로 생기지만, ingest 의 결정 조회(데이터셋 없이 이름으로 묻는 ai-agent 계약)는 조회자가 볼 수 있는 행 중 **가장 최근의 사람 결정**(승인·거부)을 따른다 — 데이터셋 Z 에서 내린 승인이 데이터셋 X 의 ingest 에도 적용된다(수용한 트레이드오프).
  - ~~서로 다른 이름의 등급을 동시에 만들면 순위 유일 제약 위반(코드 없는 409)~~ → V137 절 배포부터 등급 생성·삭제·순서 변경은 테넌트 단위 advisory 잠금으로 직렬화된다 — 동시 생성은 차례로 성공하고, 상한(10)에 걸리면 `SECURITY_LEVEL_LIMIT_EXCEEDED` 400 이다. 이름 중복은 여전히 `SECURITY_LEVEL_NAME_DUPLICATE`.
  - 역할 열람 등급 변경은 **역할의 현재 등급**과 **새 등급** 둘 다 본인 열람 등급 이하여야 한다 — 본인보다 높은 등급의 역할은 낮추는 변경도 403 `CLEARANCE_ABOVE_OWN` 으로 거부된다(최상위 자격이 아닌 `role:write` 보유자는 상위 역할을 고칠 수 없다; 최상위 자격 관리자는 영향 없음. 역할 화면은 ADMIN 전용이라 UI 에서는 사실상 닿지 않는다).
- **롤백**: V133 은 새 컬럼에 DEFAULT 함수(`tenant_default_security_level_id()`)를 두어 구 코드의 INSERT 도 통과하고, Flyway 는 기본값(`*:future` 무시)으로 앞선 마이그레이션을 무시하므로 **이미지만 이전 버전(api+web 함께)으로 되돌리면 된다** — DB 는 그대로 둔다. 이 경우 등급 통제가 사라져 배포 전 가시성으로 돌아간다(등급·허용 목록 데이터는 보존돼 재배포 시 다시 적용). V133 을 DB 에서 되돌리는 down 스크립트는 없다 — 꼭 필요하면 배포 전 스냅샷 복원으로만 한다.
  - **단, V134 는 이미지만 되돌리면 깨진다.** 구 코드의 검수 대기 등록은 `ON CONFLICT (tenant_id, item_type, dedupe_key)` 로 옛 3열 유일 인덱스를 추론하는데 V134 뒤에는 그런 인덱스가 없어 **500(PG 42P10)** 이 나고, 구 코드의 결정 조회는 키당 1행을 가정해 데이터셋별 중복 행이 생긴 뒤에는 오류가 난다. 그래서 아래 순서로 한다(전부 소유자 롤, 새 api 가 떠 있는 채로 인덱스를 바꾸면 그 사이 새 코드의 4열 `ON CONFLICT` 가 같은 42P10 을 내고 ingest 가 중복 행을 새로 만들 수 있다):
    1. **api 를 중지한다**(web 은 그대로 둬도 된다 — 검수 등록은 api 만 한다).
    2. `SELECT tenant_id, item_type, dedupe_key, count(*) FROM graph_review_item GROUP BY 1,2,3 HAVING count(*) > 1` 가 0행인지 확인한다. 행이 있으면(배포 후 데이터셋별 중복 항목이 생김) 어느 행을 남길지 상의한다 — 자동 삭제하지 않는다. 정리할 수 없으면 배포 전 스냅샷 복원으로 간다.
    3. 0행이면 **한 트랜잭션으로** 옛 인덱스를 되살리고 V134 이력을 지운다 — 트랜잭션 없이 하면 CREATE 가 실패했을 때 DROP 만 남아 유일 인덱스가 하나도 없는 상태(옛·새 코드 모두 42P10)가 된다:
       `BEGIN; DROP INDEX uq_graph_review_item; CREATE UNIQUE INDEX uq_graph_review_item ON graph_review_item (tenant_id, item_type, dedupe_key); DELETE FROM flyway_schema_history WHERE version = '134'; COMMIT;`
       V134 이력 행을 지우는 이유: 남겨 두면 재배포 때 Flyway 가 V134 를 적용된 것으로 보고 다시 돌리지 않아, 새 코드의 4열 `ON CONFLICT` 가 같은 42P10 으로 깨진다.
    4. 이전 이미지(api+web)로 기동한다.

### V135 지식그래프 읽기 게이트 (WD-28, 계획 2026-10-08 · 배포일은 배포 시점에 갱신)

- **api + ai-agent + web 동시 배포 필수.**
  - api 만 새 버전이면 시각화(`/ontology/{id}/graph`)는 막히지만 MCP `graphrag_query`·`graphrag_structured_query` 는 구 ai-agent 가 판정 없이 읽는다.
  - ai-agent 만 새 버전이면 판정 엔드포인트(`/ontology/{id}/graph-access`)가 404 다. 그러면 **모든 그래프 읽기가 막힌다**(fail-closed) — MCP 두 도구는 제한 문구, 시각화는 구 api 가 ai-agent 의 403 을 몰라 오류로 보인다. 쓰기(적재·검수 반영)는 영향 없다.
  - web 이 구버전이면 제한이 "그래프를 불러오지 못했습니다" 오류(재시도 버튼)로 보인다.
- 마이그레이션 V135: `graph_ontology_source`(tenant_id, ontology_id, dataset_id, first_written_at) + RLS(`graph_ontology_source_tenant_isolation`, FORCE 없음) + 인덱스 `idx_graph_ontology_source_ontology(ontology_id)`(판정·CASCADE 용) + 백필. 백필은 현재 `dataset_ontology` 전부 ∪ `dataset_mapping` 전부(draft 포함)다. 이후 연결(`dataset_ontology`)·매핑 저장 때마다 출처를 삽입만 한다(재연결·매핑 삭제로 지우지 않음, 온톨로지 삭제 시 CASCADE).
- **번호 확인**: 2026-10-08 기준 main 최신은 V134. **병합 직전에 실제 main 의 마이그레이션 목록을 다시 확인한다**(V122 충돌 전례). 배포 전 스냅샷 규칙(V122 이상)을 따른다. **다음 신규 마이그레이션 번호 = V138**(2026-10-10 갱신 — V136 = 데이터셋 보안 S4 `analytics_query_run`, V137 = 흐름 C PYTHON 읽기 슬롯 롤).
- 아래 쿼리는 전부 **소유자 롤로 실행**한다(`docker exec <db> psql -U app -d smartfirehub`). `app_tenant` 는 RLS 때문에 0행으로 보여 공허해진다.
- 배포 전 확인:
  - `select max(version::int) from flyway_schema_history` 가 134 인지.
  - **테넌트마다 기본 등급이 있는지** — 아래 미리 보기가 기본 등급(`is_default`)을 기준으로 하므로, 기본 등급이 없는 테넌트는 조용히 빠진다. 0행이어야 한다(행이 나오면 중단 후 상의).
    `SELECT t.id FROM tenant t WHERE NOT EXISTS (SELECT 1 FROM security_level x WHERE x.tenant_id = t.id AND x.is_default)`
  - **배포 직후 막힐 온톨로지 미리 보기** — 테넌트 기본 등급보다 rank 가 높거나 허용 목록이 필요한(`allowlist_required`) 등급의 출처를 가진 온톨로지. 등급 이름('내부' 등)은 관리 화면에서 바꿀 수 있으므로 이름으로 비교하지 않는다. 운영은 현재 데이터셋 92개가 전부 기본 등급('내부')이라 0행을 예상한다. 행이 나오면 해당 온톨로지를 그 등급을 볼 수 없는 사용자에게 막아도 되는지 상의한다.
    `SELECT s.tenant_id, s.ontology_id, d.id AS dataset_id, sl.name AS level, sl.allowlist_required FROM (SELECT tenant_id, ontology_id, dataset_id FROM dataset_ontology UNION SELECT tenant_id, ontology_id, dataset_id FROM dataset_mapping) s JOIN dataset d ON d.id = s.dataset_id AND d.tenant_id = s.tenant_id JOIN security_level sl ON sl.id = d.security_level_id JOIN security_level dl ON dl.tenant_id = s.tenant_id AND dl.is_default WHERE sl.rank > dl.rank OR sl.allowlist_required`
    이 쿼리는 근사치다 — 실제 판정은 사용자마다 역할의 최대 열람 등급·허용 목록·관리자 우회로 달라진다(기본 등급보다 낮은 역할만 가진 사용자는 0행이어도 막힐 수 있고, 높은 역할의 사용자는 행이 나와도 막히지 않는다). 역할이 없는 활성 사용자는 원래 어떤 데이터셋도 못 보므로 출처가 있는 그래프는 모두 막힌다.
  - **재연결 이력 수동 점검 후보** — 첫 적재보다 바인딩 시각이 늦은 데이터셋이다. 다른 온톨로지로 재연결됐을 수 있고, 그 경우 옛 온톨로지 출처는 백필이 복원하지 못한다. 행마다 예전 온톨로지를 확인하고, 필요하면 수동으로 `INSERT INTO graph_ontology_source (tenant_id, ontology_id, dataset_id) VALUES (…) ON CONFLICT DO NOTHING` 한다(배포 후, 테이블이 생긴 뒤).
    `SELECT g.tenant_id, g.dataset_id, min(g.ingested_at) AS first_ingest, o.ontology_id AS current_ontology, o.bound_at FROM dataset_graph_ingest g JOIN dataset_ontology o ON o.dataset_id = g.dataset_id AND o.tenant_id = g.tenant_id GROUP BY g.tenant_id, g.dataset_id, o.ontology_id, o.bound_at HAVING o.bound_at > min(g.ingested_at)`
    (`ingested_at` 은 timestamp, `bound_at` 은 timestamptz 라 세션 시간대 기준으로 비교된다 — 경계 근처 행은 오탐일 수 있으니 행마다 확인한다.)
- 배포 후 확인:
  - `select max(version::int) from flyway_schema_history` = 135.
  - 백필 건수: `SELECT count(*) FROM graph_ontology_source` ≥ `SELECT count(*) FROM (SELECT tenant_id, ontology_id, dataset_id FROM dataset_ontology UNION SELECT tenant_id, ontology_id, dataset_id FROM dataset_mapping) s`
  - 일반 사용자로 지식그래프 "그래프 탐색" 탭과 채팅의 그래프 질문이 배포 전처럼 동작하는지(전부 '내부'면 막히는 사용자 없음).
- 동작 변화:
  - 온톨로지 그래프의 출처 데이터셋 중 하나라도 볼 수 없는 사용자는 그 온톨로지의 그래프 읽기 세 경로가 모두 막힌다. 어느 데이터셋 때문인지는 밝히지 않는다.
    - 시각화("그래프 탐색" 탭): api 가 403 `GRAPH_READ_RESTRICTED` 를 돌려주고 web 은 오류색·재시도·토스트 없이 자물쇠 안내 `이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 표시할 수 없습니다.` 를 보인다. 제한 상태에선 이름 검색·타입 묶기·타입 필터를 숨긴다(온톨로지 선택기는 유지).
    - MCP 두 도구(`graphrag_query`·`graphrag_structured_query`): `이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 조회할 수 없습니다.`
    - ai-agent `/agent/graph` 도 대행 사용자 기준으로 다시 판정한다(이중 방어, 403 `GRAPH_READ_RESTRICTED`).
  - 출처 중 **삭제된 데이터셋**(출처 행은 있는데 dataset 이 없음)이 하나라도 있는 온톨로지는 **테넌트 관리자만** 그래프를 읽는다(관리자 판정은 실행 기록 원문 공개와 같은 `Clearance.tenantAdmin`; 판정 불가면 막힘). 삭제된 데이터셋은 등급이 없어 판정할 수 없는데 그 내용은 그래프에 남아 있기 때문이다. 관리자도 남은 **존재하는** 출처는 일반 규칙대로 판정한다.
  - 판정은 사용자 신원 기준이며 데이터셋 목록과 같은 규칙(`DatasetAccessGuard.visibleCondition`)을 쓴다 — 테넌트 관리자도 허용 목록이 필요한 등급에서는 그 등급에 `admin_bypass` 가 켜져 있지 않으면(V133 시드는 전부 꺼짐) 허용 목록 밖일 때 막힌다. 판정 조회(`graph-access`)는 읽기 지점(시각화·MCP 두 도구·평가 스크립트)에서만 한다 — 적재·표 투영·추론·describe·검수 반영은 판정을 묻지 않으므로 판정 장애와 무관하게 진행한다.
  - 연결만 하고 적재하지 않은 데이터셋도 출처로 잡는다(안전 쪽 판정).
  - 온톨로지 스키마(목록·요소 편집, "지식 모델" 탭)와 적재·표 투영·검수 반영은 그대로다.
  - 실행 기록 오류 가림 문구(WD-27)도 같은 자물쇠 안내 컴포넌트를 쓰게 되어 어절 단위로 줄바꿈된다(표시만 바뀜).
- 알려진 한계:
  - **삭제된 출처가 있는 온톨로지는 일반 사용자에게 계속 막힌다.** 출처 행이 지워지지 않으므로 데이터셋을 지운 뒤에도 그 온톨로지는 관리자 전용으로 남는다. 일반 사용자에게 다시 열려면 아래 "출처는 지워지지 않아" 항목의 절차(Neo4j 잔존 확인 → 출처 행 삭제)를 그 삭제된 데이터셋 id 로 밟는다. 데이터셋이 지워지면 `document_chunk` 행도 남지 않아 `<chunkIds>` 를 구할 수 없을 수 있다. 그때는 `sourceDatasetIds` 조건만으로 확인하는데, 청크 id 만 남은 적재분은 이 조건으로 잡히지 않으므로 확신이 없으면 출처 행을 지우지 않는다(관리자 전용으로 둔다). 백필은 연결·매핑(데이터셋 삭제 시 함께 지워짐)에서만 오므로 배포 직후에는 이런 온톨로지가 없고, 배포 **이후** 데이터셋을 지울 때 생긴다.
  - V135 이전에 다른 온톨로지로 적재했다가 재연결한 이력은 백필이 복원하지 못한다(위 수동 점검).
  - 판정이 거칠다. 기밀 출처 하나가 섞이면 온톨로지 전체가 막힌다(노드 단위 판정은 S3 이후).
  - **출처 기록이 없는 온톨로지는 신원이 있는 사용자 누구나 읽는다**(판정할 출처가 없으므로 통과). V135 이전 재연결로 출처가 빠진 온톨로지가 여기에 해당할 수 있다 — 위 재연결 수동 점검이 그 보완이다.
  - **출처는 지워지지 않아 과잉 차단이 영구히 남을 수 있다.** draft 매핑만 만들었거나, 잘못 연결했다가 바로 바꾼 데이터셋도 출처로 남는다. 그 데이터셋이 높은 등급이면 그 온톨로지는 해당 등급을 못 보는 사용자 전원에게 계속 막힌다. 정리 도구는 없고, 해제는 소유자 롤 수작업뿐이다. **그 데이터셋의 내용이 그래프에 실제로 남아 있지 않음을 확인한 경우에만** 지운다.
    1. Neo4j 에서 잔존 여부를 확인한다. `<O>`=온톨로지 id, `<D>`=데이터셋 id, `<chunkIds>`=`SELECT id FROM document_chunk WHERE dataset_id = <D>` 결과 목록. 두 쿼리가 모두 0 이어야 한다:
       `MATCH (n:Entity {ontologyId: <O>}) WHERE <D> IN coalesce(n.sourceDatasetIds, []) OR any(c IN coalesce(n.sourceChunkIds, []) WHERE c IN [<chunkIds>]) RETURN count(n)`
       `MATCH (a:Entity {ontologyId: <O>})-[r:REL]->(:Entity {ontologyId: <O>}) WHERE <D> IN coalesce(r.sourceDatasetIds, []) OR any(c IN coalesce(r.sourceChunkIds, []) WHERE c IN [<chunkIds>]) RETURN count(r)`
    2. 0 이면 소유자 롤로 `DELETE FROM graph_ontology_source WHERE tenant_id = <T> AND ontology_id = <O> AND dataset_id = <D>` 한다. 그 데이터셋이 아직 그 온톨로지에 연결·매핑돼 있으면 다음 연결·매핑 저장 때 다시 기록되므로, 연결·매핑을 먼저 정리한다.
  - **판정 조회 일시 장애는 읽기를 막되 "열람 권한 없음"과 구분해 알린다.** ai-agent 의 `graph-access` 호출이 네트워크·5xx·타임아웃·404 로 실패하면 fail-closed 로 읽기를 막는다. MCP 두 도구는 `지식그래프 열람 권한을 확인하지 못했습니다. 잠시 후 다시 시도하세요.` 를, ai-agent `/agent/graph` 는 502 `GRAPH_READ_CHECK_FAILED` 를 돌려준다. api 는 이 502 를 403 으로 바꾸지 않고 일반 오류(502)로 전달하므로 web 은 자물쇠 안내가 아니라 재시도 가능한 오류를 보인다(단 api 프록시는 ai-agent 를 부르기 전에 자기 판정을 먼저 하므로, 시각화에서 이 경우는 api 판정 통과 후 ai-agent 재판정만 실패한 드문 경우다). 이런 오류가 반복되면 ai-agent 로그의 `[graphrag] 그래프 읽기 판정 조회 실패` 와 api 로그를 먼저 확인한다.
  - 온톨로지 스키마(타입·속성 이름)는 판정 대상이 아니다. `infer_ontology`·`infer_mapping` 은 데이터셋을 프로파일링해 이름을 만들므로, 숨김 데이터셋의 컬럼 의미가 스키마에 드러날 수 있다 → WD-31.
- **롤백**:
  - V135 는 새 테이블만 더하므로 **이미지만 이전 버전(api+ai-agent+web 함께)으로 되돌리면 된다**. DB 는 그대로 둔다(구 코드는 이 테이블을 읽지도 쓰지도 않는다). 롤백 동안은 게이트가 없어 배포 전 가시성으로 돌아간다.
  - 롤백 기간에 새로 만든 연결·매핑은 출처가 기록되지 않는다. **재배포 직후 아래 백필 INSERT 를 소유자 롤로 한 번 다시 실행**한다(V135 의 BACKFILL 구간과 같은 문, `ON CONFLICT DO NOTHING` 이라 멱등):
    `INSERT INTO graph_ontology_source (tenant_id, ontology_id, dataset_id) SELECT tenant_id, ontology_id, dataset_id FROM dataset_ontology UNION SELECT tenant_id, ontology_id, dataset_id FROM dataset_mapping ON CONFLICT DO NOTHING;`
  - 이 재실행이 복원하는 것과 못 하는 것:
    - 복원된다: 롤백 기간에 생긴 연결·매핑 중 **재배포 시점에 아직 남아 있는 것**(현재 `dataset_ontology`·`dataset_mapping` 행).
    - 복원되지 않는다: 롤백 기간 **안에서** 다른 온톨로지로 재연결됐거나 삭제된 매핑의 **옛** 온톨로지 출처. 그 사이 옛 온톨로지로 적재했다면 그래프에 내용이 남아 있는데 출처가 없어 누구나 읽는다(위 "출처 기록이 없는 온톨로지" 한계). 롤백 시작 시각 이후 `dataset_ontology.bound_at` 이 바뀐 데이터셋을 뽑아(`SELECT tenant_id, dataset_id, ontology_id, bound_at FROM dataset_ontology WHERE bound_at > '<롤백 시작 시각>'`) 그 기간의 `dataset_graph_ingest` 이력과 대조하고, 필요하면 옛 온톨로지 출처를 수동 INSERT 한다(위 재연결 점검과 같은 방식).

### S3 AI 통제 (WD-39·WD-40·WD-31⑤, 마이그레이션 없음 · 계획 2026-10-09 · 배포일은 배포 시점에 갱신)

- **api + web + ai-agent 동시 배포 필수.** api 만 올리면 ai-agent 가 POLICY_BLOCKED 를 일반 오류 문자열로 보이고, ai-agent 만 올리면 `X-AI-Purpose` 헤더를 받아 줄 api 가 없다. 흐름 B·C 와 함께 한 번에 배포한다(보충 스펙 1절).
- **A 단독 배포 금지 — A·B·C 동시 배포.** 등급 변경 이벤트(`DatasetSecurityLevelChangedEvent`·`SecurityLevelsChangedEvent`)는 흐름 B 의 `DatasetSecurityService`·`SecurityLevelService` 가 발행한다(공통 결정 R2). A 만 나가면 리스너는 있으나 발행자가 없어, 등급 상향·`ai_policy` 강화·등급 순서 변경 뒤의 외부 벡터 정리가 일어나지 않는다(기동 시 1회 정리와 임베딩 호스팅 변경 이벤트만 동작). 병합 후 main 에서 실제 등급 변경 → 벡터 정리 종단 테스트(`AiVectorPurgeTest.realLevelChange_viaDatasetSecurityService_purgesThatDatasetAfterCommit`, 추가됨)를 통과시킨 뒤에 배포한다.
- 마이그레이션 없음. 다음 신규 마이그레이션 번호는 위 V135 절의 값 그대로다.
- **배포 직후 가시성 변화(의도된 동작)**: 모든 AI 자격증명·임베딩 설정의 호스팅 위치가 기본 "외부"다. 그래서 `ai_policy = SELF_HOSTED_ONLY|DENY` 등급(기본 시드: 민감·기밀)의 데이터셋은
  - AI 채팅의 데이터셋 목록·검색·스키마 목록에서 빠지고, 상세·행·SQL 도구는 "차단됨"(POLICY_BLOCKED)이 된다.
  - **AI 채팅의 쓰기 도구도 막힌다**: `DatasetAccessInterceptor` 가 `/api/v1/datasets/{id}/**` 하위 **모든 메서드**(GET 뿐 아니라 행 추가·수정·삭제·truncate·가져오기·파일 업로드 등 POST/PUT/DELETE)에서 `requireView` 를 부르고, AI 대행 요청이면 그 안에서 AI 판정까지 한다. 그래서 민감·기밀 데이터셋은 채팅으로 쓰기도 POLICY_BLOCKED 다(웹 화면에서 사람이 직접 하는 쓰기는 영향 없음). "채팅으로 행을 넣어 달라"는 요청이 막힌다는 문의에 대비한다.
  - 시맨틱 검색·행 검색의 의미 검색 대상에서 빠진다(행 검색은 키워드 검색만, 상태 `KEYWORD_ONLY`).
  - AI_CLASSIFY 스텝은 저장·실행이 POLICY_BLOCKED 로 실패한다(분류 공급자가 외부로 선언된 동안).
  - **운영 주의 — 민감 입력 AI_CLASSIFY 가 있는 파이프라인**: 저장 판정은 AI_CLASSIFY 의 **입력 전부를 저장할 때마다** 다시 본다(새로 추가한 입력만 보는 SQL·PYTHON·API_CALL 의 왕복 보존 규칙과 다르다 — `PipelineService.saveSteps`). 그래서 그런 파이프라인은 **다른 스텝·이름·설명만 고쳐도 저장되지 않는다.** 예약·트리거 실행도 실행 시점에 같은 판정(`PipelineAsyncRunner`)을 거쳐 **매 주기 반복 실패**한다. 해결은 분류 자격증명을 자체 호스팅으로 선언(사내 게이트웨이인 경우)하거나, 그 스텝의 입력을 바꾸거나, 스텝을 지우는 것뿐이다. 배포 전에 해당 파이프라인 소유자에게 알린다.
  - **운영 주의 — Proactive 이상탐지 데이터셋 메트릭**: 수집 값이 이상 감지 시 리포트(외부 LLM·메일·Slack)에 실리므로 폴링 실행도 공유 목적 규칙(아래)으로 판정한다. 배포 전에 저장된 민감·기밀 데이터셋 메트릭도 저장 시 판정을 거친 적이 없어 여기서 막힌다 — **민감 메트릭은 채팅·임베딩을 둘 다 자체 호스팅으로 선언하기 전까지, 기밀 메트릭은 `share_policy = DENY` 라 항상 폴링 수집이 중단된다**(api 로그에 `skipped … (POLICY_BLOCKED)` 경고, 이벤트·리포트 없음). 해당 잡 소유자에게 미리 알린다.
- **기동 시 1회 정리 잡**: 기동 완료 후 백그라운드에서 테넌트별로 정책 위반 벡터(메타 임베딩·문서 청크 벡터·행 검색 벡터)를 지우고 `tenant_settings.security.ai_vector_purge_v1 = done` 을 남긴다. 예외가 나거나 행 검색 색인 정리가 하나라도 실패한 테넌트는 플래그를 남기지 않아 다음 기동에 다시 돈다(정리는 멱등). 확인(소유자 롤): `SELECT tenant_id, value, updated_at FROM tenant_settings WHERE key = 'security.ai_vector_purge_v1';` — **기동 시점에 ACTIVE 였던 테넌트**마다 한 행이 있어야 한다(잡은 기동 시 `TenantScopedRunner.forEachActiveTenant` 로 그때의 ACTIVE 테넌트만 돈다). 기동 뒤에 만들거나 다시 활성화한 테넌트, 기동 시 정지 상태였던 테넌트는 행이 없는 게 정상이다 — 다음 기동 때 처리된다. 현재 ACTIVE 수와 단순 비교하지 않는다. 모자라면 api 로그의 "배포 시점 외부 벡터 정리" 경고를 본다. 끄려면 api 컨테이너 환경에 `SECURITY_AI_VECTOR_PURGE_STARTUP_ENABLED=false`(프로퍼티 `security.ai-vector-purge.startup-enabled`, 기본 true — `.env` 에만 두면 주입되지 않으니 compose 의 `environment` 에 넣는다). 끈 채 기동하면 플래그도 남기지 않으므로, 다시 켜고 재기동하면 그때 1회 돈다.
- **배포 순서 선택지 — 운영 임베딩이 자체 호스팅(Ollama)인 경우**: 그냥 배포하면 호스팅 기본값이 "외부"라 1회 잡이 민감 데이터셋의 벡터(실제로는 사내 Ollama 가 만든 것)를 지우고, 관리자가 자체 호스팅을 선언하는 순간 전부 다시 임베딩한다(불필요한 삭제 + 대량 재임베딩). 피하려면:
  1. api 컨테이너 환경에 `SECURITY_AI_VECTOR_PURGE_STARTUP_ENABLED=false` 를 넣고 api+web+ai-agent 를 배포한다.
  2. 테넌트 관리자(`security:settings` 보유)가 **설정 › 임베딩 › 호스팅 위치 = 자체 호스팅**을 저장한다(테넌트마다).
  3. 환경 변수를 지우거나 `true` 로 바꾸고 api 를 재기동한다 — 1회 잡이 자체 호스팅 기준으로 돌아 기밀(`ai_policy = DENY`) 벡터만 지우고 플래그를 남긴다.
  - 주의: 이 환경 변수는 **기동 시 1회 잡만** 끈다. 이벤트 기반 정리(데이터셋 등급 변경·등급 정의 변경·임베딩 호스팅 선언 변경 커밋 시)는 플래그와 무관하게 그대로 돈다 — 1~2 단계 사이에 등급을 바꾸면 그 시점의 호스팅("외부") 기준으로 민감 벡터가 지워진다. 1~2 단계 사이에는 등급 변경을 미룬다. 정리 전이라도 불허 데이터셋은 검색 술어·재임베딩 판정식에서 이미 빠지므로 남아 있는 벡터가 외부로 나가지는 않는다.
- **이후 정리 트리거**: 데이터셋 등급 변경·등급 정의 변경·임베딩 호스팅 선언 변경이 커밋되면 같은 정리가 비동기로 돈다(현재 상태 기준이라 방향과 무관하게 멱등).
- **운영 조치(자체 호스팅 Ollama 를 쓰는 테넌트)**: 운영 임베딩은 호스트 Ollama(bge-m3)다. 관리자가 **설정 › 임베딩 › 호스팅 위치 = 자체 호스팅**을 저장하면 재임베딩 잡이 투입되고 행 검색 스윕이 의미 색인을 다시 만든다(수 분~). 자체 호스팅 선언에는 `security:settings` 권한이 필요하다. 채팅·분류 자격증명이 사내 opencode 게이트웨이면 같은 화면(AI 탭)에서 선언한다. **Claude 계열(sdk/cli/cli-api)은 항상 외부**라 선언할 수 없다.
- **GraphRAG 기적재분은 자동 회수되지 않는다**(스펙 §7.5) — 정리 잡은 **수동 정리 대상을 표시만** 한다. 정리(1회 잡·이벤트)가 돌 때 불허 데이터셋 중 그래프에 내용이 쓰였을 수 있는 것(`dataset_graph_ingest` 적재 이력 또는 `graph_ontology_source` 출처 기록이 있는 것)을 api 로그에 경고로 남긴다: `외부 공급자 불허 데이터셋의 GraphRAG 기적재분 — 자동 회수 불가, 수동 정리 대상: tenant=…, datasets=[…]`(데이터셋 id 만). 회수하지 않으므로 정리가 돌 때마다 다시 찍힌다. 로그 없이 확인하려면(소유자 롤, 임베딩이 외부로 선언된 테넌트 기준 — 자체 호스팅 테넌트는 `ai_policy = 'DENY'` 만 해당):
  ```sql
  SELECT d.tenant_id, d.id AS dataset_id, d.name, sl.ai_policy
  FROM dataset d JOIN security_level sl ON sl.id = d.security_level_id
  WHERE sl.ai_policy <> 'ALL'
    AND (EXISTS (SELECT 1 FROM dataset_graph_ingest g WHERE g.tenant_id = d.tenant_id AND g.dataset_id = d.id)
      OR EXISTS (SELECT 1 FROM graph_ontology_source s WHERE s.tenant_id = d.tenant_id AND s.dataset_id = d.id))
  ORDER BY d.tenant_id, d.id;
  ```
  출처 기록은 연결·매핑 저장 시점에 남아 실제 적재보다 넓을 수 있다(경고 용도라 넓게 잡음). 대상마다 그래프에서 해당 데이터셋 유래 노드를 수동으로 정리하거나, 정리 전까지 해당 온톨로지 그래프가 채팅(외부 LLM)으로 읽히는 것을 감수할지 판단한다 — V135 읽기 게이트는 VIEW 기준이라 AI 정책으로는 막지 않는다. 배포 전 이력은 V133·V134 절의 수동 점검 절차도 함께 따른다.
- **공유 목적 규칙**: GraphRAG 적재·추론과 Proactive 리포트는 채팅·임베딩이 **둘 다** 자체 호스팅으로 선언돼야 민감 데이터를 쓴다(GraphRAG 가 엔티티 이름을 임베딩 공급자로도 보내기 때문).
- **Slack 인바운드 채팅은 공유(SHARE) 목적으로 판정한다**: Slack 에서 묻고 Slack 으로 답하는 채팅은 답변이 외부 채널로 발송되므로 api(`SlackInboundService` → `AiChatRequestBuilder`)가 요청에 `aiPurpose=share` 를 싣고, ai-agent 가 그 실행의 MCP 호출에 `X-AI-Purpose: share` 를 붙인다. 그래서 채팅을 자체 호스팅으로 선언해도 `share_policy = DENY` 등급(기본 시드: 기밀) 데이터는 Slack 답변 경로에서 POLICY_BLOCKED 로 막히고, AI 판정도 공유 목적 호스팅 규칙(채팅·임베딩 모두 자체 호스팅일 때만 자체 호스팅으로 봄)을 따른다. 목적은 서버가 요청 출처로 정하며 ai-agent 는 'share' 외의 값을 버린다. 그 결과 Slack 채팅은 웹 채팅보다 좁다 — 기밀은 호스팅 선언과 무관하게 Slack 답변에서 막히고, 민감은 채팅·임베딩을 둘 다 자체 호스팅으로 선언해야 쓰인다. "웹에서는 되는데 Slack 에서는 막힌다" 문의에 대비해 Slack 연동 테넌트 관리자에게 미리 알린다. 그 밖의 알려진 한계: 정리 시점에 이미 진행 중인 임베딩 작업 전반(행 검색 동기화 주기·메타 재임베딩 배치)과 정리가 경합할 수 있다 — 진행 중 작업은 다음 배치 전에 게이트를 다시 보고 멈추며, 남은 벡터는 다음 주기(행 검색은 키워드 전용 재색인) 때 사라진다. 정리가 진행 중인 행 검색 재구축 주기와 겹치면 키워드 전용 전환이 백오프만큼(1분+) 늦어질 수 있다 — 그동안에도 노출이 늘지는 않는다(검색 술어가 불허 데이터셋을 거른다).
- 감사: 공급자 호스팅 선언 변경은 `audit_log.action_type = 'AI_PROVIDER_HOSTING_CHANGE'`(대상 슬롯·이전값·새값·사용자)로 남는다.
- 롤백: 이미지만 이전 버전으로(api+web+ai-agent 함께). DB 는 그대로 둔다 — 구 코드는 `payload.hosting`·`embedding.config.hosting`·플래그 키를 읽지 않는다. 정리된 벡터는 롤백 후 재임베딩 판정식이 다시 만든다(외부 공급자로 다시 보내짐에 유의).

### V136 데이터셋 보안 S4 — 출구·전파·감사 (WD-42·43·44·30, 계획 2026-10-09 · 배포일은 배포 시점에 갱신)

- **배포 모듈: api + web + ai-agent + executor 를 한 번에 배포한다**(흐름 A 마이그레이션 없음·B V136·C V137 일괄, 보충 스펙 §1). 두 흐름의 마이그레이션이 한 배포에서 함께 적용된다(흐름 C 의 V137 절 참고). C 는 rebase 후 V137 로 재번호됐다(2026-10-10).
  - api 와 web 은 반드시 함께 — 쿼리 결과 내보내기 엔드포인트가 바뀌었다. 구 web 은 없어진 `POST /api/v1/query-results/export` 를 불러 404 가 난다. 새 엔드포인트는 `POST /api/v1/analytics/queries/runs/{runId}/export`.
  - 흐름 C(executor 슬롯 롤 읽기 제한)와도 반드시 함께 — 아래 PYTHON 출력 등급은 C 의 슬롯 롤이 실제로 읽을 수 있는 범위를 전제로 한다. B 만 먼저 나가면 PYTHON 이 앱 연결로 더 높은 등급을 읽고도 출력은 낮게 매겨질 수 있다(과소 등급).
- **마이그레이션:** V136 `analytics_query_run`(새 테이블, RLS 형태 (a), FORCE 없음). 기존 데이터 변경 없음. 배포 전 스냅샷 규칙(V122 이상)은 그대로 따른다. **병합 직전에 실제 main 의 마이그레이션 목록을 다시 확인한다**(V122 충돌 전례).
- **동작 변화(사용자 체감):**
  - 내보내기:
    - 내보내기는 `data:export` 권한 **그리고** 등급 `export_policy` 를 모두 만족해야 한다.
    - '기밀'(export_policy=DENY) 데이터셋은 서버 내보내기·비동기 내보내기 파일 다운로드(`GET /api/v1/exports/{jobId}/file`)·파일형 데이터셋 오브젝트 다운로드(`GET /api/v1/datasets/{id}/objects/url?disposition=attachment`)가 403 `POLICY_BLOCKED` 다.
    - '민감'(PERMISSION)은 `data:export_restricted` 권한이 있어야 한다.
    - 비동기 내보내기 파일은 **다운로드 시점** 등급으로 다시 판정한다(작업 생성 뒤 등급이 오르면 받을 수 없다).
    - 오브젝트 presign 은 `disposition` 파라미터로 나뉜다. 기본값 `inline`(미리보기·열기)은 VIEW 만 보고, `attachment`(다운로드)는 내보내기 판정을 거친다.
    - 데이터셋 상세·목록·애드혹 쿼리 실행·저장 쿼리 실행·차트 데이터 응답에 조회자별 `exportAllowed` 가 실린다. 쿼리 편집기의 내보내기 가능 여부는 실행 응답(애드혹 `/execute`·저장 쿼리 `/{id}/execute`)의 `exportAllowed`+`runId` 로 정한다. `POST /api/v1/analytics/queries/export-check` 는 AI 표 위젯이 표시된 SQL 로 미리 보는 용도다(값 판정, 감사 없음).
  - 쿼리 결과 내보내기:
    - 화면의 행이 아니라 실행 기록(`analytics_query_run`, 1시간 보존)의 `runId` 로 서버가 지금 자격으로 다시 판정하고 다시 실행한다. 데이터가 그 사이 바뀌었으면 파일 내용도 바뀐다.
    - 기록이 없거나 남의 기록이거나 1시간이 지났으면 404 `QUERY_RUN_NOT_FOUND` "실행 기록을 찾을 수 없습니다. 쿼리를 다시 실행한 뒤 내보내세요." 다.
    - 실행 기록은 **사용자 실행 엔드포인트**(애드혹 `POST /api/v1/analytics/queries/execute`, 저장 쿼리 `POST /api/v1/analytics/queries/{id}/execute`)의 성공한 SELECT 만 남긴다 — 저장 쿼리는 실행 시점의 SQL 과 실행자 소유로 남아, 목록 「실행」 결과도 바로 내보낼 수 있다(차트 빌더의 쿼리 실행도 같은 엔드포인트라 기록이 남는다). **AI 대행 요청**(ai-agent 의 채팅 도구 호출)과 차트 데이터·대시보드 조회는 남기지 않는다. `runId` 가 없는 결과(구버전 응답 등)면 웹은 버튼을 비활성하고 "실행 기록이 없습니다. 쿼리를 다시 실행한 뒤 내보내세요." 를 보인다.
    - 내려받는 파일 이름은 응답 `Content-Disposition` 의 `filename*`(RFC 5987, 한글 `_상위N행` 접미사 포함)을 웹이 그대로 쓴다.
  - 웹:
    - 내보낼 수 없는 데이터의 주 내보내기 버튼은 비활성+툴팁이다.
    - 보조 다운로드(목록 행 아이콘·선택 행 CSV·오브젝트 다운로드 아이콘·대시보드 PDF·AI 표/데이터셋 위젯 내보내기)는 숨긴다.
  - 등급 전파:
    - 파이프라인의 **지정 출력**이 입력보다 낮으면 예전에는 실패(`SQL_WRITE_DOWNGRADE`)였다. 이제 **자동 상향**하고 적재한다(대화형 SQL 의 쓰기 하향은 여전히 `SQL_WRITE_DOWNGRADE` 로 거부).
    - DML 스텝(`INSERT INTO 낮은등급 SELECT … FROM 높은등급`)도 쓰기 대상을 자동 상향한다.
    - SQL 스텝의 선언 입력도 전파 입력이다. 선언했지만 실행 주체가 볼 수 없는 입력이 있으면 실패한다.
  - **PYTHON 스텝 출력 등급**(공통 결정 R4, 2026-10-19 수정): 스텝이 다루는 데이터 — **선언 입력 + 자기 출력**의 최고 등급이다(실행 주체 자격은 상한, 허용 목록 등급 제외). 슬롯 롤도 같은 등급까지만 읽는다 — 선언하지 않은 상위 등급 데이터셋은 읽을 수 없고(permission denied), 상위 등급 입력을 선언하면 출력이 그 등급으로 상향된다. 선언 입력도 출력도 없으면 가장 낮은 등급만 읽는다.
    - 수정 전(2026-10-18 배포분)에는 실행 주체 자격으로 정해, ADMIN(기밀) 트리거의 PYTHON 출력이 외부 API 만 불러도 무조건 '민감'으로 올라갔다(운영 전주시 뉴스 수집 → 뉴스 AI 분석 AI_CLASSIFY 차단 위험). 그 버전이 이미 상향한 데이터셋이 있으면 수동으로 내린다(`dataset.security_level_auto_raised_at` 이 채워진 행).
    - 그런 등급이 없는 실행 주체(역할 없음 등)가 돌리는 **출력 있는 PYTHON 스텝의 새 TEMP 는 실패한다**(fail-closed — 기본 등급 TEMP 를 볼 수 없는 실행 주체가 쓰게 두지 않는다). 실행 주체에게 역할(열람 등급)을 주면 풀린다.
    - **사전 점검(소유자 롤 app):** `SELECT p.id, p.name, s.id step_id, s.output_dataset_id, d.id temp_dataset_id FROM pipeline_step s JOIN pipeline p ON p.id = s.pipeline_id LEFT JOIN dataset d ON d.source_pipeline_step_id = s.id AND d.origin_type = 'TEMP' WHERE s.script_type = 'PYTHON' AND (s.output_dataset_id IS NOT NULL OR d.id IS NOT NULL)` — 지정 출력과 러너 TEMP(`temp_dataset_id`) 를 함께 본다. 행이 있으면 각 출력의 현재 등급을 실행 주체(트리거 생성자·수동 실행자) 자격 기준의 위 규칙 결과(자격 이하·허용 목록 아닌 최고 등급)와 비교해, 그보다 낮은 출력은 다음 실행에서 상향된다고 소유자에게 미리 알린다. 역할 없는 실행 주체의 트리거가 걸린 PYTHON 스텝도 이 목록에서 찾아 역할을 주거나 실행 주체를 바꾼다.
  - 허용 목록:
    - 러너 TEMP 의 허용 목록은 매 실행 "허용 목록 필요 입력들의 항목 교집합 ∪ {실행 주체}" 로 다시 계산된다(예전: 늘어나기만 함, WD-30).
    - 쓰기 **전**에는 좁히기만 한다(기존 ∩ 시드 ∪ {실행 주체}). 쓰기 성공 **뒤** 넓힘까지 포함해 시드로 확정하는 것은 **출력이 이번 실행으로 전부 교체된 경우**(새 TEMP·REPLACE·증분 전체 재구축)뿐이다. APPEND/MERGE 로 재사용하는 TEMP 는 이전 실행 행이 남으므로 좁히기만 한다 — 입력에 늦게 추가된 사람은 출력이 전부 교체되는 실행 전까지 그 TEMP 를 못 본다.
    - 교집합은 항목 단위다 — 한 입력엔 역할로, 다른 입력엔 사용자로 올라 있는 사람은 빠진다(보수적).
    - 지정 출력은 상향된 실행에서만 좁히고 넓히지 않는다(사용자가 관리하는 목록).
    - 자동 상향 시 상향 감사와 허용 목록 변경 감사(바뀐 항목만)가 함께 남는다.
  - 수동 등급 변경은 "자동 상향되었습니다" 배너를 지운다.
- **감사(관리자 › 감사 로그, 액션 필터 '데이터셋 보안' 묶음):**
  - `데이터셋 접근 거부`(DATASET_ACCESS_DENIED, 실패)는 VIEW(404 로 가려진 것 포함)·SQL·파이프라인·데이터셋 참조·내보내기·AI 거부를 **실제 사유**와 함께 남긴다(테이블명 포함 — 관리자 전용 화면). 내보내기 거부는 별도 액션 없이 `metadata.action=EXPORT` 다.
  - AI 거부(위 S3 절의 403 `POLICY_BLOCKED`)는 `metadata.action=AI` 이고 사유는 `AI_EXTERNAL_DENIED`(외부 공급자 불허)·`AI_DENIED`(AI 금지 등급)·`SHARE_DENIED`(공유 목적 차단) 중 하나다. 채팅 MCP 의 상세·행·SQL 도구, 온톨로지 출처·검수 근거·AI_CLASSIFY 저장/실행·메트릭 작업 저장 판정에서 남는다. 목록·검색·스키마에서 AI 불허 데이터셋이 빠지는 것(값 판정)과 메트릭 폴러의 공유 차단은 남기지 않는다.
  - `감사 등급 데이터 접근`(DATASET_ACCESS)은 `audit_access` 등급(기본: 민감·기밀)의 행 조회·SQL·파이프라인·AI 접근을 남긴다. AI 대행 요청(채팅 MCP)의 데이터셋 상세·행·SQL 은 종류 `AI` 로 남는다(같은 사용자의 웹 요청은 `ROW_VIEW`·`SQL`). AI 대행 행 조회는 `AI` 와 `ROW_VIEW` 두 행이 남을 수 있다. 애널리틱스 SQL(애드혹·저장 쿼리·차트·대시보드·쿼리 결과 내보내기)은 결과가 **실제로 실행·전달될 때만** 남는다 — 대시보드 공유 캐시 히트도 조회자마다 남고, 위젯 "열람 권한 없음"·내보내기 정책 거부(403)는 `DATASET_ACCESS` 를 남기지 않는다.
  - 메트릭 SQL 거부는 **작업 생성·수정**(사용자 요청)만 감사한다. 백그라운드 메트릭 폴러의 거부는 감사하지 않는다(30초마다 반복되는 내부 판정이라 감사 폭주).
  - 같은 (사용자, 데이터셋, 동작, 사유)는 **1분에 1건**으로 합친다 — api 인스턴스 메모리 기준이라 다중 인스턴스면 인스턴스 수만큼 남을 수 있다. 등급을 감사 등급으로 **올린 직후 1분 안의 첫 접근은 빠질 수 있다**.
  - 차트·대시보드 위젯의 "열람 권한 없음" 표시와 없는 데이터셋 id 는 거부로 남기지 않는다.
  - 거부·접근 감사는 요청 트랜잭션과 분리해 쓴다. 요청이 트랜잭션 안이면 그 트랜잭션이 **끝난 뒤(커밋·롤백 무관) 전용 단일 스레드가 비동기로** 기록한다 — 요청 스레드는 커넥션을 하나만 쓰므로 풀 교착이 없다(트랜잭션 밖이면 그 자리에서 바로 기록). 대신 **api 가 비정상 종료(크래시·kill -9)되면 큐에 남은 기록은 유실**되고, 큐(1만 건)가 차면 기록을 버리며 api 로그에 `감사 기록을 버렸다 … (누적 N건)` 경고가 남는다. 정상 종료 시에는 최대 10초 동안 남은 기록을 비운다. 감사 행의 시각은 요청 트랜잭션이 끝난 뒤 기록된 시각이다(트랜잭션이 길면 그만큼 늦다). 기록 실패도 요청은 그대로 처리되고 경고만 남는다.
- **이벤트(내부 계약):**
  - `DatasetSecurityLevelChangedEvent`(MANUAL·AUTO_RAISE·PIPELINE_TEMP_ASSIGN·CLONE_INHERIT)
  - `SecurityLevelsChangedEvent`(CREATED·UPDATED·DELETED·REORDERED)
  - 흐름 C 의 PYTHON 슬롯 롤 GRANT 동기화가 구독한다.
- **배포 후 확인(소유자 롤):**
  - `select max(version::int) from flyway_schema_history` = 세 흐름 중 가장 큰 번호(흐름 C 의 V137 — C 가 빠진 배포라면 136).
  - `SELECT count(*) FROM analytics_query_run` 이 쿼리 편집기 실행 뒤 늘어나는지 본다.
  - `SELECT action_type, count(*) FROM audit_log WHERE action_type IN ('DATASET_ACCESS_DENIED','DATASET_ACCESS') AND action_time > now() - interval '1 hour' GROUP BY 1` 로 기록을 확인한다.
- **롤백:**
  - V136 은 새 테이블만 만든다. 이미지만 이전 버전(api+web 함께, 일괄 배포였으면 ai-agent·executor 도 함께)으로 되돌리면 된다(구 코드는 테이블을 모른다).
  - 되돌리면 내보내기 정책·전파·접근 감사가 사라진다. 이미 자동 상향된 등급·재계산된 허용 목록은 그대로 남는다(되돌리지 않는다).
- **알려진 한계:**
  - **UI 수준 차단**이다 — 화면 데이터의 복사·캡처는 막지 못한다(스펙 §7.4).
  - **inline presign URL 은 내보내기 판정을 거치지 않는다** — 파일형 데이터셋 상세의 오브젝트 **이름 클릭**(inline 열기)과 **ai-agent 경유**로 받은 inline URL 은 VIEW 만 보므로, 열린 파일을 브라우저에서 저장할 수 있다.
  - AI 표 위젯의 내보내기 판정은 위젯에 표시된 SQL 기준이다. LLM 이 다른 SQL 의 결과를 표에 넣었으면 판정이 어긋날 수 있다(UI 수준).
  - 대시보드 PDF 는 브라우저 인쇄라 숨김만 한다(Cmd+P 는 막지 못한다).
  - 내보내기 추정(`GET /api/v1/datasets/{id}/export/estimate`)은 VIEW 만 본다(행 수는 이미 보이는 정보).
  - **쿼리 실행 기록 정리는 주기 작업이다** — `AnalyticsQueryRunCleanupService`(Spring `@Scheduled`, 기본 10분 주기·기동 1분 뒤 첫 실행, `firehub.analytics.query-run.cleanup.interval-ms`/`initial-delay-ms`)가 **ACTIVE 테넌트**를 돌며 1시간 지난 행을 지운다(`idx_analytics_query_run_created`). 따라서 SQL 원문은 최대 약 1시간 10분 남는다. 비활성·정지 테넌트의 행은 그 테넌트가 다시 ACTIVE 가 될 때까지 남는다(내보내기·조회는 만료 조건으로 막히고, 소유자 조회·RLS 로 제한).
  - PYTHON 출력 등급은 흐름 C 의 슬롯 롤 읽기 제한과 함께여야 실제 읽기와 일치한다(위 배포 모듈).
  - 지정 출력이 이미 입력과 같은(허용 목록 필요) 등급이면 상향이 없으므로 허용 목록을 좁히지 않는다 — 입력 목록에는 없고 출력 목록에만 있는 구성원이 출력을 볼 수 있다(대화형 SQL 의 rank 판정과 같은 성격).

### V137 PYTHON 등급별 읽기 롤 · 차트 설정 가림 · API 가져오기 이름 (WD-29·WD-31②④, 계획 2026-10-09 · 배포일은 배포 시점에 갱신)

- **번호:** V137(2026-10-10 main 위 rebase 시 확인 — main 최신 V136 `analytics_query_run` +1, 공통 결정 R7. 작성 당시 V138 이었다). **병합 직전 실제 main 의 마이그레이션 목록을 한 번 더 확인한다(V122 충돌 전례)** — 다르면 파일 이름과 이 절의 번호를 함께 고친다.
- **배포 결합:** 보안 흐름 A·B·C 를 한 번에 배포한다(api + web + ai-agent + **executor**). C 에서 반드시 함께 나가야 하는 조합은 다음과 같다.
  - **api + executor 동시 필수.**
    - 구 api + 신 executor: `readSlot` 이 없어 **모든 PYTHON 스텝이 422 로 실패**한다.
    - 신 api + 구 executor: `readSlot` 을 무시하고 테넌트 롤로 실행한다. 즉 우회가 그대로 남는다.
  - web 이 구버전이면 가려진 차트의 빌더가 `config:null` 에서 기본 설정으로 보이다가, 저장 시 config 를 보내 **기존 설정을 덮어쓸 수 있다**. web 도 함께 배포한다.
  - 등급 정의 변경·데이터셋 등급 변경의 **재동기화 이벤트 발행은 흐름 B 소유**다(C 는 리스너만 둔다). C 단독 상태(또는 B 보다 먼저 배포된 상태)에서는 이벤트가 오지 않으므로, 등급을 바꾼 직후 슬롯 롤의 GRANT 는 잠시 옛 값이다 — 그래도 **PYTHON 실행 직전(JIT) 동기화**가 실행마다 그 실행이 접속할 슬롯 롤의 GRANT 를 계산값에 맞추고(다른 슬롯은 건드리지 않는다), 기동 시·하루 1회(기본 03:20, `app.pipeline.python-read-sync.cron`) 전체 동기화가 드리프트를 회복하므로 실행 시점의 정합성은 지켜진다(2026-10-09 격리 라이브: 등급 하향 직후 슬롯 GRANT 0 → 다음 실행 직전 동기화가 반영).
- **마이그레이션 V137:** ACTIVE 테넌트마다 `pipeline_py_t{id}_s1..s10` LOGIN 롤(NOINHERIT, NOSUPERUSER·NOCREATEROLE 등), `CONNECT`, DB 한정 `search_path`, 직접 부여된 `public` 스키마 권한 회수, 데이터 스키마가 있으면 `USAGE`. 비밀번호는 임의값으로 만들고 같은 기동의 AFTER_MIGRATE 콜백이 `PIPELINE_ROLE_PASSWORD_SECRET` 파생값(HMAC, 메시지=롤 이름)으로 맞춘다. 테이블 SELECT 는 api 기동 시 동기화(`PythonReadGrantSync`)가 건다. 테이블 변경이 없으므로 jOOQ 재생성은 필요 없다.
  - 정지(SUSPENDED) 테넌트는 V137 이 롤을 만들지 않는다. **재개(정지→ACTIVE) 시 실행 롤과 슬롯 롤을 함께 보장**한다(감사 기록 뒤 마지막 단계, 실패하면 상태 변경이 롤백돼 재시도할 수 있다). `PIPELINE_ROLE_AUTO_PROVISION=false` 면 재개해도 만들지 않으므로 수동으로 만든다(그 테넌트의 PYTHON 은 "Python 읽기 롤이 준비되지 않았습니다" 로 실패).
- **사전 점검(소유자 롤로 실행: `docker exec <db> psql -U app -d smartfirehub`):**
  1. `select max(version::int) from flyway_schema_history` 가 135 인지(A·B·C 동시 배포 — V136·V137 이 한 기동에서 함께 적용된다. 이미 V136 만 나갔다면 136).
  2. `select rolsuper, rolcreaterole from pg_roles where rolname = 'app'` — 둘 중 하나가 `t` 여야 V137 이 롤을 만들 수 있다(V83·V111 선례). 둘 다 `f` 면 V137 이 실패하고 api 가 기동하지 않는다.
  3. 등급 상한: `SELECT tenant_id, count(*) FROM security_level GROUP BY 1 HAVING count(*) > 10` → 0행이어야 한다. 행이 있으면 11번째 이후 위치의 데이터셋은 PYTHON 에서 읽히지 않고, 그 자격자의 PYTHON 은 실패한다. 중단 후 상의한다.
  4. PYTHON 스텝 보유 파이프라인: `SELECT p.tenant_id, count(DISTINCT p.id) FROM pipeline p JOIN pipeline_step s ON s.pipeline_id = p.id WHERE s.script_type = 'PYTHON' GROUP BY 1`
  5. 허용 목록 등급 데이터셋: `SELECT d.tenant_id, l.name, count(*) FROM dataset d JOIN security_level l ON l.id = d.security_level_id WHERE l.allowlist_required GROUP BY 1, 2` — PYTHON 이 이 테이블을 읽고 있었다면 배포 후 실패한다.
  6. **스크립트의 직접 쓰기**: `SELECT s.tenant_id, s.pipeline_id, s.id FROM pipeline_step s WHERE s.script_type = 'PYTHON' AND s.script_content ~* '\m(insert|update|delete|copy|truncate|create|drop|alter)\M'` — 슬롯 롤은 쓰기 권한이 없어 배포 후 실패한다. 행마다 출력을 stdout JSON 으로 바꾸도록 안내한다(근사 검색이다 — 문자열 리터럴·주석도 걸린다).
  7. 테이블 소유자: `SELECT d.tenant_id, d.table_name, c.relowner::regrole FROM dataset d JOIN pg_namespace n ON n.nspname = CASE WHEN d.tenant_id = 1 THEN 'data' ELSE 'data_t' || d.tenant_id END JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = d.table_name WHERE c.relowner <> 'app_tenant'::regrole` → 0행이어야 한다. 동기화는 런타임 롤(`app_tenant`)로 GRANT/REVOKE 하므로 **소유자가 아닌 테이블(예: app 소유 옛 테이블)은 고치지 못한다**. 결과는 두 갈래다.
     - 과소권한(슬롯 롤에 SELECT 가 없어야 할 만큼 모자람): GRANT 가 경고만 내고 적용되지 않는다 → 그 테이블은 PYTHON 에서 읽히지 않는다(안전 쪽).
     - **과권한이 남은 경우**(누군가 손으로 그 슬롯 롤에 SELECT 를 줬거나 등급이 올라감): REVOKE 가 실패해 "회수 실패"로 기록되고, **그 슬롯 롤로 도는 실행만** "Python 읽기 권한을 회수하지 못한 데이터가 있어 실행을 중단했습니다." 로 거부된다(다른 슬롯은 영향 없음). 이 쿼리의 행은 배포 전에 소유자를 `app_tenant` 로 옮기거나(`ALTER TABLE … OWNER TO app_tenant`) 상의한다. 배포 후 api 로그에 `회수 실패 N개`(N>0)가 보이면 이 쿼리부터 본다.
  8. **슬롯 롤 접속 규칙(pg_hba)**: `SELECT line_number, type, database, user_name, auth_method FROM pg_hba_file_rules` — 새 롤 이름(`pipeline_py_t…`)이 api(로컬 경로)·executor 가 붙는 경로에서 허용되는지 본다(`all` 이거나 `pipeline_executor_t*` 가 허용되는 같은 규칙). 롤 이름을 나열한 규칙이면 새 이름이 빠져 있다. 막혀 있으면 배포 직후 **모든 PYTHON 스텝이 인증 실패**한다. 슈퍼유저가 아니면 이 뷰는 권한 없음으로 실패한다 — 그때는 DB 호스트에서 `pg_hba.conf` 를 직접 확인한다.
- **배포 후 확인:**
  - `SELECT count(*) FROM pg_roles WHERE rolname LIKE 'pipeline\_py\_t%'` = 10 × ACTIVE 테넌트 수.
  - `SELECT rolname FROM pg_roles WHERE rolname LIKE 'pipeline\_py\_t%' AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolinherit)` → 0행(슬롯 롤에 강한 속성이 없음).
  - api 로그에 `PYTHON 읽기 권한 동기화 완료(기동): 성공 N개 테넌트`(일부 실패면 `일부 실패(기동)` WARN — 실패 테넌트는 실행 직전·일 1회 동기화가 회복하지만 원인을 본다).
  - `SELECT r.rolname, count(*) FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE r.rolname LIKE 'pipeline\_py\_t1\_s%' AND a.privilege_type = 'SELECT' GROUP BY 1` (`information_schema.role_table_grants` 는 조회 롤이 grantor·grantee 가 아닌 권한을 숨기므로 카탈로그 ACL 을 직접 본다) — 높은 슬롯일수록 같거나 많다(공개 데이터셋이 없으면 s1 은 0행이 정상).
  - 공개 데이터셋을 읽는 PYTHON 스텝 하나를 실행해 성공하는지.
- **동작 변화:**
  - PYTHON 스크립트의 `DB_URL` 은 실행 주체(수동=실행자, 트리거=트리거 생성자) 등급 슬롯 롤이다. 등급 밖·허용 목록 등급 테이블 SELECT 는 `permission denied`. 쓰기 불가. 출력은 stdout JSON 으로만 적재한다.
  - **로컬(`app.executor.enabled=false`) 경로도 같다(R5)**: 스크립트는 슬롯 롤로 실행되고(`DB_URL` 은 `postgresql://슬롯롤:…@host:port/db` libpq URI), stdout JSON 을 **API 가** 실행기와 같은 규칙으로 적재한다 — 출력 지정 PYTHON 도 실패하지 않는다. 바뀐 점:
    - 로컬 REPLACE 에서 stdout 이 JSON 행이 아니면(적재 0행) **원본을 유지**한다(#685 규칙, 실행기 켠 경로와 동일). 예전 로컬 경로는 스크립트 전에 출력을 비워 빈 테이블이 남았다.
    - 비정상 종료 문구는 `Python 실행 실패(exit code N): <출력>`, 적재 실패 문구는 실행기 경로와 같은 `Python 실행 실패: Script succeeded but data insert failed: …`.
    - 알려진 차이(로컬 전용 경로): GEOMETRY 는 API 관례(GeoJSON, SRID 4326)라 WKT/EWKT 입력은 두 경로가 다르다. 시각의 저장 기준은 두 경로가 같다(아래 「수집한 시각의 저장 기준」).
  - 등급 추가는 10개까지(`SECURITY_LEVEL_LIMIT_EXCEEDED` 400).
  - **등급 정의를 바꾸면(추가·이름/정책 수정·삭제·순서 변경) 그 테넌트에서 실행 중인 PYTHON 스텝이 끊긴다**: 커밋 후 재동기화가 새 GRANT 를 커밋하기 전에 슬롯 롤(`pipeline_py_t{id}_s1..s10`) 세션을 소유자 롤(app) 연결로 `pg_terminate_backend` 한다 — 순서 변경·삭제·허용 목록 해제는 같은 슬롯 롤에 더 높은 등급 테이블을 GRANT 하므로, 옛 위치로 슬롯을 받은 스크립트가 다음 쿼리부터 자격 밖 등급을 읽는 것을 막는다. 스텝 오류는 "실행 중 보안 등급 구성이 바뀌어 Python 읽기 연결을 끊었습니다. 다시 실행하세요. — <원래 오류>". 이벤트가 무엇이 바뀌었는지 싣지 않아 이름만 바꿔도 끊는다(드문 관리 작업이라 수용). 데이터셋 하나의 등급 변경은 끊지 않는다(늘어나는 GRANT 는 이미 그 등급 자격이 있는 슬롯에만 가고, 줄어드는 GRANT 는 다음 쿼리부터 막힌다).
    - 런타임 롤 `app_tenant` 는 `pg_signal_backend` 멤버도 슬롯 롤 멤버도 아니라 끊을 수 없다(실측: 격리 DB·Testcontainers). 그래서 소유자 롤 풀로 끊는다 — 사전 점검 2 의 `rolsuper` 가 `f` 이고 `rolcreaterole` 만 `t` 면 PG16 의 CREATEROLE 부여는 INHERIT FALSE 라 app 도 끊지 못한다. 이때 등급 정의 변경 재동기화는 되돌려지고(로그 `PYTHON 슬롯 롤 세션 종료 실패`) 실행 직전·일 1회 동기화가 끊지 않고 반영하게 된다 — 배포 전 `rolsuper = t` 를 확인한다.
  - 차트 `config` 가림(저장 쿼리를 볼 수 없는 조회자에게 `config:null, configWithheld:true`, 빌더 편집 잠금), API 가져오기 기본 이름 `API Import #<id>`(기존 이름은 이관하지 않음).
  - 역할 편집의 `pipeline:python_execute` 안내 문구가 등급 범위 읽기로 바뀌었다.
- **알려진 한계:**
  - 위 "남은 이름 노출"·"PYTHON 입력 읽기" 항목(V133·V134 절).
  - 차트 `config` 가림은 **조회 시점의 저장 쿼리 판정**이다 — 작성자가 나중에 저장 쿼리 SQL 을 공개 데이터만 읽도록 바꾸면 옛 `config`(예전 컬럼명)는 더 이상 가려지지 않는다(작성자 자신의 변경이라 수용).
  - `config` 가 가려진 소유자가 차트 타입을 MAP 으로 바꾸는 PUT 은, 기존 `config` 에 `spatialColumn` 이 있는지에 따라 검증 성공/400 이 갈린다 — 1비트 노출이며 영향이 작아 수용.
  - 슬롯 GRANT 는 SELECT 만 본다 — 손으로 건 INSERT 등 비SELECT 권한은 동기화가 탐지·회수하지 않는다(GRANT 경로가 SELECT 만 주므로 제품 경로로는 생기지 않는다). 또한 PUBLIC 대상 GRANT(`GRANT SELECT … TO PUBLIC`)는 탐지하지 않는다(동기화는 슬롯 롤 대상 ACL 만 본다). 뷰·구체화 뷰·외부 테이블에 슬롯 롤로 건 SELECT 는 동기화가 회수한다 — 뷰는 소유자 권한으로 바닥 테이블을 읽어 등급 경계를 우회하므로, 데이터셋 행이 뷰 이름을 가리켜도 슬롯 롤에는 주지 않는다(CR5). 단 뷰 소유자가 `app_tenant` 가 아니면(사전 점검 7 과 같은 이유) 회수가 실패해 그 슬롯 실행이 거부된다.
  - 세션 끊기의 남은 창(ms~초): ① 등급 변경 커밋과 재동기화가 잠금을 잡는 사이 다른 동기화(실행 직전·일 1회)가 새 GRANT 를 먼저 커밋하면 그 사이 실행 중 세션이 넓어진 권한으로 쿼리할 수 있다(재동기화가 곧 끊는다). ② 실행 직전 동기화가 옛 순서로 슬롯을 정한 뒤 스크립트가 DB 에 붙기 전에 등급 정의가 바뀌면, 끊기 뒤에 붙은 세션은 끊기지 않고 새 경계의 슬롯 권한으로 돈다. 둘 다 등급 정의 변경과 실행 시작이 거의 동시에 겹칠 때뿐이다.
- **롤백:** api·executor 를 **함께** 되돌린다(한쪽만 되돌리면 위 결합 문제). V137 롤은 남겨도 무해하다(구 코드는 쓰지 않는다). 지우려면 롤마다 `REVOKE ALL ON DATABASE … FROM r; DROP OWNED BY r; DROP ROLE r` 를 실행한다.
- **번호:** 다음 신규 마이그레이션 = V138(위 재확인 결과에 맞춰 함께 고친다).

### V142 데이터셋 이름 유일 범위 = 볼 수 있는 데이터셋 (WD-155, 계획 2026-10-22 · 배포일은 배포 시점에 갱신)
- 무엇이 바뀌나: 데이터셋 이름 중복 검사를 조회자가 **볼 수 있는** 데이터셋 안에서만 한다(생성·복제·이름 변경). 볼 수 없는(상위 등급) 데이터셋과 같은 이름으로 만들거나 바꿀 수 있다 — 이름을 맞혀 보는 것으로 숨긴 데이터셋의 존재를 알 수 없게 하려는 것(WD-35·스펙 §2.5).
- 마이그레이션 V142: `idx_dataset_name (tenant_id, name)` 을 **유일 인덱스에서 일반 인덱스로** 바꾼다. 그래서 같은 이름 데이터셋이 등급별로 둘 이상 있을 수 있다 — 관리자(모든 등급 열람)에게는 같은 이름이 둘 보일 수 있다(결정에서 수용).
- 테이블명(`idx_dataset_table_name (tenant_id, table_name)`)은 그대로 유일하다. 충돌 문구만 「이 테이블명은 사용할 수 없습니다 — 다른 이름을 입력하세요」로 일반화했다(위 「남은 이름 노출」).
- 배포: **api 단독**. 사전 점검 없음(인덱스를 느슨하게 할 뿐 기존 행은 그대로 통과).
- 롤백: 이미지만 되돌린다. **DB 는 되돌리지 않는다** — 배포 뒤 같은 이름이 생기면 유일 인덱스를 다시 만들 수 없다. 구 코드는 이름 중복 검사를 테넌트 전체로 하므로 새 중복을 만들지는 않는다.

### V159 PYTHON 읽기 미확인 표식 DB화 — 소유자 계정 통계 열람 권한 (WD-701 4차·WD-713)
- 무엇이 바뀌나: PYTHON 읽기 슬롯의 "세션 끊기 미확인" 표식이 데이터 저장소 표 `public.python_read_unconfirmed_slot` 으로 옮겨 갔다(플랫폼 V159 / 분리 설치 데이터 저장소 V2). 실행 준비는 SECURITY DEFINER 함수 `public.fh_python_read_sessions_before(text[], timestamptz[])` 로 **표식 전에 시작한** 슬롯 세션 수를 센다 — 런타임 롤(`app_tenant`)에게는 남의 세션 `backend_start` 가 NULL 로 보여서(실측) 함수 소유자 권한으로 센다.
- **사전 점검(필수) — 함수 소유자 계정의 통계 열람 권한.** 함수 소유자는 마이그레이션을 돌린 계정이다: PG 설치본은 `spring.flyway.user`, 분리 설치(Tibero 플랫폼)는 데이터 저장소 소유자 `firehub.data-store.postgres.owner-username`(`DATA_STORE_PG_OWNER_USERNAME`). 이 계정이 **superuser 도 아니고 `pg_read_all_stats` 권한도 없으면** 함수 안에서도 `backend_start` 가 NULL 로 보여 모든 슬롯 세션이 "표식 전" 으로 세진다 → 표식이 달린 슬롯의 PYTHON 실행이 세션이 하나라도 있는 동안 계속 "Python 읽기 권한을 준비하지 못해 실행을 중단했습니다." 로 거부된다(fail-closed 장애 — 보안 공백은 아니다).
  - 배포 **전**(함수가 아직 없다) — 그 계정으로 접속해서, 또는 이름을 넣어:
    ```sql
    -- 그 계정으로 접속한 경우
    SELECT current_user, rolsuper, pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS read_all_stats
    FROM pg_roles WHERE rolname = current_user;
    -- 다른 계정에서 이름으로
    SELECT rolname, rolsuper, pg_has_role(oid, 'pg_read_all_stats', 'USAGE') AS read_all_stats
    FROM pg_roles WHERE rolname = '<flyway 또는 owner-username 계정>';
    ```
  - 배포 **후**(실제 소유자를 본다 — 설정 이름이 아니라):
    ```sql
    SELECT r.rolname, r.rolsuper, pg_has_role(r.oid, 'pg_read_all_stats', 'USAGE') AS read_all_stats
    FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
    WHERE p.oid = to_regprocedure('public.fh_python_read_sessions_before(text[], timestamptz[])');
    ```
  - 판정: `rolsuper = t` 이거나 `read_all_stats = t` 면 통과. `MEMBER` 가 아니라 `USAGE` 로 본다 — PG16 이상에서 `INHERIT FALSE` 로 받은 멤버십(예: CREATEROLE 자동 부여)은 멤버여도 권한을 쓰지 못한다(V137 절의 같은 함정).
  - 조치: `GRANT pg_read_all_stats TO <계정>;` (PG16 이상은 `GRANT pg_read_all_stats TO <계정> WITH INHERIT TRUE;` — 계정이 `NOINHERIT` 면 `ALTER ROLE <계정> INHERIT` 도 필요). 함수는 SECURITY DEFINER 라 GRANT **즉시** 정상이 된다(재기동 불필요). 기동 경고만 다음 기동부터 사라진다.
- **세션 끊기 계정(같은 계정인지 확인).** 실제로 세션을 끊는 소유자 풀은 `firehub.data-store.postgres.owner-username`(기본값 `${spring.flyway.user}`)이다. 이 계정은 끊기 위해 superuser 또는 `pg_signal_backend` 권한이 필요하고(V137 절), **통계 열람 권한도** 있어야 한다 — 없으면 끊기 질의의 `backend_start is null` 분기로 표식 뒤에 시작한 정상 세션까지 슬롯 세션을 모두 끊는다(과도한 끊기 — 가용성 문제, 보안 공백 아님). 기본 설정이면 함수 소유자와 같은 계정이라 위 점검 하나로 끝난다. 두 값을 따로 설정했다면 이 계정도 위 "배포 전" 쿼리로 본다.
- **기동 자가 점검:** api 는 기동 때(ApplicationReady) 위 "배포 후" 쿼리로 함수 소유자를 보고, 통과하지 못하면 WARN 한 줄을 남긴다 — `PYTHON 읽기 세션 수 함수(public.fh_python_read_sessions_before(text[], timestamptz[]))의 소유자 롤 <롤> 가 superuser 도 pg_read_all_stats 권한 보유자도 아니다 — … 조치: GRANT pg_read_all_stats TO <롤> …`. 점검 질의가 실패해도 `… 점검하지 못했다(기동은 계속)` WARN 만 남기고 기동은 막지 않는다. 배포 후 api 로그에서 이 두 문구가 없는지 본다.
- **표식이 끝내 남을 때 보는 로그(WD-713):**
  - `PYTHON 실행 준비 거부 — 미확인 표식 슬롯의 세션을 정리하지 못했다: <사유>(tenant= slot= 표식=[종류@시각#번호] 기준시각=)` (WARN, 거부된 실행마다 한 줄). 표식 뒤에 시작한 세션도 계속 남는 것처럼 보이면 위 소유자 권한부터 본다.
  - `등급 정의 변경(kind=…) 뒤 PYTHON 읽기 전체 동기화를 끝내 하지 못하고 버렸다 — … REDEFINED·REDEFINED_APPLIED … (tenant= slots=1~10)` (ERROR). 그 표식은 다음 등급 정의 변경 동기화만 지운다 — 원인을 해소한 뒤 등급 정의를 다시 저장한다. 그 전까지 일반 동기화(일 1회 포함)는 표식 슬롯을 넓히지 않는다(실행 준비는 계속 넓히므로 PYTHON 실행은 된다).
  - `PYTHON 슬롯 미확인 표식을 데이터 저장소에 끝내 쓰지 못했다(…) — 이 인스턴스 메모리 표식만 남아 … (tenant= slots= kind=)` (ERROR). 그 표식은 이 인스턴스만 본다(재기동하면 사라진다) — 데이터 저장소 연결을 확인한다.
- 배포: api 단독(V159 는 표·함수·GRANT 만 만든다). 롤백: 이미지만 되돌린다 — 표·함수는 남겨도 무해하다(구 코드는 쓰지 않는다).

### V166 운영자 없는 기존 설치본 SUPER_ADMIN 보정 (WD-757)
- 무엇이 바뀌나: `platform_user_role` 이 **비어 있는 설치본에서만**, 기본 워크스페이스(테넌트 id=1)의 테넌트 역할 ADMIN 보유자 중 계정 활성(`"user".is_active`)·멤버십 활성(`membership.status='ACTIVE'`)인 사람 가운데 **가장 먼저 만든 한 명**(`created_at`, 같으면 id 작은 쪽)에게 플랫폼 SUPER_ADMIN 을 준다. 공개 가입이 닫혀 첫 가입(WD-748)·첫 운영자 만들기(WD-749)에 닿지 않던 설치본에 운영자 콘솔 계정을 만들어 주려는 것이다. ADMIN 전원이 아니라 한 명만 — 다른 운영자는 콘솔에서 추가한다.
- 운영자가 한 명이라도 있으면(V82 승격·WD-748/749 로 생긴 설치본 포함) 아무것도 하지 않는다. 대상이 없거나 SUPER_ADMIN 시드가 없어도 실패하지 않고 넘어간다. PG·Tibero 같은 번호(V166) 두 벌.
- 배포: api 단독. 롤백: 이미지만 되돌린다 — 준 역할은 남는다(지우려면 아래 쿼리).
- 배포 후 누가 받았는지 확인(**소유자 계정으로**):
  ```sql
  -- PG (docker exec <db> psql -U app -d smartfirehub)
  SELECT u.id, u.username, u.name, u.created_at
  FROM platform_user_role pur
  JOIN platform_role pr ON pr.id = pur.platform_role_id AND pr.name = 'SUPER_ADMIN'
  JOIN "user" u ON u.id = pur.user_id;
  -- Tibero (소유자 스키마로 접속)
  SELECT u.id, u.username, u.name, u.created_at
  FROM platform_user_role pur
  JOIN platform_role pr ON pr.id = pur.platform_role_id AND pr.name = 'SUPER_ADMIN'
  JOIN "USER" u ON u.id = pur.user_id;
  ```
  0행이면 대상(기본 워크스페이스의 활성 ADMIN)이 없었던 것이다 — 아래처럼 직접 넣는다.
- 다른 사람이 운영자여야 하면: 그 사람을 넣고(콘솔에 들어갈 수 있으면 콘솔의 운영자 추가로 해도 된다), 필요하면 자동으로 받은 사람을 뺀다. 두 DB 모두 같은 SQL(Tibero 는 끝에 `COMMIT;`).
  ```sql
  INSERT INTO platform_user_role (user_id, platform_role_id)
  SELECT <새 운영자 user id>, id FROM platform_role WHERE name = 'SUPER_ADMIN';
  DELETE FROM platform_user_role
  WHERE user_id = <자동으로 받은 user id>
    AND platform_role_id = (SELECT id FROM platform_role WHERE name = 'SUPER_ADMIN');
  ```
  운영자를 0명으로 만들지 않는다 — 콘솔에 들어갈 계정이 없어진다(V166 은 다시 돌지 않는다).

### 수집한 시각의 저장 기준 = 한국 시간 (WD-2066, 마이그레이션 없음)

- **공통 규칙:** API 호출·Python·AI 분류 단계가 `TIMESTAMP` 컬럼에 넣는 값 중 시간대가 붙은 것(`…+09:00`, `…Z`)은 한국 시간(Asia/Seoul) 벽시계로 바꿔 시간대 없이 저장한다. 시간대가 없는 값은 적힌 그대로다(AI 분류가 숫자(epoch)로 돌려준 시각만 예외로 api 서버 시간대를 따른다). Python 실행기를 켠 경로와 로컬 경로가 같고, JVM·DB 세션 시간대와 무관하다. 데이터셋 행 검색의 시각 필터도 같은 기준으로 비교한다. 시스템 컬럼(`created_at`·`_updated_at`)은 이 규칙의 대상이 아니다.
- **api·db-executor·executor 를 함께 배포한다.** 변환이 세 앱에 나뉘어 있어, 하나라도 구버전이면 같은 원본 시각이 수집 경로에 따라 9시간 다르게 저장된다. AI 에이전트의 기간 조건 예시도 이 기준이므로 ai-agent 도 같이 올린다.
- **배포 전후 값이 섞인다.** 이미 저장된 값은 바꾸지 않는다. 배포 전에 시간대 붙은 값을 받은 컬럼은 UTC 벽시계(AI 분류는 시간대만 버린 적힌 시각)라, 추가(APPEND) 방식으로 쌓는 데이터셋은 배포 시점을 경계로 9시간 다른 값이 함께 남는다. 전체를 바꾸는(REPLACE) 단계는 다시 실행하면 맞춰진다. 시각을 돌려받는 AI 분류 단계는 배포 뒤 첫 실행에서 옛 캐시를 쓰지 않고 전부 다시 분류한다(그만큼 AI 사용량이 든다). 추가 방식은 원본을 다시 수집하거나, 배포 전 행만 골라 9시간을 더할지 데이터셋마다 정한다.

### opencode baseURL 사설망 점검 (이슈 #698)

#693 의 SSRF 가드는 **저장 시점**에만 baseURL 을 검사한다. 그 가드가 생기기 전에 저장된 행에는
사설망 주소가 그대로 남아 있을 수 있다.

**코드 쪽은 닫혀 있다** — ai-agent 가 opencode CLI 를 띄우기 직전에 `assertSafeCompletionTarget`
으로 baseURL 을 다시 검사한다(`agent-opencode.ts`). 저장 시점과 무관하게 모든 행이 사용 시점에
검사되므로, 옛 행이 남아 있어도 실제로 사설망에 나가지는 않는다. 분류 경로는 그 전부터 같은
가드를 쓰고 있었다.

**그래도 어떤 행이 그런 상태인지는 알아야 한다** — 가드에 걸리는 테넌트는 채팅이 오류로
끝나므로, 배포 후 다음 질의로 대상을 찾아 관리자에게 정정 안내한다.

```sql
-- 테넌트 평면
SELECT tenant_id,
       value::jsonb -> 'payload' ->> 'providerId' AS provider_id,
       value::jsonb -> 'payload' ->> 'baseUrl'    AS base_url
  FROM tenant_settings
 WHERE key = 'ai.credential'
   AND value::jsonb ->> 'agentType' = 'opencode'
 ORDER BY tenant_id;

-- 플랫폼 평면
SELECT value::jsonb -> 'payload' ->> 'baseUrl' AS base_url
  FROM system_settings
 WHERE key = 'ai.credential'
   AND value::jsonb ->> 'agentType' = 'opencode';
```

`https` 가 아니거나, 포트가 443/8443 이 아니거나, 호스트가 사설 대역(루프백, 10/172.16/192.168,
169.254, 100.64/10, fc00::/7, 0.0.0.0/8)으로 해석되면 그 행은 이제 **차단된다**. 해당 테넌트에
정상 URL 로 다시 저장하도록 안내한다.

> 기동 시 자동 스캔은 **만들지 않았다**(판단 근거). `tenant_settings` 는 RLS 로 테넌트별로
> 격리돼 있어 전 테넌트를 훑으려면 RLS 를 우회하는 데이터소스를 애플리케이션 코드에 새로
> 노출해야 한다 — 경고 로그 하나를 얻자고 열기에는 그 문이 너무 크다. 사용 시점 가드가 실제
> 차단을 이미 담당하므로, 남은 것은 위 질의로 충분한 **가시성** 문제다.

### 외부 저장소 executor 연결 (WD-75, 마이그레이션 없음)

executor 는 실행 요청 앞단에서 api 의 테넌트 저장소 기술자(`GET /internal/executor/tenants/{id}/data-store`)로 백엔드를 정한다. 성공 결과만 캐시한다 — PG 기술자는 프로세스 수명 동안 만료 없이(테넌트 백엔드는 생성 후 바뀌지 않는다), Tibero 기술자는 60초(비밀번호 회전 대비). 실패는 캐시하지 않는다. 그래서 PG 테넌트는 워커 프로세스(uvicorn 4개)마다 테넌트별 첫 실행 때만 api 를 부르고, 그 뒤로는 api 재기동·과부하와 무관하게 돈다. 이번 단계에서 Tibero 테넌트는 네 실행 라우트(query/sql/api-call/python) 모두 `success=false` + 한국어 오류를 돌려주며, 실제 Tibero 실행은 후속 이슈(WD-76~78)다. PG 테넌트의 실행 경로는 그대로다.

- **배포 순서**: api → executor 순서로(또는 함께) 배포한다. 새 executor 와 옛 api 가 붙으면 기술자 엔드포인트가 없어 모든 실행이 "api 를 먼저 배포하세요" 오류로 실패한다(PG 로 폴백하지 않는다 — fail-closed).
- **`EXECUTOR_API_BASE_URL`**: executor 가 api 를 찾는 주소. 기본값은 `http://api:8080` 이다 — compose 서비스명과 k8s Service 이름(`~/k8s/smart-fire-hub` 의 `api`, 포트 8080)이 모두 `api:8080` 이라 값이 없어도 동작한다(api 가 executor 를 `http://executor:8000` 으로 부르는 것과 같은 관례). api 서비스명·포트가 다른 환경에서만 명시한다. 주소가 틀리면 기술자 조회가 실패하고, 실패는 캐시하지 않으므로 PG 테넌트를 포함한 **모든 실행이 매번 실패한다**(PG 로 폴백하지 않는다). executor 는 이 값이 명시되지 않았으면 기동 로그에 WARNING 을 한 번 남긴다 — 서비스명이 기본과 같으면 무시해도 된다. 로컬 개발(api 5010)은 `EXECUTOR_API_BASE_URL=http://localhost:5010` 으로 덮어쓴다.
- **토큰(WD-77 2단계에서 분리)**: Python executor 의 토큰(api `EXECUTOR_INTERNAL_TOKEN` = executor `EXECUTOR_INTERNAL_SERVICE_TOKEN`)은 기술자 엔드포인트에서 **backend·tenantId 만** 받는다(Tibero 여도 접속 정보·비밀번호 없음). 전체 기술자(OWNER·RO)는 db-executor 토큰(`DB_EXECUTOR_INTERNAL_TOKEN`)만 받는다. 두 값이 같으면 api 가 기동하지 않는다. PG 쪽 설정(`EXECUTOR_INTERNAL_TOKEN`·`EXECUTOR_INTERNAL_SERVICE_TOKEN`)은 그대로다.
  - db-executor 토큰이 비어 있거나 기본값(`dev-db-executor-token` 등)이면 api 가 전체 기술자 조회를 503 `EXECUTOR_TOKEN_NOT_CONFIGURED` 로 거부한다. PG 테넌트는 영향 없다.
  - 운영 Helm 차트(`~/k8s/smart-fire-hub`)에 새 비밀값(`DB_EXECUTOR_INTERNAL_TOKEN`·`DB_EXECUTOR_LOAD_TOKEN`·`DB_EXECUTOR_SCRIPT_TOKEN_KEY`)을 추가하는 일은 3웨이브 작업이다.
  - `app.executor.allow-default-token=true` 는 로컬·테스트 프로파일 전용이며 운영에서 켜지 않는다.
- **노출 확인**: Ingress·nginx 가 `/internal/**` 를 외부에 노출하지 않는지 확인한다(평문 비밀번호를 내는 경로다. web·admin nginx 는 `/api/` 만 프록시한다).
- **ODBC 제거**: Python executor 는 더 이상 Tibero ODBC 드라이버·`pyodbc` 를 쓰지 않는다(이미지에 포함되지 않는다). Tibero 는 db-executor 로만 접근한다.
- **롤백**: 이미지만 되돌린다. 마이그레이션은 없다.

### Tibero DB 실행기 (WD-77, 마이그레이션 없음)

Tibero 테넌트의 파이프라인 SQL 단계는 api 가 새 서비스 `db-executor`(`apps/firehub-db-executor`, Spring Boot, 포트 8090)로 보낸다. db-executor 는 Tibero JDBC 로 직접 실행하고, 테넌트 저장소 기술자는 api 에서 조회한다. 포트는 외부에 공개하지 않는다(api 만 내부망으로 호출).

- **배포 순서**: **api 먼저, 그다음 db-executor.** api 가 `DB_EXECUTOR_BASE_URL`(기본 `http://db-executor:8090`)로 db-executor 를 부르고, db-executor 는 시작 후 api 의 기술자 엔드포인트를 쓴다. 새 db-executor 는 기술자를 `?include=ro,slots`(읽기 전용 계정 + 스크립트 슬롯 계정 S1..S10)로 조회하는데, 이 값을 아는 것은 새 api 뿐이다 — 옛 api 는 `include` 가 정확히 `ro` 일 때만 읽기 전용 계정을 실으므로 `ro,slots` 에는 읽기 전용·슬롯 계정을 모두 싣지 않아 분석 조회와 Python 단계의 `genia_db` 조회가 실패한다. 그래서 새 api 가 먼저 떠 있어야 한다.
- **토큰(필수, 범위별 3종)**: `DB_EXECUTOR_INTERNAL_TOKEN`(api ↔ db-executor 전 창구·기술자 조회, api 와 db-executor 가 같은 값), `DB_EXECUTOR_LOAD_TOKEN`(Python executor 의 `EXECUTOR_DB_EXECUTOR_LOAD_TOKEN` 과 같은 값, `/execute/load` 만 허용), `DB_EXECUTOR_SCRIPT_TOKEN_KEY`(스크립트 1회용 토큰 서명 키 — 지금 쓰인다: Tibero Python 단계마다 api 가 이 키로 슬롯 조회 토큰을 서명하고 db-executor 가 같은 키로 검증한다, WD-78). 서명 키는 **32바이트 이상 임의 값**이고 **api 와 db-executor 에 같은 값**을 넣는다 — db-executor 는 32바이트보다 짧으면 기동하지 않고, api 는 짧은 키로 토큰을 발급하지 않는다. 두 쪽 값이 다르면 스크립트 조회가 모두 401 이 된다. 새 비밀값이라 `docker-compose.prod.yml` 은 `${VAR:?… is required}` 로 필수 처리하고 `.env.example` 은 세 값을 비워 둔다(예: `openssl rand -base64 48` 로 만든다). 내부 토큰은 Python executor 토큰(`EXECUTOR_INTERNAL_TOKEN`)과 **달라야** 하고, 적재 토큰은 내부 토큰과 달라야 한다(같으면 기동 실패). 알려진 기본값이나 `change-me` 로 시작하는 예시 값이면 db-executor 는 기동하지 않고 api 는 Tibero 기술자 조회를 503 으로 거부한다.
- **환경 변수**: db-executor 는 `DB_EXECUTOR_API_BASE_URL`(기본 `http://api:8080`), api 는 `DB_EXECUTOR_BASE_URL`(기본 `http://db-executor:8090`). 서비스명·포트가 기본과 같으면 명시하지 않아도 된다.
- **JDBC jar(저장소에 포함)**: api·db-executor 두 Dockerfile 모두 `COPY libs/ libs/` 를 하고, gradle 이 `libs/tibero*.jar` 를 classpath 에 얹는다. 공식 jar `tibero7-jdbc-17.jar`(Tibero 7.2, JDK 17용)를 아래 두 폴더에 커밋해 두었으므로, 저장소를 받은 어느 컴퓨터에서 빌드해도 이미지에 드라이버가 들어간다.
  - `apps/firehub-api/libs/tibero7-jdbc-17.jar`
  - `apps/firehub-db-executor/libs/tibero7-jdbc-17.jar`
  - Maven Central 에 없는 드라이버라 저장소에 둔다. `.gitignore` 는 `libs/tibero*.jar` 만 예외로 추적한다 — 드라이버를 바꿀 때는 두 폴더를 같은 파일로 함께 바꾼다.
- **이미지 확인**: 빌드한 이미지에 jar 가 들어갔는지 본다. 이미지의 jar 는 `/app/app.jar` 이고 안쪽 `BOOT-INF/lib/` 에 있어야 한다.

  ```bash
  docker create --name chk <이미지>
  docker cp chk:/app/app.jar /tmp/chk-app.jar && docker rm chk
  unzip -l /tmp/chk-app.jar | grep -i 'BOOT-INF/lib/tibero'     # 한 줄 나와야 정상
  ```
  - 한 줄도 안 나오면 빌드 머신의 `libs/` 가 비어 있었던 것이다. api 는 `app.data-store.tibero-enabled=true` 일 때 기동 로그에 ERROR 「Tibero 저장소가 켜져 있지만 JDBC 드라이버(...)가 없습니다」를 1회 남기고(기동은 계속), db-executor 는 health 가 DOWN 이다.
- **health**: db-executor 의 `/actuator/health` **정확한 경로**만 열려 있다. `/actuator/health/liveness` 같은 하위 경로는 설계상 401 이므로 probe·healthcheck 는 반드시 `/actuator/health` 를 쓴다. `DOWN` 은 Tibero 드라이버 누락(또는 내부 점검 실패)을 뜻한다 — jar 를 넣고 이미지를 다시 빌드한다.
- **deploy.sh**: `./scripts/deploy.sh db-executor` 가 `apps/firehub-db-executor/` 를 빌드·push(`$REGISTRY/db-executor:latest`)한다. 운영 compose(`~/prod`)에도 같은 이름의 서비스가 있어야 재기동된다. `all` 에는 포함하지 않는다(개별 배포).
- **k8s**: 운영 Helm 차트(`~/k8s/smart-fire-hub`, 이 저장소 밖)에 db-executor **Deployment + Service(`db-executor:8090`)** 를 추가하고, api 에 환경 변수 `DB_EXECUTOR_BASE_URL` 을 준다. readiness/liveness probe 경로는 정확히 `/actuator/health` 이다. **차트 수정은 사용자 승인 후에** 한다(이 작업에서는 읽지도 고치지도 않았다). 차트에 db-executor 가 없으면 Tibero 테넌트 SQL 단계는 접속 오류로 실패한다.
- **롤백**: 이미지만 되돌린다. 마이그레이션은 없다.

### MySQL 데이터 저장소 켜기 (WD-82·WD-1516, 마이그레이션 없음)

MySQL 을 데이터 저장소로 고른 테넌트의 파이프라인 SQL·Python·API 호출 스텝은 Tibero 와 같은 길(api → `db-executor` → MySQL JDBC, 적재는 Python executor → db-executor `/execute/load`)로 돈다. 코드는 이미 이미지에 들어 있고, 새 테넌트에서 MySQL 을 고르는 것만 기능 플래그가 막고 있다(기본 꺼짐). 이 절은 그 플래그를 켜는 순서다. 플래그를 켜는 일 자체에는 DB 마이그레이션도, 새 비밀값도 없다.

- **전제(MySQL 서버·계정)**:
  - MySQL **8.4**(또는 **8.0.30 이상** — 슬롯 계정 권한 회수가 `REVOKE IF EXISTS … IGNORE UNKNOWN USER` 를 쓴다). `lower_case_table_names=0`(리눅스 기본값 — 표·데이터베이스 이름의 대소문자를 구분한다고 가정하고 SQL 판정기가 식별자를 그대로 비교한다), 문자셋 `utf8mb4`(표는 `utf8mb4_0900_bin` 으로 만들어진다).
  - 테넌트를 만들 때 넣는 DBA 계정이 `MysqlAccountPlan.REQUIRED_DBA_PRIVILEGES`(`CREATE USER` + 소유 데이터베이스 권한 묶음 — `ALTER`·`CREATE`·`DROP`·`SELECT`·`INSERT`·`DELETE`·`INDEX`·`EXECUTE`·`CREATE TEMPORARY TABLES` 등 — 을 **전역으로**) **와 `GRANT OPTION`** 을 가져야 한다. 관리형 MySQL 처럼 역할로 권한을 주는 경우도 연결 시험이 역할을 펼쳐 판정한다. 정확한 목록은 코드가 기준이다 — `apps/firehub-api/src/main/java/com/smartfirehub/dataset/storage/mysql/MysqlAccountPlan.java` 의 `REQUIRED_DBA_PRIVILEGES`.
  - **네트워크**: api 와 db-executor 두 곳에서 MySQL 호스트(기본 포트 3306)로 가는 경로를 연다. api 는 계정·스키마 프로비저닝(DBA 계정)과 데이터셋 접근에, db-executor 는 파이프라인 스텝 실행·적재에 접속한다.
  - **트랜잭션 격리**: 쓰기 연결은 코드가 `REPEATABLE READ` 로 고정한다(db-executor 소유 풀의 Hikari `transactionIsolation`, api 소유 풀·DDL 직결 커넥션의 `setTransactionIsolation`) — 서버 기본(`transaction_isolation`)이 `READ COMMITTED` 로 바뀌어 있어도 이 연결들은 `REPEATABLE-READ` 다. 이것이 빈 출력에 겹친 REPLACE 의 안전 근거다(두 실행의 INSERT 가 gap 잠금으로 서로 교착해 한쪽이 1213 으로 롤백되고 `OUTPUT_BUSY` 안내로 나간다). 격리 수준을 코드 밖에서 풀면(예: 프록시·서버가 세션 설정을 덮어쓰는 구성) 같은 출력에 겹친 REPLACE 가 행을 두 벌 쌓고도 둘 다 성공으로 끝날 수 있으니 그런 구성은 쓰지 않는다.
  - **DBA 역할 펼침**: DBA 계정의 권한을 역할로 주는 경우 그 역할은 **default role**(`SET DEFAULT ROLE` 또는 `activate_all_roles_on_login=ON`)이어야 한다 — 연결 시험은 새 세션의 `CURRENT_ROLE()` 로 활성 역할을 읽어 `SHOW GRANTS … USING` 으로 펼치므로, 로그인 때 활성화되지 않는 역할의 권한은 「부족」으로 보고된다(`MysqlBackendDialect#activeRoles`).
- **배포 순서**: **api → db-executor → executor** 순서로 새 이미지를 올린다. 새 db-executor 는 기술자를 `?include=ro,slots` 로 조회하는데 옛 api 는 이를 모르고, executor 도 새 api 의 기술자 응답을 전제하므로 api 가 먼저 떠 있어야 한다. 그다음 db-executor 의 `/actuator/health` 가 `UP` 이고 그 안의 `mysqlDriver` 항목이 `UP` 인지 본다(`DOWN` 이면 이미지에 MySQL 드라이버가 빠진 것 — 이미지를 다시 빌드한다). probe·healthcheck 는 위 Tibero 절과 같이 정확한 경로 `/actuator/health` 만 쓴다.
- **켜기**: **api 에만** 환경 변수 `DATA_STORE_MYSQL_ENABLED=true` 를 넣고 api 를 재기동한다(Spring 속성으로는 `app.data-store.mysql-enabled=true`, `application.yml` 의 `app.data-store` 아래, 기본 `false`). db-executor·executor 에는 이 플래그가 없다. 확인:
  1. 관리자 콘솔의 테넌트 생성 폼에서 데이터 저장소 선택지의 「MySQL」 옆에 「(준비 중)」이 **없어야** 한다(꺼져 있으면 붙고 선택할 수 없다 — 서버는 400 `DATA_STORE_BACKEND_UNAVAILABLE`).
  2. **시험 테넌트**를 MySQL 저장소로 만든다(연결 시험 통과 확인). 거기서 파이프라인 SQL 스텝, Python 스텝, API 호출 스텝을 한 번씩 돌려 모두 성공하는지 본다.
- **Helm 조치**(운영 Helm 차트 `~/k8s/smart-fire-hub` 는 이 저장소 밖이다. **차트는 이 저장소에서 바꾸지 않았고**, 차트 수정은 사용자 승인 후에 한다. 아래는 사람이 할 조치다):
  - api Deployment 의 env 에 `DATA_STORE_MYSQL_ENABLED` 를 values 로 넣는다(values 키 이름은 차트의 기존 api env 항목 방식을 따른다).
  - db-executor 파드에서 MySQL 호스트:3306 으로 나가는 egress(NetworkPolicy·방화벽)가 열려 있는지 확인한다. api 파드도 같다.
  - executor 의 `EXECUTOR_DB_EXECUTOR_LOAD_TOKEN` 은 Tibero 용으로 이미 정한 값(`DB_EXECUTOR_LOAD_TOKEN`)과 **같다** — MySQL 용 새 비밀값은 없다.
  - **docker-compose 운영**: `docker-compose.prod.yml` 의 api `environment:` 에는 `DATA_STORE_*` 변수가 전달되지 않는다(`.env` 는 `${...}` 치환용이라 컨테이너로 들어가지 않는다). 켜려면 운영 compose(`~/prod`)의 api `environment:` 에 `DATA_STORE_MYSQL_ENABLED: "true"` 를 직접 넣는다. 이 저장소의 `docker-compose.prod.yml` 은 바꾸지 않았다.
- **되돌리기**: 플래그를 끄고(`DATA_STORE_MYSQL_ENABLED` 제거 또는 `false`) api 를 재기동하면 **새 MySQL 테넌트 만들기·연결 시험만** 막힌다. 이미 만든 MySQL 테넌트는 플래그와 무관하게 계속 돌고 데이터도 그대로다. 이미지를 되돌리는 법은 위 Tibero 절과 같다(이미지만 되돌린다, 마이그레이션 없음).
- **알려진 한계**(MySQL 파이프라인 — 동작은 안전하고 안내 문구가 나온다):
  - **증분 실행 미지원**: SQL 에 `{{last_run_at}}` 를 쓰는 스텝은 MySQL 테넌트에서 저장이 거부된다(진행 중 트랜잭션의 시작 시각을 안전하게 읽을 방법이 없어 늦게 커밋된 행을 놓칠 수 있다). 전체를 읽는 SQL 로 바꿔 쓴다.
  - **열이 바뀐 TEMP 재생성 422**: 출력 없는 SELECT 스텝의 TEMP 는 열 구성이 바뀌면 보관·재생성을 하지 않고 422 로 안내한다 — 기존 TEMP 데이터셋을 지운 뒤 다시 실행한다.
  - **읽을 표가 없는 Python 슬롯**: 읽기 권한이 하나도 없는 슬롯 계정은 연결 단계에서 1044(접근 거부)로 실패하고, 슬롯 풀의 연결 대기 상한(3초)이 지나서야 접근 거부 안내로 돌아온다 — 그동안 Python 스텝의 조회가 멈춘 것처럼 보인다.
  - **Python 실행 시작 비용**: 실행마다 슬롯 권한을 맞추는 GRANT/REVOKE 문장이 (테넌트 데이터베이스의 표 수 × 슬롯) 개 나간다 — 표가 아주 많은 테넌트는 Python 스텝 시작이 늦어질 수 있다(권한 문장은 계정 단위로 직렬화된다). 큰 테넌트에 켜기 전 시험 테넌트로 시작 지연을 확인한다.
  - **큰 REPLACE 출력의 옮기기 비용**: 스테이징에서 출력으로 옮길 때 `DELETE` + `INSERT … SELECT` 로 행을 복사하므로 한 트랜잭션·데이터셋 잠금·풀 연결을 행 수에 비례해 오래 쥔다(출력이 아주 크면 시간·잠금 시간이 함께 늘고 같은 출력에 겹친 실행은 1205·1213 으로 밀린다). 출력은 적당한 크기로 유지하고 가능하면 APPEND 를 쓰거나 출력을 나눈다.
  - **MERGE 원본 키 중복 검사 비용**: MySQL MERGE 는 원본 키 중복을 잡으려 원본 결과를 키로 정렬(`ROW_NUMBER` 창 함수)하므로, 원본이 크면 정렬·임시 테이블 비용이 든다.

### Python 샌드박스 egress 차단 (WD-365, 마이그레이션 없음)

executor 는 기동 때 iptables-nft 규칙(체인 `FIREHUB_SBX`·`FIREHUB_SBX_ALLOW`, OUTPUT 에서 `-m owner --uid-owner <샌드박스 uid, 기본 65534>` 로 점프)을 걸어, Python 샌드박스(nsjail)가 사설·루프백·링크로컬 등 내부 주소로 나가지 못하게 한다. `ssrf_protection` 이 막는 대역(루프백, 링크로컬, RFC1918, CGNAT, 예약, 멀티캐스트, IPv6 동등 대역과 NAT64 에 박힌 사설 v4)과 같다. 샌드박스에 허용되는 것은 플랫폼 DB(`EXECUTOR_DB_HOST:PORT`), db-executor(`EXECUTOR_DB_EXECUTOR_BASE_URL` 의 host:port), DNS(conntrack 원래 목적지 기준), 공인 주소다. 규칙을 못 걸면 Python 스텝만 「네트워크 보호 설정이 준비되지 않아 실행할 수 없습니다」로 거절되고 SQL·API 호출 스텝은 계속 돈다.

- **compose**: `docker-compose.prod.yml` 의 executor 에 `cap_add: NET_ADMIN` 을 더했다(기존 `SYS_ADMIN` 유지). 이미지에는 `iptables` 패키지가 들어간다. compose 는 이 파일로 끝이다.
- **k8s (사람 조치 필수)**: 운영 Helm 차트(`~/k8s/smart-fire-hub`, 이 저장소 밖)의 executor 컨테이너 `securityContext.capabilities.add` 에 `NET_ADMIN` 을 더해야 한다. 빠뜨리면 실행기는 뜨지만 **Python 스텝이 전부 거절**되고 실행기 로그에 ERROR 가 남는다. 차트 수정은 사용자 승인 후에 한다.
- **확인**:
  - 기동 로그에 INFO `샌드박스 egress 규칙 도구: iptables-nft <버전>` 줄이 있어야 한다. ERROR 가 있으면 NET_ADMIN 누락을 먼저 의심한다.
  - `kubectl exec <executor pod> -- iptables-nft -S FIREHUB_SBX` 로 규칙이 걸렸는지 본다.
  - 샌드박스 Python 스텝에서 사설 주소(예: `10.0.0.1`, `169.254.169.254`)로 연결을 시도하면 타임아웃이 아니라 **바로 거절**돼야 한다.
- **노드 커널 요구**: 규칙이 `-m owner`(xt_owner)·`-m conntrack`(xt_conntrack)을 nft compat 로 쓴다. 노드 커널이 이 모듈을 주지 않으면 기동 때 ERROR 가 남고 Python 스텝이 거절된다.
- **샌드박스 자신의 루프백도 막힌다**: `127.0.0.0/8`·`::1` 도 차단 대역이라, 샌드박스 안에서 localhost 로 서버를 띄우고 스스로 접속하는 스크립트는 실패한다(의도된 동작).
- **허용되는 특수 대역**: `192.88.99.0/24`(6to4 릴레이 애니캐스트)·`fec0::/10`(폐기된 site-local)은 `ssrf_protection` 이 허용하므로 같은 경계를 맞추려고 막지 않는다.
- **ClusterIP Service 와 kube-proxy**: 허용 규칙(DB·db-executor)과 DNS 허용은 conntrack 의 **원래 목적지**(`--ctorigdst`/`--ctorigdstport`)로 맞춘다. kube-proxy(iptables·ipvs 모드)가 ClusterIP 를 파드 IP 로 DNAT 해도 허용된다. 단 **Cilium kube-proxy replacement(socket-LB)** 는 소켓 단계에서 목적지를 바꿔 conntrack 원래 목적지가 남지 않으므로, Python 스텝의 DB 접속이 거절된다 — 롤아웃 전에 클러스터의 Service 구현을 확인한다.
- **기동 때 규칙을 못 걸었을 때**: 실행기는 거절 상태로 뜨고, 이후 Python 실행이 올 때 **30초에 한 번** 규칙 걸기를 다시 시도한다(성공하면 그 실행부터 허용). 원인(NET_ADMIN·커널 모듈 등)을 고친 뒤 컨테이너를 재시작해도 된다.
- **끄는 법(긴급 우회)**: `EXECUTOR_SANDBOX_EGRESS_FILTER=false`(기본 true). 규칙을 걸지 않고 기동 WARNING 을 남긴다. 원인을 고친 뒤 되돌린다.
- **남는 위험**: 53번 포트 DNS 터널링과 공인 주소로의 데이터 반출은 막지 않는다(이번 범위 밖).
- **롤백**: 이미지만 되돌린다. 마이그레이션은 없다.

### 벡터 저장소 Qdrant 설치·점검 (ADR 0002, WD-724 — 기본 꺼짐)

데이터셋·문서 검색의 벡터·키워드 색인을 플랫폼 DB 밖 Qdrant 에 둘 수 있다. Tibero 플랫폼 설치본에서도 이 길로 검색이 켜진다. **기본은 꺼짐**(`firehub.vector-store.type` 미설정 = `platform`)이라 설정을 바꾸지 않은 설치본은 아무것도 달라지지 않는다. V162(`vector_outbox`)는 모든 설치본에 적용되지만 qdrant 를 켜지 않으면 비어 있다.

- **새 설치에서만 켠다.** 설치된 종류는 `system_settings` 의 `vector_store.install_type` 에 기록된다. 기록이 없고 `dataset_embedding`·`document_chunk` 에 행이 하나라도 있으면 `platform` 으로 확정된다. 그래서 이미 쓰던 설치본에 qdrant 를 켜면 api 가 「기록과 설정이 다르다」며 기동을 멈춘다(ADR 결정 10 — 옮기는 길은 없다).
- **같은 신뢰 경계 안에 직접 설치만 지원한다.** Qdrant 는 api 와 같은 클러스터·내부망에 두고, 포트(6333 REST·6334 gRPC·6335 p2p)는 밖으로 열지 않는다. 외부 관리형 서비스나 공개망 주소는 지원하지 않는다. 벡터 payload 에는 원문 텍스트가 없지만 테넌트·데이터셋 id 가 실린다.
- **버전**: `qdrant/qdrant:v1.20.0` 으로 고정한다(v1.20 이상). 노드가 하나여도 클러스터 모드(`QDRANT__CLUSTER__ENABLED=true`, `--uri http://<자기주소>:6335`)로 띄운다 — 그래야 샤드 수가 설정대로 잡히고 나중에 노드를 늘릴 수 있다.
- **JWT RBAC 를 켠다(WD-722, 필수)**: Qdrant 서버에 `QDRANT__SERVICE__JWT_RBAC=true`. 데이터셋 행 검색 색인은 테넌트별 컬렉션(`fh_rows_t{테넌트}_kw`·`fh_rows_t{테넌트}_{차원}`)에 두고, api 는 그 테넌트 컬렉션만 허용한 토큰(API 키로 서명)으로 읽고 쓴다 — RDB 의 테넌트 스키마와 같은 수준으로 Qdrant 가 다른 테넌트 컬렉션을 거부한다. 꺼져 있으면 api 가 기동 때 `Qdrant 가 컬렉션 토큰(JWT)을 거부했습니다 — 서버에 QDRANT__SERVICE__JWT_RBAC=true 가 필요합니다` 로 멈춘다. `QDRANT_API_KEY` 가 비어 있으면 토큰을 서명할 수 없어 **행 검색이 꺼진다**(카탈로그·문서 검색은 그대로). 테넌트 전용 Qdrant 인스턴스는 아직 없다(WD-742).
- **저장소**: 데이터는 **블록 스토리지 PV** 에 둔다. NFS·FUSE 위에서는 Qdrant 가 데이터 손상 경고를 낸다.
- **api 환경 변수**

  | 변수 | 값 | 비고 |
  |---|---|---|
  | `FIREHUB_VECTOR_STORE_TYPE` | `qdrant` | 빼면 `platform` |
  | `QDRANT_URL` | `http://qdrant:6334` | gRPC 주소. `https://` 면 TLS |
  | `QDRANT_API_KEY` | 읽기·쓰기 키 | Qdrant 서버의 `QDRANT__SERVICE__API_KEY` 와 같은 값. 읽기 전용 키는 쓰기가 403 |
  | `QDRANT_SHARD_NUMBER` | `6` | 컬렉션을 만든 뒤 바꾸면 기동이 멈춘다 |
  | `QDRANT_QUANTIZATION` | `true` | 같음 |
  | `QDRANT_TIMEOUT` | `10s` | 호출 제한 시간 |
  | `QDRANT_ROW_SHARD_NUMBER` | `1` | 행 검색 테넌트 컬렉션 샤드 수(테넌트×차원마다 컬렉션이라 작게). 만든 뒤 바꾸면 기동이 멈춘다 |
  | `QDRANT_ROW_ORPHAN_SWEEP_INTERVAL_MS` | `1800000` | 원본에서 지운 행의 점 정리 최소 간격(데이터셋 점 전부를 훑는다) |

- **k8s(Helm, `~/k8s/smart-fire-hub` — 저장소 밖)**: `qdrant.enabled: true` 와 `secrets.qdrantApiKey`(예: `openssl rand -hex 32`)를 주면 `qdrant` StatefulSet·headless Service·스냅샷 CronJob 이 뜨고 api 에 위 변수가 들어간다. 키가 비면 렌더가 실패한다. 데이터 PV 는 `qdrant.storageClass`(블록 스토리지, 비우면 클러스터 기본), 스냅샷 PV 는 공통 `storageClass` 를 쓴다. `qdrant.enabled: false`(기본) 렌더는 Qdrant 를 넣기 전과 같다.
- **docker-compose(로컬)**: `docker compose --profile qdrant up -d qdrant` — 개발용 키 `firehub-qdrant-dev`. 운영 compose 에 넣을 때는 같은 서비스 정의에 실제 키를 주고 `qdrant-data` 볼륨을 블록 디스크에 둔다.
- **설치 순서와 점검**
  1. Qdrant 를 먼저 띄우고 Ready 를 확인한다(`kubectl rollout status sts/qdrant`, 또는 `curl -s http://qdrant:6333/readyz`).
  2. api 를 띄운다. 기동 로그에 `Qdrant 컬렉션 준비 완료: 6개(스키마 버전 N)` 가 나와야 한다(행 검색 테넌트 컬렉션은 색인을 만들 때 생긴다).
  3. 기능 응답을 본다: `GET /api/v1/platform-db/capabilities` → `{"vectorSearch":true,"trigramSearch":true,"vectorStoreAvailable":true}`.
  4. DB 기록을 본다: `SELECT value FROM system_settings WHERE key = 'vector_store.install_type'` → `qdrant`.
  5. 테넌트에서 임베딩을 설정하고 문서를 하나 올린 뒤 문서 검색이 결과를 내는지 본다.
  6. 행 검색(데이터 저장소가 PostgreSQL·Tibero 인 테넌트): 데이터셋 「검색」 탭에서 필드를 지정하고 1~2분 뒤 상태가 IDLE 인지, `curl -s -H "api-key: $KEY" http://qdrant:6333/collections` 에 `fh_rows_t<테넌트>_kw` 가 생겼는지 본다. Tibero 데이터 저장소 테넌트도 같다(WD-723) — 증분 책갈피를 db-executor 로 읽으므로 db-executor 가 떠 있어야 하고, 내려가 있으면 그 테넌트 데이터셋이 동기화 실패(백오프)로 표시된다. 에이전트도 같은 판정으로 행 검색 도구를 쓴다(WD-744) — Tibero 테넌트 채팅에서 「내용으로 찾아줘」가 `search_dataset_rows` 를 부르는지 본다.
- **장애 동작**
  - Qdrant 에 **닿지 못하면**(접속 거부·제한 시간 초과) api 는 경고 `Qdrant 에 접속하지 못했습니다 — 「저장소 일시 중단」으로 기동…` 만 남기고 뜬다. 그동안 `vectorStoreAvailable=false` 이고, 검색은 5xx 대신 빈 목록을 주며 웹 문서 검색·ai-agent 검색 도구가 「검색 저장소 일시 중단」을 안내한다. 15초마다 다시 준비하므로 Qdrant 가 돌아오면 재기동 없이 컬렉션을 만들고 검색이 돌아온다.
  - 장애 중에 생긴 삭제는 아웃박스(`vector_outbox`)에, 쓰기는 표시 열 백로그에 남아 복구 뒤 워커·스윕이 따라잡는다. 재임베딩 잡은 실패로 기록하지 않고 보류한다(복구 뒤 백로그 스윕이 다시 넣는다).
  - 행 검색은 장애 중 결과 없이 색인 상태 `UNAVAILABLE` 로 답하고(ai-agent 가 「잠시 뒤 다시」를 안내), 동기화 스윕은 그 주기를 쉰다(데이터셋 오류·백오프를 남기지 않음). 복구 뒤 다음 주기에 책갈피부터 이어 간다.
  - **API 키가 틀리거나**(UNAUTHENTICATED·PERMISSION_DENIED) **컬렉션 구성이 다르면**(샤드 수·양자화·스키마 버전) 기동을 멈춘다 — 기다려도 풀리지 않는 설정 오류다. 로그의 `Qdrant 가 요청을 거부했습니다` 또는 `구성이 기대와 다릅니다` 를 보고 시크릿·값을 고친다. 실행 중 재준비에서 구성 불일치를 만나면 앱은 계속 돌지만 ERROR 를 남기고 재기동 전까지 검색을 쓰지 않는다.
- **백업**: Helm 의 `qdrant-snapshot` CronJob 이 매일 03:00 컬렉션마다 스냅샷을 뜨고 최근 7개만 남긴다(`qdrant.snapshot.*`). 파일은 qdrant 파드의 `/qdrant/snapshots` PV 에 쌓이므로 밖으로 옮기려면 그 PV 를 백업한다. 되살리기는 컬렉션마다 `PUT /collections/<이름>/snapshots/recover`(본문 `{"location":"file:///qdrant/snapshots/<이름>/<스냅샷>"}`, `api-key` 헤더)다. 벡터는 파생 데이터라 스냅샷이 없어도 설정 › 임베딩 › 다시 색인으로 복구할 수 있다(시간이 더 걸린다). **Qdrant 저장소를 잃고 빈 채로 다시 띄웠으면 api 를 먼저 재기동한다** — 실행 중인 api 는 한 번 준비를 마친 뒤로는 컬렉션을 다시 만들지 않아, 재기동 전까지 검색이 빈 결과인데도 「일시 중단」 안내가 뜨지 않는다.
- **노드 늘리기(자동 아님)**: 새 노드에 같은 `api_key`·클러스터 모드로 `--bootstrap http://qdrant-0.qdrant:6335` 를 주어 붙인 뒤, 컬렉션마다 `POST /collections/<이름>/cluster` 의 `move_shard`(`shard_id`·`from_peer_id`·`to_peer_id`)로 샤드를 옮긴다. 피어 id 는 `GET /cluster` 로 본다. 단일 노드는 HA 가 없다 — 내려간 동안은 위 「일시 중단」 안내로 버틴다.
- **폐쇄망 반입 목록**: `qdrant/qdrant:v1.20.0`(amd64, gzip 약 61MB), `curlimages/curl:8.10.1`(스냅샷 CronJob). 사설 레지스트리면 `qdrant.image`·`qdrant.snapshot.image`·`qdrant.imagePullSecret` 을 바꾼다.
- **롤백**: 새 설치에서만 켜는 기능이라 끄는 롤백은 없다(켠 뒤 끄면 `platform` 기록과 어긋나 기동이 멈춘다). 이미지 롤백은 다른 서비스와 같다.
- **테넌트 전용 Qdrant(WD-742, 선택)**: 행 검색 색인을 고객 인프라의 Qdrant 에 둘 수 있다(데이터 저장소가 테넌트 전용 DB 인 고객용). 공유 Qdrant 를 켠 설치본(`FIREHUB_VECTOR_STORE_TYPE=qdrant`)에서만 되고, **테넌트를 만들 때만** 정한다(나중에 바꾸거나 공유로 되돌릴 수 없다).
  - 고객 쪽 Qdrant 는 공유와 같은 조건으로 띄운다: 버전 `qdrant/qdrant:v1.20.0` 고정, 클러스터 모드, `QDRANT__SERVICE__API_KEY`, **`QDRANT__SERVICE__JWT_RBAC=true`(필수)**, 블록 스토리지 PV. api 파드에서 그 인스턴스의 gRPC 포트(6334)만 닿으면 된다. 반입 목록은 위 폐쇄망 목록과 같다.
  - 운영자 화면 「테넌트 만들기」 → 「전용 Qdrant 사용」에 호스트·gRPC 포트·TLS·API 키를 넣고 「연결 확인」이 성공해야 만든다(API 키 오류·JWT RBAC 꺼짐을 여기서 잡는다). 키는 암호화해 `tenant_vector_store` 에 둔다.
  - 그 테넌트의 행 검색 컬렉션(`fh_rows_t<테넌트>_*`)만 전용 인스턴스에 생기고, 카탈로그·문서 검색은 공유 Qdrant 를 쓴다. 전용 인스턴스가 내려가면 그 테넌트 행 검색만 `UNAVAILABLE` 이고 다른 테넌트는 그대로다.
  - 백업은 고객 인프라 소관이다 — 공유 쪽 스냅샷 CronJob 은 전용 인스턴스를 뜨지 않는다. 같은 방식(`POST /collections/<이름>/snapshots`)으로 고객이 뜬다. 잃어도 원본에서 다시 색인할 수 있다(검색 설정을 껐다 켜면 전체 재색인).

### Tibero 플랫폼 DB 설치·운영 (ADR 0001, WD-498 — 새 설치만)

플랫폼 메타데이터(사용자·테넌트·데이터셋 정의·파이프라인·작업 큐)를 PostgreSQL 대신 Tibero 에 두는 설치본이다. 테넌트 데이터는 PG 데이터 저장소(분리 모드)에 두고, 테넌트마다 Tibero 데이터 저장소를 고를 수도 있다(위 「Tibero DB 실행기」). 결정과 근거는 `docs/adr/0001-platform-db-tibero.md`.

- **새 설치만.** 데이터가 든 PG 설치본을 Tibero 플랫폼으로 옮기는 길은 없다. PG 설치본은 `tibero` 프로필을 켜지 않으므로 Tibero 코드·마이그레이션(`db/migration-tibero`)을 쓰지 않는다 — 이미지는 하나다.
- **요구 사항**
  - Tibero 7.2(JDBC `tibero7-jdbc-17.jar` 가 api·db-executor 이미지에 들어 있다). 판은 Enterprise 에서만 확인했다 — 다른 판이면 아래 점검의 `DBMS_RLS` 가 VALID 인지부터 본다.
  - 세션: 설치본 하나가 `플랫폼 풀(poolSize, 기본 5 — 최소 유휴 = 최대라 상시) + JobRunr 풀(jobrunrPoolSize, 최대 4) + 기동 때 Flyway 1~2` 를 쓴다(기본 약 11). 아웃박스(`notification.outbox.enabled`, 기본 꺼짐)를 켰으면 깨우기(DBMS_ALERT) 세션 1개가 더해진다. 트라이얼·데모 라이선스는 세션 상한이 20 이라 같은 인스턴스를 쓰는 다른 설치본·팀과 나눠 쓴다. 빠듯하면 `platformDb.tibero.poolSize: 3`, `jobrunrPoolSize: 2`, 아웃박스를 켠 설치본은 `listenNotify: false`(깨우기 세션 없이 30초 폴링).
  - api JVM 시간대 UTC(`-Duser.timezone=UTC`, `TZ=UTC`) — 아니면 `PlatformDbStartupGuard` 가 기동을 멈춘다(JobRunr 가 KST JVM 에서 깨진다, ADR 결정 6). Helm 이 넣어 준다.
  - 데이터 저장소 PG: 빈 DB. 소유자 계정은 superuser(`CREATE EXTENSION postgis`)·`pg_read_all_stats`·`app_tenant` ADMIN OPTION 이 필요하다 — 공식 postgres 이미지의 `POSTGRES_USER` 가 이를 채운다(ADR 결정 4 「분리 모드」).
- **설치 전 점검(DBA)** — `~/k8s/smart-fire-hub/tibero/create-platform-accounts.sql` 1) 절: 판 `enterprise`, `DBMS_RLS`·`DBMS_LOCK`·`DBMS_ALERT` 가 VALID, `V$LICENSE.EXPIRE_DATE`, 세션 여유(`MAX_SESSION_COUNT` − 현재 세션 ≥ poolSize + jobrunrPoolSize + 2), 같은 이름 계정 없음.
- **계정 두 개(ADR 결정 7)** — 같은 SQL 파일 2)·3) 절을 DBA 가 실행한다.

  | 계정 | Helm 값 | 권한 |
  |---|---|---|
  | 소유자(Flyway, 스키마) | `platformDb.tibero.ownerUsername` / `secrets.tiberoOwnerPassword` | `CREATE SESSION·TABLE·SEQUENCE·VIEW·PROCEDURE·TRIGGER`, `CREATE ANY CONTEXT`, `EXECUTE ON SYS.DBMS_RLS`, 기본 테이블스페이스 할당량 |
  | 런타임(앱 풀) | `platformDb.tibero.runtimeUsername` / `secrets.tiberoRuntimePassword` | `CREATE SESSION`, `EXECUTE ON SYS.DBMS_LOCK`, `EXECUTE ON SYS.DBMS_ALERT`. 소유자 객체 권한은 api 가 기동마다 준다 |

  두 이름이 같으면 테넌트 격리가 꺼지므로 Helm 렌더가 실패한다. 테넌트 컨텍스트 이름은 소유자 스키마 해시로 설치본마다 달라 한 인스턴스에 설치본 여럿을 둘 수 있다.
- **Helm(`~/k8s/smart-fire-hub`, 저장소 밖)** — 기본 `platformDb.type: postgres` 렌더는 이 기능을 넣기 전과 같다. `values.tibero.yaml` 이 예시 오버레이다.

  | 값 | 내용 |
  |---|---|
  | `platformDb.type` | `tibero` 면 api 에 `SPRING_PROFILES_ACTIVE=prod,tibero`, UTC, 아래 접속 env 가 들어간다 |
  | `platformDb.tibero.url` | `jdbc:tibero:thin:@<호스트>:8629:<SID>` → `SPRING_DATASOURCE_URL`·`SPRING_FLYWAY_URL` |
  | `platformDb.tibero.ownerUsername` / `runtimeUsername` | → `SPRING_FLYWAY_USER` / `SPRING_DATASOURCE_USERNAME` |
  | `platformDb.tibero.poolSize` / `jobrunrPoolSize` / `listenNotify` | → `PLATFORM_DB_POOL_SIZE` / `JOBRUNR_POOL_SIZE` / `-Dnotification.worker.listen_notify=false`(아웃박스를 켠 설치본만 의미) |
  | `api.appBaseUrl`·`api.corsAllowedOrigins`·`config.minioPublicEndpoint` | 기본값은 기존 설치본 호스트다 — **반드시 이 설치본 주소로 덮는다**(그대로면 파일 presign·메일 링크가 다른 설치본을 가리킨다). 인그레스 없이 점검할 때는 web port-forward 주소 하나(web nginx 가 api·MinIO 를 프록시) |
  | `secrets.tiberoOwnerPassword` / `tiberoRuntimePassword` | 시크릿 키 `TIBERO_OWNER_PASSWORD`·`TIBERO_RUNTIME_PASSWORD` → `secretKeyRef` 로만 주입. 비면 렌더 실패 |
  | (자동) `DATA_STORE_PG_*` | 같은 네임스페이스 `db`: URL `jdbc:postgresql://db:5432/<postgresDb>`, 소유자 `config.postgresUser`/`secrets.postgresPassword`, 런타임 `app_tenant`/`secrets.postgresRuntimePassword` |

  비밀값은 `values.secret.tibero.example.yaml` 을 복사해 **새 값으로** 채운다(다른 설치본의 JWT·암호화 키를 재사용하지 않는다).
- **설치 순서** — **새 설치본의 첫 가입자가 운영자 콘솔 관리자가 된다(WD-748)**: 사람이 가입하기 전에는 외부(인그레스)에 노출하지 않는다(먼저 가입한 누구든 기본 워크스페이스 ADMIN 과 플랫폼 SUPER_ADMIN 을 함께 받는다).
  1. 이미지 확인: 쓸 api 이미지의 `app.jar` 안 `db/migration-tibero` 최신 파일이 저장소 main 과 같은지 본다 — `c=$(docker create --platform linux/amd64 <레지스트리>/api:<태그>); docker cp $c:/app/app.jar api.jar; docker rm $c; unzip -l api.jar | grep -oE 'db/migration-tibero/V[0-9.]+__[^ ]+' | sort -V | tail`.
  2. 설치 전 점검 → 계정 SQL(DBA).
  3. 네임스페이스와 neo4j pull secret: `kubectl create namespace <ns>` 후 기존 네임스페이스와 같은 방법으로 `dhi-pull` 시크릿을 만든다(`values.cloudia.yaml` 주석).
  4. `helm install <release> ~/k8s/smart-fire-hub -n <ns> -f values.yaml -f values.cloudia.yaml -f values.tibero.yaml -f values.secret.tibero.yaml`.
  5. api 기동 로그: Tibero Flyway 가 `V155` 부터 최신까지 적용, `TiberoRuntimeGrantCallback` 의 런타임 권한 부여, 단일 계정 경고(「런타임 계정이 없어 테넌트 격리가 꺼져 있습니다」)가 **없어야** 한다. 첫 기동은 기준선 적용 때문에 PG 보다 오래 걸린다(startupProbe 여유 ~600s).
  6. 끝-끝 점검: 첫 가입(첫 가입자 = 운영자 콘솔 관리자, SUPER_ADMIN 자동 부여) → 테넌트 생성 → 데이터셋 업로드·조회 → SQL 파이프라인 실행 → (Qdrant 를 켰으면) 위 Qdrant 「설치 순서와 점검」 3~5.
- **꺼지는 기능(ADR 결정 3)**: Qdrant 를 켜지 않은 Tibero 설치본은 벡터·키워드(트라이그램) 검색이 비활성이다(화면은 숨기지 않고 안내). Qdrant 를 켜면 Tibero 플랫폼에서도 검색이 동작한다(ADR 0002). **Qdrant 데이터 PV 는 반드시 블록 스토리지** — Qdrant 는 NFS 위에서 기동할 때 `NFS may cause data corruption` 으로 데이터 손상 가능성을 스스로 경고한다. 또 NFS 에서는 첫 기동의 컬렉션 생성이 매우 느리거나 멈출 수 있다: 2026-11-16 PoC 클러스터(NFS StorageClass 뿐)에서 첫 기동 때는 컬렉션 생성이 끝나지 않아 api 가 「저장소 일시 중단」(`vectorStoreAvailable=false`, 검색 외 기능은 정상)으로 떴고, 다음 기동(api 재기동)에서는 준비 완료됐다. 확인할 곳: api 로그의 `Qdrant 컬렉션 준비` 줄(예: `Qdrant 컬렉션 준비 완료: 6개(스키마 버전 1)`), `GET /api/v1/platform-db/capabilities` 의 `vectorStoreAvailable`.
- **백업·복구** — 두 DB 는 원자적이지 않다(분리 모드는 데이터 저장소를 먼저 커밋한다). 그래서 **api·executor 를 0 으로 줄인 같은 정지 창에서** 둘을 뜨고, 되살릴 때도 둘을 같은 시점 것으로 맞춘다.
  - Tibero: 소유자 스키마 단위 `tbexport`(옵션 문법은 설치된 Tibero 매뉴얼로 확인)(예: `tbexport username=<DBA> password=… sid=<SID> user=<소유자> file=<경로>.dat`, 되살리기는 `tbimport … fromuser=<소유자> touser=<소유자>`). 런타임 계정 권한은 api 가 기동마다 다시 주므로 따로 뜨지 않는다. 테넌트 컨텍스트(`FH_TENANT_<해시>`)는 인스턴스 전역 객체라 스키마 덤프에 들어가지 않을 수 있다 — 빈 인스턴스로 되살리면 api 기동 전에 컨텍스트를 다시 만든다. 이름은 백업 전에 `SELECT NAMESPACE FROM DBA_CONTEXT WHERE SCHEMA = '<소유자>'` 로 적어 두고(또는 되살린 스키마에서 `SELECT DISTINCT TEXT FROM USER_SOURCE WHERE TEXT LIKE '%FH_TENANT\_%' ESCAPE '\'` 로 찾고), 소유자로 `CREATE OR REPLACE CONTEXT <이름> USING FH_TENANT;` 를 실행한다.
  - PG 데이터 저장소: `pg_dump -Fc -U <POSTGRES_USER> <postgresDb>` 와 **롤도 함께** `pg_dumpall --roles-only -U <POSTGRES_USER>`(롤은 클러스터 전역이라 `pg_dump` 에 들어가지 않는다). 되살리기는 새 PG 에 롤 덤프를 먼저 적용한 뒤 빈 DB 에 `pg_restore` 한다 — `app_tenant`·`pipeline_executor` 는 데이터 저장소 V1 만 만들고, 되살린 이력상 V1 은 이미 적용돼 다시 돌지 않으므로 롤이 없으면 복원의 `GRANT … TO app_tenant` 가 실패하고 기동 때 비밀번호 맞추기(`ALTER ROLE`)가 실패해 api 가 뜨지 않는다. postgis 이미지가 initdb 때 만든 확장에 대한 `CREATE EXTENSION … already exists` 오류는 무시해도 된다. 테넌트 파이프라인 롤(`pipeline_executor_t<id>`)도 롤 덤프에 들어 있다.
  - Qdrant 를 켰으면 위 Qdrant 「백업」(벡터는 파생 데이터라 다시 색인으로도 복구된다). MinIO 버킷은 PG 설치본과 같다.
- **업그레이드와 마이그레이션 실패 복구**
  - 업그레이드 = 새 이미지로 api 재기동. 기동 때 Flyway 가 `db/migration-tibero` 의 새 파일을 적용한다. Tibero DDL 은 암묵 커밋이라 **업그레이드 전 백업(위 절차)** 을 뜬다.
  - 실패하면 api 가 기동하지 않는다. 로그에서 실패한 버전·문장을 보고, 남은 객체를 확인한 뒤 원인을 고친다(파일 수정·멱등화는 새 이미지로). 증분 Tibero 마이그레이션은 1파일 1DDL 또는 멱등 블록이라 다시 돌려도 같은 끝 상태로 모인다(ADR 결정 2).
  - **첫 설치의 기준선(`V155`·`V155.1`)이 실패했으면** 이어 붙이지 않고 처음부터 한다: api 를 내리고 두 계정을 DROP·재생성(계정 SQL 의 철거 절 → 2)·3) 절, 남은 `FH_TENANT_<해시>` 컨텍스트도 DROP)한 뒤 다시 기동한다(ADR 결정 2 「설치 기준선이 실패하면 스키마를 비우고 처음부터」).
  - Flyway CLI 는 Tibero 플러그인이 없어 쓸 수 없다. `repair` 대신 실패 이력 행을 손으로 지운다(소유자 계정, tbsql):
    ```sql
    SELECT "installed_rank", "version", "description", "success" FROM "flyway_schema_history" WHERE "success" = 0;
    DELETE FROM "flyway_schema_history" WHERE "success" = 0;
    COMMIT;
    ```
    그 뒤 고친 이미지로 재기동하면 그 버전부터 다시 적용한다. 이미 성공한 버전의 파일을 고쳐 체크섬이 달라졌다는 오류(`Migration checksum mismatch`)면 파일을 되돌리는 것이 원칙이다 — 불가피하면 그 행의 `"checksum"` 을 오류 메시지의 새 값으로 `UPDATE` 한다.
  - WD-740 메모: 롤링 배포 중 `V162.2`(복사) 뒤·`V162.3`(교체) 전에 옛 파드가 행을 넣으면 `V162.3` 이 `-20740` 으로 멈춘다(데이터 손실 없음). 메시지의 `UPDATE <표> SET sql_text_new = sql_text WHERE sql_text_new IS NULL` 을 소유자로 실행·커밋하고 재기동한다.
- **라이선스(데모·트라이얼)**
  - 라이선스는 호스트명에 묶인다. 클러스터 Tibero 는 Deployment + `spec.hostname`(지금 `wm-management`)으로 호스트명을 고정한다 — StatefulSet 은 `<이름>-N` 이라 쓰지 않는다.
  - 만료 확인: `SELECT EDITION, EXPIRE_DATE FROM V$LICENSE;` 실서버 시험 하네스는 7일 안이면 경고, 지나면 건너뛴다(WD-497). 만료되면 Tibero 가 접속을 받지 않아 api 가 내려간다.
  - 갱신(매달, 사람이 신청): TmaxTech 사이트에서 같은 호스트명으로 데모 라이선스를 받는다 → `license.xml` 로 클러스터 Secret(`tibero-license`)을 바꾼다 → Tibero 파드를 재기동한다. **이미지 함정**: 새 파드가 `/tmp/tibero.tar.gz` 로 DB 를 새로 만들 수 있다 — `/opt/tibero7` 이 PVC 이고 래퍼가 설치를 건너뛰는지 확인한 뒤 재기동한다(`~/k8s/tibero/tibero.yaml`). 갱신 전에 위 백업을 뜬다.
- **보안 메모(WD-365, 미해결)**: 파이프라인 Python 단계는 샌드박스 안에서 내부 주소에 직접 연결할 수 있다. Tibero·PG·Qdrant 는 앱과 같은 신뢰 경계(같은 내부망)에만 두고, 여러 설치본이 Tibero 인스턴스 하나를 쓰면 한 설치본의 테넌트 Python 이 그 인스턴스 포트에 닿을 수 있음을 감안한다(계정·격리 정책은 그대로 막는다).
- **설치본 철거**: `helm uninstall` → 계정 SQL 파일 맨 아래 절(DROP USER 두 개, 남는 `FH_TENANT_<해시>` 컨텍스트 DROP). 사람이 확인하고 실행한다.

### API 트리거 허용 IP · 감사 IP — 신뢰 프록시 (WD-402·WD-1305, 마이그레이션 없음)
- api 는 신뢰 프록시(`APP_TRUSTED_PROXIES`, 기본 사설망·링크 로컬)를 거친 요청만 `X-Forwarded-For` 를 오른쪽부터 읽는다.
- WD-1305 부터 루프백은 기본 신뢰 목록에서 빠졌다. 같은 기기에서 api 를 직접 부르는 호출의 헤더는 믿지 않는다. 운영 nginx·Ingress 는 사설 주소로 들어오므로 영향 없다. 루프백 프록시를 쓰는 특수 구성만 `APP_TRUSTED_PROXIES` 에 `127.0.0.0/8`(IPv6 루프백으로 들어오면 `::1/128` 도)을 넣는다. 헤더 체인 안의 루프백 값은 클라이언트 IP 로 채택하지 않고 그 값을 덧붙인 프록시 주소를 쓴다 — 서버 안의 작업(cron 등)이 프록시를 거쳐 허용 IP 가 걸린 API 트리거를 부르면 허용 IP 에 `127.0.0.1` 대신 그 프록시 주소(예: 도커 게이트웨이 `172.17.0.1`)를 넣는다.
- 사용자가 사내망(10.x·172.16.x·192.168.x)에서 접속하는 설치는 그 주소가 신뢰 대역이라 위조한 `X-Forwarded-For` 가 채택될 수 있다.
- 이 경우 `APP_TRUSTED_PROXIES` 를 web/admin nginx·Ingress 컨트롤러가 쓰는 대역(예: 도커 네트워크 서브넷, k8s Pod CIDR)으로만 좁힌다. 그래야 허용 IP·감사 IP·로그인 IP 제한이 위조되지 않는다.
- 같은 도커 네트워크/네임스페이스의 다른 컨테이너(executor·ai-agent)도 그 대역이면 api 에 직접 위조 헤더를 보낼 수 있다. 가능하면 nginx 전용 고정 IP·서브넷으로 좁힌다.

### 부분 배포 (빌드+push 완료 후 컨테이너만 재시작)

```bash
cd ~/prod/smart-fire-hub
docker compose pull ai-agent web      # 이미지 갱신
docker compose up -d --force-recreate ai-agent web
docker compose ps                      # 상태 확인
```

### deploy.sh 사용 (빌드+push+배포 한번에)

```bash
./scripts/deploy.sh ai-agent   # ai-agent만
./scripts/deploy.sh web        # web만
./scripts/deploy.sh minio      # minio만 (public 이미지 pull + 재기동, 빌드 없음)
./scripts/deploy.sh all        # 전체 (api 포함, db/minio 제외)
```

> deploy.sh 는 buildx 캐시를 사용하므로 두 번째 빌드부터 단축된다.
> 이미 이미지를 push 한 경우 위의 부분 배포 방식이 더 빠르다.

## 사이트별 브랜딩 (화이트라벨) — 재빌드 없이 로고·아이콘 교체

web 이미지는 **단일 이미지**를 유지하고, 브랜딩(브랜드명·로고·파비콘)은 런타임에 주입한다.
프론트가 `<head>`에서 `/config.js`를 먼저 읽어 `window.__APP_CONFIG__`로 확정하므로 벤더 브랜드 깜빡임이 없다.

- **기본값**: 이미지에 `dist/config.js`(= `apps/firehub-web/public/config.js`)가 포함되어 있고, 미교체 시 기존 "Smart Fire Hub" 브랜드가 유지된다.
- **사이트별 override**: 그 파일만 사이트별 파일로 마운트하면 된다(재빌드 불필요). 볼륨을 **처음 추가**할 때만 `docker compose up -d --force-recreate web`가 필요하고, 이후 마운트된 `config.js` 내용 수정은 `no-store` 캐시라 새로고침으로 즉시 반영된다.

```yaml
# ~/prod/<site>/docker-compose.yml — web 서비스에 config.js 마운트
services:
  web:
    volumes:
      - ./branding/config.js:/usr/share/nginx/html/config.js:ro
```

```js
// ./branding/config.js — 사이트별 브랜딩
(function () {
  var config = {
    brandName: 'Acme Data',
    logoUrl: '/firehub-files/branding/acme-logo.svg', // null이면 기본 Flame 아이콘
    faviconUrl: '/firehub-files/branding/acme-fav.svg',
  };
  window.__APP_CONFIG__ = config;
  document.title = config.brandName;
  var l = document.querySelector("link[rel='icon']");
  if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l); }
  l.href = config.faviconUrl;
})();
```

- **로고/파비콘 에셋**: 이미 동일 오리진(8888)으로 서빙되는 **MinIO 경로**(`/firehub-files/...`)에 업로드해 URL로 지정하는 방식을 권장한다(별도 마운트 불필요). 또는 nginx web root(`/usr/share/nginx/html/branding/`)에 파일을 마운트하고 `/branding/...` 경로로 참조해도 된다.
- `nginx.conf`는 `/config.js`에 `Cache-Control: no-store`를 설정해 교체가 즉시 반영된다.
- **파비콘 포맷**: `index.html`의 정적 `<link rel="icon" type="image/svg+xml">`가 남아 있어 SVG 파비콘을 권장한다. `.png`/`.ico`를 쓰려면 config.js에서 `link.type`도 함께 조정한다(대부분 브라우저는 무시하지만).
### 백엔드 브랜딩 (firehub-api / ai-agent)

웹 UI 외 **백엔드 생성 콘텐츠**의 브랜드명도 배포별 env로 주입한다(기본값 "Smart Fire Hub").

- **firehub-api**: Spring 프로퍼티 `app.branding.name` (env `APP_BRANDING_NAME`, 기본 `Smart Fire Hub`). 적용 대상:
  - 프로액티브 리포트 템플릿(`proactive-report.html`, `proactive-report-pdf.html`) — 브랜드 표기·푸터
  - 알림 채널 — 이메일 제목, Slack/Kakao 문구, 채널 연동/테스트 알림 메시지
- **firehub-ai-agent**: env `BRAND_NAME` (기본 `Smart Fire Hub`) — AI 어시스턴트 자기소개(`SYSTEM_PROMPT`/`OPENCODE_SYSTEM_PROMPT`).

docker-compose `environment:`(또는 `.env`)에 두 값을 사이트 브랜드로 지정하면 된다:

```yaml
services:
  api:
    environment:
      APP_BRANDING_NAME: "Acme Data"
  ai-agent:
    environment:
      BRAND_NAME: "Acme Data"
```

> **AI 페르소나 DB 시드(관리자 편집 영역)**: 일반 채팅 시스템 프롬프트는 `[ai-agent const(BRAND_NAME 반영)]` **뒤에** DB 설정값 `ai.system_prompt`(V69 시드)가 `[사용자 지시사항]`으로 append된다. 이 시드는 "당신은 Smart Fire Hub의 AI 어시스턴트입니다."를 담고 있으므로, `BRAND_NAME`만 바꾸면 이 문구는 기본값 그대로 남는다. 이 값은 **관리자가 설정 화면에서 직접 편집하는 DB 콘텐츠**로 설계상 env 자동 주입 대상이 아니다. 화이트라벨 시 관리자가 설정 화면에서 `ai.system_prompt`의 페르소나 문구를 사이트 브랜드로 수정한다.
- **다음 단계(멀티테넌트)**: 정적 `/config.js` 대신 서버가 요청 `Host`별로 `/config.js`를 생성하면 React 코드 변경 없이 한 배포가 여러 사이트 브랜딩을 서빙할 수 있다(소비 인터페이스 `window.__APP_CONFIG__` 동일). apple-touch-icon·theme-color·PWA manifest는 이때 함께 추가한다(현재 범위 밖).

## OpenCode 에이전트(`ai.agent_type=opencode`) 운영 요건

설정 화면에서 AI 옵션을 **OpenCode**로 선택하면 ai-agent 컨테이너가 `opencode run` 서브프로세스로 채팅을 처리한다. 운영 시 아래가 갖춰져야 동작한다.

1. **바이너리**: ai-agent 이미지에 `opencode` CLI 포함됨 (Dockerfile 에서 `npm install -g opencode-ai`). 별도 조치 불필요.
2. **모델 인증 (테넌트별 provider, 2026-09-19 이슈 #693 — "옵션 3: 배포 측 전역 설정 상속" 폐기)**: OpenCode → 모델 provider 인증은 이제 **테넌트가 관리자 설정 화면에서 저장한 opencode 자격증명**(공급자 ID·기본 URL·API 키·추론 강도)에서 온다. firehub-api 가 저장된 자격증명을 요청 바디로 흘려보내고, ai-agent 의 `buildOpenCodeConfig`(`agent-opencode.ts`)가 요청마다 `provider` 블록을 조립해 `OPENCODE_CONFIG_CONTENT` 환경변수(자식 프로세스 전용, 디스크에 쓰지 않음)로 opencode CLI 자식에 주입한다. **배포 측 전역 opencode 설정 파일(`~/.config/opencode/opencode.json`, `OPENCODE_CONFIG`)이나 컨테이너 env(`ANTHROPIC_API_KEY` 등)는 더 이상 opencode 모델 인증의 출처가 아니다.**
   - **env 경로 (이슈 #696 — denylist → allowlist 전환됨)**: `agent-opencode.ts` 가 자식 env 를 **빈 객체에서 조립**한다(`opencode-child-env.ts`). 예전처럼 "아는 이름을 지우는" 방식이 아니라 **허용한 이름만 통과**하므로, 컨테이너 env 에 무엇이 있든 목록에 없으면 자식에 도달하지 않는다 — 새 공급자 자격증명 관례가 생겨도 자동으로 차단된다.
     - 허용되는 것: `PATH`(실측상 유일한 필수 키), `HOME`(`--session` 재개의 기준점), `USER`/`LOGNAME`/`SHELL`, `TMPDIR`/`TMP`/`TEMP`, `LANG`/`LANGUAGE`/`LC_*`/`TZ`/`TERM`, 프록시(`HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`/`ALL_PROXY` 대소문자 양쪽), 사내 CA(`NODE_EXTRA_CA_CERTS`/`SSL_CERT_FILE`/`SSL_CERT_DIR`/`CURL_CA_BUNDLE`), `npm_config_*`, `XDG_DATA_HOME`/`XDG_CACHE_HOME`/`XDG_STATE_HOME`.
     - `NODE_OPTIONS` 는 **일부러 뺐다** — `--require` 로 자식에 임의 코드를 주입할 수 있다.
     - ⚠ **운영 전용 변수가 끊겨 opencode 가 깨지면** 재배포 없이 `OPENCODE_CHILD_ENV_EXTRA` 에 쉼표로 변수 **이름**을 적어 열 수 있다(값이 아니라 이름이다). 단 위 차단 목록(`ANTHROPIC_API_KEY` 등 20개, `opencode-child-env.ts` 의 `HARD_DENIED`)은 이 탈출구로도 통과하지 못하고, 시도하면 WARN 로그가 남는다. 이 탈출구를 쓰게 됐다면 그 변수를 허용 목록에 정식으로 추가하는 후속 작업이 필요하다는 신호다.
   - **파일 경로**: `OPENCODE_CONFIG` env 를 지우는 것만으로는 **부족하다**. opencode CLI 는 그 env 가 없으면 기본 경로 `$XDG_CONFIG_HOME/opencode/opencode.json`(XDG 미설정이면 `$HOME/.config/opencode/opencode.json`)을 읽는다. 그래서 `agent-opencode.ts` 가 자식에게 `XDG_CONFIG_HOME` 을 **ai-agent 프로세스당 하나인 임시 디렉터리**(OS 임시 디렉터리 아래, 첫 opencode 요청에 지연 생성 후 프로세스 수명 동안 재사용)로 준다. HOME 은 바꾸지 않는다 — opencode 세션 상태가 `~/.local/share/opencode` 에 있어 `--session` 재개가 깨진다. 실제 opencode 바이너리(v1.18.31)로 확인한 동작이다.
     - ⚠ **npm 레지스트리 egress 필요 (재검토 D1)**: opencode 는 설정을 로드할 때 그 디렉터리 아래에 플러그인 npm 트리(`@opencode-ai/plugin`, 실측 약 61MB/3,648 파일)를 **스스로 설치**한다. 따라서 **파드 수명당 첫 opencode 요청 1회**는 npm 레지스트리로 나가는 egress 가 필요하다(실측 약 +4s). 막혀 있으면 그 첫 요청이 **약 70초 지연**된 뒤 진행되고, 이후 요청은 캐시를 재사용해 warm(약 0.6s)이다. 프록시/사설 레지스트리 환경이면 컨테이너 env 로 `npm_config_registry` 를 지정하는 것을 검토한다(설치기가 이 값을 읽는 것은 확인됨). 디렉터리 경로는 `mkdtemp` 의 **무작위 이름**이라 이미지에 미리 심어 둘 자리가 없다 — 고정 경로로 바꾸면 공유 `/tmp` 에 제3자가 `opencode.json` 을 선점할 수 있어 가드가 무너진다. 콜드 부트스트랩을 더 줄이려면 프로세스 기동 시 1회 pre-warm 이 남은 선택지다(현재 범위 밖, 후속). (요청별 디렉터리였다면 이 비용이 **매 채팅**에 붙었다 — 그래서 프로세스당 1개다.)
     - **데이터 디렉터리 (재검토 D3 → 이슈 #697 에서 닫음)**: 이 XDG 가드는 **설정** 디렉터리만 끊는다. opencode 의 ambient provider 인증은 `$XDG_DATA_HOME/opencode/auth.json`(기본 `~/.local/share/opencode`)에도 있을 수 있고, 그 경로는 `--session` 재개 때문에 일부러 살려 둔다.
       - **실측(2026-09-21, v1.18.31)**: `OPENCODE_CONFIG_CONTENT` 로만 자격증명을 주는 정상 실행은 `auth.json` 을 **만들지 않는다**(생기는 것은 세션 DB·로그뿐). 테넌트 apiKey 가 데이터 디렉터리에 남지도 않는다(전체 재귀 grep 0건). 그 파일은 `opencode auth login` 의 산물이다.
       - 따라서 위험은 **미리 심어진 파일**뿐이고, 이제 ai-agent 가 opencode spawn 직전에 그 파일의 존재를 확인해 **그 요청을 실패시킨다**(`opencode-ambient-auth-guard.ts`). 기동 실패가 아니라 요청 단위인 이유는 sdk/cli 테넌트까지 멈추지 않기 위해서다.
       - ⚠ **`.local/share/opencode` 를 마운트하지 마라**. 마운트하면 위 가드에 걸려 opencode 채팅이 전부 실패한다(조용히 잘못 과금되는 것보다 낫다는 판단). 차트에도 같은 경고를 주석으로 박아 뒀다.
       - 로컬 개발 머신은 보통 개발자가 `opencode auth login` 을 한 적이 있어 이 파일이 이미 있다 — 그때만 `OPENCODE_ALLOW_AMBIENT_AUTH=1` 로 끌 수 있다(끄면 매 요청 WARN). **운영에는 절대 설정하지 않는다.**
   - ⚠ **배포 조치(필수)**: aiagent Deployment 의 `.config/opencode` subPath 마운트는 **차트에서 이미 제거했다**(`~/k8s/smart-fire-hub/templates/aiagent-deployment.yaml`, 2026-09-21, 이슈 #697). 그 마운트는 이 단계가 폐기한 "배포 측 전역 설정 상속"을 위해 존재하던 것이라 이제 쓰임이 없고, 남겨 두면 코드 가드가 (리팩터링·버전업 등으로) 무효화되는 순간 전역 provider 가 테넌트 설정을 조용히 이기는 상태로 되돌아간다.
     - **차트 파일을 고친 것과 클러스터에 적용된 것은 다르다** — `helm upgrade` 후 `kubectl get deploy aiagent -o yaml` 로 그 마운트가 실제로 사라졌는지 확인할 것.
     - **대가(재검토 D1)**: 그 PVC 가 opencode 의 플러그인 npm 캐시 자리도 겸하고 있었으므로, 제거하면 그 캐시는 PVC 수명이 아니라 **파드 수명**을 따른다 — 즉 파드 재시작마다 위 "첫 요청 1회 콜드 부트스트랩"이 다시 일어난다. 요청마다가 아니므로 수용 가능한 비용으로 판단했다.
   - **컨테이너의 `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN` 은 두지 않는다 (#706, V126 이후).** AI 자격증명은 이제 **테넌트 전용**이다 — 플랫폼 평면(`system_settings` 의 `ai.credential`, `/api/platform/settings/ai-credential`)은 삭제됐고 V126 이 그 행과 옛 3키를 지운다(복사 마이그레이션 없음). 자기 자격증명이 없는 테넌트는 채팅·프로액티브·AI_CLASSIFY 가 API 단에서 명확한 오류로 멈추고, 테넌트 관리자가 설정 › AI 에이전트에서 저장하면 동작한다.
     - **ai-agent 는 ambient 자격증명을 쓰지 않는다 (#708).** 채팅(sdk/cli/cli-api)·프로액티브·분류·GraphRAG completion·검증 라우트 모두 `claude-child-env.ts` 의 공용 헬퍼로 자식 env 를 만든다 — `ANTHROPIC_*`(API 키·`ANTHROPIC_AUTH_TOKEN`·`ANTHROPIC_BASE_URL` 등), `CLAUDE_CODE_OAUTH_*`, `CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY`, `AWS_*` 를 걷어내고 **요청 자격증명 하나만** 싣는다. 요청에 자격증명이 없으면 자식을 띄우기 전에 한국어 오류로 멈춘다(키체인·`~/.claude` 로그인은 env 로 가릴 수 없어 spawn 전 차단이 유일한 방어선). 그래서 컨테이너에 키를 넣어도 쓰이지 않지만, 혼란을 피하려고 여전히 두지 않는다.
     - ⚠ **로컬 dev 챗도 키체인 폴백이 없다.** 예전엔 `ai.agent_type=cli` + 토큰 미설정이면 호스트 `claude` 로그인(macOS 키체인)으로 동작했지만 이제 "AI 자격증명이 설정되지 않았습니다" 오류가 난다. 개발 테넌트의 설정 › AI 에이전트에 실제 OAuth 토큰(`claude setup-token`) 또는 API 키를 저장해야 한다.
     - **재시도 상한 (#711)**: 채팅·분류 자식은 `CLAUDE_CODE_MAX_RETRIES=2`, 검증 라우트는 `0` 으로 고정된다(컨테이너 값은 무시). Claude Code 기본값 10 은 401 까지 재시도해 잘못된 키로 약 3분 대기한 뒤에야 실패했다. 인증 실패는 이제 채팅에 "API 키 또는 OAuth 토큰을 다시 등록" 안내 `error` 로 한 번만 온다.
     - 개발 스크립트(`graphrag/dump-extraction.ts`, `graphrag/eval/run-eval.ts`)만 진입점에서 `CLAUDE_CODE_OAUTH_TOKEN`/`ANTHROPIC_API_KEY` 를 읽어 명시적으로 넘긴다(서버 경로 아님).
     - **V126 배포 직후**: 자기 행이 없는 테넌트는 AI 가 즉시 멈춘다(의도). api + web + admin 은 반드시 함께 배포한다(admin 이 삭제된 플랫폼 AI 엔드포인트를 부르면 404).
     - **V127 (AI 동작 설정도 테넌트 전용)**: `system_settings` 의 `ai.%` 행을 전부 지운다. `ai.model`/`ai.max_turns`/`ai.system_prompt`/`ai.temperature`/`ai.max_tokens`/`ai.session_max_tokens` 는 "테넌트 값 → 코드 기본값(`AiBehaviorDefaults`: claude-sonnet-5 / 10 / 슬림 프롬프트 / 1.0 / 16384 / 50000)"으로 해석되고 플랫폼 설정 화면·API 에서 사라졌다. **배포 전** prod `system_settings` 의 `ai.%` 값이 시드와 다른지 확인할 것 — 운영자가 바꿔 둔 값은 V127 이후 코드 기본값으로 대체된다(필요한 워크스페이스는 자기 설정에서 저장).
   - 테넌트가 opencode 자격증명을 저장하지 않았거나(providerId/baseUrl 미설정) 불완전하면 채팅은 명확한 `error` SSE(chat) 또는 400(proactive, missingCredential 가드)로 종료된다 — 배포 측 전역 설정으로 조용히 폴백하지 않는다(fail-closed).
   - **배포 후 필수 수동 검증 (Ruling #34)** — `OPENCODE_CONFIG_CONTENT`(요청별, 테넌트 provider)가
     PVC 전역 `opencode.json`/`OPENCODE_CONFIG` 를 실제로 **이긴다**는 것은 자동화 테스트로
     확인할 수 없다(진짜 `opencode` 바이너리가 있어야 한다 — 테스트는 그 바이너리를 띄우지
     않는다). 디스크에 있던 옛 전역 설정 경로는 이미 지워졌으므로, 병합 순서가 기대와 다르면
     **조용히 예전 방식(배포 전체가 같은 사내 계정 하나로 과금)으로 되돌아간다** — 이 단계
     자체가 없애려던 그 상태다. 첫 배포 직후, 그리고 ai-agent 이미지를 다시 빌드할 때마다
     실제 배포 환경에서 양방향으로 확인한다:
     1. PVC 전역 opencode 설정이 존재하거나(레거시 잔재) 도달 불가능한 provider 를 가리키는
        상태에서, 테넌트 자격증명을 저장한 테넌트의 채팅이 **정상 응답한다** — 전역 설정이
        끼어들지 않는다는 뜻이다.
     2. 반대로 그 테넌트의 저장된 `baseURL` 을 일부러 도달 불가능한 주소로 바꾸면, 채팅이
        `error` SSE 로 **명확히 실패한다** — 전역 설정으로 조용히 폴백해 성공한 것처럼 보이면
        병합 순서가 틀렸다는 신호다.
     3. 같은 테넌트에서 파이프라인의 `AI_CLASSIFY` 스텝을 한 번 돌려, 분류도 같은 테넌트
        provider 로 나가는지 확인한다(분류·GraphRAG 추출 경로는 채팅과 별도 코드 경로라 채팅
        확인만으로는 보증되지 않는다).
     - `opencode-ai` 패키지는 Dockerfile 에서 **버전 핀 없이** `npm install -g` 로 설치된다 —
       위 확인은 동작을 한 번 보증할 뿐 버전을 보증하지 않으므로, ai-agent 이미지를 재빌드할
       때마다(즉 `opencode-ai` 가 새 버전으로 바뀔 수 있을 때마다) 다시 확인한다.
3. **firehub 도구 인증**: 별도 조치 불필요 — ai-agent 가 요청별 config(`OPENCODE_CONFIG_CONTENT`)의 `mcp.firehub.environment` 로 `INTERNAL_SERVICE_TOKEN`/`USER_ID`/`TENANT_ID` 및 GraphRAG completion 용 `AI_CREDENTIAL_*`(테넌트의 opencode provider 자격증명, Ruling #30) 을 주입한다(사용자별 격리). opencode 본체 env 에서는 내부 토큰과 ambient Anthropic 자격증명이 모두 제거된다.
4. **도구 권한**: 요청별 config 가 빌트인 도구를 비활성(`tools`)하고 `permission` 으로 `firehub_*` 만 허용한다(채팅에서 bash/파일/네트워크 접근 차단).
5. **위임 차단 + 단일 에이전트 직접처리 (2026-06-24)**: 요청별 config 의 `agent` 블록이 메인(`build`)에서 `task` 위임을 전면 deny 하고 빌트인 `general` 서브에이전트를 disable 한다. 약한 모델(gemma)이 firehub 전용 subagent 대신 비격리 `general` 로 위임해 소스를 훑으며 멈추고(응답 지연) 내부 소스를 노출하던 문제(#0 보안)를 차단한다. opencode 경로는 위임 없이 `OPENCODE_SYSTEM_PROMPT` 로 firehub 도구를 직접 호출·요약한다(Claude SDK 경로의 위임 구조와 분리).

> ⚠ **알려진 한계 — PII 마스킹(opencode 경로)**: PII 마스킹은 프롬프트 지시에만 의존하며 코드 레벨 강제 계층이 없다. 약한 모델(gemma)은 마스킹 규칙을 따르지 않아 조회/분석 결과에 **실명·이메일 등 원본 PII 가 노출될 수 있다**(2026-06-24 실측). 강한 모델(Claude SDK 경로)은 프롬프트를 준수하나 보장은 아니다. 운영 결정으로 위험을 감수하고 배포함 — PII 민감 데이터에 opencode 옵션 사용 시 유의. 근본 해소는 MCP 도구 출력의 코드 레벨 컬럼 마스킹(후속 과제).

### 게이트웨이 스키마 호환 (`propertyNames` 자동 제거)

일부 OpenAI-호환 게이트웨이(예: Bedrock OpenAI-호환 엔드포인트)는 JSON Schema 의 **`propertyNames`** 키를 거부해, 해당 키가 포함된 도구 정의가 실린 요청을 `400 Generation failed` 로 반려한다(2026-06-24 실측: firehub 의 `z.record(z.string(), …)` 파라미터가 `propertyNames` 를 내보냄 — `add_row` 등). Anthropic API 직결(`sdk`/`cli`/`cli-api`)은 영향 없음.

→ **자동 처리됨**: OpenCode 경로는 stdio MCP 서버에 `OPENCODE_SCHEMA_COMPAT=1` 을 주입해 tools/list 응답 스키마에서 `propertyNames` 를 재귀 제거한다(`src/mcp/schema-compat.ts`). `propertyNames`(키는 문자열)는 JSON 키가 항상 문자열이라 의미상 잉여이므로 제거해도 동작 손실이 없다. 실측상 이 정제 후 firehub 전체 도구셋(88개)이 게이트웨이를 통과한다.

> 다른 게이트웨이가 `propertyNames` 외 다른 스키마 키워드를 거부할 경우, 같은 `schema-compat.ts` 의 `stripPropertyNames` 패턴을 확장하면 된다.

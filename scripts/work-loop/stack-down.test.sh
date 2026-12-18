#!/usr/bin/env bash
# work-loop-stack.sh down 의 「공유 바탕이 없을 때」 동작(shared_base_absent) 시험 — 가짜 docker 만 쓴다(WD-1617).
# 왜: 공유 바탕 컨테이너·볼륨이 통째로 사라지면 내 DB·버킷도 없는데, down 이 바탕 healthy 를 기다리다 실패해 상태 파일이 남았다.
# 진짜 docker·진짜 상태 폴더는 건드리지 않는다. 사용법: bash scripts/work-loop/stack-down.test.sh
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAKE_DIR="$(mktemp -d)"
trap 'rm -rf "$FAKE_DIR"' EXIT
mkdir -p "$FAKE_DIR/bin" "$FAKE_DIR/state" "$FAKE_DIR/log"
export FAKE_DIR
export PATH="$FAKE_DIR/bin:$PATH"

# 가짜 docker — FAKE_DIR 의 파일 내용으로 응답하고 모든 호출을 calls 에 한 줄씩 남긴다.
# 공유 바탕 project(-p work-loop-shared) 호출만 파일로 응답하고, 내 project·legacy 조회 등은 출력 없이 성공한다.
cat > "$FAKE_DIR/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_DIR/calls"
case "$*" in
  *"volume ls"*)
    cat "$FAKE_DIR/volumes" 2>/dev/null
    exit 0 ;;
  *"-p work-loop-shared "*" ps -aq"*)
    [ -e "$FAKE_DIR/ps_fail" ] && exit 1
    cat "$FAKE_DIR/shared_ps" 2>/dev/null
    exit 0 ;;
  *"-p work-loop-shared "*"ps --format"*)
    [ -e "$FAKE_DIR/ps_fail" ] && exit 1
    cat "$FAKE_DIR/shared_health" 2>/dev/null
    exit 0 ;;
esac
exit 0
EOF
chmod +x "$FAKE_DIR/bin/docker"

# 가짜 ss·lsof — 어떤 포트도 듣는 곳이 없는 것처럼 빈 출력으로 성공한다(진짜 호스트 포트 상태에 시험이 흔들리지 않게).
printf '#!/usr/bin/env bash\nexit 0\n' > "$FAKE_DIR/bin/ss"
printf '#!/usr/bin/env bash\nexit 0\n' > "$FAKE_DIR/bin/lsof"
chmod +x "$FAKE_DIR/bin/ss" "$FAKE_DIR/bin/lsof"

# 함수만 불러온다. source 앞의 임시 대입은 source 후 사라지므로 LIVE_STACK_NAME 은 export 로 둔다.
export LIVE_STACK_NAME=work-loop
unset WL_SHARED_PROJECT WL_SHARED_PG_PORT WL_SHARED_S3_PORT WL_SHARED_CONSOLE_PORT
# 포트 예약 폴더·락 경로는 cmd_down → load_state → shared_paths 가 WL_* 환경변수로 매번 다시 정하므로,
# source 전에 임시 폴더로 export 해 둬야 release_ports 가 진짜 /tmp/work-loop-shared-* 를 건드리지 않는다.
export WL_SHARED_PORTS_DIR="$FAKE_DIR/ports"
export WL_SHARED_LOCK="$FAKE_DIR/shared.lock"
export WL_STARTUP_LOCK="$FAKE_DIR/startup.lock"
WL_STACK_LIB=1 source "$HERE/../work-loop-stack.sh"
set +e  # source 한 스크립트의 set -e 를 풀어 실패 시험이 중간에 끊기지 않게 한다

# 진짜 상태 폴더를 쓰지 않도록 임시 폴더로 덮는다(포트 예약·락 경로는 위에서 WL_* 로 이미 덮었다).
STATE_DIR="$FAKE_DIR/state"
LOG_DIR="$FAKE_DIR/log"
STATE_FILE="$STATE_DIR/stack.env"
WEB_DIST_DIR="$FAKE_DIR/web-dist"
export WL_DOWN_WAIT_SECS=0

. "$HERE/../husky/test-helpers.sh"

OUT=""
RC=0

# 가짜 docker 입력을 비운다.
reset_fake() {
  rm -f "$FAKE_DIR/ps_fail" "$FAKE_DIR/calls"
  : > "$FAKE_DIR/shared_ps"
  : > "$FAKE_DIR/shared_health"
  : > "$FAKE_DIR/volumes"
}

# 내 DB·버킷을 만든 상태 파일을 새로 쓴다: write_state [WL_OWN_DB 값]
write_state() {
  {
    echo "STACK_ID=work-loop-test"
    echo "CREATED_DB=1"
    echo "CREATED_BUCKET=1"
    echo "WL_OWN_DB=${1:-0}"
  } > "$STATE_FILE"
}

# cmd_down 을 서브셸에서 돌린다(trap·변수 오염 방지). 출력은 OUT, 반환값은 RC.
run_down() {
  OUT="$( ( cmd_down ) 2>&1 )"
  RC=$?
}

# expect <이름> <기대 rc> <상태 파일 있음(1)/없음(0)> [출력에 있어야 할 문자열]
expect() {
  # 끝에 ; 를 붙여 정확히 비교한다 — check 는 부분 문자열 비교라 rc=1 이 rc=127 에도 맞는다
  check "$1" "rc=$RC;" "rc=$2;"
  check "$1 (상태 파일)" "state=$([ -f "$STATE_FILE" ] && echo 1 || echo 0);" "state=$3;"
  [ -n "${4:-}" ] && check "$1 (출력)" "$OUT" "$4"
  return 0
}

# has_call <이름> <패턴> <있음|없음> : 가짜 docker 호출 기록에 패턴이 있는지(없음을 기대할 수도 있다) 단언한다
has_call() {
  check "$1" "call=$(grep -q -- "$2" "$FAKE_DIR/calls" 2>/dev/null && echo 있음 || echo 없음);" "call=$3;"
}

# 1. 컨테이너·볼륨이 모두 없으면 down 은 성공하고 상태 파일을 지운다
reset_fake
write_state 0
run_down
expect absent_down_succeeds 0 0 "이 없다 — 컨테이너·볼륨이 함께 사라져"
# 바탕이 없으니 공유 바탕에 exec(DROP DATABASE·mc rb)를 하지 않았어야 한다
has_call absent_down_no_exec ' exec ' 없음

# 2. 컨테이너가 있는데 unhealthy 면 지금처럼 실패하고 상태 파일을 남긴다
reset_fake
write_state 0
echo abc123 > "$FAKE_DIR/shared_ps"
printf 'db unhealthy\nminio healthy\n' > "$FAKE_DIR/shared_health"
echo work-loop-shared_pgdata > "$FAKE_DIR/volumes"
run_down
expect unhealthy_down_fails 1 1 "healthy 가 아니라"

# 3. docker 데몬에 닿지 못하면 「없음」으로 보지 않고 실패한다
reset_fake
write_state 0
touch "$FAKE_DIR/ps_fail"
run_down
expect docker_unreachable_not_absent 1 1

# 4. 컨테이너는 없고 볼륨만 남았으면 데이터가 있을 수 있으니 「없음」이 아니다
reset_fake
write_state 0
echo work-loop-shared_pgdata > "$FAKE_DIR/volumes"
run_down
expect volumes_only_not_absent 1 1

# 5. --own-db 스택(minio 만 필요)도 바탕이 없으면 성공
reset_fake
write_state 1
run_down
expect own_db_absent 0 0 "이 없다 — 컨테이너·볼륨이 함께 사라져"

# 6. shared_base_absent 직접 판정
reset_fake
shared_base_absent; check direct_empty_is_absent "rc=$?;" "rc=0;"
touch "$FAKE_DIR/ps_fail"
shared_base_absent; check direct_ps_fail_not_absent "rc=$?;" "rc=1;"
reset_fake
echo work-loop-shared_pgdata > "$FAKE_DIR/volumes"
shared_base_absent; check direct_volume_not_absent "rc=$?;" "rc=1;"
reset_fake
echo abc123 > "$FAKE_DIR/shared_ps"
shared_base_absent; check direct_container_not_absent "rc=$?;" "rc=1;"

# 7. 바탕이 없으면(첫 healthy 확인 실패) up 이 compose up -d --no-recreate 로 새로 만든다
reset_fake
ensure_shared > "$FAKE_DIR/ensure.out" 2>&1
RC=$?
check absent_ensure_shared_rc "rc=$RC;" "rc=0;"
has_call absent_ensure_shared_creates 'up -d --no-recreate' 있음

finish

#!/usr/bin/env bash
# work-loop-stack.sh 의 프로세스 그룹 리더 식별 읽기 함수(proc_start·current_pidns) 시험 (WD-1618).
# 왜: Pod 재생성 뒤 stack.env 의 옛 PGID 를 남의 그룹이 쓰고 있어도 신호를 보내지 않으려면 리더 식별을 읽을 수 있어야 한다.
# 사용법: bash scripts/work-loop/stack-pgid.test.sh
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAKE_DIR="$(mktemp -d)"
# 시험이 띄운 프로세스 그룹은 중간에 실패하거나 끊겨도 남지 않게 EXIT 에서 모두 치운다(spawned 에 pgid 를 적는다)
trap 'for p in $(cat "$FAKE_DIR/spawned" 2>/dev/null); do kill -KILL -- "-$p" 2>/dev/null; done; rm -rf "$FAKE_DIR"' EXIT
mkdir -p "$FAKE_DIR/bin" "$FAKE_DIR/state" "$FAKE_DIR/log"
export FAKE_DIR
export PATH="$FAKE_DIR/bin:$PATH"

# 가짜 docker — 이 시험은 docker 를 부르지 않으므로 아무것도 하지 않고 성공한다.
printf '#!/usr/bin/env bash\nexit 0\n' > "$FAKE_DIR/bin/docker"
chmod +x "$FAKE_DIR/bin/docker"

export LIVE_STACK_NAME=work-loop
unset WL_SHARED_PROJECT WL_SHARED_PG_PORT WL_SHARED_S3_PORT WL_SHARED_CONSOLE_PORT
export WL_SHARED_PORTS_DIR="$FAKE_DIR/ports"
export WL_SHARED_LOCK="$FAKE_DIR/shared.lock"
export WL_STARTUP_LOCK="$FAKE_DIR/startup.lock"
WL_STACK_LIB=1 source "$HERE/../work-loop-stack.sh"
set +e  # source 한 스크립트의 set -e 를 풀어 실패 시험이 중간에 끊기지 않게 한다

STATE_DIR="$FAKE_DIR/state"
LOG_DIR="$FAKE_DIR/log"
STATE_FILE="$STATE_DIR/stack.env"
WEB_DIST_DIR="$FAKE_DIR/web-dist"

. "$HERE/../husky/test-helpers.sh"

# 1. proc_start — 지금 셸의 시작 시각은 비어 있지 않고 공백이 없다
s="$(proc_start $$)"
r=ok
[ -n "$s" ] || r=empty
case "$s" in *" "*) r=space;; esac
check proc_start_self "r=$r;" "r=ok;"

# 2. 같은 pid 를 두 번 읽으면 같은 값이다
a="$(proc_start $$)"
b="$(proc_start $$)"
# check 는 부분 문자열 비교라 빈 값끼리도 통과한다 — 값이 있는지 먼저 보고 [ = ] 로 같음을 본다(WD-1618 리뷰 후속)
r=ok; [ -n "$a" ] || r=empty
check proc_start_stable_nonempty "r=$r;" "r=ok;"
r=same; [ "$a" = "$b" ] || r="diff:[$a][$b]"
check proc_start_stable "r=$r;" "r=same;"

# 3. 끝난 프로세스는 빈 문자열·종료 0 (set -e 스크립트가 죽지 않게)
# pid_max 최대값(4194304)보다 큰 pid 는 있을 수 없다 — 방금 끝난 pid 는 바쁜 CI 에서 곧 다시 쓰일 수 있어 쓰지 않는다
p=4194305
v="$(proc_start $p)"
rc=$?
check proc_start_dead_empty "rc=$rc;v=[$v];" "rc=0;v=[];"

# 3-1. TZ 가 달라도 같은 pid 의 값은 같다
a="$(TZ=Asia/Seoul proc_start $$)"
b="$(TZ=UTC proc_start $$)"
# 빈 값끼리 같다고 통과하지 않게 값이 있는지도 본다
r=ok; [ -n "$a" ] || r=empty
check proc_start_tz_nonempty "r=$r;" "r=ok;"
r=same; [ "$a" = "$b" ] || r="diff:[$a][$b]"
check proc_start_tz_stable "r=$r;" "r=same;"
if [ -r /proc/$$/stat ]; then
  case "$a" in "st:"*) r=ok;; *) r="bad:$a";; esac
  check proc_start_st_prefix "r=$r;" "r=ok;"
fi

# 4. current_pidns — Linux 면 pid:[…], /proc 이 없으면(macOS) 빈 값이라 네임스페이스 확인을 건너뛴다
v="$(current_pidns)"
if [ -e /proc/self/ns/pid ]; then
  case "$v" in *"pid:["*) r=ok;; *) r="bad:$v";; esac
  check pidns_format "r=$r;" "r=ok;"
else
  check pidns_format "[$v]" "[]"
fi

# 이 아래 시험은 current_pidns 를 재정의해 지금 네임스페이스를 FAKE_NS 로 덮는다(비면 진짜 값)
real_ns="$(current_pidns)"
FAKE_NS="$real_ns"
current_pidns() { printf '%s' "$FAKE_NS"; }

# --- stop_groups 식별 확인 (진짜 프로세스 그룹을 띄워 신호 여부를 본다) ---
# spawn_group — 새 프로세스 그룹의 sleep 을 띄우고 그 pid(=pgid)를 낸다.
spawn_group() {
  perl -e 'setpgrp(0,0); exec @ARGV' sleep 300 >/dev/null 2>&1 &
  echo $! >> "$FAKE_DIR/spawned"
  echo $!
}
# alive_of <pgid> — 그룹이 살아 있으면 alive, 아니면 dead.
alive_of() {
  if kill -0 -- "-$1" 2>/dev/null; then echo alive; else echo dead; fi
}
# wait_group <pgid> — 새 그룹이 만들어질 때까지(pgid 가 곧 자기 pid) 최대 5초 0.1초 간격으로 기다린다.
wait_group() {
  local i=0
  while [ "$i" -lt 50 ]; do
    if kill -0 -- "-$1" 2>/dev/null; then return 0; fi
    sleep 0.1
    i=$((i + 1))
  done
  return 0
}
# reap <pgid> — 시험이 남긴 그룹을 치운다.
reap() { kill -KILL -- "-$1" 2>/dev/null; return 0; }
FAKE_START=Mon_Jan_1_00:00:00_2001

# 6. 식별이 맞으면 종료한다
g="$(spawn_group)"; wait_group "$g"
out="$(stop_groups "t=$g=$(proc_start $g)")"
check ident_match_killed "$(alive_of $g)" "dead"
case "$out" in *"종료 중"*) r=ok;; *) r=no;; esac
check ident_match_logged "$r" "ok"
reap "$g"

# 7. 시작 시각이 다르면 신호를 보내지 않는다
g="$(spawn_group)"; wait_group "$g"
out="$(stop_groups "t=$g=$FAKE_START")"
check ident_mismatch_spared "$(alive_of $g)" "alive"
case "$out" in *"신호 보내지 않음"*"시작 시각 다름"*) r=ok;; *) r=no;; esac
check ident_mismatch_logged "$r" "ok"
case "$out" in *"종료 중"*) r=bad;; *) r=ok;; esac
check ident_mismatch_no_kill_log "$r" "ok"
reap "$g"

# 8. PID 네임스페이스가 다르면 식별이 맞아도 신호를 보내지 않는다
g="$(spawn_group)"; wait_group "$g"
STACK_PIDNS="pid:[1]"; FAKE_NS="pid:[2]"
out="$(stop_groups "t=$g=$(proc_start $g)")"
unset STACK_PIDNS; FAKE_NS="$real_ns"
check pidns_mismatch_spared "$(alive_of $g)" "alive"
case "$out" in *"신호 보내지 않음"*"다른 PID 네임스페이스"*) r=ok;; *) r=no;; esac
check pidns_mismatch_logged "$r" "ok"
reap "$g"

# 9. 기록된 네임스페이스가 비면 네임스페이스 확인을 건너뛴다
g="$(spawn_group)"; wait_group "$g"
STACK_PIDNS=""; FAKE_NS="pid:[2]"
stop_groups "t=$g=$(proc_start $g)" >/dev/null
unset STACK_PIDNS; FAKE_NS="$real_ns"
check pidns_empty_skips_check "$(alive_of $g)" "dead"
reap "$g"

# 10. 식별이 적히지 않은 옛 stack.env 는 지금처럼 종료한다(두 칸·빈 셋째 칸)
g="$(spawn_group)"; wait_group "$g"
stop_groups "t=$g" >/dev/null
check legacy_no_ident_killed "$(alive_of $g)" "dead"
reap "$g"
g="$(spawn_group)"; wait_group "$g"
stop_groups "t=$g=" >/dev/null
check legacy_empty_ident_killed "$(alive_of $g)" "dead"
reap "$g"

# spawn_orphan_group — 리더는 곧 끝나고 자식만 남는 새 프로세스 그룹을 띄우고 그 pgid 를 낸다.
# 리더 pid 가 적히고 리더가 끝날 때까지 최대 5초 0.1초 간격으로 기다린다 — 시간이 다 되면 종료 1(pgid 는 그래도 낸다).
spawn_orphan_group() {
  local g="" i=0
  rm -f "$FAKE_DIR/leader.pid"
  perl -e 'setpgrp(0,0); print "$$\n"; if (fork) { exit 0 } sleep 300' > "$FAKE_DIR/leader.pid" 2>/dev/null &
  while [ "$i" -lt 50 ]; do
    g="$(head -1 "$FAKE_DIR/leader.pid" 2>/dev/null)"
    if [ -n "$g" ] && ! kill -0 "$g" 2>/dev/null; then break; fi
    sleep 0.1
    i=$((i + 1))
  done
  [ -n "$g" ] && echo "$g" >> "$FAKE_DIR/spawned"
  echo "$g"
  [ "$i" -lt 50 ]
}
# stop_same_ns <인자…> — 기록된 네임스페이스와 지금 네임스페이스를 같게(pid:[7]) 두고 stop_groups 를 부른다.
# 서브셸에서 돌려 STACK_PIDNS·FAKE_NS 가 다음 시험에 남지 않게 한다.
stop_same_ns() {
  ( STACK_PIDNS="pid:[7]"; FAKE_NS="pid:[7]"; stop_groups "$@" )
}

# 11. 리더는 죽고 자식만 남은 그룹은 네임스페이스를 모르면 우리 고아인지 남의 그룹인지 가릴 수 없어 신호를 보내지 않고 남은 pid 를 알린다
g="$(spawn_orphan_group)"
rc=$?
r=ok; [ "$rc" -eq 0 ] || r=timeout
check leader_wait_not_timed_out "r=$r;" "r=ok;"
check leader_gone "$([ -z "$(proc_start $g)" ] && echo gone || echo present)" "gone"
check leader_dead_group_alive_before "$(alive_of $g)" "alive"
out="$(stop_groups "t=$g=$FAKE_START")"
check leader_dead_group_alive_spared "$(alive_of $g)" "alive"
case "$out" in *"신호 보내지 않음"*"리더가 없어"*"남은 pid: "[0-9]*) r=ok;; *) r="no:$out";; esac
check leader_dead_logged "$r" "ok"
reap "$g"

# 11-3. 같은 PID 네임스페이스이고 남은 프로세스가 이 워크트리에서 돌면 리더 없는 그룹 G 는 우리 고아다 — 종료한다(WD-1618 리뷰 후속)
# 시험이 띄운 그룹의 작업 폴더는 지금 셸의 폴더다 — 그 폴더를 이 스택의 WORKTREE 로 둔다
WORKTREE="$PWD"
g="$(spawn_orphan_group)"
check same_ns_orphan_alive_before "$(alive_of $g)" "alive"
out="$(stop_same_ns "t=$g=$FAKE_START")"
check same_ns_orphan_killed "$(alive_of $g)" "dead"
case "$out" in *"종료 중"*) r=ok;; *) r="no:$out";; esac
check same_ns_orphan_logged "$r" "ok"
reap "$g"

# 11-3-0. api 처럼 STATE_DIR 에서 도는 고아도 우리 것이다
g="$(spawn_orphan_group)"
( WORKTREE="$FAKE_DIR/other-worktree"; STATE_DIR="$PWD"; stop_same_ns "t=$g=$FAKE_START" >/dev/null )
check same_ns_state_dir_orphan_killed "$(alive_of $g)" "dead"
reap "$g"

# 11-3-1. 같은 네임스페이스여도 남은 프로세스가 다른 폴더에서 돌면(우리 그룹이 끝난 뒤 PID G 를 남이 받아 만든 그룹) 신호하지 않는다
g="$(spawn_orphan_group)"
out="$(WORKTREE="$FAKE_DIR/other-worktree"; stop_same_ns "t=$g=$FAKE_START")"
check same_ns_foreign_orphan_spared "$(alive_of $g)" "alive"
case "$out" in *"신호 보내지 않음"*"리더가 없어"*) r=ok;; *) r="no:$out";; esac
check same_ns_foreign_orphan_logged "$r" "ok"
reap "$g"

# 11-4. save_pgid — 서비스가 이미 끝나 식별을 읽지 못하면 빈 값 대신 none 을 적는다(WD-1618 리뷰 후속)
: > "$STATE_FILE"
save_pgid API 4194305
check save_pgid_dead_none "$(cat "$STATE_FILE" | tr '\n' ';')" "API_PGID=4194305;API_PGID_START=none;"
: > "$STATE_FILE"
g="$(spawn_group)"; wait_group "$g"
save_pgid WEB "$g"
r=ok; grep -qx "WEB_PGID_START=$(proc_start "$g")" "$STATE_FILE" || r="bad:$(cat "$STATE_FILE")"
check save_pgid_alive_ident "r=$r;" "r=ok;" "=none"
reap "$g"
rm -f "$STATE_FILE"

# 11-5. 식별 none — 리더가 없고 같은 네임스페이스면 종료, 네임스페이스를 모르면 신호 없음
g="$(spawn_orphan_group)"
stop_same_ns "t=$g=none" >/dev/null
check none_same_ns_orphan_killed "$(alive_of $g)" "dead"
reap "$g"
g="$(spawn_orphan_group)"
out="$(stop_groups "t=$g=none")"
check none_unknown_ns_orphan_spared "$(alive_of $g)" "alive"
case "$out" in *"신호 보내지 않음"*"리더가 없어"*) r=ok;; *) r="no:$out";; esac
check none_unknown_ns_orphan_logged "$r" "ok"
reap "$g"

# 11-6. 식별 none 인데 지금 PID G 의 리더가 있으면 PID 가 다시 쓰인 것 — 같은 네임스페이스여도 신호하지 않는다
g="$(spawn_group)"; wait_group "$g"
out="$(stop_same_ns "t=$g=none")"
check none_leader_present_spared "$(alive_of $g)" "alive"
case "$out" in *"신호 보내지 않음"*"적을 때 리더 없음"*) r=ok;; *) r="no:$out";; esac
check none_leader_present_logged "$r" "ok"
reap "$g"

# 11-1. 빈 인자·숫자가 아닌 인자는 /proc/stat 같은 엉뚱한 파일을 읽지 않고 빈 값
check proc_start_empty_arg "[$(proc_start "")]" "[]"
check proc_start_non_numeric "[$(proc_start abc)]" "[]"

# 11-2. load_state 는 셸에 남은 식별 값을 지우고 상태 파일 값만 쓴다(옛 형식 파일엔 식별이 없다)
STACK_PIDNS="pid:[9]"; API_PGID_START=stale
printf 'API_PGID=1\n' > "$STATE_FILE"
load_state
check load_state_clears_ident "ns=[${STACK_PIDNS:-}];st=[${API_PGID_START:-}];" "ns=[];st=[];"
rm -f "$STATE_FILE"

# 12. cmd_down 과 같은 인자 모양으로 load_state 뒤 부르면 상태 파일의 식별이 쓰인다
g="$(spawn_group)"; wait_group "$g"
printf 'API_PGID=%s\nAPI_PGID_START=%s\n' "$g" "$FAKE_START" > "$STATE_FILE"
load_state
stop_groups "api=${API_PGID:-}=${API_PGID_START:-}" >/dev/null
check down_reads_state "$(alive_of $g)" "alive"
reap "$g"
rm -f "$STATE_FILE"

finish

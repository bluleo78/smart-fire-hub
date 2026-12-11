#!/usr/bin/env sh
# 풀테스트 단계별 기록·재개 검증 (WD-1425, smart-workplace WP-2417 이식) — 임시 git 저장소(+ bare 원격)에서
#   1) stage_record·stage_last 왕복과 500줄 상한, 2) full-regression.sh 가 단계별 기록으로 어떤 단계를 돌고 건너뛰는지를 단언한다.
# 회귀는 FULL_REGRESSION_CMD(가짜 회귀)로 대신한다 — 단계별 결정은 STAGE_RUN_<키> 환경변수로 넘어온다.
# 공유 기록을 건드리지 않게 PREPUSH_VERIFIED_FILE·FULL_REGRESSION_STAGES_FILE 은 늘 임시 경로다.
#
# 사용: 리포지토리 루트에서 `sh scripts/husky/stage-record.test.sh`

set -e
HOOKS="$(cd "$(dirname "$0")" && pwd)"
. "$HOOKS/test-helpers.sh"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export PREPUSH_VERIFIED_FILE="$TMP/verified"
export FULL_REGRESSION_STAGES_FILE="$TMP/stages"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

git init -q --bare "$TMP/remote.git"
git init -q -b main "$TMP/work"
cd "$TMP/work"
git remote add origin "$TMP/remote.git"
printf '.claude/worktrees/\n' > .git/info/exclude

. "$HOOKS/noncode.sh"
. "$HOOKS/gate-scope.sh"
. "$HOOKS/stage-record.sh"

# commit_file <경로> <내용> — 파일을 쓰고 커밋한다.
commit_file() {
  mkdir -p "$(dirname "$1")"
  printf '%s\n' "$2" > "$1"
  git add -A
  git commit -qm "change $1"
}

# run_fr — 가짜 회귀를 돌려 단계 줄과 STAGE_RUN_* 를 출력한다(기준 origin/green).
run_fr() {
  FULL_REGRESSION_BASE=origin/green \
    FULL_REGRESSION_CMD='echo "RUN web-vitest=$STAGE_RUN_WEB_VITEST web-e2e=$STAGE_RUN_WEB_E2E api-gradle=$STAGE_RUN_API_GRADLE"' \
    sh "$HOOKS/full-regression.sh" 2>&1
}

# mark_all <pass|fail> — 지금 HEAD 로 세 단계를 모두 기록한다.
mark_all() {
  for k in web-vitest web-e2e api-gradle; do stage_record "$1" "$k" "$(git rev-parse HEAD)"; done
}

# ---- 1) 단위: 기록 왕복·상한 ----
check "기록 없으면 stage_last 는 빈 출력" "[$(stage_last web-vitest)]" "[]"
stage_record pass web-vitest aaa111
stage_record fail web-vitest bbb222
stage_record pass web-e2e ccc333
check "stage_last 는 그 단계의 마지막 줄" "$(stage_last web-vitest)" "fail bbb222"
check "다른 단계 줄과 섞이지 않는다" "$(stage_last web-e2e)" "pass ccc333"
rm -f "$FULL_REGRESSION_STAGES_FILE"
i=0
while [ "$i" -lt 520 ]; do stage_record pass web-vitest "c$i"; i=$((i + 1)); done
check "500줄 상한" "$(wc -l < "$FULL_REGRESSION_STAGES_FILE" | tr -d ' ')" "500"
check "상한을 넘겨도 최신 줄은 남는다" "$(stage_last web-vitest)" "pass c519"
rm -f "$FULL_REGRESSION_STAGES_FILE"

# ---- 저장소 준비: main 에 앱 파일, green=main, 브랜치 t 는 web·api 를 바꿔 범위가 full ----
commit_file apps/firehub-web/src/a.ts 'a'
commit_file apps/firehub-api/src/A.java 'a'
git push -q origin main
git branch -f green main
git push -q origin green
git fetch -q origin
git checkout -q -b t main
commit_file apps/firehub-web/src/b.ts 'b'
commit_file apps/firehub-api/src/B.java 'b'

# ---- 2) 기록 없음 → 모두 돈다 ----
out=$(run_fr)
check "기록 없음 → 범위 줄" "$out" "범위: full"
check "기록 없음 → 단계 줄" "$out" "단계: "
check "기록 없음 → 세 단계 모두 돔" "$out" "RUN web-vitest=1 web-e2e=1 api-gradle=1"

# ---- 3) 모두 통과 뒤 api 테스트 파일만 고침 → api-gradle 만 ----
mark_all pass
commit_file apps/firehub-api/src/test/X.java 'x'
out=$(run_fr)
check "api 테스트만 고침 → api-gradle 만 돔" "$out" "RUN web-vitest=0 web-e2e=0 api-gradle=1"
check "건너뜀 줄에 기준 커밋이 나온다" "$out" "건너뜀(기준 $(git rev-parse HEAD~1 | cut -c1-7))"

# ---- 4) 모두 통과 뒤 web 파일을 고침 → web 두 단계 ----
mark_all pass
commit_file apps/firehub-web/src/a.ts 'a2'
out=$(run_fr)
check "web 파일 고침 → web-vitest·web-e2e 돔, api-gradle 건너뜀" "$out" "RUN web-vitest=1 web-e2e=1 api-gradle=0"

# ---- 6) api 소스 → web·api 모두 ----
mark_all pass
commit_file apps/firehub-api/src/B.java 'b2'
out=$(run_fr)
check "api 소스 고침 → 모두 돔" "$out" "RUN web-vitest=1 web-e2e=1 api-gradle=1"

# ---- 7) 문서만 고침 → 세 단계 모두 건너뜀 ----
mark_all pass
commit_file docs/x.md 'x'
out=$(run_fr)
check "문서만 고침 → 모두 건너뜀" "$out" "RUN web-vitest=0 web-e2e=0 api-gradle=0"

# ---- 8) fail 기록은 입력이 안 바뀌어도 돈다 ----
mark_all pass
stage_record fail web-e2e "$(git rev-parse HEAD)"
out=$(run_fr)
check "fail 단계는 늘 돔(나머지는 건너뜀)" "$out" "RUN web-vitest=0 web-e2e=1 api-gradle=0"

# ---- 9) 통과 커밋이 HEAD 의 조상이 아니면 돈다 ----
mark_all pass
git checkout -q -b other main
commit_file docs/o.md 'o'
git checkout -q t
stage_record pass api-gradle "$(git rev-parse other)"
out=$(run_fr)
check "조상이 아닌 가지의 기록은 무시한다 — 앞선 조상 pass 가 살아 있어 모두 건너뜀(WP-2417 리뷰 후속)" "$out" "RUN web-vitest=0 web-e2e=0 api-gradle=0"

# 9-1) 조상 기록이 아예 없고 다른 가지 기록만 있으면 돈다
rm -f "$FULL_REGRESSION_STAGES_FILE"
stage_record pass api-gradle "$(git rev-parse other)"
out=$(run_fr)
check "조상 기록 없음(다른 가지 pass 만) → api-gradle 돔" "$out" "api-gradle=1"

# 9-2) 조상의 fail 뒤에 다른 가지가 같은 단계를 통과로 덮어도 fail 이 보인다 → 돈다
rm -f "$FULL_REGRESSION_STAGES_FILE"
mark_all pass
commit_file docs/f.md 'f'
stage_record fail web-e2e "$(git rev-parse HEAD)"
stage_record pass web-e2e "$(git rev-parse other)"
out=$(run_fr)
check "조상 fail 뒤 다른 가지 pass 가 덮어도 web-e2e 는 돈다(나머지는 건너뜀)" "$out" "RUN web-vitest=0 web-e2e=1 api-gradle=0"

# 9-3) mv 가 실패하면 임시 파일을 남기지 않는다
rm -f "$FULL_REGRESSION_STAGES_FILE"
mv() { return 1; }
rc=0
stage_record pass web-vitest zzz999 || rc=$?
unset -f mv
check "mv 실패 → stage_record 도 실패" "$rc" "1"
check "mv 실패 → 임시 파일이 남지 않는다" "$(ls "$FULL_REGRESSION_STAGES_FILE".* 2>/dev/null | wc -l | tr -d ' ')" "0"
rm -f "$FULL_REGRESSION_STAGES_FILE"
git reset -q --hard HEAD~1
mark_all pass

# ---- 10) 범위 강제는 기록을 보지 않는다 ----
mark_all pass
out=$(FULL_REGRESSION_SCOPE=full run_fr)
check "FULL_REGRESSION_SCOPE=full → 기록 무시하고 모두 돔" "$out" "RUN web-vitest=1 web-e2e=1 api-gradle=1"

# ---- 11) 범위 밖 단계는 기록과 무관하게 안 돈다 ----
git checkout -q -b w main
commit_file apps/firehub-web/src/w.ts 'w'
out=$(run_fr)
check "web 범위 → api-gradle 은 범위 밖이라 안 돔" "$out" "RUN web-vitest=1 web-e2e=1 api-gradle=0"
check "범위 밖 표시" "$out" "범위 밖"

# ---- 12) 작업 트리가 더러우면 건너뛰지 않는다 ----
git checkout -q t
mark_all pass
printf 'dirty\n' >> apps/firehub-web/src/a.ts
out=$(run_fr)
git checkout -q -- apps/firehub-web/src/a.ts
check "작업 트리가 더러우면 범위 안 단계는 모두 돔" "$out" "RUN web-vitest=1 web-e2e=1 api-gradle=1"

# ---- 13) FULL_REGRESSION_CMD 경로는 기록을 바꾸지 않는다 ----
before=$(cat "$FULL_REGRESSION_STAGES_FILE")
run_fr > /dev/null
check "가짜 회귀는 기록 불변" "$(cat "$FULL_REGRESSION_STAGES_FILE")" "$before"

# ---- 14) run_stage — 락 안쪽 셸의 단계 감싸기(WP-2417 최종 리뷰) ----
# full-regression.sh 의 락 안쪽 스크립트에서 run_stage·same_tree 정의까지만 떼어 임시 저장소에서 돌린다.
RS_TMP=$(mktemp -d)
# 닫는 작은따옴표 줄(들여쓰기 두 칸)까지가 락 안쪽 스크립트다 — awk 의 \x27 이스케이프는 이식되지 않아 -v 로 넘긴다.
awk -v q="'" '/run_locked sh -c/{f=1;next} f&&$0=="  " q{f=0} f' "$HOOKS/full-regression.sh" > "$RS_TMP/inner.sh"
rs_n=$(grep -n 'stage_web_vitest() {' "$RS_TMP/inner.sh" | cut -d: -f1)
[ -n "$rs_n" ] || { echo "락 안쪽 스크립트를 떼어 내지 못했다(full-regression.sh 형식이 바뀜)"; exit 1; }
head -n $((rs_n - 1)) "$RS_TMP/inner.sh" > "$RS_TMP/head.sh"
mkdir "$RS_TMP/repo"
cat > "$RS_TMP/run.sh" <<RSEOF
set -e
cd "$RS_TMP/repo"
git init -q -b main
echo a > a.txt
git add -A
git commit -qm c1
export HOOK_DIR="$HOOKS" FULL_REGRESSION_STAGES_FILE="$RS_TMP/stages" CLEAN_AT_START=1
HEAD_AT_START=\$(git rev-parse HEAD)
export HEAD_AT_START
. "$RS_TMP/head.sh"
ok_stage() { return 0; }
dirty_stage() { echo b >> a.txt; return 0; }
fail_stage() { return 3; }
run_stage web-vitest ok_stage
run_stage s2 dirty_stage
git checkout -q a.txt
rc=0; run_stage s3 fail_stage || rc=\$?
echo "rc3=\$rc"
STAGE_RUN_WEB_VITEST=0 run_stage web-vitest ok_stage
echo b >> a.txt
STAGE_RUN_WEB_VITEST=0 run_stage web-vitest ok_stage
echo "끝"
# 락을 기다리는 동안 같은 커밋으로 fail 이 기록됐으면 건너뛰기로 정해졌어도 돈다(WD-1425 리뷰 후속)
git checkout -q a.txt
stale_stage() { echo "STALE-RAN"; return 0; }
stage_record fail web-vitest "\$HEAD_AT_START"
STAGE_RUN_WEB_VITEST=0 run_stage web-vitest stale_stage
RSEOF
rs_out=$(sh "$RS_TMP/run.sh" 2>&1)
rs_rec=$(cat "$RS_TMP/stages")
check "run_stage: 통과한 단계는 pass 기록" "$rs_rec" "pass web-vitest "
check "run_stage: 도중 트리가 바뀐 단계는 기록하지 않음" "$rs_rec" "pass web-vitest " "s2 "
check "run_stage: 실패는 fail 기록과 같은 종료 코드" "$rs_rec" "fail s3 "
check "run_stage: 실패 종료 코드 전달" "$rs_out" "rc3=3"
check "run_stage: 입력 불변 단계는 건너뜀 안내" "$rs_out" "건너뜀: web-vitest"
rs_skips=$(printf '%s\n' "$rs_out" | grep -c '건너뜀: web-vitest' || true)
check "run_stage: 더러운 트리에서는 건너뛰지 않음(건너뜀 안내 한 번뿐)" "$rs_skips" "1"
check "run_stage: 락 대기 중 fail 이 기록되면 건너뛰기를 거두고 돈다" "$rs_out" "STALE-RAN"
rm -rf "$RS_TMP"

finish

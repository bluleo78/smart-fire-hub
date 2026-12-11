#!/usr/bin/env sh
# 전체 회귀(web 단위 테스트 → web E2E 전체 → api gradle test) — pre-push 가 부르고, 워크트리에서 push 전에 직접 돌려도 된다(`pnpm test:full`).
# (WD-459, smart-workplace WP-446·WP-1208 이식)
# 바뀐 곳(origin/main 기준)에 따라 단계를 줄인다(gate-scope.sh): firehub-web 만 → web E2E 만(gradle 건너뜀), 그 밖은 전체.
# 끝까지 통과하면 지금 커밋의 트리 해시를 「검증 완료 트리」로 그 범위와 함께 기록한다.
#   같은 트리(rebase 없이 다시 push·--no-ff 머지해도 트리는 같다)를 push 할 때 pre-push 가 회귀를 다시 돌지 않는다.
#   회귀는 작업 트리를 검사하므로, 추적 파일이 커밋과 같고 커밋하지 않은 코드 파일(noncode.sh 규칙 밖의 추적 안 된 파일)이 없을 때만 기록한다.
# 환경변수:
#   PREPUSH_VERIFIED_FILE — 기록 파일 경로(기본: git common dir 의 firehub-prepush-verified-trees, 모든 워크트리 공유)
#   FULL_REGRESSION_CMD   — 회귀 대신 실행할 명령(테스트 전용 — 락 없이 실행). 공유 기록을 더럽히지 않게 PREPUSH_VERIFIED_FILE 이 함께 있어야 한다.
#                           고른 범위는 GATE_SCOPE 환경변수로 그 명령에 넘어간다.
#   FULL_REGRESSION_SCOPE — 범위를 판정하지 않고 이 값으로 돈다(full 로 전체를 강제할 때). full|web
#   FULL_REGRESSION_BASE  — 범위를 이 ref 와 갈라진 뒤 바꾼 코드 파일로 판정한다(기본 origin/main). 검토자 풀테스트는
#                           origin/green 을 준다 — green 은 이미 전체 검사를 통과한 커밋이라 그 뒤 바뀐 앱만 돌면 된다(smart-workplace WP-2003).
#                           이 값을 주었는데 그 뒤 바뀐 코드 파일이 없으면(문서만) 아무 단계도 돌지 않고 통과한다.
#   FULL_REGRESSION_STAGES_FILE — 단계별 통과 기록 파일(기본: git common dir 의 firehub-fullregression-stages, WD-1425·smart-workplace WP-2417). 테스트 전용 경로 지정용.
#                           단계 키는 web-vitest·web-e2e·api-gradle — 통과한 단계는 입력이 안 바뀌면 다음 회차에 건너뛴다(stage-record.sh).
#                           실패해 고친 뒤 다시 돌 때 이미 통과한 단계를 처음부터 다시 돌지 않게 하려는 것이다.

set -e

HOOK_DIR=$(dirname "$0")
. "$HOOK_DIR/noncode.sh"
. "$HOOK_DIR/gate-scope.sh"
. "$HOOK_DIR/verified-trees.sh"
. "$HOOK_DIR/stage-record.sh"

if [ -n "$FULL_REGRESSION_CMD" ] && [ -z "$PREPUSH_VERIFIED_FILE" ]; then
  echo "[full-regression] FULL_REGRESSION_CMD 는 테스트 전용 — PREPUSH_VERIFIED_FILE 없이 쓰면 공유 기록에 가짜 통과가 남는다" >&2
  exit 1
fi

# 작업 트리가 커밋과 같은가 — 추적 파일 변경 없음 + 커밋하지 않은 코드 파일 없음(빠뜨린 git add 로 통과하는 경우를 막는다).
matches_commit() {
  git diff --quiet HEAD -- && [ -z "$(code_files "$(git -c core.quotePath=false ls-files --others --exclude-standard)")" ]
}

# 회귀 시작 시점의 트리 — 추적 파일이 커밋과 다르면 기록하지 않는다(검사한 것이 커밋 트리가 아니므로).
TREE=$(git rev-parse 'HEAD^{tree}')
CLEAN_AT_START=1
matches_commit || CLEAN_AT_START=0

# 돌릴 범위 — 기록·pre-push 와 같은 기준(origin/main 과 갈라진 뒤 바꾼 코드 파일). origin/main 이 없으면 전체.
# 기준(FULL_REGRESSION_BASE)을 주면 그 ref 와 갈라진 뒤 바꾼 코드 파일로 판정한다 — 검토자 풀테스트가 origin/green 을 준다.
BASE_REF=${FULL_REGRESSION_BASE:-refs/remotes/origin/main}
if [ -n "$FULL_REGRESSION_SCOPE" ]; then
  GATE_SCOPE=$FULL_REGRESSION_SCOPE
elif git rev-parse --verify --quiet "$BASE_REF" >/dev/null; then
  # 기준을 따로 준 풀테스트(green)에서 그 뒤 바뀐 코드 파일이 없으면 돌 것이 없다 — 문서만 바뀐 회차.
  if [ -n "$FULL_REGRESSION_BASE" ] && _fr_mb=$(git merge-base "$BASE_REF" HEAD 2>/dev/null) &&
    [ -z "$(code_files "$(git -c core.quotePath=false diff --name-only --no-renames "$_fr_mb" HEAD)")" ]; then
    echo "[full-regression] 범위: 없음 — $FULL_REGRESSION_BASE 뒤 바뀐 코드 파일이 없어 돌 단계가 없다(통과)"
    exit 0
  fi
  GATE_SCOPE=$(gate_scope "$BASE_REF" HEAD)
else
  GATE_SCOPE=full
fi
case "$GATE_SCOPE" in
  full) STAGES="web vitest · web E2E · api gradle" ;;
  web) STAGES="web vitest · web E2E (api 변경 없음 — gradle 건너뜀)" ;;
  *) echo "[full-regression] 알 수 없는 범위 '$GATE_SCOPE' — full|web" >&2; exit 1 ;;
esac
export GATE_SCOPE
echo "[full-regression] 범위: $GATE_SCOPE (기준 $BASE_REF) — $STAGES"

# 단계별 통과 기록으로 줄이기(WD-1425, smart-workplace WP-2417) — 범위에 든 단계마다 돌지 건너뛸지 STAGE_RUN_<키>(1=돔, 0=안 돔)로 정한다.
#   범위를 FULL_REGRESSION_SCOPE 로 강제했거나 작업 트리가 커밋과 달랐으면 기록을 보지 않고 범위대로 돈다(커밋하지 않은 입력이 있을 수 있다).
#   FULL_REGRESSION_CMD 는 단계를 직접 돌지 않으므로 결정만 환경변수로 넘기고 기록은 건드리지 않는다.
HEAD_AT_START=$(git rev-parse HEAD)
export HEAD_AT_START CLEAN_AT_START HOOK_DIR
FULL_REGRESSION_STAGES_FILE=$STAGES_FILE
export FULL_REGRESSION_STAGES_FILE
STAGE_LINE=
for _fr_k in web-vitest web-e2e api-gradle; do
  case "$_fr_k" in
    web-vitest|web-e2e) _fr_in=1 ;;
    api-gradle) if [ "$GATE_SCOPE" = full ]; then _fr_in=1; else _fr_in=0; fi ;;
  esac
  _fr_run=$_fr_in
  _fr_label=돔
  if [ "$_fr_in" -eq 0 ]; then
    _fr_label="범위 밖"
  elif [ -z "$FULL_REGRESSION_SCOPE" ] && [ "$CLEAN_AT_START" -eq 1 ] && ! stage_needed "$_fr_k" "$HEAD_AT_START"; then
    _fr_run=0
    _fr_label="건너뜀(기준 $(printf %.7s "$STAGE_SKIP_BASE"))"
  fi
  _fr_up=$(printf %s "$_fr_k" | tr a-z- A-Z_)
  eval "STAGE_RUN_$_fr_up=$_fr_run"
  eval "export STAGE_RUN_$_fr_up"
  STAGE_LINE="$STAGE_LINE $_fr_k=$_fr_label"
done
echo "[full-regression] 단계:$STAGE_LINE"

if [ -n "$FULL_REGRESSION_CMD" ]; then
  sh -c "$FULL_REGRESSION_CMD"
else
  # zod 단일 판 가드를 먼저 — 머지·rebase·--no-verify 커밋은 pre-commit 을 거치지 않아 lockfile 의 zod 판이 갈린 채 올라올 수 있다 (WD-829).
  # lockfile 만 읽어 1초 안에 끝나므로 락 밖에서 늘 돈다.
  # E2E 판정 태그 규칙 시험도 같이 돈다 — 규칙이 깨진 채 올라오면 풀테스트가 잡는다 (WD-1429).
  node --test scripts/check-zod-single-version.test.mjs apps/firehub-web/eslint-rules/require-e2e-reason-tag.test.mjs apps/firehub-web/scripts/e2e-tag-baseline.test.mjs
  # E2E 태그 기준선이 지금 spec 들과 같은지 본다 — 지워지거나 이름이 바뀐 spec 의 키는 lint 가 보지 않아,
  # 남겨 두면 같은 경로에 새로 생긴 파일이 그만큼 태그 없이 통과한다 (WD-1429 리뷰 후속). e2e/ lint 한 번이라 락 밖에서 돈다.
  (cd apps/firehub-web && node scripts/e2e-tag-baseline.mjs --check)
  # 게이트 전체를 락 하나로 감싼다 — 워크트리 간(AI 폴더가 있으면 저장소 간) 동시 실행이 겹치면 여기서 대기 (WD-257·WD-1425).
  # 단계별로 락을 잡으면 사이사이 다른 세션이 끼어들어 한 게이트가 길게 늘어지므로 통째로 잡는다.
  . "$HOOK_DIR/test-lock.sh"
  run_locked sh -c '
    set -e
    . "$HOOK_DIR/stage-record.sh"
    . "$HOOK_DIR/noncode.sh"
    # 지금 HEAD·작업 트리가 회귀를 시작한 그 커밋과 같은가 — 락을 기다리는 동안이나 단계 도중 커밋·편집이 있었으면 기록·건너뛰기를 믿지 않는다.
    same_tree() {
      [ "$CLEAN_AT_START" = 1 ] && [ "$(git rev-parse HEAD)" = "$HEAD_AT_START" ] && git diff --quiet HEAD -- &&
        [ -z "$(code_files "$(git -c core.quotePath=false ls-files --others --exclude-standard)")" ]
    }
    # run_stage <단계> <함수> — 단계별 통과 기록(WP-2417)을 지키며 단계를 돈다.
    #   STAGE_RUN_<단계> 가 0 이면 앞 회차에 통과했고 입력이 안 바뀐 단계라 건너뛴다. 돌면 결과를 기록한다(작업 트리가 깨끗했을 때만).
    #   실패하면 fail 을 기록하고 같은 종료 코드로 끝낸다 — 다음 회차에 그 단계는 늘 돈다.
    run_stage() {
      _rs_name=$1; shift
      _rs_up=$(printf %s "$_rs_name" | tr a-z- A-Z_)
      eval "_rs_go=\${STAGE_RUN_$_rs_up:-1}"
      # 건너뛰기 결정은 락 밖에서 HEAD_AT_START 기준으로 냈다 — 그 뒤 트리가 바뀌었으면 결정이 낡았으니 돈다.
      _rs_same=0
      same_tree && _rs_same=1
      # 락을 기다리는 동안 다른 워크트리가 같은 커밋으로 이 단계를 fail 로 기록했을 수 있다 — 건너뛰기로 정해졌어도 락 안에서 기록을 다시 보고, 이제 필요하면 돈다.
      if [ "$_rs_go" = 0 ] && [ "$_rs_same" = 1 ] && stage_needed "$_rs_name" "$HEAD_AT_START"; then _rs_go=1; fi
      if [ "$_rs_go" = 0 ] && [ "$_rs_same" = 1 ]; then echo "[full-regression] 건너뜀: $_rs_name (앞 회차에 통과, 입력 불변)"; return 0; fi
      _rs_rc=0
      "$@" || _rs_rc=$?
      # 단계를 돈 뒤에도 같은 커밋·같은 트리일 때만 기록한다 — 도중에 바뀌었으면 다른 트리를 검사한 결과를 시작 커밋의 통과로 남기게 된다.
      if [ "$_rs_same" = 1 ] && same_tree; then
        # 기록은 최선 노력이다 — 기록 파일을 못 써도(읽기 전용 등) 통과한 회귀를 중단시키지 않는다.
        if [ "$_rs_rc" = 0 ]; then stage_record pass "$_rs_name" "$HEAD_AT_START" || true; else stage_record fail "$_rs_name" "$HEAD_AT_START" || true; fi
      fi
      return "$_rs_rc"
    }
    # web 단위 테스트(vitest — 디자인·알파·접근성 게이트 포함)를 E2E 보다 먼저 — 몇 초면 끝나 빨리 실패한다.
    # 예전엔 게이트가 E2E 만 돌아, 게이트 테스트를 어긴 변경이 main 에 들어갔다(WD-668).
    stage_web_vitest() {
      (cd apps/firehub-web && pnpm exec vitest run) || return $?
    }
    # web 전체 E2E 는 preview 서버(빌드 결과물 서빙)로 실행한다 — playwright.config.ts 참조.
    # 재시도로 통과한 flaky 를 git common dir 의 누적 로그에 남긴다(모든 워크트리 공유).
    # 실패해도 기록은 남기고 게이트 결과는 그대로 돌려준다.
    stage_web_e2e() {
      FLAKY_LOG="$(cd "$(git rev-parse --git-common-dir)" && pwd)/firehub-e2e-flaky.tsv"
      REPORT_JSON="$(pwd)/test-results/e2e-report.json"
      rm -f "$REPORT_JSON"
      e2e_status=0
      (cd apps/firehub-web && PLAYWRIGHT_JSON_OUTPUT_FILE="$REPORT_JSON" E2E_SERVER=preview pnpm test:e2e --reporter=html,json) || e2e_status=$?
      node scripts/e2e-flaky-record.mjs "$REPORT_JSON" "$FLAKY_LOG" || true
      return "$e2e_status"
    }
    # 게이트는 통과/실패만 필요 — test 의 finalizedBy 로 매번 도는 JaCoCo 리포트 생성은 빼고,
    # 리포트를 안 만드니 계측 에이전트도 끈다(-PnoCoverage, build.gradle.kts).
    stage_api_gradle() {
      (cd apps/firehub-api && ./gradlew test -PnoCoverage -x generateJooq -x jacocoTestReport --build-cache --configuration-cache) || return $?
    }
    run_stage web-vitest stage_web_vitest
    run_stage web-e2e stage_web_e2e
    # api gradle 은 전체 범위에서만 — web 만 바꾼 변경은 api 동작을 바꾸지 않는다.
    if [ "$GATE_SCOPE" = full ]; then run_stage api-gradle stage_api_gradle; fi
  '
fi

# 회귀 도중 커밋·체크아웃이 바뀌었거나 작업 트리가 커밋과 달랐으면 기록하지 않는다.
if [ "$CLEAN_AT_START" -eq 1 ] && [ "$(git rev-parse 'HEAD^{tree}')" = "$TREE" ] && matches_commit; then
  record_verified "$TREE" "$GATE_SCOPE"
  echo "[full-regression] 통과 — 검증 완료 트리 기록 $(printf %.12s "$TREE") (범위 $GATE_SCOPE)"
else
  echo "[full-regression] 통과 — 작업 트리가 커밋과 달라 검증 완료 트리로 기록하지 않음"
fi

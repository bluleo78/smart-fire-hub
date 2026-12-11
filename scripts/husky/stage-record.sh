#!/usr/bin/env sh
# 풀테스트 단계별 통과 기록·재개 판정 (WD-1425, smart-workplace WP-2417 이식) — full-regression.sh 가 source 한다.
# 풀테스트가 실패해 고친 뒤 다시 돌 때, 이미 통과한 단계(web vitest·web E2E·api gradle)를 입력이 안 바뀌었으면 건너뛰게 한다.
# 기록 파일은 git common dir 에 둬 모든 워크트리가 공유한다. FULL_REGRESSION_STAGES_FILE 로 바꿀 수 있다(테스트용).
# 한 줄 = 「<pass|fail> <단계> <커밋>」. 단계별 마지막 줄이 그 단계의 현재 상태다.
# 단계 키: web-vitest · web-e2e · api-gradle (이 저장소 풀테스트가 도는 단계만 — typecheck·admin-e2e 는 없다).
# noncode.sh 를 먼저 source 해야 한다(code_files).
# 내부 변수는 호출하는 쪽을 덮지 않게 _sr_ 로 시작한다(sh 에는 local 이 없다).

STAGES_FILE="${FULL_REGRESSION_STAGES_FILE:-$(cd "$(git rev-parse --git-common-dir)" && pwd)/firehub-fullregression-stages}"

# stage_record <pass|fail> <단계> <커밋> — 기록에 한 줄 덧붙인다(최근 500줄만 유지).
# 임시 파일은 매번 새로 만들고 mv 로 바꿔 쓰다 만 파일이 남지 않게 한다. 읽기→덧붙이기→바꾸기는 한 번에 하는 연산이 아니라
# 동시에 쓰면 한 줄이 사라질 수 있다 — 풀테스트·pre-push 는 저장소 전역 락 안에서만 쓰므로 실제로는 겹치지 않고, 줄이 사라져도
# (더 오래된 pass 가 남을 뿐이라) 입력이 안 바뀐 단계를 다시 도는 쪽으로만 기운다.
stage_record() {
  _sr_tmp=$(mktemp "$STAGES_FILE.XXXXXX")
  { cat "$STAGES_FILE" 2>/dev/null || true; echo "$1 $2 $3"; } | tail -n 500 > "$_sr_tmp"
  # mv 가 실패하면(권한·디스크) 임시 파일이 git common dir 에 쌓이지 않게 지우고 실패를 그대로 돌려준다(WP-2417 리뷰 후속).
  mv "$_sr_tmp" "$STAGES_FILE" || {
    rm -f "$_sr_tmp"
    return 1
  }
}

# stage_last <단계> — 그 단계의 마지막 줄을 「<상태> <커밋>」 으로 출력한다. 기록이 없으면 빈 출력.
stage_last() {
  [ -f "$STAGES_FILE" ] || return 0
  awk -v k="$1" '$2 == k { s = $1 " " $3 } END { if (s != "") print s }' "$STAGES_FILE"
}

# stage_last_ancestor <단계> <HEAD 커밋> — 그 단계 기록 가운데 HEAD 의 조상(또는 HEAD 자신)인 커밋의 가장 최근 줄을 「<상태> <커밋>」 으로 출력한다.
# 조상이 아닌 커밋의 기록은 건너뛴다 — 같은 저장소의 다른 워크트리가 다른 가지로 그 단계를 돌아 마지막 줄을 덮어도, 이 가지의 실패·통과 기록이
# 가려지지 않게 한다(WP-2417 리뷰 후속). 조상 기록이 하나도 없으면 빈 출력.
stage_last_ancestor() {
  [ -f "$STAGES_FILE" ] || return 0
  # 그 단계의 줄을 최근 것부터(awk 로 뒤집는다 — tac 은 어디에나 있지 않다).
  _sr_recs=$(awk -v k="$1" '$2 == k { l[++n] = $1 " " $3 } END { for (i = n; i >= 1; i--) print l[i] }' "$STAGES_FILE")
  while read -r _sr_st _sr_cm; do
    [ -n "$_sr_cm" ] || continue
    if git merge-base --is-ancestor "$_sr_cm" "$2" 2>/dev/null; then
      echo "$_sr_st $_sr_cm"
      return 0
    fi
  done <<EOF
$_sr_recs
EOF
}

# stage_needed <단계> <HEAD 커밋> — 그 단계가 돌아야 하면 0, 건너뛸 수 있으면 1(건너뛸 때 기준 커밋을 STAGE_SKIP_BASE 에).
# 돌아야 하는 경우: 조상 기록 없음 · 조상 기록의 가장 최근 줄이 fail · 그 뒤 바뀐 코드 파일이 그 단계의 입력에 듦.
# 입력 규칙은 gate-scope.sh 와 같은 결이다 — api 테스트(apps/firehub-api/src/test/)는 api-gradle 의 입력일 뿐 web 단계는 읽지 않고,
# firehub-web 안의 파일은 api-gradle 의 입력이 아니다(웹 E2E 는 API 를 모킹한다). 그 밖의 코드 파일(루트 설정·lockfile·scripts/·다른 앱)은 모든 단계의 입력이다.
stage_needed() {
  STAGE_SKIP_BASE=
  # 다른 가지에서 통과한 기록은 지금 코드를 검증한 것이 아니다 — HEAD 의 조상인 커밋의 가장 최근 기록만 본다(없으면 돈다).
  _sr_last=$(stage_last_ancestor "$1" "$2")
  [ -n "$_sr_last" ] || return 0
  [ "${_sr_last%% *}" = pass ] || return 0
  _sr_base=${_sr_last#* }
  # 통과 뒤 바뀐 코드 파일.
  _sr_files=$(code_files "$(git -c core.quotePath=false diff --name-only --no-renames "$_sr_base" "$2")")
  # api 테스트를 뺀 입력 — web 단계가 본다.
  _sr_nonapi=$(printf '%s\n' "$_sr_files" | sed '/^$/d' | grep -vE '^apps/firehub-api/src/test/' || true)
  _sr_hit=0
  case "$1" in
    web-vitest|web-e2e) [ -z "$_sr_nonapi" ] || _sr_hit=1 ;;
    api-gradle) printf '%s\n' "$_sr_files" | grep -qvE '^(apps/firehub-web/|$)' && _sr_hit=1 ;;
    *) _sr_hit=1 ;;
  esac
  [ "$_sr_hit" -eq 0 ] || return 0
  STAGE_SKIP_BASE=$_sr_base
  return 1
}

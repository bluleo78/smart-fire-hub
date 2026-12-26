from __future__ import annotations

import base64
import logging
import random
import re
import time
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Callable, Dict, List, NamedTuple, Optional, Tuple
from urllib.parse import unquote_plus, urldefrag, urljoin, urlsplit, urlunsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
import psycopg2
from jsonpath_ng import jsonpath as jp
from jsonpath_ng.ext import parse as jsonpath_parse
from jsonpath_ng.ext.filter import Filter as JsonPathFilter
from app.db.backends.remote import RemoteLoadBackend, RemoteLoadError, require_staging_for_backend
from app.schemas.requests import ApiCallExecuteRequest, FieldMapping
from app.schemas.responses import ApiCallExecuteResponse
from app.services import api_call_errors as errors
from app.services import value_conversion as vc
from app.services.api_call_errors import RetryableApiCallError
from app.services.db_utils import insert_batch
from app.services.query_key_encoding import encode_query_key, has_invalid_percent
from app.services.storage_time import to_stored
from app.services.structure_lock import StructureChangedError, StructureLockError, acquire_structure_locks
from app.validators.ssrf_protection import SsrfException, validate_url
from app.validators.ssrf_safe_transport import create_ssrf_safe_transport

logger = logging.getLogger(__name__)

MAX_REDIRECTS = 5
DEFAULT_PAGE_SIZE = 100
MAX_PAGES = 10_000

class ApiCallException(Exception):
    """Non-retryable API call error."""
    pass


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------

def execute_api_call(request: ApiCallExecuteRequest, conn) -> ApiCallExecuteResponse:
    """PG 테넌트 경로 — 페이지마다 같은 커넥션·트랜잭션에 넣고 끝에 한 번 커밋한다(전부 반영 또는 전부 취소)."""
    start_time = time.monotonic()

    def write_to_pg(rows: List[Dict[str, Any]]) -> None:
        insert_batch(conn, request.output_table, rows)

    # 인증 설정은 실행마다 한 번만 푼다(WD-657) — 페이지·재시도·리다이렉트·실행 로그 가림이 모두 이 값을 쓴다(Java 실행기와 같다).
    auth = _resolve_auth(request.auth)
    try:
        # 구조 잠금(WD-670) — PG APPEND 로 출력에 직접 쓸 때 api 가 싣는다. 수집 전에 이 트랜잭션의 첫 문장으로 공유 잠금을 잡고 구조를
        # 확인한다. 끝에 한 번 커밋하므로 수집 내내 잠금을 쥔다(결정 C) — 그동안 api 의 구조 변경은 수 초 뒤 409 로 끝나고, 페이지 사이에 필드가
        # 사라지는 일은 없다.
        if request.structure_locks:
            with conn.cursor() as cur:
                acquire_structure_locks(cur, request.tenant_id, request.structure_locks)
        total_rows, total_pages, log_lines = _fetch_and_write_pages(request, write_to_pg, start_time, auth)
        conn.commit()
        return _success_response(request, total_rows, total_pages, log_lines, start_time, auth)

    except (SsrfException, ApiCallException, StructureChangedError, StructureLockError) as e:
        conn.rollback()
        return _failure_response(e, start_time)
    except Exception as e:
        conn.rollback()
        elapsed_ms = int((time.monotonic() - start_time) * 1000)
        # 원문(psycopg2 오류의 내부 테이블·SQL·값, 파이썬 예외 문자열)은 로그에만 남기고 사용자에게는 한국어 문구를 보인다(WD-212).
        # 예전에는 str(e) 원문이 그대로 스텝 오류가 됐다. 적재(DB) 오류와 그 밖의 오류를 나눠, 사용자가 매핑을 볼지 관리자에게 물을지
        # 알 수 있게 한다. PG 데이터 오류(22xxx) 사유 문장은 이번엔 만들지 않는다(api 가 pg_error 를 읽는 WD-211 이 아직 기반에 없다).
        if isinstance(e, psycopg2.Error):
            logger.exception(
                "API call load failed: table=%s pgcode=%s", request.output_table, getattr(e, "pgcode", None)
            )
            message = errors.load_failed_message()
        else:
            logger.exception("Unexpected error in execute_api_call")
            message = errors.unexpected_error_message()
        return ApiCallExecuteResponse(
            success=False, error=message, execution_time_ms=elapsed_ms
        )


def execute_api_call_remote(
    request: ApiCallExecuteRequest, loader: RemoteLoadBackend, *, backend: str
) -> ApiCallExecuteResponse:
    """외부 저장소(Tibero·MySQL) 테넌트 경로 — PG 커넥션 없이 페이지마다 db-executor 로 원격 적재한다(WD-77 Task 6).

    ``request.output_table`` 은 api 가 만든 **스테이징**(Tibero ``STG_<24HEX>``, MySQL ``stg_<24hex>``)이다. ``backend`` 가 이름 규칙을 정한다(기본값 없음 — 한 규칙으로 뭉치면 서로 통과한다). 페이지를 같은 스테이징에 여러 번 load 하되 어느
    호출이든 실패하면 즉시 중단하고 ``success=False`` 로 끝낸다. 출력 테이블 반영은 api 의 옮기기(한 Tibero 트랜잭션)가 하므로
    여기서 중단돼도 부분 행이 출력에 남지 않는다 — 실패 시 스테이징 정리도 api 몫이다. 값 변환은 ``loader`` 가 보내기 전에 한다.
    """
    start_time = time.monotonic()

    def write_remote(rows: List[Dict[str, Any]]) -> None:
        # RemoteLoader 는 응답의 적재 행 수가 보낸 행 수와 다르면 RemoteLoadError 를 올린다 — 돌아오면 len(rows) 행이 들어간 것이라
        # 반환값을 따로 세지 않는다.
        # 행은 _parse_and_map 이 이미 변환·검증했다(WD-431) — 적재기는 직렬화만 한다.
        loader.load(request.tenant_id, request.output_table, rows, request.column_type_map)

    # 인증 설정은 실행마다 한 번만 푼다(WD-657) — PG 경로와 같다.
    auth = _resolve_auth(request.auth)
    try:
        # 스테이징 이름 검증 — 라우터가 이미 거르지만, 이 함수를 직접 부르는 경로도 같은 규칙을 지키게 한다(적재기도 다시 검증한다).
        require_staging_for_backend(backend, request.output_table)
        total_rows, total_pages, log_lines = _fetch_and_write_pages(request, write_remote, start_time, auth)
        return _success_response(request, total_rows, total_pages, log_lines, start_time, auth)

    except Exception as e:
        # 예상한 실패(SSRF·API 오류·원격 적재 실패·스테이징 이름 거부)는 응답 문구로 충분하다 — 그 밖의 예외만 스택과 함께 남긴다.
        if isinstance(e, (SsrfException, ApiCallException, RemoteLoadError, ValueError)):
            return _failure_response(e, start_time)
        # 분류하지 못한 예외는 PG 경로와 같이 원문을 로그에만 남기고 한국어 문구를 보인다(WD-212 와 같은 규칙).
        logger.exception("Unexpected error in execute_api_call_remote")
        elapsed_ms = int((time.monotonic() - start_time) * 1000)
        return ApiCallExecuteResponse(success=False, error=errors.unexpected_error_message(), execution_time_ms=elapsed_ms)


def _failure_response(error: Exception, start_time: float) -> ApiCallExecuteResponse:
    """예상한 실패(SSRF 거부·API 오류·원격 적재 실패)의 응답을 예외 문구 그대로 만든다 — PG·Tibero 경로가 같은 모양을 쓴다."""
    elapsed_ms = int((time.monotonic() - start_time) * 1000)
    return ApiCallExecuteResponse(success=False, error=str(error), execution_time_ms=elapsed_ms)


def _success_response(
    request: ApiCallExecuteRequest,
    total_rows: int,
    total_pages: int,
    log_lines: List[str],
    start_time: float,
    auth: "_ResolvedAuth",
) -> ApiCallExecuteResponse:
    """성공 응답(요약 로그 맨 앞)을 만든다 — PG·Tibero 경로가 같은 모양을 쓴다. ``auth`` 는 실행 시작에 한 번 푼 인증(가릴 비밀)."""
    elapsed_ms = int((time.monotonic() - start_time) * 1000)
    # 주소의 사용자 정보(옛 연결의 아이디:비밀번호@)는 비밀번호를 가린다(WD-681) — Java 실행기 요약 줄과 같다.
    # 주소 쿼리·프래그먼트에 직접 적은 토큰·키 값도 가린다(WD-1999) — 요청 자체는 원문으로 나간다.
    summary = (
        f"url={errors.mask_url_query_secrets(errors.mask_url_userinfo(request.url))} method={request.method} "
        f"pages={total_pages} rows={total_rows} duration={elapsed_ms}ms"
    )
    # 실행 로그(실행 기록으로 저장)에서 보낸 비밀을 가린다(WD-657) — 주소에 직접 쓴 키 등. Java 실행기와 같은 가림 규칙이다.
    summary = errors.scrub_secret(summary, auth.sent_secrets)
    log_lines.insert(0, summary)
    return ApiCallExecuteResponse(
        success=True,
        rows_loaded=total_rows,
        total_pages=total_pages,
        execution_log="\n".join(log_lines),
        execution_time_ms=elapsed_ms,
    )


def _fetch_and_write_pages(
    request: ApiCallExecuteRequest,
    write_rows: Callable[[List[Dict[str, Any]]], None],
    start_time: float,
    auth: "_ResolvedAuth",
) -> Tuple[int, int, List[str]]:
    """API 를 페이지네이션으로 호출해 페이지마다 ``write_rows`` 로 적재하고 (총 행 수, 총 페이지 수, 로그 줄)을 돌려준다.

    PG(커넥션 insert)와 Tibero(원격 적재)가 같은 호출·페이지·시간 제한 로직을 쓰도록 쓰기만 주입한다. ``write_rows`` 는 페이지
    전체를 넣거나 예외를 올린다 — 행 수는 언제나 ``len(rows)`` 로 센다. 빈 페이지는 쓰기를 부르지 않는다.
    """
    # 1. SSRF validation on initial URL
    validate_url(request.url)

    total_rows = 0
    total_pages = 0
    # 지금까지 받은 응답 원소 수(객체가 아닌 원소 포함) — 변환 실패 문구의 행 번호를 페이지를 넘어 이어 센다(WD-431, Java 와 같은 번호).
    total_items = 0
    log_lines: List[str] = []

    # 2. Pagination
    pagination_type = (request.pagination.type.upper() if request.pagination else "NONE")

    if pagination_type == "OFFSET":
        pag = request.pagination
        # 1 미만 페이지 크기는 「다음 페이지 없음」(받은 행 수 < 페이지 크기)이 결코 참이 되지 않아 MAX_PAGES·최대 실행 시간까지
        # 음수 offset 으로 외부 API 를 반복 호출한다 — 저장 검증(WD-362) 전에 저장된 값도 있으니 기본값으로 보정한다.
        page_size = pag.page_size if pag.page_size and pag.page_size > 0 else DEFAULT_PAGE_SIZE
        if pag.page_size is not None and page_size != pag.page_size:
            # 보정은 외부 API 에 나가는 limit 를 바꾸므로 조용히 넘기지 않고 남긴다
            logger.warning("OFFSET 페이지 크기 %s 은 1 미만이라 기본값 %s 로 보정합니다", pag.page_size, DEFAULT_PAGE_SIZE)
        offset = 0
        total_count: Optional[int] = None

        while total_pages < MAX_PAGES:
            # Build pagination params
            pag_params: Dict[str, str] = {}
            if pag.offset_param:
                pag_params[pag.offset_param] = str(offset)
            if pag.limit_param:
                pag_params[pag.limit_param] = str(page_size)

            response_body = _execute_request(request, pag_params, auth)
            # 변환 실패 문구의 행 번호가 페이지를 넘어 이어지도록 지금까지 받은 응답 원소 수를 넘긴다(WD-431).
            rows, item_count = _parse_and_map(
                response_body,
                request.data_path,
                request.field_mappings,
                request.column_type_map,
                row_offset=total_items,
            )
            total_items += item_count

            # Extract total count (first page only)
            if total_count is None and pag.total_path:
                raw_total = _read_path_safe(response_body, pag.total_path)
                if raw_total is not None:
                    try:
                        total_count = int(raw_total)
                    except (TypeError, ValueError):
                        total_count = None

            if rows:
                write_rows(rows)
                total_rows += len(rows)
            total_pages += 1

            # Duration check
            elapsed_ms = int((time.monotonic() - start_time) * 1000)
            if elapsed_ms >= request.max_duration_ms:
                log_lines.append(
                    f"[WARN] maxDurationMs ({request.max_duration_ms} ms) exceeded "
                    f"after {total_pages} pages. Partial result."
                )
                break

            # Next page check
            if not _has_next_page(offset, page_size, total_count, len(rows)):
                break
            offset += page_size
    else:
        # Single request (NONE or unknown pagination type)
        response_body = _execute_request(request, {}, auth)
        rows, _ = _parse_and_map(
            response_body,
            request.data_path,
            request.field_mappings,
            request.column_type_map,
        )
        if rows:
            write_rows(rows)
            total_rows += len(rows)
        total_pages = 1

    return total_rows, total_pages, log_lines


# ---------------------------------------------------------------------------
# HTTP request with retry + manual redirect + SSRF check
# ---------------------------------------------------------------------------

def _execute_request(
    request: ApiCallExecuteRequest, extra_params: Dict[str, str], auth: "_ResolvedAuth"
) -> Any:
    """Execute a single HTTP request with retry and manual redirect following.

    ``auth`` 는 실행 시작에 한 번 푼 인증이다(WD-657) — 재시도·리다이렉트·오류문 가림에 같은 값을 쓴다(Java 실행기와 같다).
    """
    retry_cfg = request.retry
    max_retries = retry_cfg.max_retries if retry_cfg else 3
    initial_backoff_ms = retry_cfg.initial_backoff_ms if retry_cfg else 1000
    max_backoff_ms = retry_cfg.max_backoff_ms if retry_cfg else 30000

    timeout_sec = request.timeout_ms / 1000.0
    max_bytes = request.max_response_size_mb * 1024 * 1024

    attempt = 0
    last_error: Optional[Exception] = None
    try:
        target_host = urlsplit(request.url).hostname
    except ValueError:
        target_host = None
    # 오류 문구·경고 로그에서 가릴 값 — 이번 요청에 실제로 싣는 비밀 전부(쿼리 키·헤더 키·Bearer 토큰, WD-657). Java 실행기
    # (AuthQueryMasker.scrubSecret(…, auth.sentSecret()))와 같다. 예전에는 URL 의 쿼리만 지웠다.
    # BASIC 은 비밀번호와 Base64 덩어리 둘 다다(WD-681).
    sent_secret = auth.sent_secrets

    while attempt <= max_retries:
        try:
            response_body = _do_request(
                url=request.url,
                method=request.method,
                headers=request.headers or {},
                query_params={**(request.query_params or {}), **extra_params},
                body=request.body,
                auth=auth,
                timeout_sec=timeout_sec,
                max_bytes=max_bytes,
            )
            return response_body
        except (ApiCallException, SsrfException):
            # 재시도 안 함: 고쳐지지 않는 4xx·응답 크기 초과 등과 리다이렉트 대상이 내부망인 경우(SsrfException).
            # 연결 시점 가드(WD-613, ssrf_safe_transport)가 DNS 리바인딩을 막을 때도 같은 SsrfException 이라 여기서 끝난다.
            # 예전에는 SsrfException 이 아래로 떨어져 같은 차단을 N회 재시도했다(WD-150, Java 와 같게).
            raise
        except Exception as e:
            # 타임아웃·연결 오류·5xx/408/429 — 재시도. 원인을 사용자 문구로 바꿔 둔다(httpx 영어 원문 대신).
            last_error = e
            last_message = errors.describe_exception(e, request.timeout_ms, target_host, sent_secret)
            attempt += 1
            if attempt > max_retries:
                break
            backoff_ms = min(initial_backoff_ms * (2 ** (attempt - 1)), max_backoff_ms)
            # Add jitter: ±25%
            jitter_ms = backoff_ms * 0.25 * (random.random() * 2 - 1)
            sleep_sec = max(0.0, (backoff_ms + jitter_ms) / 1000.0)
            logger.warning(
                "Attempt %d/%d failed (%s). Retrying in %.2fs",
                attempt, max_retries, last_message, sleep_sec,
            )
            time.sleep(sleep_sec)

    # 마지막 원인을 반드시 담는다(WD-150). 횟수는 Java 와 같게 「재시도 횟수」(max_retries)로 센다 — 예전 「All N attempts」는
    # 첫 시도까지 세어 Java 문구와 숫자가 달랐다.
    last_message = (
        errors.describe_exception(last_error, request.timeout_ms, target_host, sent_secret)
        if last_error is not None
        else ""
    )
    raise ApiCallException(errors.retries_exhausted_message(max_retries, last_message))


def _do_request(
    url: str,
    method: str,
    headers: Dict[str, str],
    query_params: Dict[str, str],
    body: Optional[str],
    auth: "_ResolvedAuth",
    timeout_sec: float,
    max_bytes: int,
) -> Any:
    """Perform a single HTTP call with manual redirect following and SSRF checks.

    인증은 처음 요청과 같은 출처(``_same_auth_origin`` — http→https 승격 포함)로 가는 홉에만 붙인다(WD-657) — 다른 출처로 3xx 하면
    인증 헤더·자격 증명 헤더(Authorization·Proxy-Authorization·Cookie)·Location 이 되울려 담아 온 쿼리 인증 키를 떼고 따라간다.
    판단 기준은 언제나 처음 요청 출처라 A→B→A 면 B 에만 떼고, 처음 출처로 돌아오면 헤더도 쿼리 키도 다시 붙인다. Java
    ``ApiCallExecutor.executeWithRedirects`` 와 같은 규칙이다.

    리다이렉트 홉의 메서드·본문 규칙은 ``_redirect_keeps_method_and_body`` 참고(WD-686).
    """
    # 인증 헤더는 따로 만들어 둔다 — 다른 출처 홉에서 뗄 수 있게(WD-657).
    req_params = dict(query_params)
    auth_headers: Dict[str, str] = {}
    auth_query = _apply_resolved_auth(auth, auth_headers, req_params)
    # 스텝 헤더 중 추가 인증 헤더와 같은 이름(대소문자 무시)은 보내지 않는다(WD-753) — 추가 헤더가 이긴다. 그대로 합치면 대소문자만 다른
    # 두 키가 모두 나가 같은 헤더가 두 번 실린다(Java 는 RedirectFollower 가 같은 규칙으로 스텝 쪽을 뺀다).
    extra_names = {name.lower() for name in auth.extra_headers}
    step_headers = {k: v for k, v in headers.items() if k.lower() not in extra_names}
    req_headers = {**step_headers, **auth_headers}
    # 다른 출처 홉에 보낼 헤더 — 자격 증명을 실을 수 있는 사용자 헤더(표준 자격 증명 헤더·인증 헤더와 같은 이름, 대소문자 무시)를 뺀다.
    # auth_headers 에는 추가 인증 헤더(WD-753)도 들어 있어 그 이름과 같은 스텝 헤더도 함께 빠진다.
    dropped = _CREDENTIAL_HEADERS | {name.lower() for name in auth_headers}
    cross_origin_headers = {k: v for k, v in headers.items() if k.lower() not in dropped}

    # 쿼리 문자열은 직접 만들어 URL 에 붙이고 httpx 에 params= 를 넘기지 않는다(WD-182). params= 를 넘기면 httpx 가
    # (1) 값을 다시 인코딩해 인코딩 키의 %2B 가 %252B 로 나가고 (2) URL 에 이미 있던 쿼리를 통째로 바꿔 버린다(httpx 0.28,
    # params={} 여도 쿼리가 사라진다). 문자열 URL 의 쿼리는 httpx 가 유효한 %XX 를 그대로 보낸다.
    # BASIC(저장·인라인)은 URL 의 사용자 정보를 떼고 보낸다(WD-681 리뷰) — 남겨 두면 httpx 가 그것으로 Basic 인증을 만들어 설정한
    # 「Authorization: Basic」 헤더를 덮는다. Java 실행기(WebClient)는 URL 사용자 정보로 인증하지 않아 설정한 값이 이긴다 — 같게 맞춘다.
    # 옛 연결(API_KEY·BEARER + 사용자 정보)은 이관하지 않았으므로 그대로 둔다(httpx 가 사용자 정보를 Basic 으로 보내던 동작 유지).
    if auth.is_basic:
        url = errors.strip_url_userinfo(url)
    current_url = _build_request_url(url, req_params, auth_query)
    origin_url = current_url
    redirect_count = 0
    # 이 홉까지 오는 동안 리다이렉트가 처음 출처를 벗어난 적이 있는지 — 돌아올 때 뗐던 쿼리 키를 되붙이는 데 쓴다.
    has_left_origin = False
    # 리다이렉트로 본문을 버렸는지(WD-686, 규칙은 _redirect_keeps_method_and_body) — 한 번 True 면 되돌리지 않는다.
    body_dropped = False

    # 연결 시점에도 같은 SSRF 정책을 건다(WD-613) — validate_url 뒤 httpx 가 DNS 를 다시 해석하는 사이 응답이 내부망 IP 로
    # 바뀌는 DNS 리바인딩을 막는다. 막히면 SsrfException 이 그대로 올라와 아래 _execute_request 가 재시도하지 않는다.
    # trust_env=False(WD-700): 컨테이너에 HTTP(S)_PROXY·ALL_PROXY 가 생겨도 프록시로 보내지 않는다 — 프록시가 DNS 를 따로 풀면
    # 위 연결 시점 IP 검사가 빠진다. 지금 httpx(0.27·0.28)는 transport 를 넘기면 환경 프록시를 이미 쓰지 않지만, 그 규칙은
    # 문서에 없는 내부 동작이라 명시해 고정한다(.netrc 인증을 몰래 붙이는 것도 함께 막는다).
    with httpx.Client(
        follow_redirects=False,
        timeout=timeout_sec,
        transport=create_ssrf_safe_transport(),
        trust_env=False,
    ) as client:
        while True:
            # 리다이렉트 대상(Location)의 쿼리는 받은 그대로 쓴다 — 예전에는 params={} 로 Location 의 쿼리(흔한 http→https 리다이렉트가
            # 옮겨 주는 키 포함)까지 지워졌다(WD-182).
            # 첫 홉은 판정 없이 인증을 붙인다 — 그 뒤 홉은 처음 요청과 같은 출처일 때만(WD-657).
            send_auth = redirect_count == 0 or _same_auth_origin(origin_url, current_url)
            hop_headers = req_headers if send_auth else cross_origin_headers
            if body_dropped:
                # 본문을 버린 홉에는 본문 헤더도 보내지 않는다(_BODY_HEADERS 참고).
                hop_headers = {k: v for k, v in hop_headers.items() if k.lower() not in _BODY_HEADERS}
            resp = client.request(
                method=method,
                url=current_url,
                headers=hop_headers,
                content=body.encode() if body else None,
            )

            # 따라가는 상태는 다섯 개뿐이다(WD-693, _is_followed_redirect) — 300·304·305 등은 아래 일반 응답으로 읽는다.
            if _is_followed_redirect(resp.status_code):
                redirect_count += 1
                if redirect_count > MAX_REDIRECTS:
                    raise ApiCallException(errors.too_many_redirects_message(MAX_REDIRECTS))
                location = resp.headers.get("location")
                if not location:
                    raise ApiCallException(errors.redirect_without_location_message())
                # Location 은 무엇보다 먼저 지금 요청 기준 절대 주소로 푼다(WD-657) — 주소 검사(SSRF)·출처 판단·다음 요청이 모두 같은
                # 절대 주소를 본다. 예전에는 상대 주소(「/v2/items?page=2」)를 그대로 써 검사·요청이 실패했다.
                # 프래그먼트는 이때 뗀다(WD-686) — Java RedirectLocations 와 같다.
                location = _resolve_redirect_location(current_url, location)
                # SSRF check on redirect target
                validate_url(location, redirect=True)
                if auth.is_basic:
                    # 리다이렉트 대상에 사용자 정보가 붙어 와도 설정한 Basic 헤더를 덮지 못하게 뗀다(WD-681 리뷰, 첫 요청과 같은 규칙).
                    location = errors.strip_url_userinfo(location)
                same_origin = _same_auth_origin(origin_url, location)
                if auth.is_query_api_key:
                    location = _adjust_query_auth(location, auth, same_origin, has_left_origin)
                has_left_origin = has_left_origin or not same_origin
                current_url = location
                # 다음 홉의 메서드·본문(WD-686) — 규칙은 _redirect_keeps_method_and_body 참고.
                if not _redirect_keeps_method_and_body(resp.status_code, same_origin):
                    method = "GET"
                    body = None
                    body_dropped = True
                continue

            # HTTP 오류: 상태별 한국어 안내(WD-150). 5xx·408·429 만 재시도, 나머지 4xx 는 즉시 실패 —
            # 예전에는 400/401/403/404 만 즉시 실패라 405 같은 오류도 재시도하며 오래 걸렸다. 응답 본문은 붙이지 않는다
            # (Java 와 같은 문구를 쓰고, 본문에 무엇이 담겼는지 모르므로 실행 기록에 남기지 않는다).
            if resp.status_code >= 400:
                message = errors.http_status_message(resp.status_code)
                if errors.is_retryable_status(resp.status_code):
                    raise RetryableApiCallError(message)
                raise ApiCallException(message)

            # Check response size
            max_mb = max_bytes // (1024 * 1024)
            content_length = resp.headers.get("content-length")
            if content_length and int(content_length) > max_bytes:
                raise ApiCallException(errors.response_too_large_message(max_mb))

            content = resp.content
            if len(content) > max_bytes:
                raise ApiCallException(errors.response_too_large_message(max_mb))

            # JSON 이 아닌 응답(HTML 오류 페이지 등)은 다시 보내도 같다 — 재시도하지 않는다(Java 도 파싱 실패는 재시도 밖).
            try:
                return resp.json()
            except ValueError as e:
                raise ApiCallException(errors.not_json_message()) from e


def _build_request_url(
    url: str,
    params: Dict[str, str],
    auth_query: Optional[Tuple[str, str]],
) -> str:
    """URL 에 정적·페이지네이션 파라미터와 쿼리 인증 키를 붙인 호출 URL 을 만든다(WD-182).

    순서는 Java(``AuthQueryMasker.build``)와 같다 — URL 에 이미 있던 쿼리(그대로), 정적·페이지네이션 파라미터, 인증 키.
    붙이는 파라미터는 이름·값 모두 api 와 공용 규칙(``encode_query_key``)으로 한 번만 인코딩한다 — 인증 키(WD-182)뿐 아니라
    정적·페이지네이션 파라미터도(WD-200). 예전에는 정적 파라미터를 httpx ``QueryParams`` 로 다시 인코딩해 이미 인코딩된 값
    (``abc%2Bd%3D%3D``)이 ``abc%252Bd%253D%253D`` 로 나가 대상 서버 인증이 깨졌고, api 미리보기와 바이트가 달랐다.
    공용 사례 표 ``fixtures/query-param-encoding-vectors.json`` 으로 Java 와 같은 쿼리 문자열인지 검증한다.
    """
    parts = urlsplit(url)
    pieces = []
    if parts.query:
        pieces.append(parts.query)
    for name, value in params.items():
        pieces.append(f"{_encode_param(name)}={_encode_param(value)}")
    if auth_query is not None:
        name, raw_key = auth_query
        pieces.append(f"{_encode_param(name)}={_encode_param(raw_key)}")
    if not pieces:
        return url
    return urlunsplit(parts._replace(query="&".join(pieces)))


def _encode_param(raw: Any) -> str:
    """쿼리 파라미터 이름·값 하나를 공용 규칙으로 인코딩한다(WD-200). None 은 빈 값, 그 밖은 ``str`` 로 바꾼 뒤 인코딩한다 —
    Java(``AuthQueryMasker.encodeParam``)도 null 을 빈 값으로 보내 ``name=`` 으로 같은 바이트가 나간다."""
    if raw is None:
        return ""
    # bool 은 예전 httpx QueryParams 처럼 소문자 true/false 로 보낸다 — str(True) 의 "True" 로 바이트가 바뀌지 않게.
    if isinstance(raw, bool):
        return "true" if raw else "false"
    return encode_query_key(str(raw))


# Java Character.isWhitespace 가 참인 글자(WD-647) — Java ApiCallAuth·AuthConfigValidator 의 strip()/isBlank() 와 같은 공백 판정을 하려고
# 따로 둔다. Python str.strip()/isspace() 는 NBSP(U+00A0)·U+2007·U+202F 까지 공백으로 봐 두 실행기의 판정이 어긋난다.
_JAVA_WHITESPACE = (
    "\t\n\x0b\x0c\r\x1c\x1d\x1e\x1f \u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006"
    "\u2008\u2009\u200a\u2028\u2029\u205f\u3000"
)

# 토큰 앞 「Bearer」 접두어(겹친 것·값 끝의 접두어까지) — Java AuthConfigValidator.BEARER_PREFIX `(?i)^(bearer(\s+|\z))+` 와 같다.
# Java 정규식의 \s 는 ASCII 공백뿐이라 여기서도 그 글자만 쓴다. 값의 끝은 \Z(입력의 진짜 끝)다(WD-657) — Python $ 는 끝 \n 앞에서도,
# Java $ 는 끝 U+0085·U+2028 앞에서도 맞아 두 실행기가 다른 토큰을 보낼 수 있었다. 양쪽 모두 진짜 끝만 본다.
_BEARER_PREFIX = re.compile(r"^(bearer([ \t\n\x0b\x0c\r]+|\Z))+", re.IGNORECASE)


def _first_non_blank(auth: dict, *keys: str) -> Optional[str]:
    """앞 키부터 공백뿐이 아닌 첫 값(WD-647). 이름·방식·위치용 — 공백뿐인 값은 없는 것으로 보고 다음 키·기본값으로 넘어간다(Java 와 같다).

    예전에는 ``or`` 만 써서 ``"  "`` 이 그대로 골라져 공백 이름의 헤더를 만들려 했다.
    """
    for key in keys:
        value = auth.get(key)
        if value is None:
            continue
        if isinstance(value, str) and not value.strip(_JAVA_WHITESPACE):
            continue
        if value:
            return value
    return None


def _normalize_bearer_token(token: str) -> str:
    """Bearer 토큰을 Java normalizeBearerToken 과 같이 정리한다 — 앞뒤 공백, 앞의 「Bearer」 접두어(겹친 것까지)를 뗀다(WD-647).

    Java 쪽 빈 비밀 검사가 이 정리를 거친 값으로 판정하므로, 보내는 값도 같아야 「검사는 통과했는데 Bearer Bearer abc 가 나가는」 어긋남이 없다.
    """
    return _BEARER_PREFIX.sub("", token.strip(_JAVA_WHITESPACE), count=1)


class _ResolvedAuth(NamedTuple):
    """인증 설정 한 건을 Java ``ApiCallAuth.resolve`` 와 같은 키·우선순위·정리로 푼 결과(WD-657).

    ``_apply_resolved_auth``(전송)와 오류문 가림(``sent_secret``)이 같은 값을 쓰도록 한 곳에서 푼다.
    """

    auth_type: str
    placement: str
    header_name: str
    param_name: str
    secret: str
    # BASIC 아이디(WD-681) — BASIC 이 아니면 빈 문자열. 비밀번호는 secret 이다.
    username: str = ""
    # Basic 인증 헤더 값의 Base64 덩어리 — ``base64(utf8(아이디:비밀번호))``(RFC 7617, WD-681). Java ``basicCredentials`` 와 같은
    # 바이트다. 풀 때(``_resolve_auth``) 한 번만 계산해 헤더·가림이 같은 값을 쓴다. BASIC 이 아니면 None.
    basic_credentials: Optional[str] = None
    # 추가 인증 헤더 이름→값(WD-753) — 인증 방식과 상관없이 메인 인증 뒤에 붙는다. 이름·값 모두 앞뒤 공백을 뗀 것이고(값은 WD-772)
    # 순서는 원래 키의 정렬 순서다(Java ``AuthConfigValidator.extraHeaders`` 결과와 같다). 풀 때(``_resolve_auth``) 한 번만 모아 전송·가림이 같은 값을 쓴다.
    extra_headers: Dict[str, str] = {}

    @property
    def is_query_api_key(self) -> bool:
        """API 키를 쿼리 파라미터로 붙이는 설정인지(Java ``isQueryApiKey`` 와 같다)."""
        return self.auth_type == "API_KEY" and self.placement == "QUERY"

    @property
    def is_basic(self) -> bool:
        """Authorization: Basic 헤더를 붙이는 설정인지(WD-681, Java ``isBasic`` 과 같다)."""
        return self.auth_type == "BASIC"

    @property
    def sent_secret(self) -> Optional[str]:
        """요청에 실리는 API 키·Bearer 토큰 — API 키 규칙으로 가릴 값. 인증을 붙이지 않는 설정·BASIC 이면 None(Java ``sentSecret`` 과
        같다). BASIC 은 고정 가림 규칙이라 ``sent_secrets`` 가 따로 다룬다."""
        return self.secret if self.auth_type in ("BEARER", "API_KEY") else None

    @property
    def sent_secrets(self) -> "errors.SentSecrets":
        """오류 문구·로그에서 가릴 비밀과 그 규칙(WD-681 리뷰, Java ``sentSecrets`` 와 같다). BASIC 은 Base64 덩어리(늘 고정 ``****``)와
        비밀번호(SMTP 규칙 — 짧아 지울 수 없으면 문장을 통째로 가림) — 되울린 「Authorization: Basic …」 을 풀면 아이디·비밀번호가 그대로
        나온다. 그 밖에는 ``sent_secret`` 하나를 API 키 규칙으로 가린다.

        추가 인증 헤더 값(WD-753)은 방식과 상관없이(BASIC 포함, 인증 방식이 없어도) 모두 API 키 규칙으로 함께 가린다.
        """
        extra = tuple(self.extra_headers.values())
        if self.is_basic:
            return errors.SentSecrets(None, self.basic_credentials, self.secret, extra)
        return errors.SentSecrets(self.sent_secret, None, None, extra)


# 추가 인증 헤더가 저장된 authConfig 키의 접두어(WD-753) — 「extraHeader:<헤더 이름>」. Java ``AuthConfigValidator.EXTRA_HEADER_PREFIX`` 와
# 같다. 판정은 대소문자를 가리지 않는다(``_is_extra_header_key``, WD-772).
EXTRA_HEADER_PREFIX = "extraHeader:"
_EXTRA_HEADER_PREFIX_LOWER = EXTRA_HEADER_PREFIX.lower()


def _is_extra_header_key(key: object) -> bool:
    """authConfig 키가 추가 인증 헤더 키인지 — 접두어는 대소문자를 가리지 않는다(WD-772, Java ``AuthConfigValidator.isExtraHeaderKey`` 와 같다).

    예전에는 대소문자를 가려 「ExtraHeader:X-Id」 처럼 저장된 키를 보내지 않았다. 접두어 글자가 모두 ASCII 라 앞 글자 수만큼 잘라 소문자로
    맞춰 본다(Java ``regionMatches(ignoreCase)`` 와 같은 판정 — 이 접두어 글자로 접히는 비ASCII 글자는 없다).
    """
    return isinstance(key, str) and key[: len(EXTRA_HEADER_PREFIX)].lower() == _EXTRA_HEADER_PREFIX_LOWER


def _collect_extra_headers(auth: dict) -> Dict[str, str]:
    """인증 설정에서 추가 인증 헤더를 모은다(WD-753) — Java ``AuthConfigValidator.extraHeaders`` 와 같은 규칙.

    접두어(``EXTRA_HEADER_PREFIX``, 대소문자 무시 — WD-772)로 시작하는 키만 모으고, 이름은 접두어 뒤 글자에서 앞뒤 Java 공백을 뗀 것,
    값도 앞뒤 Java 공백을 뗀 것이다(WD-772 — 앞뒤 공백 값은 httpx(h11)가 「Illegal header value」 로 거절해 요청을 만들지 못했다. 가운데
    공백은 그대로). NBSP 등 ASCII 밖 값은 httpx 가 헤더로 만들지 못하므로 Java 저장·호출 전 검사가 거절해 여기 오지 않는다(WD-772 리뷰). 순서는 원래 키의 정렬 순서다 — Java TreeMap 은 UTF-16 코드 단위 순으로 비교하므로 여기서도 같은 순서로
    정렬한다(ASCII 키면 ``sorted`` 와 같다). 이름이 빈 것도 그대로 둔다(거절은 저장·호출 전 검사의 몫이라 실행기는 검증하지 않는다). 인증
    방식과 상관없이 모은다. 이름이 같아지는 키가 둘 이상이면(공백·접두어 대소문자만 다른 경우) 뒤 키의 값이 앞 키 자리에 덮인다 — Java
    LinkedHashMap 과 같다.
    """
    keys = sorted(
        (k for k in auth if _is_extra_header_key(k)),
        key=lambda k: k.encode("utf-16-be"),
    )
    extra: Dict[str, str] = {}
    for key in keys:
        value = auth[key]
        extra[key[len(EXTRA_HEADER_PREFIX):].strip(_JAVA_WHITESPACE)] = (
            "" if value is None else str(value).strip(_JAVA_WHITESPACE)
        )
    return extra


def _resolve_auth(auth: Optional[dict]) -> _ResolvedAuth:
    """인증 설정을 푼다 — 키·우선순위·비밀 정리는 Java ``ApiCallAuth.resolve`` 와 같다(WD-647, API 키 공백은 WD-1970).

    헤더 이름은 앞뒤 공백(Java 공백 판정)을 뗀다(WD-657) — 인라인 key_name 끝 공백 때문에 실행 전 검사(Java)로 막히거나 공백 든 헤더를
    만들지 않게 한다.
    """
    a = auth or {}
    auth_type = (_first_non_blank(a, "authType", "type") or "").upper()
    placement = (_first_non_blank(a, "placement", "location") or "header").upper()
    header_name = (_first_non_blank(a, "headerName", "key_name") or "x-api-key").strip(_JAVA_WHITESPACE)
    param_name = _first_non_blank(a, "paramName", "key_name") or "api_key"
    username = ""
    basic_credentials = None
    if auth_type == "BEARER":
        secret = _normalize_bearer_token(a.get("token") or a.get("value") or "")
    elif auth_type == "BASIC":
        # BASIC(WD-681) — username·password 키만 원문 그대로 읽는다(Java ApiCallAuth.resolve 와 같다, 공백도 떼지 않는다).
        secret = a.get("password") or ""
        username = a.get("username") or ""
        basic_credentials = base64.b64encode(f"{username}:{secret}".encode("utf-8")).decode("ascii")
    else:
        secret = a.get("apiKey") or a.get("key_value") or a.get("value") or ""
        if auth_type == "API_KEY":
            # API 키는 고른 뒤 앞뒤 공백(Java 공백 판정)을 떼어 보낸다(WD-1970, Java ApiCallAuth.resolve 와 같다) — 공백만인 값도
            # 골라서 빈 값이 된다. 인라인 설정은 숫자일 수 있어 문자열로 바꾼 뒤 뗀다. 「Bearer」 글자는 키의 일부라 그대로 둔다.
            secret = str(secret).strip(_JAVA_WHITESPACE)
    return _ResolvedAuth(
        auth_type, placement, header_name, param_name, secret, username, basic_credentials, _collect_extra_headers(a)
    )


# 다른 출처 홉에서 인증 방식과 상관없이 빼는 표준 자격 증명 헤더(소문자, WD-657) — Java ApiCallExecutor.CREDENTIAL_HEADERS 와 같다.
_CREDENTIAL_HEADERS = frozenset({"authorization", "proxy-authorization", "cookie"})

# 본문을 설명하는 헤더(소문자, WD-676) — 본문을 버린 리다이렉트 홉부터 뺀다(규칙은 _redirect_keeps_method_and_body).
# Java ApiCallExecutor.BODY_HEADERS 와 같다.
_BODY_HEADERS = frozenset({"content-type", "content-length", "content-encoding", "transfer-encoding"})


def _resolve_redirect_location(current_url: str, location: str) -> str:
    """리다이렉트 Location 을 지금 요청 기준 절대 주소로 풀고 프래그먼트를 뗀다(WD-657·WD-686).

    해석은 RFC 3986 을 따르는 ``urljoin`` 이다(Java ``RedirectLocations`` 와 같은 결과 — 공용 사례 표 ``redirectLocation``).
    프래그먼트는 요청 줄에 실리지 않아 의미가 없고, 주소 검사(SSRF)·출처 판정·로그에 섞이지 않게 뗀다. 원 요청의 프래그먼트도
    물려받지 않는다.
    """
    return urldefrag(urljoin(current_url, location)).url


def _redirect_keeps_method_and_body(status: int, same_origin: bool) -> bool:
    """리다이렉트 홉이 메서드·본문을 그대로 유지하는지(WD-686) — 이 실행기의 리다이렉트 메서드·본문 규칙은 여기 한 곳에 적는다.

    - 307·308: 메서드를 바꾸지 말라는 상태라 처음 요청과 같은 출처면 메서드·본문을 유지한다. 다른 출처면 비밀이 든 본문을 보내지
      않으려고 본문 없는 GET 으로 바꾼다(WD-676).
    - 301·302·303: RFC 9110·브라우저 관례대로 출처와 상관없이 본문 없는 GET.
    - 한 번 본문을 버리면 그 뒤 홉(같은 출처 307·처음 출처로 돌아옴 포함)도 본문 없는 GET 이고, 본문 헤더(``_BODY_HEADERS``)도 뺀다.

    Java ``RedirectLocations.keepsMethodAndBody`` 와 같고 공용 사례 표(``redirectMethod``)로 검증한다. 따라가는 상태 자체는
    ``_is_followed_redirect`` 가 정한다.
    """
    return status in (307, 308) and same_origin


# 리다이렉트로 따라가는 상태(WD-693) — Java RedirectLocations.isFollowed(int) 와 같다.
_FOLLOWED_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})


def _is_followed_redirect(status: int) -> bool:
    """리다이렉트로 따라가는 상태인지(WD-693) — 301·302·303·307·308 만.

    300(선택지)·304(변경 없음)·305(프록시 사용, 폐기) 등 그 밖의 3xx 는 따라갈 곳이 정해지지 않았거나 따라가면 안 되는 상태라
    ``_do_request`` 가 일반 응답으로 읽는다 — JSON 본문이면 적재하고, 본문이 없거나 JSON 이 아니면 「JSON 형식이 아닙니다」로
    실패한다. Java 실행기도 같은 규칙이고 공용 사례 표(``redirectFollow``)로 검증한다(예전 Java 는 모든 3xx 를 따라갔다).
    """
    return status in _FOLLOWED_REDIRECT_STATUSES


def _same_auth_origin(origin: str, target: str) -> bool:
    """리다이렉트 대상(``target``)에 처음 요청(``origin``)의 인증을 실어도 되는지(WD-657) — Java ``ApiCallAuth.isSameAuthOrigin`` 과 같다.

    - 호스트는 대소문자를 무시하고 같아야 한다. 호스트를 알 수 없거나 해석할 수 없으면 다른 출처다.
    - 스킴이 같으면 포트도 같아야 한다(포트가 없으면 기본 포트 http 80·https 443).
    - http→https 승격은 같은 출처다 — 두 포트가 모두 스킴 기본값(80→443)이거나 같은 포트를 명시했을 때. 흔한 http→https 리다이렉트에서
      serviceKey 가 따라가던 동작(WD-182)을 지킨다.
    - https→http 강등·그 밖의 호스트·포트 변경은 다른 출처다.
    """
    try:
        po, pt = urlsplit(origin), urlsplit(target)
        if not po.hostname or not pt.hostname or po.hostname.lower() != pt.hostname.lower():
            return False
        so, st = po.scheme.lower(), pt.scheme.lower()
        if so == st:
            return _effective_port(po) == _effective_port(pt)
        if so == "http" and st == "https":
            both_default = _effective_port(po) == 80 and _effective_port(pt) == 443
            same_explicit = po.port is not None and po.port == pt.port
            return both_default or same_explicit
        return False
    except ValueError:
        return False


def _effective_port(parts) -> int:
    """포트가 없으면 스킴의 기본 포트. 모르는 스킴이면 -1."""
    if parts.port is not None:
        return parts.port
    return {"http": 80, "https": 443}.get(parts.scheme.lower(), -1)


def _strip_query_param(url: str, param_name: str) -> str:
    """URL 쿼리에서 이름이 ``param_name`` 인 파라미터를 모두 뺀다(WD-657) — Java ``ApiCallAuth.stripQueryParam`` 과 같다.

    이름은 퍼센트 디코딩(``+`` 는 공백, Java URLDecoder 와 같다)해 비교하고, 나머지 쿼리·프래그먼트는 받은 그대로 둔다.
    """
    head, hash_mark, fragment = url.partition("#")
    base, q_mark, query = head.partition("?")
    if not q_mark:
        return url
    kept = [piece for piece in query.split("&") if _decode_name(piece.split("=", 1)[0]) != param_name]
    rest = "&".join(kept)
    rebuilt = base + ("?" + rest if rest else "")
    return rebuilt + (hash_mark + fragment if hash_mark else "")


def _adjust_query_auth(url: str, auth: _ResolvedAuth, same_origin: bool, has_left_origin: bool) -> str:
    """리다이렉트 대상의 쿼리 인증 키를 출처에 맞춘다(WD-657) — Java ``ApiCallExecutor.adjustQueryAuth`` 와 같다.

    - 다른 출처: Location 이 되울려 담아 온 키를 뺀다 — 헤더만 떼고 쿼리 키를 남기면 같은 비밀이 그대로 나간다.
    - 처음 출처로 돌아옴(A→B→A): 앞에서 뗀 키가 없으면 처음 요청과 같은 규칙으로 되붙인다(헤더 인증이 다시 붙는 것과 같게).
    - 처음부터 같은 출처 안에서만 옮겨 다니면 Location 을 받은 그대로 쓴다(WD-182).
    """
    if not same_origin:
        return _strip_query_param(url, auth.param_name)
    if has_left_origin and not _has_query_param(url, auth.param_name):
        return _build_request_url(url, {}, (auth.param_name, auth.secret))
    return url


def _has_query_param(url: str, param_name: str) -> bool:
    """URL 쿼리에 이름이 ``param_name`` 인 파라미터가 있는지(이름은 디코딩해 비교, WD-657) — Java ``ApiCallAuth.hasQueryParam`` 과 같다."""
    return _strip_query_param(url, param_name) != url


def _decode_name(raw: str) -> str:
    """쿼리 파라미터 이름을 디코딩한다. 잘못된 % 시퀀스면 원문 그대로 비교한다(Java 가 디코딩 예외 시 원문을 쓰는 것과 같다)."""
    if has_invalid_percent(raw):
        return raw
    return unquote_plus(raw)


def _apply_resolved_auth(
    resolved: _ResolvedAuth,
    headers: Dict[str, str],
    params: Dict[str, str],
) -> Optional[Tuple[str, str]]:
    """푼 인증(``_resolve_auth``)을 요청 헤더·쿼리에 붙인다 — 실행기는 실행마다 한 번 푼 값을 이것으로 붙인다(WD-657).

    키·우선순위·정리는 Java ``ApiCallAuth.resolve`` 와 같다(WD-647). 쿼리 인증(API_KEY + placement=query)은 ``params`` 에
    넣지 않고 ``(파라미터 이름, 인코딩 전 키)`` 를 돌려준다(WD-182) — ``params`` 는 httpx 식으로 인코딩되므로, 키는
    ``_build_request_url`` 이 공용 규칙으로 따로 붙인다. 같은 이름의 정적 파라미터가 있으면 ``params`` 에서 지운다(Java 처럼 그
    이름으로는 키 하나만 나간다 — 위치는 맨 끝). 그 밖에는 None. 추가 인증 헤더(WD-753)는 방식과 상관없이 메인 인증 뒤에 ``headers`` 에 붙는다.
    """
    query_auth: Optional[Tuple[str, str]] = None
    if resolved.auth_type == "BEARER":
        headers["Authorization"] = f"Bearer {resolved.secret}"
    elif resolved.is_basic:
        # BASIC(WD-681) — 다른 출처 리다이렉트에서는 auth_headers 에 든 이름(Authorization)이라 Bearer 처럼 떼진다.
        headers["Authorization"] = f"Basic {resolved.basic_credentials}"
    elif resolved.auth_type == "API_KEY":
        if resolved.placement == "QUERY":
            params.pop(resolved.param_name, None)
            query_auth = (resolved.param_name, resolved.secret)
        else:
            headers[resolved.header_name] = resolved.secret
    # 추가 인증 헤더(WD-753)는 메인 인증 뒤에 모은 순서대로 붙인다 — 쿼리 인증·인증 없음이어도 붙는다(방식과 상관없는 헤더다).
    # 다른 출처 홉에서는 auth_headers 에 든 이름이라 메인 인증 헤더처럼 떼진다(_do_request).
    headers.update(resolved.extra_headers)
    return query_auth


# ---------------------------------------------------------------------------
# JSON parsing + field mapping
# ---------------------------------------------------------------------------

class _ResolvedMapping(NamedTuple):
    """행 루프 전에 한 번 푼 필드 매핑 — 대문자 값 타입과 원본 시간대(없으면 None). 날짜 형식은 검증만 해 두고 매핑의 것을 쓴다."""

    fm: FieldMapping
    upper_type: str
    zone: Optional[ZoneInfo]


# 날짜 형식 검증용 표본 시각 — 형식으로 써 본 문자열을 같은 형식으로 다시 읽어 형식 문자열 자체의 오류를 가린다(%Z 를 위해 UTC).
_FORMAT_PROBE = datetime(2000, 1, 2, 3, 4, 5, 6, tzinfo=timezone.utc)


def _resolve_mapping(fm: FieldMapping, column_type_map: Optional[dict] = None) -> _ResolvedMapping:
    """값 타입(출력 컬럼 타입 우선, 없으면 매핑의 data_type — Java 경로와 같다)을 정하고 날짜 형식·시간대 설정을 검증한다.

    잘못된 날짜 형식·시간대는 값 변환 실패가 아니라 설정 오류(``ApiCallException``)다(WD-431, Java 와 같은 문구).
    """
    upper = ((column_type_map or {}).get(fm.target_column) or fm.data_type or "TEXT").upper()
    temporal = upper in ("DATE", "TIMESTAMP", "DATETIME")
    if temporal and fm.date_format:
        try:
            datetime.strptime(_FORMAT_PROBE.strftime(fm.date_format), fm.date_format)
        except ValueError:
            raise ApiCallException(errors.invalid_date_format_message(fm.source_field, fm.date_format)) from None
    zone = None
    if upper in ("TIMESTAMP", "DATETIME"):
        if fm.source_timezone:
            try:
                zone = ZoneInfo(fm.source_timezone)
            except (ZoneInfoNotFoundError, ValueError):
                raise ApiCallException(errors.invalid_timezone_message(fm.source_field, fm.source_timezone)) from None
        elif _TRAILING_UTC_LITERAL.search(fm.date_format or ""):
            # 형식이 글자로 적은 UTC 표기로 끝나면 strptime 은 시간대를 읽지 못하지만 값에는 UTC 표기가 붙어 있다. 형식 없이 받은 …Z 와
            # 같은 값이 되게 UTC 로 읽는다(WD-2066).
            zone = ZoneInfo("UTC")
    return _ResolvedMapping(fm, upper, zone)


# 날짜 형식 끝에 지시자(%Z)가 아닌 글자로 적은 UTC 표기 — 예: ``%Y-%m-%dT%H:%M:%SZ``, ``… %H:%M:%S GMT``. Java 의 TRAILING_UTC_LITERAL 과 같은 표기를 받는다.
_TRAILING_UTC_LITERAL = re.compile(r"(?<!%)(?:Z|GMT|UTC|\+00:?00)\s*$")


def _parse_with_format(text: str, fmt: str) -> datetime:
    """형식으로 시각을 읽는다. ``%Z`` 로 읽은 UTC·GMT 는 시간대가 붙은 값으로 돌려준다(WD-2066).

    strptime 은 ``%Z`` 이름을 확인만 하고 버려 시간대 없는 값을 준다 — 그대로 두면 GMT 시각이 한국 시간으로 저장된다. UTC·GMT 가 아닌
    이름은 프로세스 시간대에 따라 받기도 하고 거절하기도 하므로 늘 변환 실패(``ValueError``)로 통일한다.
    """
    dt = datetime.strptime(text, fmt)
    if dt.tzinfo is None and "%Z" in fmt:
        # datetime 은 이름을 돌려주지 않아 struct_time 으로 한 번 더 읽어 이름을 얻는다.
        name = time.strptime(text, fmt).tm_zone
        if name and name.upper() not in ("UTC", "GMT"):
            raise ValueError(f"unsupported time zone name: {name}")
        if name:
            dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _parse_and_map(
    response_body: Any,
    data_path: Optional[str],
    field_mappings: List[FieldMapping],
    column_type_map: Optional[dict],
    row_offset: int = 0,
) -> Tuple[List[Dict[str, Any]], int]:
    """응답에서 데이터 경로의 항목을 꺼내 필드 매핑대로 행을 만든다. 돌려주는 값: (행 목록, 응답 원소 수 — 다음 페이지의 ``row_offset``).

    값을 바꿀 수 없으면 행·필드·값·타입을 짚는 ``ApiCallException`` 으로 실패한다(WD-431, 규칙은 ``value_conversion``). 행 번호는 응답
    원소 순번(1부터, ``row_offset`` 다음부터 — 객체가 아닌 원소도 센다, Java 와 같다).
    """
    items = _extract_data(response_body, data_path)
    if not items:
        return [], 0
    # WD-1045: 항목이 있는데 필드 매핑이 없으면 빈 행만 쌓이므로 안내 문구로 실패시킨다(Java JsonResponseParser 와 같은 순서·문구).
    if not field_mappings:
        raise ApiCallException(errors.no_field_mappings_message())
    resolved = [_resolve_mapping(fm, column_type_map) for fm in field_mappings]

    rows: List[Dict[str, Any]] = []
    for index, item in enumerate(items, start=row_offset + 1):
        if not isinstance(item, dict):
            continue
        row: Dict[str, Any] = {}
        for rm in resolved:
            fm = rm.fm
            raw_value = item.get(fm.source_field)
            try:
                row[fm.target_column] = _convert_value(raw_value, rm)
            except vc.ConversionFailed:
                raise ApiCallException(
                    errors.value_conversion_message(
                        index, fm.source_field, fm.target_column, str(raw_value), rm.upper_type
                    )
                ) from None
        rows.append(row)
    return rows, len(items)


def _extract_data(response_body: Any, data_path: Optional[str]) -> List[Any]:
    """데이터 경로(JSONPath)로 응답에서 행 후보 목록을 꺼낸다 — Java ``JsonResponseParser.parseAndMap`` 과 같은 규칙(WD-212).

    예전에는 매치가 없거나 파싱 오류가 나도 ``[]`` 를 돌려 「완료·0행」으로 끝났다. REPLACE 출력이면 옛 데이터가 그대로 남아
    응답 모양이 바뀌어 갱신이 멈춘 것을 사용자가 알 수 없었고, 같은 설정을 Java 경로는 실패로 알렸다. 규칙(jayway 실측):

    - 경로가 비었거나 ``$`` 면 응답 전체(목록이면 그대로, 아니면 한 행 후보).
    - 문법 오류 → ``data_path_invalid_message`` 실패(Java ``InvalidPathException``).
    - **정의된 경로**(루트·필드 하나·인덱스 하나로만 된 경로): 매치가 없으면 ``data_path_not_found_message`` 실패
      (Java ``PathNotFoundException`` — 없는 키, 범위 밖 인덱스, 배열에 필드 접근 등). 값이 목록이면 그 목록(``[]`` 면 0행 정상),
      객체·스칼라면 한 행 후보, JSON null 이면 0행(Java 도 같게 고쳤다).
    - **정의되지 않은 경로**(``[*]``·``..``·슬라이스·필터·``*``·여러 필드/인덱스): 첫 비정의 구간 **앞까지**의 경로가 없을 때만
      실패한다(jayway: ``$.missing[*]`` 실패, ``$..missing`` 은 빈 목록). 그 밖에는 매치된 값 전부를 돌려준다(없으면 0행 정상).
      예전 구현은 첫 매치만 써 ``$.list[*]`` 가 첫 원소 하나만 적재했다 — Java 처럼 전부 적재한다.

    문구는 Java ``ApiCallErrorMessages`` 와 글자 단위로 같아야 한다(양쪽 테스트가 같은 문자열을 단언한다).
    """
    if not data_path or data_path.strip() in ("$", ""):
        if isinstance(response_body, list):
            return response_body
        return [] if response_body is None else [response_body]

    try:
        expr = jsonpath_parse(_bracket_non_ascii_keys(data_path))
    except Exception as e:
        # 파서 원문(영어)은 로그에만 — 사용자 문구는 Java 와 같은 한국어.
        logger.warning("jsonpath parse error for path '%s': %s", data_path, e)
        raise ApiCallException(errors.data_path_invalid_message(data_path)) from e

    segments = _flatten_child(expr)
    definite_len = 0
    for seg in segments:
        if not _is_definite_segment(seg):
            break
        definite_len += 1

    matches = _find_safe(expr, response_body, data_path)

    if definite_len == len(segments):
        # 정의된 경로 — 값 하나. 매치가 없으면 Java 처럼 실패.
        if not matches:
            raise ApiCallException(errors.data_path_not_found_message(data_path))
        value = matches[0].value
        if value is None:
            return []
        if isinstance(value, list):
            return value
        return [value]

    # 정의되지 않은 경로 — 첫 비정의 구간 앞까지가 응답에 있어야 한다(없으면 Java 처럼 실패).
    if definite_len > 0 and not _is_root_only(segments[:definite_len]):
        prefix = _join_child(segments[:definite_len])
        if not _find_safe(prefix, response_body, data_path):
            raise ApiCallException(errors.data_path_not_found_message(data_path))
    return [m.value for m in matches]


def _find_safe(expr: Any, response_body: Any, data_path: str) -> list:
    """``find`` 중 예외(필터의 타입 비교 등)는 「매치 없음」으로 본다 — jayway 는 같은 경우 예외 없이 매치하지 않는다."""
    try:
        return expr.find(response_body)
    except Exception as e:
        logger.warning("jsonpath find error for path '%s': %s", data_path, e)
        return []


def _flatten_child(expr: Any) -> List[Any]:
    """``Child(Child(a, b), c)`` 를 ``[a, b, c]`` 로 편다(왼쪽부터 평가 순서).

    ``a..b``(Descendants)는 왼쪽(``a``)을 펴고 자기 자신을 비정의 구간 하나로 붙인다 — ``$.missing..id`` 의 앞부분
    ``$.missing`` 이 없으면 Java 처럼 실패시키려고. 구간은 정의 여부 판정과 앞부분 재조립에만 쓰고, 매치는 원래 식으로 찾는다.
    """
    if isinstance(expr, jp.Child):
        return _flatten_child(expr.left) + _flatten_child(expr.right)
    if isinstance(expr, jp.Descendants):
        return _flatten_child(expr.left) + [expr]
    return [expr]


def _join_child(segments: List[Any]) -> Any:
    """``_flatten_child`` 의 반대 — 구간 목록을 다시 ``Child`` 식으로 묶는다."""
    expr = segments[0]
    for seg in segments[1:]:
        expr = jp.Child(expr, seg)
    return expr


def _is_root_only(segments: List[Any]) -> bool:
    return all(isinstance(s, (jp.Root, jp.This)) for s in segments)


def _is_definite_segment(seg: Any) -> bool:
    """jayway 의 「정의된 경로」 구간인지 — 루트, 필드 하나(``*`` 아님), 인덱스 하나. 모르는 노드는 비정의로 본다
    (정상 경로를 새로 실패시키지 않으려고 — 비정의는 앞부분만 확인한다)."""
    if isinstance(seg, (jp.Root, jp.This)):
        return True
    if isinstance(seg, JsonPathFilter):
        return False
    if isinstance(seg, jp.Fields):
        return len(seg.fields) == 1 and seg.fields[0] != "*"
    if type(seg) is jp.Index:
        return len(seg.indices) == 1
    return False


def _bracket_non_ascii_keys(path: str) -> str:
    """점 표기 키에 jsonpath_ng 가 못 읽는 글자(한글 등)가 있으면 대괄호 표기로 바꾼다 — ``$.결과.목록`` → ``$['결과']['목록']``.

    jayway(Java)는 ``$.결과.목록`` 을 읽지만 jsonpath_ng 렉서는 영문·숫자·_·@·-·한자만 키로 받아, 그대로 두면 Java 에서 되는
    경로가 실행기에서만 문법 오류가 된다. 대괄호·따옴표 안(필터 식·이미 대괄호인 키)은 건드리지 않는다.
    """
    out: List[str] = []
    i, n = 0, len(path)
    depth = 0
    quote: Optional[str] = None
    while i < n:
        c = path[i]
        if quote:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(path[i + 1])
                i += 2
                continue
            if c == quote:
                quote = None
            i += 1
            continue
        if c in ("'", '"'):
            quote = c
        elif c == "[":
            depth += 1
        elif c == "]":
            depth = max(0, depth - 1)
        elif c == "." and depth == 0:
            # 「..」(하위 전체)는 점 두 개를 그대로 두고 그 뒤 키만 본다.
            dots = 1
            while i + dots < n and path[i + dots] == ".":
                dots += 1
            j = i + dots
            while j < n and path[j] not in ".[":
                j += 1
            key = path[i + dots:j]
            if key and any(ord(ch) > 127 for ch in key):
                escaped = key.replace("\\", "\\\\").replace("'", "\\'")
                # 「.키」는 「['키']」로, 「..키」는 「..['키']」로(하위 전체 검색은 유지).
                out.append(".." if dots > 1 else "")
                out.append(f"['{escaped}']")
                i = j
                continue
            out.append(path[i:j])
            i = j
            continue
        out.append(c)
        i += 1
    return "".join(out)


def _read_path_safe(response_body: Any, path: str) -> Any:
    """Read a single value at path, returning None on error."""
    try:
        expr = jsonpath_parse(path)
        matches = expr.find(response_body)
        if matches:
            return matches[0].value
    except Exception:
        pass
    return None


def _convert_value(value: Any, rm: _ResolvedMapping) -> Any:
    """값 하나를 매핑 타입으로 바꾼다. 바꿀 수 없으면 ``value_conversion.ConversionFailed``(행·필드는 ``_parse_and_map`` 이 붙인다)."""
    if value is None:
        return None
    fm = rm.fm
    data_type = rm.upper_type
    if vc.is_blank_null(value, data_type):
        return None

    try:
        if data_type in ("TEXT", "VARCHAR", "STRING"):
            return str(value)

        if data_type == "INTEGER":
            # 64비트 정수만 — 정수 값인 실수 표기(3.0·"1e2")는 받고 소수부·범위 밖은 실패(WD-431, Java 와 같은 규칙).
            if isinstance(value, str) and fm.number_format and "comma_separated" in fm.number_format.lower():
                value = value.replace(",", "")
            return vc.to_int_strict(value)

        if data_type in ("DECIMAL", "NUMERIC", "FLOAT", "DOUBLE"):
            str_val = str(value)
            if fm.number_format and "comma_separated" in fm.number_format.lower():
                str_val = str_val.replace(",", "")
            return Decimal(str_val.strip())

        if data_type == "BOOLEAN":
            # true/false/1/0/yes/no 만 받는다(WD-431) — 예전엔 그 밖의 값('Y'·'예' 등)이 조용히 거짓이었다.
            return vc.to_boolean_strict(value)

        if data_type == "DATE":
            if isinstance(value, date):
                return value
            str_val = str(value).strip()
            if fm.date_format:
                return datetime.strptime(str_val, fm.date_format).date()
            # Try ISO format
            return date.fromisoformat(str_val)

        if data_type in ("TIMESTAMP", "DATETIME"):
            zone = rm.zone
            if isinstance(value, datetime):
                dt = value
            else:
                str_val = str(value).strip()
                if fm.date_format:
                    dt = _parse_with_format(str_val, fm.date_format)
                else:
                    # Try ISO format
                    dt = datetime.fromisoformat(str_val.replace("Z", "+00:00"))

            # 저장 기준(KST 벽시계)으로 — 값에 시간대가 없으면 매핑의 원본 시간대로 읽고, 둘 다 없으면 적힌 그대로다(WD-2066).
            if zone is not None and dt.tzinfo is None:
                dt = dt.replace(tzinfo=zone)
            return to_stored(dt)

        if data_type == "GEOMETRY":
            return str(value)

        # Default: return as-is
        return value

    except (ValueError, InvalidOperation, TypeError, OverflowError) as e:
        # OverflowError 는 시간대를 KST 로 바꾼 뒤 연도가 1~9999 를 벗어난 경우다(WD-2003).
        # 원인(파서 영어 원문)은 사용자 문구에 싣지 않고 로그(debug)에만 남긴다. 행·필드는 _parse_and_map 이 붙인다.
        logger.debug("Type conversion failed for field '%s' type=%s: %s", fm.source_field, data_type, e)
        raise vc.ConversionFailed() from e


# ---------------------------------------------------------------------------
# Pagination helper
# ---------------------------------------------------------------------------

def _has_next_page(
    offset: int,
    page_size: int,
    total_count: Optional[int],
    current_page_rows: int,
) -> bool:
    """Determine whether there is a next page."""
    if current_page_rows < page_size:
        # Partial page — no more data
        return False
    if total_count is not None:
        return offset + page_size < total_count
    # No total count: continue as long as we got a full page
    return True



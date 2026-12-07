import anyio
from fastapi import APIRouter, Depends
from fastapi.responses import Response, StreamingResponse
from starlette.concurrency import iterate_in_threadpool, run_in_threadpool

from app.config import Settings, get_settings
from app.db.connection import run_with_cancel_connection, run_with_tenant_connection
from app.dependencies import verify_internal_auth
from app.routers.store_gate import QUERY_UNSUPPORTED, unsupported_error
from app.schemas.requests import QueryCancelRequest, QueryExecuteRequest
from app.schemas.responses import QueryExecuteResponse, db_error_of
from app.services import query_executor
from app.services.query_executor import (
    NDJSON_MEDIA_TYPE,
    STREAM_READ_ONLY_REQUIRED,
    stream_failure_line,
)

router = APIRouter(prefix="/execute", tags=["execute"])


@router.post("/query", response_model=QueryExecuteResponse)
async def execute_query_endpoint(
    request: QueryExecuteRequest,
    user_id: str = Depends(verify_internal_auth),
    settings: Settings = Depends(get_settings),
) -> QueryExecuteResponse:
    # Tibero 테넌트·조회 실패는 기존 PG 경로에 들어가기 전에 막는다(WD-75 게이트).
    err = await unsupported_error(request.tenant_id, settings, QUERY_UNSUPPORTED)
    if request.stream:
        # 슬롯 스트리밍(WD-78): 요청 모델이 readSlot 이 함께 있음을 이미 확인했다. 실행 전 실패도 NDJSON 실패 줄 하나로 낸다.
        # read_only:true 는 db-executor 와 같이 요구한다(두 실행기 같은 계약).
        if request.read_only is not True:
            return Response(content=stream_failure_line(STREAM_READ_ONLY_REQUIRED), media_type=NDJSON_MEDIA_TYPE)
        if err:
            return Response(content=stream_failure_line(err), media_type=NDJSON_MEDIA_TYPE)
        return StreamingResponse(
            _closing_stream(
                query_executor.stream_slot_query(
                    request.query,
                    tenant_id=request.tenant_id,
                    read_slot=request.read_slot,
                    settings=settings,
                )
            ),
            media_type=NDJSON_MEDIA_TYPE,
        )
    if err:
        return QueryExecuteResponse(success=False, error=err, db_error=db_error_of(err))
    # 비스트리밍 경로: 커넥션 대기와 쿼리 실행이 블로킹이라 대여부터 반납까지 스레드풀에서 돈다(WD-265, run_with_tenant_connection).
    return await run_with_tenant_connection(
        request.tenant_id,
        settings,
        lambda conn: query_executor.execute_query(
            request.query,
            request.max_rows,
            request.read_only,
            conn,
            tenant_id=request.tenant_id,
            # 문장 제한은 /execute/sql·/execute/load 와 같은 모양으로 넘긴다(WD-641) — 요청값과 설정 기본값, 고르기는 서비스가 한다.
            timeout_seconds=request.timeout_seconds,
            default_timeout_seconds=settings.query_statement_timeout_seconds,
            run_tag=request.run_tag,
        ),
    )


# 취소 대상 세션을 application_name 으로 찾는 문장 — 자기 자신(취소 요청을 처리 중인 백엔드)은 제외한다.
# ``state = 'active'`` 만 맞춘다: 태그를 건 세션은 set_config → SAVEPOINT → 사용자 SQL 사이의 왕복 동안 ``idle in transaction`` 상태가 되는데,
# 유휴 백엔드는 취소 신호를 받아도(pg_cancel_backend 가 true 를 돌려줘도) 무시한다. 그걸 세면 실행기는 취소 1건이라 답하고 api 는 재시도를
# 멈추는데 정작 SQL 은 끝까지 돈다. active 만 세면 아직 사용자 SQL 이 시작되기 전에는 0 을 돌려주고, api 가 250ms 마다 다시 시도해 실제로 돌고 있을 때 맞춘다.
# 테넌트 롤은 로그인 롤(SET ROLE 아님)이라 같은 롤의 백엔드에 pg_cancel_backend 를 보낼 수 있다(태그는 서버가 만든 고유 UUID 라 남의 세션과 겹치지 않는다).
CANCEL_BY_RUN_TAG_SQL = (
    "SELECT pg_cancel_backend(pid) FROM pg_stat_activity "
    "WHERE application_name = %s AND state = 'active' AND pid <> pg_backend_pid()"
)


def _cancel_by_run_tag(conn, run_tag: str) -> int:
    """태그가 걸린 세션에 취소 신호를 보내고 보낸 건수를 돌려준다. PID 를 저장하지 않고 이 시점에 태그로 찾는다(풀 재사용 대비)."""
    cursor = conn.cursor()
    try:
        cursor.execute(CANCEL_BY_RUN_TAG_SQL, (f"fh-run:{run_tag}",))
        # 전용 연결(autocommit)이라 트랜잭션 정리는 필요 없다 — 연결은 호출자가 바로 닫는다.
        # pg_cancel_backend 가 true 를 돌려준(= 신호를 보낸) 행만 센다 — PID 가 이미 끝난 백엔드면 false 다(권한이 없으면 false 가 아니라 오류를 던진다).
        return sum(1 for row in cursor.fetchall() if row[0])
    finally:
        cursor.close()


@router.post("/query/cancel")
async def cancel_query_endpoint(
    request: QueryCancelRequest,
    user_id: str = Depends(verify_internal_auth),
    settings: Settings = Depends(get_settings),
) -> dict:
    """실행 중인 분석 쿼리를 태그로 찾아 취소한다(WD-1245). Tibero 테넌트·조회 실패는 PG 에 닿지 않고 ``cancelled: 0`` 이다."""
    err = await unsupported_error(request.tenant_id, settings, QUERY_UNSUPPORTED)
    if err:
        return {"cancelled": 0}
    # 슬롯을 기다리지 않는 전용 연결로 취소한다 — 슬롯이 가득 찬 테넌트도 취소가 닿아야 한다(WD-1245, run_with_cancel_connection).
    cancelled = await run_with_cancel_connection(
        request.tenant_id, settings, lambda conn: _cancel_by_run_tag(conn, request.run_tag)
    )
    return {"cancelled": cancelled}


async def _closing_stream(gen):
    """동기 NDJSON 제너레이터를 스레드풀에서 흘려보내고, 끝나거나 끊기면(취소) 반드시 닫는다.

    Starlette 는 받는 쪽이 끊으면 스트림 작업을 취소한다. 동기 제너레이터를 그대로 넘기면 iterate_in_threadpool 이 취소된 채 남아
    제너레이터가 닫히지 않고(GC 때까지) 서버 측 커서·슬롯 롤 연결을 쥔다. 여기서 finally 로 gen.close() 를 불러 커서 close·롤백·연결
    close 를 바로 하게 한다. 취소 중에도 정리가 끝나도록 정리는 취소를 막은(shield) 스레드에서 한다.
    """
    try:
        async for chunk in iterate_in_threadpool(gen):
            yield chunk
    finally:
        with anyio.CancelScope(shield=True):
            await run_in_threadpool(gen.close)

import { AlertTriangle, Download, Folder } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { PendingButton } from '../../../components/PendingButton';
import { Button } from '../../../components/ui/button';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { LoadMoreOfflineNotice } from '../../../components/ui/load-more-failure';
import { SearchInput } from '../../../components/ui/search-input';
import { useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import { useObjectList, useUploadObjects } from '../../../hooks/queries/useObjects';
import { useIsMounted } from '../../../hooks/useIsMounted';
import { offlineListMessage, useOnlineStatus } from '../../../hooks/useOnlineStatus';
import { extractApiError } from '../../../lib/api-error';
import { isFocusDropped } from '../../../lib/focus-lost';
import {
  folderBreadcrumbs,
  folderDisplayName,
  formatObjectDate,
  formatObjectSize,
  nameInFolder,
  openObjectInNewTab,
  parentFolderOf,
  toFolderParam,
} from '../../../lib/objectFile';
import {
  dismissRejected,
  isAnyUploading,
  replaceableBatchIds,
  settleBatch,
  startBatch,
  summarizeFolder,
  type UploadsByFolder,
} from '../../../lib/uploadBatches';
import { collectEntries, filesToItems, type UploadItem } from '../../../lib/uploadTree';
import { useHeldWhileFetching } from '../hooks/useHeldWhileFetching';

/** 검색어 입력이 멈춘 뒤 서버에 묻기까지 기다리는 시간(ms) — 타이핑마다 데이터셋 전체를 훑지 않게 한다. */
const SEARCH_DEBOUNCE_MS = 300;

/** 목록 그리드 열 — 이름 / 크기 / (sm 이상)수정일 / 다운로드. 모바일(<sm)은 수정일 칸을 빼 이름 칸이 0폭으로 눌리지 않게 한다. */
const ROW_GRID = 'grid-cols-[1fr_5rem_2.5rem] sm:grid-cols-[1fr_6rem_12rem_2.5rem]';

/** 업로드 실패 요약 — 탭 안의 배너(폴더의 묶음 합계)와, 폴더를 떠난 뒤의 토스트(묶음 하나)가 함께 쓴다 */
const uploadFailureText = (total: number, failed: number) => `${total}개 중 ${failed}개 업로드 실패`;

/**
 * 현재 폴더 경로 표시 — 「전체 › 제품 › Tibero7」(WD-761 A안).
 * 각 조각은 그 지점의 폴더로 이동하는 버튼이고, 마지막 조각은 현재 위치라 aria-current="page" 로 알린다.
 */
function ObjectBreadcrumb({ path, onNavigate }: { path: string; onNavigate: (path: string) => void }) {
  const crumbs = [{ name: '전체', path: '' }, ...folderBreadcrumbs(path)];
  return (
    <nav aria-label="폴더 경로" className="flex min-w-0 items-center gap-2 text-sm">
      <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <ol className="flex min-w-0 flex-wrap items-center gap-1">
        {crumbs.map((c, i) => {
          const isCurrent = i === crumbs.length - 1;
          // 공백뿐인 폴더 이름은 빈 조각이 되지 않게 「(공백)」으로 보인다(WD-776).
          const label = folderDisplayName(c.name);
          return (
            <li key={c.path} className="flex min-w-0 items-center gap-1">
              {/* 구분자는 장식 — 조각 사이 관계는 목록 순서가 전한다. */}
              {i > 0 && (
                <span aria-hidden="true" className="text-muted-foreground">
                  ›
                </span>
              )}
              <button
                type="button"
                onClick={() => onNavigate(c.path)}
                aria-current={isCurrent ? 'page' : undefined}
                // 긴 폴더 이름은 잘려 보이므로 마우스를 올리면 전체 이름을 볼 수 있게 한다.
                title={label}
                className={`max-w-[16rem] truncate rounded px-1 hover:underline ${
                  isCurrent ? 'font-medium text-foreground' : 'text-muted-foreground'
                }`}
              >
                {label}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * FILE 데이터셋 오브젝트 브라우저 탭 — 업로드(드래그앤드롭) + S3 스타일 목록(이름/크기/수정일) + 무한스크롤.
 *
 * 폴더 탐색(WD-761 A안): 현재 폴더는 URL ?path=a/b(앞뒤 / 없이)에 두어 뒤로가기·직접 진입·공유가 되게 하고, 서버에 그대로 넘긴다.
 * 기본 목록은 그 폴더의 하위 폴더(먼저) + 파일이고, 폴더를 누르면 들어가며 경로 표시로 올라온다.
 * 이름 검색어가 있으면 데이터셋 전체를 서버가 부분 일치로 찾은 결과(전체 상대 경로)를 보이고, 결과를 누르면 그 파일이 있는 폴더로 간다.
 * 업로드는 지금 보는 폴더로 간다.
 *
 * 파일 이름 클릭은 inline(브라우저에서 열기), 다운로드 아이콘은 attachment(파일 저장) presign 을 요청한다 — attachment 는 서버가
 * 내보내기 정책을 판정하므로(S4) 조회자 기준 내보내기 불가(exportAllowed=false)면 아이콘을 숨긴다(보조 다운로드 → 숨김, 스펙 §5-4).
 */
export function DatasetObjectsTab({ datasetId, exportAllowed }: { datasetId: number; exportAllowed: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  // 현재 폴더 — URL 값을 앞뒤 / 없이 맞춘다. 가운데 값(.. 등)의 안전 판정은 서버(400)가 하고 화면은 그 오류를 보인다.
  const path = toFolderParam(searchParams.get('path'));
  // 검색어 — SearchInput 이 입력이 멈춘 뒤(300ms)에만 넘겨 주고 한글 조합 중에는 넘기지 않는다. URL 에는 두지 않는다(?path= 만 요구).
  const [search, setSearch] = useState('');
  // 폴더가 바뀌면(폴더 클릭·경로 표시·브라우저 뒤로가기 모두) 검색을 끝낸다 — 뒤로가기로 경로 표시·업로드 대상은 바뀌었는데
  // 목록만 지난 검색 결과로 남지 않게. 렌더 중 이전 값과 비교해 바로 맞추는 React 권장 방식(effect 한 번 늦게 그리지 않는다).
  const [searchFolder, setSearchFolder] = useState(path);
  if (searchFolder !== path) {
    setSearchFolder(path);
    setSearch('');
  }
  // 공백만인 검색어는 검색이 아니다(서버 계약과 같다).
  const q = search.trim();
  const isSearch = q.length > 0;

  // 검색 모드는 데이터셋 전체를 훑으므로 path 를 싣지 않는다 — 폴더를 옮겨도 같은 검색 캐시를 쓴다.
  const listFilter = isSearch ? { q } : { path };
  // 어느 목록인지 가르는 값 — 목록이 바뀌면 앞 목록의 멈춤·재시도 상태를 버린다(WD-1917).
  const listKey = JSON.stringify([datasetId, listFilter]);
  const {
    data,
    isPaused,
    fetchStatus,
    isError,
    error,
    hasNextPage,
    fetchNextPage,
    isFetchNextPageError,
    refetch,
    isRefetching,
  } = useObjectList(datasetId, listFilter);
  // 다음 쪽·재조회를 새로 부를 수 없는 동안 — 다시 읽는 중에 다음 쪽을 부르면 그 조회가 취소되고, 멈춘 조회는 저절로 이어진다(WD-1917)
  const listLocked = fetchStatus !== 'idle';
  // 목록을 확인하지 못한 상태는 빈 목록과 다르다(WD-1917) — 오프라인이면 연결 대기를 알리고, 연결된 뒤에는 응답이 올 때까지
  // 멈췄던 것을 붙들어(stalled) 「없음」이나 지난 오류가 잠깐 비치지 않게 한다.
  const isOnline = useOnlineStatus();
  const offline = isPaused && !isOnline;
  const stalled = useHeldWhileFetching(isPaused, !listLocked, listKey);
  // 무엇이 실패했는지는 조회가 끝났을 때만 정한다 — 다시 시도하는 동안 react-query 가 방향만 먼저 바꿔 다른 실패 문구로 바뀌지 않게(WD-1917)
  const nextPageFailed = useHeldWhileFetching(!listLocked && isFetchNextPageError, !listLocked, listKey);
  const upload = useUploadObjects(datasetId);
  const isMounted = useIsMounted();
  // 업로드가 끝날 때 보고 있는 폴더 — 올린 폴더와 다르면 실패 배너가 보이지 않아 토스트로 알린다 (WD-1893)
  const pathRef = useRef(path);
  useEffect(() => {
    pathRef.current = path;
  }, [path]);
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  /**
   * 폴더별 업로드 묶음(WD-1905) — 뮤테이션은 마지막 호출의 결과만 들고 있어, 겹쳐 올린 묶음의 실패·거부 파일은 여기에 쌓는다.
   * 배너·거부 목록·재시도는 지금 보는 폴더의 묶음에서 계산한다.
   */
  const [uploads, setUploads] = useState<UploadsByFolder>(new Map());
  const nextBatchIdRef = useRef(0);
  // 업로드 URL 발급(POST upload-urls)은 dataset:write — 없으면 드롭존·폴더 선택·재시도를 숨기고 목록만 보인다 (WD-139)
  const { canWriteDataset } = useDatasetPermissions();

  /**
   * 폴더로 이동한다 — ?path= 만 바꾸고 다른 쿼리(?tab= 등)는 지우지 않게 함수형으로 갱신한다.
   * 기본 push 라 브라우저 뒤로가기가 이전 폴더로 돌아간다. 폴더 이동은 검색을 끝낸다(검색 결과에서 폴더로 가는 경우 포함).
   * 이미 그 폴더면 기록을 쌓지 않는다(경로 표시의 현재 조각 클릭 등).
   */
  const goToFolder = (next: string) => {
    setSearch('');
    if (next === path) return;
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (next) params.set('path', next);
      else params.delete('path');
      return params;
    });
  };

  // webkitdirectory는 표준 타입에 없어 JSX 속성으로 못 준다 → 인풋이 붙는 순간 콜백 ref로 부여(폴더 선택 인풋).
  const attachFolderInput = useCallback((el: HTMLInputElement | null) => {
    folderInputRef.current = el;
    el?.setAttribute('webkitdirectory', '');
  }, []);

  /** 업로드가 갈 곳 — 지금 폴더와, 지금 결과를 보고 있어 새 업로드가 대신할 묶음. 둘은 같은 순간의 값이어야 한다(WD-1905). */
  const captureTarget = () => ({ folderPath: path, replaces: replaceableBatchIds(uploads, path) });

  // 파일/폴더 선택 공통 처리 — webkitRelativePath가 있으면 상대경로로, 없으면 파일명으로 업로드한다(지금 폴더 아래로).
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // FileList 는 살아 있어 input 을 비우면 함께 비므로 배열로 먼저 복사한다.
    const files = Array.from(e.target.files ?? []);
    // 비워 두어야 같은 파일·폴더를 다시 골라도 onChange 가 난다 (WD-1901)
    e.target.value = '';
    if (files.length > 0) startUpload(filesToItems(files), captureTarget());
  };

  /**
   * 업로드 시작 — 새 업로드와 「실패건 재시도」가 함께 쓴다 (WD-776, WD-783).
   * folderPath 는 파일을 고르거나 놓은 순간의 폴더, replaces 는 그때 이미 끝나 있어 이 업로드가 대신할 묶음이다.
   * append(재시도)는 거부 파일 목록을 남긴다.
   * 묶음을 쌓고 끝을 기록하는 규칙은 lib/uploadBatches 에 있다(WD-1905).
   */
  function startUpload(
    items: UploadItem[],
    { folderPath, replaces, append = false }: { folderPath: string; replaces: number[]; append?: boolean },
  ) {
    // 지금 그 폴더를 보고 있는가 — 끝날 때 토스트가 필요한지 가른다.
    const isViewing = () => isMounted() && pathRef.current === folderPath;
    const id = nextBatchIdRef.current++;
    setUploads((prev) => startBatch(prev, { id, folderPath, items, append, replaces }));
    // mutate 의 onSuccess 옵션은 마지막 호출에만 불리므로, 겹친 업로드를 위해 호출마다 돌려받은 promise 로 끝을 기록한다.
    // 실패는 올린 폴더를 볼 때만 이 탭 안에 보이므로, 올리는 중에 데이터셋·탭·폴더를 옮겼으면 토스트로 알린다 —
    // 모두 올라간 줄 알지 않게 (WD-1893). 묶음 전체 실패는 훅(useUploadObjects)이 화면을 떠난 뒤에도 토스트로 알리므로 여기서는 부분 실패만 알린다 (WD-1901).
    upload.mutateAsync({ items, folderPath }).then(
      (r) => {
        setUploads((prev) => settleBatch(prev, folderPath, id, r));
        const failed = r.total - r.succeeded;
        if (!isViewing() && failed > 0) toast.error(uploadFailureText(r.total, failed));
      },
      // 훅이 이미 알렸다 — 배너·재시도에 쓰도록 전부 실패로 기록만 한다.
      () => setUploads((prev) => settleBatch(prev, folderPath, id, null)),
    );
  }

  // 드롭 처리 — 폴더가 섞이면 FileSystemEntry로 재귀 순회해 하위 파일까지 상대경로로 수집한다.
  // 엔트리는 드롭 이벤트 동안에만 유효하므로 동기적으로 먼저 확보한 뒤 비동기로 순회한다.
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const dt = e.dataTransfer;
    const entries = Array.from(dt.items)
      .map((it) => it.webkitGetAsEntry?.() ?? null)
      .filter((en): en is FileSystemEntry => en !== null);
    const flatFiles = Array.from(dt.files); // 엔트리 API 미지원 브라우저 폴백용
    // 폴더를 읽는 동안 옮겨도 놓은 폴더로 올리고, 그동안 생긴 실패는 지우지 않게 읽기 전에 잡는다(WD-1905)
    const target = captureTarget();
    void (async () => {
      let items: UploadItem[];
      try {
        items = entries.length > 0 ? await collectEntries(entries) : filesToItems(flatFiles);
      } catch {
        // 권한이 없거나 읽는 사이 지워진 파일이 있으면 하나도 올리지 않는다 — 올라간 줄 알지 않게 알린다(WD-1905)
        toast.error('놓은 파일을 읽지 못해 업로드하지 않았습니다. 파일을 확인한 뒤 다시 올려 주세요.');
        return;
      }
      if (items.length > 0) startUpload(items, target);
      // 폴더를 놓았는데 파일이 하나도 없으면 아무 일도 없어 보이므로 알린다. 글자·링크 드롭은 엔트리가 없어 조용하다(WD-1917)
      else if (entries.length > 0) toast.info('놓은 폴더에 올릴 파일이 없습니다.');
    })();
  };

  // 지금 보는 폴더의 업로드 결과 — 합친 실패(배너·재시도), 발급 요청 실패, 거부 목록. 다른 폴더의 것은 섞지 않는다.
  // 폴더째 올리면 파일이 수천 개라, 업로드와 무관한 렌더(검색·더 보기 등)에서는 다시 합치지 않는다.
  const { failure, requestFailed, rejected: rejectedItems } = useMemo(() => summarizeFolder(uploads, path), [uploads, path]);

  const pages = data?.pages ?? [];
  // 폴더 행은 검색 모드에 없다. 예전 응답(folders 없음)도 받도록 기본값을 준다. 불러온 폴더를 모두 파일보다 먼저 보인다.
  const folders = isSearch ? [] : pages.flatMap((p) => p.folders ?? []);
  const items = pages.flatMap((p) => p.objects);
  // WD-1443: 「보이는 행이 있는가」 — 받아 둔 목록이 비어 있어도 data 는 있으므로, 오류 분기는 data 가 아니라 행 유무로 판정한다.
  // (캐시된 빈 목록 위 재조회가 실패했을 때 「없음」만 보여 실패를 거짓 안내하던 문제를 막는다.)
  const hasRows = folders.length + items.length > 0;
  // 목록 자리에 무엇을 그리는가 — 보이는 행이 먼저이고, 오프라인 안내는 지난 오류·빈 목록보다 먼저다(WD-1917)
  const view = hasRows
    ? 'rows'
    : offline
      ? 'offline'
      : isError && !stalled
        ? 'error'
        : data === undefined || stalled
          ? 'loading'
          : 'empty';
  // WD-1443 리뷰 후속: 「다시 불러오기」·「더 보기」를 누른 뒤의 초점 복구.
  // 누른 버튼이 사라져 초점이 body 로 떨어졌을 때만 결과 영역으로 옮긴다 — 사용자가 다른 곳에 둔 초점은 빼앗지 않고, 누르지 않은 재조회는 건드리지 않는다.
  // 누른 목록(key)을 함께 적어 두어, 그 사이 다른 폴더·검색으로 옮기면 버린다(WD-1917).
  const pressedRef = useRef<{ key: string; buttonGone: boolean } | null>(null);
  const resultRegionRef = useRef<HTMLDivElement>(null);
  const markPressed = () => {
    pressedRef.current = { key: listKey, buttonGone: false };
  };
  const retryList = () => {
    markPressed();
    void refetch();
  };
  useEffect(() => {
    const pressed = pressedRef.current;
    if (!pressed) return;
    if (pressed.key !== listKey) {
      pressedRef.current = null;
      return;
    }
    const focusResult = () => {
      if (isFocusDropped()) resultRegionRef.current?.focus({ preventScroll: true });
    };
    if (listLocked) {
      // 조회가 멈추면(오프라인·탭 숨김) 버튼 대신 안내가 보인다 — 안내가 바뀔 때마다 초점을 그 자리로 옮긴다(WD-1917)
      if (view === 'offline' || view === 'loading') {
        pressed.buttonGone = true;
        focusResult();
      }
      return;
    }
    pressedRef.current = null;
    // 실패했으면 누른 버튼이 그대로 있어 옮기지 않는다 — 중간에 사라졌을 때만 버튼이 새로 그려져 옮긴다.
    if (!isError || pressed.buttonGone) focusResult();
  }, [view, listLocked, isError, listKey]);
  // 검색이 요청당 훑는 상한에 닿아 일부만 찾았다 — 서버가 이어 보기(hasMore)를 끄므로 안내로 알린다.
  const truncated = isSearch && pages.some((p) => p.truncated ?? false);

  const emptyMessage = isSearch
    ? `「${q}」와 일치하는 파일이 없습니다.`
    : path
      ? '이 폴더에 파일이 없습니다.'
      : '오브젝트가 없습니다.';
  // 올라갈 폴더 표시 — 공백뿐인 폴더 이름은 「(공백)」으로 보여 빈칸이 되지 않게 한다(WD-776).
  const pathLabel = path.split('/').map(folderDisplayName).join('/');
  const uploadHint = `${path ? `${pathLabel} 폴더에 ` : ''}파일·폴더를 드래그하거나 클릭하여 업로드`;

  return (
    <div className="space-y-4 p-2">
      {/* 위치·검색 도구 줄: 경로 표시(현재 폴더) + 이름 검색. 좁은 화면은 두 줄로 내려간다. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <ObjectBreadcrumb path={path} onNavigate={goToFolder} />
        {/* key=path: 폴더가 바뀌면 입력을 새로 그려 남은 입력 대기 타이머(300ms)를 버린다 — 치자마자 폴더를 눌러도
            뒤늦게 검색 모드가 켜지지 않게. */}
        <SearchInput
          key={path}
          placeholder="파일 이름 검색"
          value={search}
          onChange={setSearch}
          debounceMs={SEARCH_DEBOUNCE_MS}
          className="sm:max-w-xs"
        />
      </div>

      {canWriteDataset && (
      <>
      {/* 업로드 드롭존: 클릭 시 파일 선택, 드롭 시 즉시 업로드. 폴더 안이면 올라갈 폴더를 문구로 알린다. */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        className={`cursor-pointer rounded-md border border-dashed p-6 text-center text-sm ${
          dragOver ? 'border-primary bg-accent' : 'text-muted-foreground'
        }`}
      >
        {isAnyUploading(uploads)
          ? '업로드 중…'
          : requestFailed
            ? '업로드 실패 — 다시 시도하세요'
            : uploadHint}
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={handleInputChange}
        />
      </div>

      {/* 폴더 선택: webkitdirectory 인풋으로 디렉터리 전체(하위 구조 포함)를 선택해 지금 폴더 아래로 업로드한다. */}
      <div className="text-center text-sm">
        <button
          type="button"
          onClick={() => folderInputRef.current?.click()}
          className="rounded-md border px-3 py-1 text-muted-foreground hover:bg-accent"
        >
          또는 폴더 선택
        </button>
        <input
          ref={attachFolderInput}
          type="file"
          multiple
          className="hidden"
          onChange={handleInputChange}
        />
      </div>

      {/* 실패 배너: 이 폴더 묶음들의 실패 건수 + PUT·발급 요청이 실패한 파일(전체 실패면 묶음 전체)만 재시도.
          다른 묶음이 도는 중에도 끝난 실패는 보이고, 재시도 버튼만 모두 끝난 뒤에 띄운다.
          서버가 거부한 파일(WD-776)은 건수에 넣되 재시도에서 빼고 아래 「올리지 못한 파일」에 이유와 함께 보인다. */}
      {failure && (
        <InlineBanner
          variant="destructive"
          data-testid="upload-failure"
          title={uploadFailureText(failure.total, failure.failed)}
          actions={
            failure.retryItems.length > 0 ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => startUpload(failure.retryItems, { ...captureTarget(), append: true })}
              >
                실패건 재시도
              </Button>
            ) : undefined
          }
        />
      )}

      {/* 올리지 못한 파일(WD-776): 서버가 파일별 검증에서 거부한 파일과 이유. 실패건 재시도를 해도 남고, 닫거나 새로 올리면 사라진다. */}
      {rejectedItems.length > 0 && (
        <InlineBanner
          variant="destructive"
          data-testid="upload-rejected"
          title={`올리지 못한 파일 ${rejectedItems.length}개 — 이유를 확인해 고친 뒤 다시 올려 주세요`}
          actions={
            <Button
              variant="outline"
              size="sm"
              aria-label="올리지 못한 파일 안내 닫기"
              onClick={() => setUploads((prev) => dismissRejected(prev, path))}
            >
              닫기
            </Button>
          }
        >
          <ul aria-label="올리지 못한 파일" className="space-y-1 text-xs">
            {rejectedItems.map((r, i) => (
              // 긴 경로가 화면 밖으로 넘치지 않게 아무 곳에서나 줄을 바꾼다.
              <li key={`${i}:${r.item.path}`} className="break-all">
                <span className="font-medium">{r.item.path}</span> — {r.reason}
              </li>
            ))}
          </ul>
        </InlineBanner>
      )}
      </>
      )}

      {/* 검색 상한 안내 — 결과가 없어도 보인다(「없음」이 전체를 훑은 결과가 아님을 알린다). InlineBanner 는 role=status. */}
      {truncated && (
        <InlineBanner variant="warning">
          일부만 검색됨 — 파일이 많아 검색을 중간에 멈췄습니다. 검색어를 더 구체적으로 입력하세요.
        </InlineBanner>
      )}

      {view === 'offline' ? (
        // 오프라인이라 목록을 확인하지 못했다 — 빈 목록·지난 오류보다 먼저 알린다. 연결되면 자동으로 다시 읽는다(WD-1917).
        <div key="offline" ref={resultRegionRef} tabIndex={-1} className="focus-visible:outline-none">
          <InlineBanner
            variant="warning"
            icon={<AlertTriangle />}
            title="파일 목록을 불러오지 못했습니다"
            data-testid="objects-offline"
          >
            {offlineListMessage('파일')}
          </InlineBanner>
        </div>
      ) : view === 'error' ? (
        // 보이는 행이 없는데 조회가 실패했다(첫 조회 실패 또는 WD-1443 빈 캐시 위 재조회 실패).
        // 서버가 폴더 경로를 거부(400, 손으로 고친 ?path=../ 등)하거나 조회가 실패했다 — 빈 목록으로 오인시키지 않고 서버 문구를 보인다.
        // 경로 표시는 그대로 있어 「전체」로 빠져나올 수 있다.
        // key: 오프라인 안내와 같은 div 로 재사용되지 않게 한다 — 재사용되면 초점이 남는지가 환경마다 달라진다(WD-1917).
        <div
          key="error"
          ref={resultRegionRef}
          tabIndex={-1}
          role="alert"
          className="p-6 text-sm text-destructive focus-visible:outline-none"
        >
          {extractApiError(error, '파일 목록을 불러오지 못했습니다.')}
          {/* 받아 둔 쪽(data)이 있을 때만(빈 캐시 위 재조회 실패) 다시 불러오기를 둔다 — 첫 조회 실패 화면은 그대로 둔다. */}
          {data && (
            <div className="mt-2">
              <PendingButton
                variant="outline"
                size="sm"
                pending={isRefetching}
                onClick={retryList}
              >
                {isRefetching ? '불러오는 중…' : '다시 불러오기'}
              </PendingButton>
            </div>
          )}
        </div>
      ) : view === 'loading' || view === 'empty' ? (
        // 불러오는 중 — 아직 받은 목록이 없거나, 멈췄던 조회의 응답을 기다린다(WD-1917). 없음 — 다 읽었는데 비었다.
        <div
          key={view}
          ref={resultRegionRef}
          tabIndex={-1}
          className="p-6 text-muted-foreground focus-visible:outline-none"
        >
          {view === 'loading' ? '불러오는 중…' : emptyMessage}
        </div>
      ) : (
        <>
          {/* S3 스타일 목록: 이름 / 크기 / 수정일 / 다운로드. 폴더 행이 먼저, 그다음 파일 행.
              차단이어도 4번째 칸은 비워 둔다 — 행마다 열 폭이 달라져 크기·수정일 정렬이 흔들리지 않게. */}
          <div ref={resultRegionRef} tabIndex={-1} data-testid="object-list" className="overflow-hidden rounded-md border focus-visible:outline-none">
            <div className={`grid gap-4 border-b bg-muted px-4 py-2 text-xs font-medium text-muted-foreground ${ROW_GRID}`}>
              <span>이름</span>
              <span className="text-right">크기</span>
              <span className="hidden text-right sm:block">수정일</span>
              <span aria-hidden="true" />
            </div>
            {/* 폴더 행 — 누르면 그 폴더로 들어간다. 폴더는 크기·수정일이 없어(접두일 뿐) 「—」로 둔다. */}
            {folders.map((f) => (
              <div
                key={`folder:${f.path}`}
                data-testid="folder-row"
                className={`grid min-h-10 items-center gap-4 row-divider px-4 text-sm hover:bg-accent ${ROW_GRID}`}
              >
                <button
                  type="button"
                  // 서버는 열리는 폴더만 준다(WD-776 — ObjectKeyGenerator.isOpenableFolder) — 끝 '/' 만 떼고 그대로 쓴다.
                  onClick={() => goToFolder(f.path.replace(/\/$/, ''))}
                  title={folderDisplayName(f.name)}
                  className="flex min-w-0 items-center gap-2 py-2 text-left hover:underline"
                >
                  <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  {/* 공백뿐인 폴더 이름은 빈 줄이 되지 않게 「(공백)」으로 보인다(WD-776). */}
                  <span className="truncate">{folderDisplayName(f.name)}</span>
                </button>
                <span className="text-right text-muted-foreground">—</span>
                <span className="hidden text-right text-muted-foreground sm:block">—</span>
                <span aria-hidden="true" />
              </div>
            ))}
            {items.map((o) => (
              <div
                key={o.key}
                data-testid="file-row"
                className={`grid min-h-10 items-center gap-4 row-divider px-4 text-sm hover:bg-accent ${ROW_GRID}`}
              >
                {isSearch ? (
                  // 검색 결과: 어느 폴더의 파일인지 알도록 전체 상대 경로를 보이고, 누르면 그 파일이 있는 폴더로 간다.
                  <button
                    type="button"
                    onClick={() => goToFolder(parentFolderOf(o.name))}
                    title={`${o.key} — 이 파일이 있는 폴더로 이동`}
                    className="truncate py-2 text-left hover:underline"
                  >
                    {o.name}
                  </button>
                ) : (
                  // 폴더 모드: 현재 폴더 안 이름만(서버 폴더 모드면 마지막 세그먼트) 보이고, 전체 키는 title 로 준다.
                  <button
                    type="button"
                    onClick={() => openObjectInNewTab(datasetId, o.key, 'inline')}
                    title={o.key}
                    className="truncate py-2 text-left hover:underline"
                  >
                    {nameInFolder(o.name, path)}
                  </button>
                )}
                <span className="text-right text-muted-foreground">{formatObjectSize(o.size)}</span>
                <span className="hidden text-right text-muted-foreground sm:block">{formatObjectDate(o.lastModified)}</span>
                <span className="flex justify-end">
                  {exportAllowed && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="다운로드"
                      title="다운로드"
                      onClick={() => openObjectInNewTab(datasetId, o.key, 'attachment')}
                    >
                      <Download className="h-4 w-4" />
                    </Button>
                  )}
                </span>
              </div>
            ))}
          </div>
          {/* 불러온 목록이 있는데 조회가 실패했으면 목록은 그대로 두고 알린다(WD-776 — 다음 쪽 실패와 첫 쪽 재조회 실패를 구분해야
              「더 보기」를 누르지 않은 사용자도 무엇이 실패했는지 안다). 다음 쪽은 「더 보기」, 재조회는 「다시 불러오기」로 다시 시도한다.
              서버 사유가 있으면 아래 줄에 덧붙이고, 없으면 그 줄을 숨긴다(empty:hidden). */}
          {isError && (
            <div role="alert" className="flex flex-col items-center gap-2 text-center text-sm text-destructive">
              <p>
                {nextPageFailed
                  ? '다음 목록을 불러오지 못했습니다. 다시 시도하세요.'
                  : '목록을 새로 불러오지 못했습니다. 다시 시도하세요.'}
              </p>
              <p className="text-xs empty:hidden">{extractApiError(error, '')}</p>
              {!nextPageFailed && (
                <PendingButton
                  variant="outline"
                  size="sm"
                  pending={listLocked}
                  onClick={retryList}
                >
                  {isRefetching ? '불러오는 중…' : '다시 불러오기'}
                </PendingButton>
              )}
            </div>
          )}
          {hasNextPage && (
            <PendingButton
              variant="outline"
              pending={listLocked}
              onClick={() => {
                markPressed();
                void fetchNextPage();
              }}
              className="mx-auto flex"
            >
              {/* 목록을 다시 읽는 중에도 잠기므로 왜 눌리지 않는지 함께 보인다. 멈춤은 아래 연결 대기 안내가 알린다 */}
              {fetchStatus === 'fetching' ? '불러오는 중…' : '더 보기'}
            </PendingButton>
          )}
          {/* 잠긴 버튼이 있을 때만 연결 대기를 알린다 — 누를 것이 없는 다 받은 목록의 재조회는 조용히 이어진다(WD-1917) */}
          {(isError || hasNextPage) && <LoadMoreOfflineNotice waiting={listLocked} isPaused={isPaused} label="파일" />}
        </>
      )}
    </div>
  );
}

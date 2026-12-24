import { Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { PendingButton } from '../../../components/PendingButton';
import { TruncatedTitle } from '../../../components/TruncatedTitle';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { isSameTag, useAddTag, useIsTagTakenNow, useRemoveTag, useTags } from '../../../hooks/queries/useDatasets';
import { useImeSafeEnter } from '../../../hooks/useImeSafeEnter';
import { keepOpenOnImeEscape } from '../../../hooks/useOverlayEscape';
import { useSubmitGuard } from '../../../hooks/useSubmitGuard';
import { handleApiError } from '../../../lib/api-error';
import type { DatasetDetailResponse } from '../../../types/dataset';
import { LinkedPipelineStatus } from './LinkedPipelineStatus';

// 백엔드 dataset_tag.tag_name 컬럼 제약(VARCHAR(50))과 동일한 길이 제한.
// 클라이언트에서 사전에 제한하여 불필요한 400 요청/토스트 혼란을 방지한다 (#530)
const TAG_NAME_MAX_LENGTH = 50;
// 서버(DatasetController.validateTagName)와 같은 허용 문자 — 한글·영문·숫자·밑줄·하이픈 (WD-145)
const TAG_NAME_PATTERN = /^[a-zA-Z0-9가-힣_-]+$/;
const TAG_NAME_HINT = '한글·영문·숫자·밑줄(_)·하이픈(-), 50자 이하';

/**
 * 태그 이름이 서버 규칙을 어기면 사유를 돌려준다(통과면 null). 문구는 서버 응답과 같다 —
 * 예전에는 띄어쓰기 태그가 서버에서 빈 400 으로 거절돼 「태그 추가에 실패했습니다」만 보였다(WD-145).
 */
function tagNameError(tag: string): string | null {
  if (tag.length > TAG_NAME_MAX_LENGTH) return '태그는 50자 이하로 입력하세요.';
  if (!TAG_NAME_PATTERN.test(tag)) {
    return '태그에는 한글·영문·숫자·밑줄(_)·하이픈(-)만 쓸 수 있습니다. 띄어쓰기는 밑줄(_)이나 하이픈(-)으로 바꿔 입력하세요.';
  }
  return null;
}

interface DatasetTagsProps {
  dataset: DatasetDetailResponse;
  /** 태그 추가·제거 권한(dataset:write) — 없으면 태그는 이름만 보인다 (WD-139) */
  canWrite: boolean;
}

/**
 * 머리글의 태그 줄 — 태그 칩, 연결 파이프라인 상태, 「태그 추가」 팝오버.
 * 입력 상태와 추가·제거 요청을 여기서 가져, 페이지가 key 로 데이터셋마다 새로 만들면 앞 데이터셋에서 치던 글자·열린 팝오버·
 * 진행 중 잠금·늦은 응답이 다음 데이터셋에 닿지 않는다. 앞서 띄운 「되돌리기」는 지웠던 데이터셋에 되돌린다 (WD-1893)
 */
export function DatasetTags({ dataset, canWrite }: DatasetTagsProps) {
  const addTag = useAddTag(dataset.id);
  // 「되돌리기」는 따로 보낸다 — 함께 쓰면 먼저 끝난 되돌리기가 isPending 을 내려, 앞선 추가가 도는데 잠금이 풀려 보인다 (WD-1778)
  const restoreTag = useAddTag(dataset.id);
  // 되돌리는 중인 태그들 — 훅의 variables/isPending 은 마지막 되돌리기만 따라, 잇달아 되돌리면 앞 태그를 놓친다 (WD-1778)
  const [restoringTags, setRestoringTags] = useState<string[]>([]);
  const isTagTakenNow = useIsTagTakenNow(dataset.id);
  const removeTag = useRemoveTag(dataset.id);
  const { data: allTags = [] } = useTags();

  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [tagInput, setTagInput] = useState('');
  // 태그 추가의 중복 요청 잠금 — isPending 은 렌더 뒤에야 바뀌어 같은 순간의 두 번째 누름을 못 막는다 (WD-1755)
  const guardAddTag = useSubmitGuard();
  // 추가가 끝난 시점에 입력칸의 지금 글자를 읽는다 — 기다리는 동안 친 다음 태그를 지우지 않게 (WD-1755)
  const tagInputRef = useRef<HTMLInputElement>(null);
  // 입력 중인 태그가 규칙을 어기면 그 사유 — 입력창 아래에 보이고 「추가」를 막는다 (WD-145)
  const tagInputError = tagInput.trim() ? tagNameError(tagInput.trim()) : null;

  // 이미 있는 태그인지 — 붙어 있거나 되돌리는 중인 태그. 중복 검사와 추천 거르기가 함께 쓴다(WD-1778).
  const isTaken = (tag: string) => {
    const taken = [...(dataset.tags ?? []), ...restoringTags];
    return taken.some((t) => isSameTag(t, tag));
  };

  // 태그 하나를 추가한다 — 입력칸의 Enter 와 추천 클릭이 함께 쓴다. 앞선 추가가 끝나기 전의 Enter·클릭은 잠금이 버린다 (WD-1755)
  const submitTag = (tag: string) =>
    guardAddTag(async () => {
      if (isTaken(tag)) {
        toast.error('이미 추가된 태그입니다.');
        return;
      }
      const typed = tagInputRef.current?.value;
      try {
        await addTag.mutateAsync(tag);
        // 기다리는 동안 다음 태그를 쳤으면 그 글자와 팝오버를 남긴다 — 위에서 Enter 를 버렸으므로 지우면 말없이 사라진다 (WD-1755)
        if (!tagInputRef.current || tagInputRef.current.value === typed) {
          setTagInput('');
          setTagInputOpen(false);
        }
        toast.success(`태그 "${tag}" 추가`);
      } catch (error) {
        // 백엔드 검증 오류(예: 길이 초과) 메시지를 우선 노출한다
        handleApiError(error, '태그 추가에 실패했습니다.');
      }
    })();

  // raw 는 상태가 아니라 호출부가 넘긴 값이다 — 조합이 끝나는 순간에는 상태가 아직 옛 값일 수 있다 (WD-1755)
  const handleAddTag = async (raw: string) => {
    // 상태를 보낼 값에 맞춘다 — 실패해 팝오버가 남을 때 옛 상태가 마지막 글자를 되돌리지 않게 (WD-1755)
    setTagInput(raw);
    const tag = raw.trim();
    // 허용 문자·길이를 먼저 알려 준다 — 서버에 보내 일반 실패 문구를 받는 일이 없게 (WD-145)
    if (!tag || tagNameError(tag)) return;
    await submitTag(tag);
  };

  // 태그 입력의 한글 조합 중 Enter 한 번이 확정된 값으로 한 번만 추가되게 한다 (WD-1755)
  const tagIme = useImeSafeEnter(handleAddTag);

  const handleRemoveTag = async (tag: string) => {
    try {
      await removeTag.mutateAsync(tag);
      // 확인 창 대신 「되돌리기」를 둔다(WD-395) — 자주 하는 동작이라 매번 한 번 더 누르게 하지 않고, 잘못 누른 경우만 바로 되살린다.
      toast.success(`태그 "${tag}" 제거`, {
        action: {
          label: '되돌리기',
          onClick: () => {
            // 토스트가 남은 사이 다시 추가했거나 추가 중이면 되돌릴 것이 없다 — 보내면 중복 오류가 난다 (WD-1778)
            if (isTagTakenNow(tag)) return;
            setRestoringTags((tags) => [...tags, tag]);
            restoreTag
              .mutateAsync(tag)
              .then(() => toast.success(`태그 "${tag}" 되돌림`))
              .catch((error) => handleApiError(error, '태그를 되돌리지 못했습니다.'))
              // 성공·실패 모두 끝나면 뺀다 — 성공한 태그는 상세 캐시가 이어받고, 실패한 태그는 추천에 돌아온다
              .finally(() => setRestoringTags((tags) => tags.filter((t) => t !== tag)));
          },
        },
      });
    } catch (error) {
      // 이미 지워진 태그면 서버의 「태그를 찾을 수 없습니다…」(404)를 그대로 보인다 (WD-242)
      handleApiError(error, '태그 제거에 실패했습니다.');
    }
  };

  // 자동완성 제안 목록에서도 이미 있는 태그를 걸러낸다 (#671)
  const filteredTagSuggestions = allTags.filter((t) => t.toLowerCase().includes(tagInput.toLowerCase()) && !isTaken(t));

  return (
    <div className="flex items-center gap-1.5 flex-wrap mt-2">
      {(dataset.tags || []).map((tag) => (
        // 긴 태그는 칩 안에서 말줄임하고 잘렸을 때만 title 을 단다 — 제거 버튼은 줄지 않고 보인다(WD-656)
        <Badge key={tag} variant="secondary" className="text-xs gap-1 pr-1 max-w-full">
          <TruncatedTitle text={tag} />
          {/* 태그 제거도 dataset:write — 조회 전용이면 태그는 이름만 보인다 (WD-139) */}
          {canWrite && (
            // 이름에 태그를 넣어 스크린리더가 어느 태그인지 읽게 하고, 누르는 영역은 24×24px(WCAG 2.5.8)로 넓힌다 —
            // 아이콘은 12px 그대로 두고 음수 여백으로 칩 높이가 커지지 않게 한다 (WD-395)
            // shrink-0: 긴 태그 글자에 밀려 24px 아래로 줄지 않게 한다 (WD-663)
            <button
              type="button"
              className="-my-1 -mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-muted-foreground/20 transition-colors"
              onClick={() => handleRemoveTag(tag)}
              aria-label={`${tag} 태그 제거`}
              title={`${tag} 태그 제거`}
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </Badge>
      ))}

      {/* Linked pipelines */}
      <LinkedPipelineStatus pipelines={dataset.linkedPipelines ?? []} />

      {/* Add tag popover — 태그 추가는 dataset:write 보유자만 (WD-139) */}
      {canWrite && (
      // 조합·거르기 표시는 닫을 때가 아니라 열 때 비운다 — 추가 성공의 setTagInputOpen(false) 직접 호출은 onOpenChange 를 거치지 않는다 (WD-1755)
      <Popover
        open={tagInputOpen}
        onOpenChange={(open) => {
          if (open) tagIme.reset();
          setTagInputOpen(open);
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="w-8 p-0 rounded-full" title="태그 추가">
            <Plus className="h-3 w-3" />
          </Button>
        </PopoverTrigger>
        {/* 한글 조합 중 Esc 는 팝오버를 닫지 않는다(WD-1751, 공용 처리기 WD-1754) */}
        <PopoverContent className="w-64 p-2 space-y-2" onEscapeKeyDown={keepOpenOnImeEscape}>
          <p className="text-xs font-medium text-muted-foreground px-1">태그 추가</p>
          <Input
            ref={tagInputRef}
            placeholder="태그 입력..."
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={tagIme.onKeyDown}
            onCompositionStart={tagIme.onCompositionStart}
            onCompositionEnd={tagIme.onCompositionEnd}
            onKeyUp={tagIme.onKeyUp}
            onBlur={tagIme.onBlur}
            className="h-8 text-sm"
            maxLength={TAG_NAME_MAX_LENGTH}
            aria-invalid={tagInputError ? true : undefined}
            aria-describedby="tag-input-hint"
            autoFocus
          />
          {/* 허용 문자 안내 — 규칙을 어기면 같은 자리에서 사유로 바뀐다 (WD-145) */}
          <p
            id="tag-input-hint"
            className={`px-1 text-xs ${tagInputError ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {tagInputError ?? TAG_NAME_HINT}
          </p>
          {filteredTagSuggestions.length > 0 && (
            <div className="space-y-0.5">
              {filteredTagSuggestions.slice(0, 6).map((suggestion) => (
                <button
                  key={suggestion}
                  // 추가가 도는 동안의 클릭은 submitTag 가 버리므로 「추가」처럼 잠겼음을 보인다. disabled 는 누른 버튼의 초점을 떨어뜨려 쓰지 않는다 (WD-1755)
                  aria-disabled={addTag.isPending || undefined}
                  // 공용 ARIA_DISABLED_CLASS 는 클릭을 뒤의 팝오버로 흘려 두 번 누를 때 초점이 옮겨 가므로 모양만 맞춘다
                  className="w-full text-left text-sm px-2 py-1 rounded hover:bg-muted transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
                  onClick={() => submitTag(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}
          {/* 진행 중에는 disabled 대신 PendingButton 으로 잠가 누른 버튼의 초점을 남긴다. 공용 클래스의 클릭 흘림은 되돌린다 —
              흘리면 두 번 누를 때 초점이 뒤의 팝오버로 옮겨 간다. 그래서 살아나는 호버 색은 추천 버튼처럼 끈다 (WD-1778) */}
          <PendingButton
            size="sm"
            pending={addTag.isPending}
            onClick={() => handleAddTag(tagInput)}
            disabled={!tagInput.trim() || !!tagInputError}
            className="w-full aria-disabled:pointer-events-auto aria-disabled:hover:bg-primary"
          >
            추가
          </PendingButton>
        </PopoverContent>
      </Popover>
      )}
    </div>
  );
}

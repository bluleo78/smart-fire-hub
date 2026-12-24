import { File as FileIcon, Image, Paperclip, Send, StopCircle, X } from 'lucide-react';
import type { ClipboardEvent, DragEvent, KeyboardEvent, RefObject } from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';

import { MAX_CHAT_MESSAGE_LENGTH, messageTooLongHint } from '../../lib/ai-chat-limits';
import { CHAT_ATTACHMENT_ACCEPT, type ChatAttachmentCategory, resolveChatAttachment } from '../../lib/chat-attachment-type';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { type ChatInputStore, createChatInputStore, type PendingFile } from './chat-input-store';

// 파일 타입별 첨부 사이즈 제한 — 서버 FileUploadService.CATEGORY_SIZE_LIMITS 와 동일하게 유지.
// DATA(CSV/XLSX) 만 대용량 적재를 위해 256MB, 그 외는 10MB.
const SIZE_LIMITS: Record<ChatAttachmentCategory, number> = {
  IMAGE: 10 * 1024 * 1024,
  PDF: 10 * 1024 * 1024,
  TEXT: 10 * 1024 * 1024,
  DATA: 256 * 1024 * 1024,
  DOCUMENT: 10 * 1024 * 1024,
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** 두 글을 줄을 바꿔 잇는다. 한쪽이 비었거나 공백뿐이면 다른 쪽만 남긴다 */
function joinDrafts(first: string, second: string): string {
  if (first.trim() === '') return second;
  return second.trim() === '' ? first : `${first}\n${second}`;
}

/** 첨부의 이미지 미리보기 주소를 놓아준다 */
function revokePreviews(files: PendingFile[]) {
  files.forEach(f => { if (f.previewUrl) URL.revokeObjectURL(f.previewUrl); });
}

/** 한 번에 붙일 수 있는 파일 수 — 서버 한도(max-files-per-request)와 같다 */
const MAX_FILES = 3;

interface ChatInputProps {
  /** 보내지 않은 글·첨부를 둘 보관소(WD-1874). 입력창이 새로 마운트돼도 이어진다. 미지정이면 이 입력창과 함께 사라진다. */
  draftStore?: ChatInputStore;
  /** 보냈는지 돌려주면(false = 보내지 못함) 입력창이 글·첨부를 되돌려 준다 (WD-1004) */
  onSend: (message: string, files?: File[]) => Promise<boolean> | void;
  onStop?: () => void;
  isStreaming?: boolean;
  isUploading?: boolean;
  disabled?: boolean;
  /** 보내기만 막는다(WD-1004). 대화 이력을 불러오는 동안 true — 글 입력·첨부는 계속 허용하고 Enter·전송 버튼만 무효로 한다. */
  sendBlocked?: boolean;
  placeholder?: string;
  /** 패널 열림 여부(WD-579). false→true 로 바뀌면(열린 채 마운트 포함) 입력창에 포커스한다. 미지정이면 포커스하지 않는다. */
  focusOnOpen?: boolean;
  /** 패널이 열린 순간의 포커스 위치(WD-579). 포커스가 아직 그 자리(예: AI 상태 칩)면 옮겨도 된다. */
  focusOriginRef?: RefObject<Element | null>;
  /** 다른 곳(AI 상태 칩 빠른 입력)에서 보내지 못한 글(WD-1029). 입력창이 비어 있으면 채우고, 어느 쪽이든 한 번 소비한다. */
  restoreDraft?: string | null;
  /** restoreDraft 를 처리(채움 또는 건너뜀)했음을 알린다 — 제공자가 값을 비운다 */
  onRestoreDraftConsumed?: () => void;
}

export function ChatInput({
  draftStore,
  onSend,
  onStop,
  isStreaming = false,
  isUploading = false,
  disabled = false,
  sendBlocked = false,
  placeholder = '메시지를 입력하세요...',
  focusOnOpen = false,
  focusOriginRef,
  restoreDraft,
  onRestoreDraftConsumed,
}: ChatInputProps) {
  const [ownStore] = useState(createChatInputStore);
  const store = draftStore ?? ownStore;
  const { message, files: pendingFiles } = useSyncExternalStore(store.subscribe, store.read);
  const setMessage = (next: string) => store.update(d => ({ ...d, message: next }));
  const setPendingFiles = (change: (files: PendingFile[]) => PendingFile[]) =>
    store.update(d => ({ ...d, files: change(d.files) }));
  const [isDragging, setIsDragging] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 못 보낸 글 되돌림(WD-1029): 사용자가 이미 쓴 글은 지우지 않고 줄을 바꿔 뒤에 이어 붙이며(비었거나 공백뿐이면 그냥 채움, WD-1050), 한 번 소비한다.
  // 이어 붙이기는 멱등이 아니라, 이미 반영한 초안을 ref 로 기억해 StrictMode 이중 실행·소비 콜백 교체 재실행에도 한 번만 붙인다(WD-1050).
  // 초안이 null 이 되면 비워, 나중의 같은 글도 다시 반영된다.
  const appliedDraftRef = useRef<string | null>(null);
  useEffect(() => {
    if (restoreDraft == null) {
      appliedDraftRef.current = null;
      return;
    }
    if (appliedDraftRef.current === restoreDraft) return;
    appliedDraftRef.current = restoreDraft;
    store.update(d => ({ ...d, message: joinDrafts(d.message, restoreDraft) }));
    onRestoreDraftConsumed?.();
  }, [restoreDraft, onRestoreDraftConsumed, store]);

  // 입력창 높이 맞춤(WD-1050) — message 가 바뀐 직후(DOM 갱신 뒤)마다 잰다. 타이핑·되돌린 글 반영(입력 이벤트 없음)·전송 뒤 비움을 모두 덮는다.
  useLayoutEffect(() => {
    const target = textareaRef.current;
    if (!target) return;
    target.style.height = 'auto';
    target.style.height = `${Math.min(target.scrollHeight, 150)}px`;
  }, [message]);

  // 남은 글이 있는 채 마운트되면 커서가 맨 앞이라 이어 친 글자가 앞에 끼므로 끝으로 옮긴다(WD-1875).
  // 마운트 때 한 번만 — 마운트된 채 다시 열릴 때는 쓰던 커서 자리를 둔다.
  useLayoutEffect(() => {
    const target = textareaRef.current;
    if (target?.value) target.setSelectionRange(target.value.length, target.value.length);
  }, []);

  /** 고르거나 놓거나 붙여넣은 파일을 검사해 붙인다. folders 는 newFiles 가운데 폴더인 것 — 이름을 알리고 뺀다 */
  const addFiles = (newFiles: File[], folders: ReadonlySet<File> = new Set()) => {
    // 올리는 중에는 입력칸·첨부 버튼처럼 받지 않는다. 끌어다 놓기만 막을 표시가 없어 이유를 알린다 (WD-1843)
    if (isUploading) {
      if (newFiles.length > 0) toast.info('파일을 올리는 중이라 잠시 뒤에 첨부할 수 있습니다.');
      return;
    }
    const valid: PendingFile[] = [];
    for (const picked of newFiles) {
      if (folders.has(picked)) {
        toast.error(`폴더는 첨부할 수 없습니다: ${picked.name}`);
        continue;
      }
      // 종류와 서버가 아는 형식 이름을 여기서 한 번 정하고, 그 파일을 보관·전송한다 (WD-1924)
      const resolved = resolveChatAttachment(picked);
      if (!resolved) {
        toast.error(`지원하지 않는 파일 형식입니다: ${picked.name}`);
        continue;
      }
      const { file, category } = resolved;
      const limit = SIZE_LIMITS[category];
      if (file.size > limit) {
        toast.error(`파일이 너무 큽니다: ${file.name} (최대 ${formatFileSize(limit)})`);
        continue;
      }
      if (pendingFiles.length + valid.length >= MAX_FILES) {
        toast.error(`파일은 최대 ${MAX_FILES}개까지 첨부할 수 있습니다.`);
        break;
      }
      valid.push({
        file,
        category,
        previewUrl: category === 'IMAGE' ? URL.createObjectURL(file) : undefined,
      });
    }
    if (valid.length > 0) {
      setPendingFiles(prev => [...prev, ...valid]);
    }
  };

  const removeFile = (index: number) => {
    setPendingFiles(prev => {
      const next = [...prev];
      revokePreviews(next.splice(index, 1));
      return next;
    });
  };

  // 실제로 보내는 값(trim 결과)의 길이로 서버 상한(50,000자)을 미리 검사한다(WD-631).
  // 넘으면 잘라 보내지 않고 전송만 막는다 — 사용자가 직접 줄일 수 있게 글은 그대로 둔다.
  const trimmed = message.trim();
  const isTooLong = trimmed.length > MAX_CHAT_MESSAGE_LENGTH;
  // 패널 모드(사이드·전체화면)가 바뀌어도 id 가 겹치지 않게 useId 로 만든다
  const tooLongHintId = useId();
  // 이력 로딩 중 보내기 막힘 안내 id (WD-1004)
  const blockedHintId = useId();
  // 보낼 수 있는 상태 — 글이나 첨부가 있고, 길이 초과·스트리밍·업로드 중이 아닐 때. 버튼 활성과 Enter 전송이 같은 조건을 쓴다.
  // sendBlocked(WD-1004)도 여기서 거른다 — handleSend 가 실행되지 않으므로 쓴 글·첨부가 지워지지 않고 남는다.
  const canSend = (trimmed.length > 0 || pendingFiles.length > 0) && !isTooLong && !isStreaming && !isUploading && !sendBlocked;

  const handleSend = () => {
    if (!canSend) return;

    const sentFiles = pendingFiles.map(f => f.file);
    const result = onSend(trimmed, sentFiles.length > 0 ? sentFiles : undefined);
    setMessage('');
    setPendingFiles(prev => {
      revokePreviews(prev);
      return [];
    });
    // 보내지 못했으면(false) 글·첨부를 되돌려 준다 (WD-1004). 그 사이 입력칸에 생긴 글은 지우지 않고 뒤에 잇고(WD-1842),
    // 새 첨부도 뒤에 합친다. 3개를 넘어 빠지는 새 첨부는 이름을 알린다 (WD-1843).
    // 이미지 미리보기 URL 은 위에서 해제했으므로 되돌릴 때 File 로 다시 만든다.
    if (result) {
      void result.then(sent => {
        if (sent) return;
        // 업로드 중 거절된 다른 질문의 초안이 들어와 있을 수 있어 둘 다 남긴다. 첨부만 보냈으면 지금 글 그대로.
        const returned = pendingFiles.map(f => (f.previewUrl ? { ...f, previewUrl: URL.createObjectURL(f.file) } : f));
        const merged = [...returned, ...store.read().files];
        const dropped = merged.slice(MAX_FILES);
        revokePreviews(dropped);
        if (dropped.length > 0) {
          toast.error(`파일은 최대 ${MAX_FILES}개까지 첨부할 수 있어 뺐습니다: ${dropped.map(f => f.file.name).join(', ')}`);
        }
        store.update(d => ({
          message: joinDrafts(trimmed, d.message),
          files: merged.slice(0, MAX_FILES),
        }));
      });
    }
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 한글/일본어/중국어 등 IME 조합 확정용 Enter는 전송 트리거로 처리하지 않는다.
    // CJK IME는 조합을 확정할 때도 네이티브 keydown에 key: 'Enter'를 실어 보내므로
    // e.nativeEvent.isComposing으로 "전송 의도 Enter"와 구분한다 (WD-54).
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      addFiles(Array.from(e.target.files));
      e.target.value = '';
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(!isUploading);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    // 놓은 폴더도 형식 이름이 빈 File 로 온다. `백업.csv` 같은 이름이면 확장자 판정을 지나므로 폴더를 가려 넘긴다 (WD-1924).
    // items 의 파일 항목은 files 와 순서가 같다. 이벤트가 끝나면 비므로 바로 읽는다.
    const entries = Array.from(e.dataTransfer.items ?? [])
      .filter(item => item.kind === 'file')
      .map(item => item.webkitGetAsEntry?.());
    const dropped = Array.from(e.dataTransfer.files ?? []);
    addFiles(dropped, new Set(dropped.filter((_, i) => entries[i]?.isDirectory === true)));
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const images = Array.from(e.clipboardData.items)
      .filter(item => item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .filter((f): f is File => f !== null);
    if (images.length === 0) return;
    // 엑셀에서 셀을 복사하면 글과 그 모습을 그린 그림이 함께 온다 — 글이 있으면 막지 않고 글을 그대로 붙인다 (WD-1924 리뷰 후속).
    // 다만 파일을 복사하면 글 자리에 파일 이름이나 경로가 올 수 있어, 글이 그것뿐이면 그림을 첨부한다.
    // 맥은 한글 이름의 자모를 풀어 쓰기도 해 NFC 로 맞춰 견준다.
    const baseName = (path: string) => path.normalize('NFC').split(/[\\/]/).at(-1)?.trim();
    const names = new Set(Array.from(e.clipboardData.files, f => baseName(f.name)));
    const lines = e.clipboardData.getData('text/plain').split(/[\r\n]+/).filter(line => line.trim());
    if (lines.some(line => !names.has(baseName(line)))) return;
    e.preventDefault();
    addFiles(images);
  };

  const isDisabled = disabled || isStreaming || isUploading;

  // 열림 포커스(WD-579). 스트리밍·업로드 중엔 textarea 가 disabled 라 focus() 가 무시되므로
  // 열림 요청을 대기로 두었다가 입력창이 활성화되면 포커스한다. wasOpenRef 초기값 false 라 열린 채 마운트도 열림으로 본다.
  const pendingFocusRef = useRef(false);
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (focusOnOpen && !wasOpenRef.current) pendingFocusRef.current = true;
    if (!focusOnOpen) pendingFocusRef.current = false;
    wasOpenRef.current = focusOnOpen;
    if (!pendingFocusRef.current || isDisabled) return;
    const el = textareaRef.current;
    if (!el) return;
    pendingFocusRef.current = false;
    // 빼앗지 않기: <body>·같은 채팅 패널 안·열던 순간의 자리일 때만 옮긴다. 열린 뒤 사용자가 다른 곳으로 옮겼으면 존중.
    const active = document.activeElement;
    const panel = el.closest('[data-ai-chat-panel]');
    // 포커스 없음(null)·body 는 잃음 — 옮겨도 빼앗는 것이 없다.
    // 본문 main 은 열던 자리(focusOriginRef)일 때만 free 다: 대기 중 사용자가 건너뛰기로 main 에 둔 초점은 빼앗지 않는다(WD-1039).
    const free =
      !active || active === document.body || !!panel?.contains(active) || active === focusOriginRef?.current;
    if (!free) return;
    // preventScroll: 폭 전환 중인 사이드 패널의 overflow-hidden 조상이 스크롤되지 않게 한다.
    el.focus({ preventScroll: true });
  }, [focusOnOpen, isDisabled, focusOriginRef]);

  return (
    <div
      className={`flex flex-col gap-2 rounded-lg border transition-colors ${isDragging ? 'border-primary bg-primary/5' : 'border-transparent'}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {pendingFiles.length > 0 && (
        <div className="flex flex-wrap gap-2 px-1 pt-1">
          {pendingFiles.map((pf, i) => (
            <div
              key={i}
              className="relative flex items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2 py-1.5 text-xs"
            >
              {pf.category === 'IMAGE' && pf.previewUrl ? (
                <img
                  src={pf.previewUrl}
                  alt={pf.file.name}
                  className="h-10 w-10 rounded object-cover"
                />
              ) : (
                <div className="flex h-10 w-10 items-center justify-center rounded bg-muted">
                  {pf.category === 'IMAGE' ? (
                    <Image className="h-5 w-5 text-muted-foreground" />
                  ) : (
                    <FileIcon className="h-5 w-5 text-muted-foreground" />
                  )}
                </div>
              )}
              <div className="flex max-w-[120px] flex-col">
                <span className="truncate font-medium">{pf.file.name}</span>
                <span className="text-muted-foreground">{formatFileSize(pf.file.size)}</span>
              </div>
              <button
                type="button"
                onClick={() => removeFile(i)}
                className="ml-1 rounded-full p-0.5 hover:bg-destructive/10 hover:text-destructive"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-2">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={CHAT_ATTACHMENT_ACCEPT}
          className="hidden"
          onChange={handleFileChange}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0 h-[44px] w-[44px] text-muted-foreground hover:text-foreground"
          disabled={isDisabled || pendingFiles.length >= MAX_FILES}
          onClick={() => fileInputRef.current?.click()}
          title="파일 첨부"
        >
          <Paperclip className="h-4 w-4" />
        </Button>
        <Textarea
          ref={textareaRef}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={placeholder}
          // placeholder 는 입력하면 사라져 이름이 될 수 없으므로 접근 가능한 이름을 따로 준다(WD-590).
          aria-label="메시지 입력"
          // 길이 초과 안내를 입력창과 잇는다 — 스크린리더가 입력창에서 바로 이유를 듣게(WD-631)
          aria-invalid={isTooLong || undefined}
          aria-describedby={[isTooLong ? tooLongHintId : null, sendBlocked ? blockedHintId : null].filter(Boolean).join(' ') || undefined}
          disabled={isDisabled}
          className="min-h-[44px] max-h-[150px] resize-none text-sm"
          rows={1}
        />
        {/* #341: 전송/중단은 같은 자리에서 토글되므로 서로 다른 key를 줘서
            스크린리더가 "이름이 바뀐 같은 버튼"이 아니라 교체된 컨트롤로 인지하게 한다. */}
        {isStreaming && onStop ? (
          <Button
            key="stop"
            onClick={onStop}
            variant="destructive"
            size="icon"
            className="shrink-0 h-[44px] w-[44px]"
            aria-label="응답 중단"
            title="응답 중단"
          >
            <StopCircle className="h-4 w-4" />
          </Button>
        ) : (
          <Button
            key="send"
            onClick={handleSend}
            disabled={!canSend}
            size="icon"
            className="shrink-0 h-[44px] w-[44px]"
            aria-label="메시지 전송"
            title="메시지 전송"
          >
            <Send className="h-4 w-4" />
          </Button>
        )}
      </div>
      {/* 이력 로딩 중 보내기 막힘 안내(WD-1004) — 말없이 안 보내지면 고장으로 보이므로 이유를 알린다. 입력창과 aria-describedby 로 잇는다. */}
      {sendBlocked && (
        <p id={blockedHintId} className="px-1 text-xs text-muted-foreground">
          대화 이력을 불러오는 중이라 잠시 뒤에 보낼 수 있습니다.
        </p>
      )}
      {/* 메시지 길이 초과 안내(WD-631) — 서버 검증 문구와 같은 표현 + 현재 길이. 초과 동안만 보인다.
          role="alert" 를 두지 않는 이유: 글자마다 숫자가 바뀌어 매 입력마다 다시 읽히기 때문 — 입력창의 aria-describedby 로 잇는다. */}
      {isTooLong && (
        <p id={tooLongHintId} className="px-1 text-xs text-destructive">
          {messageTooLongHint(trimmed.length)}
        </p>
      )}
    </div>
  );
}

import type { ChatAttachmentCategory } from '../../lib/chat-attachment-type';

/** 첨부 대기 중인 파일 */
export interface PendingFile {
  file: File;
  previewUrl?: string;
  category: ChatAttachmentCategory;
}

/** 보내지 않은 입력(글 + 첨부) */
export interface ChatInputDraft {
  message: string;
  files: PendingFile[];
}

export interface ChatInputStore {
  read: () => ChatInputDraft;
  update: (change: (draft: ChatInputDraft) => ChatInputDraft) => void;
  subscribe: (listener: () => void) => () => void;
}

/**
 * 입력창의 보내지 않은 글·첨부를 입력창 밖에 두는 보관소(WD-1874).
 * 왜: 패널이 닫히거나 모드가 바뀌면 입력창이 사라진다. 쓰던 글도, 입력창이 사라진 뒤 전송이 실패해 되돌린 글도 남아야 한다.
 */
export function createChatInputStore(): ChatInputStore {
  let draft: ChatInputDraft = { message: '', files: [] };
  const listeners = new Set<() => void>();
  return {
    read: () => draft,
    update: (change) => {
      draft = change(draft);
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

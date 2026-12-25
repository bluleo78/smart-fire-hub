import { X } from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef } from 'react';

import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { externalEmailError, REGISTERED_EMAIL_ERROR } from '@/lib/email-recipients';
import { cn } from '@/lib/utils';

/** 아직 폼에 넣지 않은 입력 — 치던 글자와 그 오류. 비었으면 null */
export type EmailDraft = { value: string; error: string } | null;

interface EmailTagInputProps {
  emails: string[];
  onChange: (emails: string[]) => void;
  disabled?: boolean;
  /** 「등록 사용자」로 이미 고른 사람의 주소 — 같은 사람에게 리포트가 두 번 가지 않게 외부 이메일로 다시 넣는 것을 막는다(WD-299). 조회 중이거나 실패해 모르면 undefined */
  registeredEmails: string[] | undefined;
  /** 치던 글자는 부모가 든다 — 탭이 바뀌어 이 칸이 언마운트돼도 글자와 오류가 남는다(WD-1926) */
  draft: EmailDraft;
  onDraftChange: (draft: EmailDraft) => void;
}

export default function EmailTagInput({
  emails,
  onChange,
  disabled,
  registeredEmails,
  draft,
  onDraftChange,
}: EmailTagInputProps) {
  const inputValue = draft?.value ?? '';
  const error = draft?.error ?? '';
  const inputRef = useRef<HTMLInputElement>(null);

  // 등록 사용자를 모르는 동안(조회 중·실패)에는 그 중복 오류를 그대로 둔다 — 빈 목록으로 판정하면 아직 겹치는 주소가 풀린다(WD-1934)
  const judge = (email: string) =>
    !registeredEmails && error === REGISTERED_EMAIL_ERROR ? error : externalEmailError(email, emails, registeredEmails ?? []);
  const latestError = inputValue.trim() ? judge(inputValue) : '';

  // 태그·등록 사용자가 바뀌면 칸에 남은 주소를 다시 판정한다 — 올바르게 됐는데도 저장이 막힌 채 남거나, 다시 겹쳤는데도 저장되지 않게(WD-1934).
  // 치는 중(포커스가 있고 오류 없음)에는 판정하지 않는다: 덜 친 주소를 틀렸다고 하지 않게.
  // 오류만 고치고 태그로 넣지는 않는다: 방금 뺀 주소가 저절로 다시 들어가면 「제거」가 안 된 것처럼 보인다.
  useEffect(() => {
    if (latestError === error) return;
    if (!error && document.activeElement === inputRef.current) return;
    onDraftChange({ value: inputValue, error: latestError });
  }, [latestError, error, inputValue, onDraftChange]);

  const addEmail = (raw: string) => {
    const email = raw.trim();
    if (!email) return;
    const rejected = judge(email);
    if (rejected) {
      // 받지 못한 주소는 글자를 그대로 두고 이유만 붙인다
      onDraftChange({ value: inputValue, error: rejected });
      return;
    }
    onChange([...emails, email]);
    onDraftChange(null);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addEmail(inputValue);
    }
  };

  // 위치로 뺀다 — 고치기 전에 같은 주소가 두 번 저장된 작업에서도 하나씩 뺄 수 있게(WD-299)
  const handleRemove = (index: number) => {
    onChange(emails.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5 min-h-8">
        {emails.map((email, index) => (
          <Badge key={`${index}-${email}`} variant="secondary" className="flex items-center gap-1 text-xs">
            {email}
            {!disabled && (
              <button
                type="button"
                onClick={() => handleRemove(index)}
                className="ml-0.5 rounded-full hover:bg-muted"
                aria-label={`${email} 제거`}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </Badge>
        ))}
      </div>
      {!disabled && (
        <>
          <Input
            ref={inputRef}
            value={inputValue}
            onChange={(e) => {
              const { value } = e.target;
              onDraftChange(value ? { value, error: '' } : null);
            }}
            onKeyDown={handleKeyDown}
            onBlur={() => addEmail(inputValue)}
            placeholder="이메일 입력 후 Enter"
            className={error ? 'border-destructive' : ''}
          />
          {/* 오류는 도움말 자리에 보인다 — 줄이 늘면 아래 버튼이 내려가, 버튼을 누르는 도중 blur 로 오류가 뜰 때 클릭이 빗나간다(WD-1934) */}
          <p className={cn('text-xs', error ? 'text-destructive' : 'text-muted-foreground')}>
            {error || 'Enter 또는 쉼표로 추가'}
          </p>
        </>
      )}
    </div>
  );
}

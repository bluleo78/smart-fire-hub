import { AlertTriangle,Check, Copy } from 'lucide-react';
import { useId, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InlineBanner } from '@/components/ui/inline-banner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { ipFormatError } from './allowedIps';

interface ApiTriggerFormProps {
  config: {
    /** API·AI 로 만든 트리거는 저장된 config 에 이 키가 없을 수 있다(WD-109) — 없으면 빈 목록으로 본다. */
    allowedIps?: string[];
  };
  onChange: (config: ApiTriggerFormProps['config']) => void;
  /**
   * IP 입력칸의 아직 목록에 넣지 않은 값(WD-1193). 제출 검증(validate)·제출 반영(flush)이 값을
   * 봐야 하므로 지역 상태가 아니라 부모 대화상자(AddTriggerDialog·EditTriggerDialog)의 상태를 여기로 받아 쓴다.
   */
  ipInput: string;
  /** IP 입력칸 값 변경 통로 — 부모가 pendingIp 를 갱신하고 stale 오류를 지우는 데 쓴다(WD-1193). */
  onIpInputChange: (value: string) => void;
  /** Set after creation to display the one-time token */
  generatedToken?: string;
  isEditMode?: boolean;
  /**
   * true 면 IP 제한 입력·「추가」·칩 삭제를 잠가 읽기 전용으로 만든다.
   * 트리거 생성 직후 토큰 화면처럼 바뀐 값이 저장되지 않는 상황에서 편집을 막기 위한 용도이며,
   * isEditMode(편집 창 여부)와는 무관하게 별도로 전달받는다 — 편집 창의 IP 편집은 살려야 한다.
   * 기본 false: 호출처가 안 주면 지금 동작 그대로.
   */
  readOnly?: boolean;
  errors?: Record<string, string>;
}

export default function ApiTriggerForm({
  config,
  onChange,
  ipInput,
  onIpInputChange,
  generatedToken,
  isEditMode,
  readOnly = false,
  errors,
}: ApiTriggerFormProps) {
  const [copied, setCopied] = useState(false);
  // IP 입력 값이 유효하지 않을 때 표시할 에러 메시지 — 「추가」 버튼 경로의 지역 오류라 prop 으로 올리지 않는다
  const [ipError, setIpError] = useState('');
  // 접근성: 라벨↔입력 연결용 id 접두사 (#432). 추가/수정 다이얼로그 양쪽에서 렌더되므로 useId.
  const baseId = useId();
  const tokenLabelId = `${baseId}-token-label`;
  const curlLabelId = `${baseId}-curl-label`;
  const ipId = `${baseId}-ip`;
  const ipHelpId = `${baseId}-ip-help`;
  const ipErrorId = `${baseId}-ip-error`;
  const allowedIpsErrorId = `${baseId}-allowed-ips-error`;
  // 저장된 config 에 allowedIps 가 없으면(IP 제한 없이 API·AI 로 만든 트리거) 빈 목록으로 다룬다(WD-109).
  // 예전엔 config.allowedIps.length 에서 바로 터져 편집 다이얼로그를 여는 순간 페이지 전체가 오류 화면이 됐다.
  // 서버도 키가 없으면 빈 목록(제한 없음)으로 해석한다(ExternalTriggerController).
  const allowedIps = config.allowedIps ?? [];
  /*
   * 부모 제출 검증 오류(errors.allowedIps)와 「추가」 버튼 지역 오류(ipError)는 같은 칸의 오류라 한 줄로만 보인다.
   * 두 줄로 렌더하면 같은 문구가 겹쳐 E2E 의 strict mode 매칭(getByText)이 깨지고 사용자도 두 번 읽어야 한다(WD-1193 자체 리뷰).
   * 제출 검증 오류가 먼저다 — 그 오류가 제출을 막고 있기 때문이다.
   */
  // readOnly(생성 뒤 토큰 화면)에서는 고칠 수 없는 칸이라 오류 줄·aria 연결을 모두 숨긴다 — 이전에 낸 「추가」 오류가
  // 잠긴 칸 아래에 빨간 채로 남지 않게 한다(WD-1201 리뷰 후속).
  const shownIpError = readOnly ? '' : errors?.allowedIps || ipError;
  const shownIpErrorId = errors?.allowedIps ? allowedIpsErrorId : ipErrorId;

  const handleCopy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleAddIp = () => {
    const ip = ipInput.trim();
    if (!ip) return;

    // IPv4 또는 IPv4/CIDR 형식 검증 — 제출 시점(validate)과 같은 ipFormatError 로 같은 문구를 쓴다(WD-1193)
    const formatError = ipFormatError(ip);
    if (formatError) {
      setIpError(formatError);
      return;
    }

    if (allowedIps.includes(ip)) {
      setIpError('이미 추가된 IP입니다');
      return;
    }

    setIpError('');
    onChange({ ...config, allowedIps: [...allowedIps, ip] });
    // 추가에 성공했으니 부모의 pending 값도 비운다 — 칸과 목록이 어긋나지 않게(WD-1193)
    onIpInputChange('');
  };

  const handleRemoveIp = (ip: string) => {
    onChange({ ...config, allowedIps: allowedIps.filter((i) => i !== ip) });
  };

  const curlExample = generatedToken
    ? `curl -X POST ${window.location.origin}/api/v1/triggers/api/${generatedToken}`
    : '';

  return (
    <div className="space-y-4">
      {generatedToken && (
        <div className="space-y-2">
          <InlineBanner icon={<AlertTriangle />} title="이 토큰은 다시 볼 수 없습니다">
            안전한 곳에 복사하여 저장하세요.
          </InlineBanner>

          <div className="space-y-1.5">
            {/*
              읽기 전용 code 표시라 대응하는 입력 요소가 없다 — Label 컴포넌트 대신 span 으로 두고
              표시 영역에 role="group" + aria-labelledby 로 이름을 준다 (#432).
              className 은 shadcn Label 기본 스타일을 그대로 옮겨 시각 결과를 유지한다.
            */}
            <span
              id={tokenLabelId}
              className="flex items-center gap-2 text-sm leading-none font-medium select-none"
            >
              API 토큰
            </span>
            <div className="flex gap-2" role="group" aria-labelledby={tokenLabelId}>
              <code className="flex-1 bg-muted px-3 py-2 rounded-md text-sm font-mono break-all">
                {generatedToken}
              </code>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => handleCopy(generatedToken)}
              >
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            {/* 위와 같은 이유로 span 요소 + role="group" (대응 입력 요소 없음, #432) */}
            <span
              id={curlLabelId}
              className="flex items-center gap-2 text-sm leading-none font-medium select-none"
            >
              curl 예시
            </span>
            <div className="bg-muted px-3 py-2 rounded-md" role="group" aria-labelledby={curlLabelId}>
              <code className="text-xs font-mono break-all">{curlExample}</code>
            </div>
          </div>
        </div>
      )}

      {isEditMode && !generatedToken && (
        <div className="text-sm text-muted-foreground">
          API 토큰은 생성 시에만 표시됩니다. 필요 시 트리거를 삭제 후 재생성하세요.
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor={ipId}>IP 제한 (선택)</Label>
        <p id={ipHelpId} className="text-xs text-muted-foreground">
          비워두면 모든 IP에서 호출 가능합니다.
        </p>
        <div className="flex gap-2">
          <Input
            id={ipId}
            /* 도움말·형식 오류·서버 검증 오류를 조건부로 모두 연결한다 */
            aria-describedby={[ipHelpId, shownIpError ? shownIpErrorId : null].filter(Boolean).join(' ')}
            aria-invalid={!!shownIpError}
            /* readOnly 일 때 입력 자체를 막는다(값이 저장되지 않는 화면에서의 편집 차단) */
            disabled={readOnly}
            value={ipInput}
            onChange={(e) => {
              // 값은 부모 상태로 — validate 가 제출 시 그 값을 봐야 한다(WD-1193)
              onIpInputChange(e.target.value);
              // 지역 ipError(추가 버튼 오류) 초기화 — 부모의 allowedIps 오류는 onIpInputChange 가 지운다
              if (ipError) setIpError('');
            }}
            placeholder="192.168.1.0/24"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddIp();
              }
            }}
          />
          {/* readOnly 일 때 추가 버튼도 막는다 — 입력과 짝을 이뤄 IP 변경을 전면 차단 */}
          <Button type="button" variant="outline" onClick={handleAddIp} disabled={readOnly}>
            추가
          </Button>
        </div>
        {/* IP 오류 메시지 — 추가 버튼 지역 오류와 부모 제출 검증 오류를 한 줄로 합쳐 겹침을 막는다(WD-1193) */}
        {shownIpError && (
          <p id={shownIpErrorId} className="text-sm text-destructive">{shownIpError}</p>
        )}
        {allowedIps.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {allowedIps.map((ip) => (
              <Badge
                key={ip}
                variant="secondary"
                /* readOnly 면 삭제 클릭을 막고, 실제로 눌러도 안 되는 칩에는 제거 표시(×)와 클릭 커서도 뺀다 */
                className={readOnly ? undefined : 'cursor-pointer'}
                onClick={readOnly ? undefined : () => handleRemoveIp(ip)}
              >
                {readOnly ? ip : `${ip} ×`}
              </Badge>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';

import { PendingButton } from '../../../components/PendingButton';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { ignoreEnterRepeat } from '../../../lib/ignoreEnterRepeat';
import type { ImportValidateResponse, ValidationErrorDetail } from '../../../types/dataImport';
import { ValidationErrorTable } from './ValidationErrorTable';

interface ImportValidationSectionProps {
  validationResult: ImportValidateResponse | null;
  showAllErrors: boolean;
  displayedErrors: ValidationErrorDetail[];
  hasUnmappedRequired: boolean;
  hasAnyMapping: boolean;
  isValidating: boolean;
  /** 시트를 바꿔 미리보기를 다시 받는 중이면 검증을 막는다 — 바뀌기 전 시트·매핑으로 검증하지 않게 한다(WD-253) */
  isPreviewing?: boolean;
  onValidate: () => void;
  onShowAllErrors: (show: boolean) => void;
}

export function ImportValidationSection({
  validationResult,
  showAllErrors,
  displayedErrors,
  hasUnmappedRequired,
  hasAnyMapping,
  isValidating,
  isPreviewing = false,
  onValidate,
  onShowAllErrors,
}: ImportValidationSectionProps) {
  // 검증 진행/결과를 스크린리더에 고지할 문구(#330, WCAG SC 4.1.3).
  // 결과 카드 자체가 아니라 항상 마운트된 별도 영역의 텍스트를 갈아끼운다 —
  // live region이 내용과 함께 마운트되면 대부분의 스크린리더가 읽지 않는다.
  const liveMessage = isValidating
    ? '검증 중'
    : !hasAnyMapping
      ? '매핑된 컬럼이 없습니다'
      : validationResult
        ? validationResult.errorRows === 0
          ? `검증 성공, 유효 ${validationResult.validRows.toLocaleString()}행`
          : `검증 오류 발견, 유효 ${validationResult.validRows.toLocaleString()}행, 오류 ${validationResult.errorRows.toLocaleString()}건`
        : '';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">검증</h3>
        {/* 검증 중 잠금은 pending 으로 — disabled 로 잠그면 누른 버튼의 초점이 빠진다. 초점이 남으므로 Enter 자동 반복은 버린다 (WD-2012) */}
        <PendingButton
          variant="outline"
          size="sm"
          pending={isValidating}
          onClick={onValidate}
          onKeyDown={ignoreEnterRepeat}
          disabled={isPreviewing || hasUnmappedRequired || !hasAnyMapping}
        >
          {isValidating ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              검증 중...
            </>
          ) : (
            '검증'
          )}
        </PendingButton>
      </div>

      {/*
       * 사용자가 누른 버튼의 결과 "요약"이므로 진행 중인 낭독을 끊는 assertive(alert) 대신
       * polite(status)로 둔다 — 검증은 제출을 막는 오류가 아니라 임포트 여부 판단 재료다.
       */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="import-validation-status">
        {liveMessage}
      </div>

      {/* 매핑된 컬럼이 0개면 서버 검증 없이도 항상 보이는 경고 — 전부 미매핑 상태로
       * "검증 통과"를 오인하고 임포트를 진행하는 것을 방지한다(#653). */}
      {!hasAnyMapping && (
        <Card className="p-4 space-y-1 border-destructive/50">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-5 w-5 text-destructive flex-shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-medium text-destructive">매핑된 컬럼이 없습니다</p>
              <p className="text-muted-foreground">
                최소 1개 이상의 파일 컬럼을 데이터셋 컬럼에 매핑해야 검증 및 임포트가 가능합니다.
              </p>
            </div>
          </div>
        </Card>
      )}

      {hasAnyMapping && validationResult && (
        <Card className="p-4 space-y-3">
          <div className="flex items-start gap-2">
            {validationResult.errorRows === 0 ? (
              <>
                <CheckCircle2 className="h-5 w-5 text-success flex-shrink-0 mt-0.5" />
                <div className="text-sm">
                  <p className="font-medium text-success">검증 성공</p>
                  <p className="text-muted-foreground">
                    유효 {validationResult.validRows.toLocaleString()}행
                  </p>
                </div>
              </>
            ) : (
              <>
                <AlertTriangle className="h-5 w-5 text-warning flex-shrink-0 mt-0.5" />
                <div className="text-sm">
                  <p className="font-medium text-warning">검증 오류 발견</p>
                  <p className="text-muted-foreground">
                    유효 {validationResult.validRows.toLocaleString()}행 / 오류{' '}
                    <span className="text-destructive font-medium">
                      {validationResult.errorRows.toLocaleString()}건
                    </span>
                  </p>
                </div>
              </>
            )}
          </div>
          {/* 사전 검증은 전량이 아니라 앞부분 샘플만 검사한다. 사용자가 "오류 0 = 전체 안전"으로 오해하지 않게 명시. */}
          <p className="text-sm text-muted-foreground">
            샘플 {validationResult.sampleSize.toLocaleString()}행 검사 결과 · 전체 데이터 검증은 임포트 시 수행됩니다
          </p>
          {/* 소수 칸은 NUMERIC(18,6) 이라 소수점 아래 7자리부터는 반올림해 저장한다. 임포트는 엑셀 계산값을 받으려고 거부하지 않으므로,
              「검증 성공」만 보고 다른 값이 저장된 줄 모르지 않게 미리 알린다(WD-371). */}
          {(validationResult.roundedDecimalValues ?? 0) > 0 && (
            <p className="text-sm text-warning" data-testid="import-decimal-rounding">
              소수점 아래 6자리를 넘는 값 {validationResult.roundedDecimalValues!.toLocaleString()}개는 6자리로 반올림해 저장됩니다
              (예: 1.23456789 → 1.234568)
            </p>
          )}

          {validationResult.errors.length > 0 && (
            <div className="space-y-2">
              <details className="group" open={validationResult.errorRows <= 10}>
                <summary className="text-xs font-medium text-muted-foreground cursor-pointer hover:text-foreground">
                  오류 상세 보기 ({validationResult.errors.length}개)
                </summary>
                <div className="mt-2 rounded-md border">
                  <ValidationErrorTable errors={displayedErrors} />
                </div>
                {validationResult.errors.length > 100 && !showAllErrors && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full mt-2"
                    onClick={() => onShowAllErrors(true)}
                  >
                    전체 오류 보기 ({validationResult.errors.length}개)
                  </Button>
                )}
              </details>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

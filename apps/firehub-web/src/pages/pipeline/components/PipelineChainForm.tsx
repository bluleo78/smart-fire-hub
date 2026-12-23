import { Check, ChevronsUpDown } from 'lucide-react';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAllPipelines } from '@/hooks/queries/usePipelines';
import { keepOpenOnImeEscape } from '@/hooks/useOverlayEscape';
import { cn } from '@/lib/utils';
import type { TriggerCondition } from '@/types/pipeline';

interface PipelineChainFormProps {
  pipelineId: number;
  config: {
    upstreamPipelineId: number | null;
    condition: TriggerCondition;
  };
  onChange: (config: PipelineChainFormProps['config']) => void;
  errors?: Record<string, string>;
}

export default function PipelineChainForm({ pipelineId, config, onChange, errors }: PipelineChainFormProps) {
  const [open, setOpen] = useState(false);
  // 서버 상한(200) 이하 크기로 전 페이지를 모은다 — size=1000 한 번 조회는 400 이라 목록이 항상 비었다 (#737)
  const { data: allPipelines, isLoading, isError } = useAllPipelines();
  // 접근성: 라벨↔컨트롤 연결용 id 접두사 (#432). 추가/수정 다이얼로그 양쪽에서 렌더되므로 useId.
  const baseId = useId();
  const upstreamId = `${baseId}-upstream`;
  const upstreamErrorId = `${baseId}-upstream-error`;
  const conditionLabelId = `${baseId}-condition-label`;

  const pipelines = (allPipelines ?? []).filter((p) => p.id !== pipelineId);
  const selected = pipelines.find((p) => p.id === config.upstreamPipelineId);
  // 저장된 선행 id 가 (다 받은) 목록에 없으면 삭제된 파이프라인이다(WD-218) — 빈 「파이프라인 선택」으로 보이면 저장값이 지워진 id 그대로라는
  // 사실이 가려진다. 로딩·조회 실패 중에는 판단하지 않는다(열 때마다 깜빡이거나 실패를 삭제로 위장하지 않게).
  const missingUpstream =
    !isLoading && !isError && allPipelines !== undefined && config.upstreamPipelineId != null && !selected;

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={upstreamId}>선행 파이프라인</Label>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              id={upstreamId}
              variant="outline"
              role="combobox"
              aria-expanded={open}
              aria-describedby={errors?.upstreamPipelineId ? upstreamErrorId : undefined}
              aria-invalid={!!errors?.upstreamPipelineId}
              className={cn(
                'w-full justify-between font-normal',
                errors?.upstreamPipelineId && 'border-destructive',
              )}
            >
              <span
                className={cn(
                  'truncate',
                  missingUpstream ? 'text-destructive' : !selected && 'text-muted-foreground',
                )}
              >
                {selected
                  ? selected.name
                  : missingUpstream
                    ? `삭제된 파이프라인(ID ${config.upstreamPipelineId})`
                    : '파이프라인 선택'}
              </span>
              <ChevronsUpDown className=" h-4 w-4 shrink-0 opacity-50" />
            </Button>
          </PopoverTrigger>
          {/* WD-1256: 팝업(dialog)·검색 칸 이름 — 칸 라벨 「선행 파이프라인」을 따른다 */}
          <PopoverContent className="w-full p-0" align="start" aria-label="선행 파이프라인 검색" onEscapeKeyDown={keepOpenOnImeEscape}>
            <Command label="선행 파이프라인 검색">
              <CommandInput placeholder="파이프라인 검색..." />
              <CommandList>
                {/*
                  조회 실패·로딩을 "없음"으로 위장하지 않는다 (#737) — 예전에는 400 오류를 빈 목록으로 삼켜
                  파이프라인이 있어도 "찾을 수 없습니다"만 보였다. 목록을 받은 뒤에만 빈 결과 안내를 띄운다.
                */}
                {isError ? (
                  <p role="alert" className="py-6 text-center text-sm text-destructive">
                    파이프라인 목록을 불러오지 못했습니다.
                  </p>
                ) : isLoading ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">파이프라인 목록을 불러오는 중...</p>
                ) : (
                  <CommandEmpty>파이프라인을 찾을 수 없습니다.</CommandEmpty>
                )}
                <CommandGroup>
                  {pipelines.map((p) => (
                    <CommandItem
                      key={p.id}
                      value={p.name}
                      onSelect={() => {
                        onChange({ ...config, upstreamPipelineId: p.id });
                        setOpen(false);
                      }}
                    >
                      <Check
                        className={cn(
                          'h-4 w-4',
                          config.upstreamPipelineId === p.id ? 'opacity-100' : 'opacity-0',
                        )}
                      />
                      {p.name}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {errors?.upstreamPipelineId && (
          <p id={upstreamErrorId} className="text-sm text-destructive">{errors.upstreamPipelineId}</p>
        )}
      </div>

      <div className="space-y-2">
        {/*
          라디오 그룹 전체의 제목이라 대응하는 단일 컨트롤이 없다 — Label 컴포넌트 대신 span 으로 두고
          RadioGroup 에 aria-labelledby 로 연결한다 (#432).
          className 은 shadcn Label 기본 스타일을 그대로 옮겨 시각 결과를 유지한다.
        */}
        <span
          id={conditionLabelId}
          className="flex items-center gap-2 text-sm leading-none font-medium select-none"
        >
          트리거 조건
        </span>
        <RadioGroup
          aria-labelledby={conditionLabelId}
          value={config.condition}
          onValueChange={(val) => onChange({ ...config, condition: val as TriggerCondition })}
        >
          <div className="flex items-center space-x-2">
            <RadioGroupItem value="SUCCESS" id="cond-success" />
            <Label htmlFor="cond-success" className="font-normal">
              성공 시
            </Label>
          </div>
          <div className="flex items-center space-x-2">
            <RadioGroupItem value="FAILURE" id="cond-failure" />
            <Label htmlFor="cond-failure" className="font-normal">
              실패 시
            </Label>
          </div>
          <div className="flex items-center space-x-2">
            <RadioGroupItem value="ANY" id="cond-any" />
            <Label htmlFor="cond-any" className="font-normal">
              항상 (성공/실패 무관)
            </Label>
          </div>
        </RadioGroup>
      </div>
    </div>
  );
}

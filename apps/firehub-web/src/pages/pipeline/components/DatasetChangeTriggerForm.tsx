import { useId, useMemo } from 'react';

import { IntegerTextInput } from '@/components/IntegerTextInput';
import { Label } from '@/components/ui/label';
import { useAllDatasets } from '@/hooks/queries/useDatasets';
import { useIntegerFieldsValidity } from '@/hooks/useIntegerFieldsValidity';

import DatasetCombobox from './DatasetCombobox';

interface DatasetChangeTriggerFormProps {
  config: {
    datasetIds: number[];
    pollingIntervalSeconds: number;
    debounceSeconds: number;
  };
  onChange: (config: DatasetChangeTriggerFormProps['config']) => void;
  errors?: Record<string, string>;
  /** 숫자 칸 중 하나라도 유효하지 않으면(표기 오류) false — 부모가 저장을 막는 데 쓴다 (WD-906 후속) */
  onValidityChange?: (valid: boolean) => void;
}

export default function DatasetChangeTriggerForm({ config, onChange, errors, onValidityChange }: DatasetChangeTriggerFormProps) {
  // 칸별 유효성을 모아 하나라도 무효면 부모에 false 를 알린다 (바뀔 때만)
  const setFieldValid = useIntegerFieldsValidity(onValidityChange);
  // 서버 목록 상한(100)을 넘어도 전부 보이도록 전 페이지를 모은다 (#732)
  const { data: allDatasets } = useAllDatasets();
  // 볼 수 없는 감시 대상(보안 등급)은 목록 로드가 끝난 뒤에만 잠금 칩으로 판정한다(DatasetCombobox).
  const datasetsLoaded = allDatasets !== undefined;
  // 접근성: 라벨↔입력 연결용 id 접두사 (#432). 추가/수정 다이얼로그 양쪽에서 렌더되므로 useId.
  const baseId = useId();
  // DatasetCombobox 는 Popover 트리거 버튼(labelable)에 id 를 심어 라벨과 연결한다.
  const watchDatasetsId = `${baseId}-watch-datasets`;
  const watchDatasetsErrorId = `${baseId}-watch-datasets-error`;
  const pollingId = `${baseId}-polling`;
  const pollingHelpId = `${baseId}-polling-help`;
  const pollingErrorId = `${baseId}-polling-error`;
  const debounceId = `${baseId}-debounce`;
  const debounceHelpId = `${baseId}-debounce-help`;
  const debounceErrorId = `${baseId}-debounce-error`;

  const datasetOptions = useMemo(
    () =>
      allDatasets?.map((d) => ({
        id: d.id,
        name: d.name,
        tableName: d.tableName,
      })) ?? [],
    [allDatasets],
  );

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={watchDatasetsId}>감시 대상 데이터셋</Label>
        <DatasetCombobox
          id={watchDatasetsId}
          mode="multi"
          label="감시 대상 데이터셋"
          datasets={datasetOptions}
          value={config.datasetIds}
          datasetsLoaded={datasetsLoaded}
          // WD-1229: 오류일 때만 트리거 버튼에 aria-invalid·오류 문구를 이어 스크린리더가 읽게 한다
          // (오류가 없으면 속성을 그리지 않는다 — DatasetCombobox 다른 사용처와 같게).
          // 제출 실패 때 첫 [aria-invalid="true"] 칸으로 포커스를 옮기는 WD-1225 동작도 이 칸에 닿는다.
          aria-invalid={errors?.datasetIds ? true : undefined}
          aria-describedby={errors?.datasetIds ? watchDatasetsErrorId : undefined}
          onChange={(datasetIds) => onChange({ ...config, datasetIds })}
        />
        {errors?.datasetIds && (
          <p id={watchDatasetsErrorId} className="text-sm text-destructive">
            {errors.datasetIds}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={pollingId}>폴링 주기 (초)</Label>
        {/* WD-906: type="number" 는 `1e` 를 ""로 보고해 기본값으로 바뀌었다 — 원문을 두는 정수 칸으로 교체 */}
        <IntegerTextInput
          id={pollingId}
          value={config.pollingIntervalSeconds}
          /* 범위 안내와 오류 문구를 함께 연결한다 (오류는 조건부) */
          aria-describedby={
            [pollingHelpId, errors?.pollingIntervalSeconds ? pollingErrorId : null]
              .filter(Boolean)
              .join(' ')
          }
          aria-invalid={!!errors?.pollingIntervalSeconds}
          onValueChange={(n) => onChange({ ...config, pollingIntervalSeconds: n })}
          onValidityChange={(v) => setFieldValid('polling', v)}
        />
        <p id={pollingHelpId} className="text-xs text-muted-foreground">30초 ~ 3600초 (1시간)</p>
        {errors?.pollingIntervalSeconds && (
          <p id={pollingErrorId} className="text-sm text-destructive">{errors.pollingIntervalSeconds}</p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={debounceId}>디바운스 시간 (초)</Label>
        <IntegerTextInput
          id={debounceId}
          value={config.debounceSeconds}
          aria-describedby={
            [debounceHelpId, errors?.debounceSeconds ? debounceErrorId : null]
              .filter(Boolean)
              .join(' ')
          }
          aria-invalid={!!errors?.debounceSeconds}
          onValueChange={(n) => onChange({ ...config, debounceSeconds: n })}
          onValidityChange={(v) => setFieldValid('debounce', v)}
        />
        <p id={debounceHelpId} className="text-xs text-muted-foreground">
          연속 변경 시 지정 시간 내 재트리거를 방지합니다. 0초 ~ 3600초 (1시간)
        </p>
        {errors?.debounceSeconds && (
          <p id={debounceErrorId} className="text-sm text-destructive">{errors.debounceSeconds}</p>
        )}
      </div>
    </div>
  );
}

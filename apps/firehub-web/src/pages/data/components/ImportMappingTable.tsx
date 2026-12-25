import { AlertTriangle, ArrowRight } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { RequiredMark } from '../../../components/RequiredMark';
import { Badge } from '../../../components/ui/badge';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../../components/ui/table';
import type { ColumnMappingDto,ColumnMappingEntry } from '../../../types/dataImport';
import type { DatasetColumnResponse } from '../../../types/dataset';
import { fileColumnLabel, isBlankColumnName, mappingAt } from '../hooks/useImportDialog';

interface ImportMappingTableProps {
  suggestedMappings: ColumnMappingDto[];
  mappings: ColumnMappingEntry[];
  hasUnmappedRequired: boolean;
  hasAnyMapping: boolean;
  unmappedRequired: DatasetColumnResponse[];
  /** index: 파일 열 위치(0부터). 이름이 같은 빈 열이 여럿일 수 있어 이름 대신 위치로 행을 가리킨다 (WD-369) */
  getAvailableDatasetColumns: (index: number) => DatasetColumnResponse[];
  /** 파일 열 위치별로 매핑할 수 없는 빈 이름 열인지 — 그 행의 선택 상자를 잠그고 안내한다 (WD-369) */
  unmappableColumns?: boolean[];
  /** 미리보기 재요청·검증·임포트 요청이 도는 동안 모든 행의 선택 상자를 잠근다 (WD-2012) */
  disabled: boolean;
  onMappingChange: (index: number, datasetColumn: string | null) => void;
}

function getMatchTypeBadge(matchType: string) {
  const variants: Record<string, { variant: 'default' | 'secondary' | 'destructive' | 'outline'; label: string }> = {
    EXACT: { variant: 'default', label: '정확 일치' },
    CASE_INSENSITIVE: { variant: 'secondary', label: '대소문자' },
    DISPLAY_NAME: { variant: 'secondary', label: '표시명' },
    NORMALIZED: { variant: 'secondary', label: '유사' },
    NONE: { variant: 'destructive', label: '미매핑' },
    MANUAL: { variant: 'secondary', label: '직접 선택' },
  };
  const config = variants[matchType] || { variant: 'outline' as const, label: matchType };
  return <Badge variant={config.variant}>{config.label}</Badge>;
}

/**
 * 배지는 서버의 처음 추천이 아니라 지금 고른 매핑 상태를 보여 준다 (WD-1954).
 * 해제하면 미매핑, 추천 컬럼 그대로(또는 다시 고름)면 추천 종류, 다른 컬럼이면 직접 선택.
 * 「직접 선택」은 화면에만 있는 상태라 서버 DTO 타입에는 넣지 않는다.
 */
function currentMatchType(
  suggestion: ColumnMappingDto,
  datasetColumn: string | null,
): ColumnMappingDto['matchType'] | 'MANUAL' {
  if (datasetColumn === null) return 'NONE';
  return datasetColumn === suggestion.datasetColumn ? suggestion.matchType : 'MANUAL';
}

export function ImportMappingTable({
  suggestedMappings,
  mappings,
  hasUnmappedRequired,
  hasAnyMapping,
  unmappedRequired,
  getAvailableDatasetColumns,
  unmappableColumns = [],
  disabled,
  onMappingChange,
}: ImportMappingTableProps) {
  const blankColumnsLocked = unmappableColumns.some(Boolean);
  // 파일 업로드(1단계) → 컬럼 매핑(2단계)은 다이얼로그 내용이 통째로 교체되는데, 포커스는 다이얼로그
  // 컨테이너에 그대로 남아 스크린리더 사용자에게는 아무 일도 없던 것과 구별되지 않는다.
  // 이 표가 마운트되는 시점 = 2단계 진입이므로 새 단계의 제목으로 포커스를 옮겨 맥락을 알린다(#330).
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold" ref={headingRef} tabIndex={-1}>
        컬럼 매핑
      </h3>
      {/* 매핑이 하나도 없으면(#653) 전부 미매핑 상태로 임포트가 진행될 수 있으므로
       * 필수 필드 경고보다 먼저 눈에 띄게 경고한다. 필수 필드가 없는(nullable-only)
       * 데이터셋에서는 hasUnmappedRequired가 항상 false라 이 배너가 유일한 시각 경고다. */}
      {!hasAnyMapping && suggestedMappings.length > 0 && (
        <InlineBanner icon={<AlertTriangle />} title="매핑된 컬럼이 없습니다:">
          <p className="text-xs">최소 1개 이상의 파일 컬럼을 데이터셋 컬럼에 매핑해주세요.</p>
        </InlineBanner>
      )}
      {hasUnmappedRequired && (
        <InlineBanner icon={<AlertTriangle />} title="필수 필드가 매핑되지 않았습니다:">
          <p className="text-xs">
            {unmappedRequired.map((col) => col.displayName || col.columnName).join(', ')}
          </p>
        </InlineBanner>
      )}
      {/* 이름 없는 열이 여럿이면 서버가 어느 열 값인지 구분하지 못하므로 그 열들은 가져오지 않는다고 알린다. 끝 빈 열이 흔한
          엑셀 CSV 에서도 보이므로 경고가 아닌 안내 문구로 쓴다 (WD-369) */}
      {blankColumnsLocked && (
        <p className="text-xs text-muted-foreground">
          이름 없는 열이 여러 개라 그 열들은 가져오지 않습니다. 가져오려면 열 이름을 넣은 뒤 다시 올려 주세요.
        </p>
      )}
      <div className="rounded-md border">
        <Table className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="text-xs px-2 w-[28%]">파일 컬럼</TableHead>
              {/* 화살표 열은 글자가 없어 스크린리더가 "빈 열 머리글"로 읽으므로
                  sr-only 텍스트로 이름을 붙인다(화면은 그대로, WD-1255 관례). */}
              <TableHead className="text-xs w-6 px-0">
                <span className="sr-only">매핑 방향</span>
              </TableHead>
              <TableHead className="text-xs px-2">데이터셋 컬럼</TableHead>
              {/* 가장 넓은 배지(65px)와 좌우 여백 8px 씩이 들어가는 폭 (WD-1954) */}
              <TableHead className="text-xs px-2 w-[84px]">매칭</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {suggestedMappings.map((suggestion, index) => {
              // 매핑 상태는 suggestedMappings 와 같은 순서라 위치로 고른다. 키도 위치로 둬 이름이 같은(빈) 열끼리 겹치지 않게 한다 (WD-369)
              const currentMapping = mappingAt(mappings, index, suggestion.fileColumn);
              const availableColumns = getAvailableDatasetColumns(index);
              const label = fileColumnLabel(suggestion.fileColumn, index);
              const locked = unmappableColumns[index] ?? false;
              return (
                <TableRow key={index}>
                  <TableCell
                    className={`text-xs font-medium px-2 py-1.5 truncate${isBlankColumnName(suggestion.fileColumn) ? ' text-muted-foreground' : ''}`}
                  >
                    {label}
                  </TableCell>
                  {/* 칸 단위로 읽을 때 "빈 칸"이 되지 않도록 아이콘은 숨기고 sr-only 글로 방향을 말한다 (WD-1273 리뷰 후속) */}
                  <TableCell className="px-0 py-1.5">
                    <ArrowRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                    <span className="sr-only">에 매핑</span>
                  </TableCell>
                  <TableCell className="px-2 py-1.5">
                    <Select
                      value={locked ? '__none__' : currentMapping?.datasetColumn || '__none__'}
                      disabled={locked || disabled}
                      onValueChange={(value) => onMappingChange(index, value === '__none__' ? null : value)}
                    >
                      {/*
                       * Radix Select은 role/aria-expanded는 붙여주지만 접근 가능한 이름은 만들지 않는다.
                       * 이름이 없으면 스크린리더에 "현재 선택된 값"만 읽혀 어느 파일 컬럼의 매핑인지 알 수 없다 —
                       * 표 셀의 인접성은 프로그램적 연결이 아니므로 파일 컬럼명을 이름에 담는다(#331, WCAG SC 4.1.2).
                       */}
                      <SelectTrigger
                        size="sm"
                        className="text-xs w-full"
                        aria-label={`${label} 컬럼을 매핑할 데이터셋 컬럼`}
                        title={locked ? '이름 없는 열이 여러 개라 가져올 수 없습니다' : undefined}
                      >
                        <SelectValue placeholder="매핑 안 함" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">매핑 안 함</SelectItem>
                        {availableColumns.map((col) => (
                          <SelectItem
                            key={col.id}
                            value={col.columnName}
                            /* NOT NULL 컬럼 표시 — 별표는 장식(aria-hidden)이라 읽히지 않으므로 옵션의 aria-label 로 「(필수)」 를 전한다(WD-964).
                               sr-only 글자를 ItemText 안에 두면 고른 뒤 SelectValue(trigger)에도 따라붙으므로 라벨로만 전한다. */
                            {...(col.isNullable
                              ? {}
                              : {
                                  'aria-label': `${col.displayName || col.columnName} (필수)`,
                                  // Radix 가 기본으로 다는 aria-labelledby(ItemText)가 aria-label 보다 우선하므로 걷어낸다
                                  'aria-labelledby': undefined,
                                })}
                          >
                            {col.displayName || col.columnName}
                            {!col.isNullable && <RequiredMark className="text-destructive ml-1" />}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell className="px-2 py-1.5">
                    {getMatchTypeBadge(currentMatchType(suggestion, currentMapping?.datasetColumn ?? null))}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

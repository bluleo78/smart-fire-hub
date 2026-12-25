import { AlertTriangle } from 'lucide-react';
import { type Ref, useId } from 'react';

import type { SectionType,TemplateSection } from '@/api/proactive';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { linkedAriaProps } from '@/components/ui/form-field-aria';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  findUnsupportedValueWords,
  formatUnsupportedValueHint,
  REPORT_NUMBER_SOURCE_GUIDE,
} from '@/lib/report-instruction-hints';
import { getSectionTypeDef, isBlankSectionLabel, isValidSectionKey, SECTION_TYPES, sectionText } from '@/lib/template-section-types';

import { rowIdOf } from '../hooks/sectionRowId';

const TEMPLATE_VARIABLES = [
  { key: 'date', label: '실행 일시' },
  { key: 'jobName', label: '작업 이름' },
  { key: 'author', label: '작성자' },
  { key: 'templateName', label: '템플릿 이름' },
  { key: 'period', label: '분석 기간' },
];

interface SectionPropertyEditorProps {
  section: TemplateSection | null;
  onUpdate: (patch: Partial<TemplateSection>) => void;
  /** Label 칸 — 저장이 빈 이름으로 막히면 페이지가 여기로 초점을 옮긴다(WD-1992) */
  labelInputRef?: Ref<HTMLInputElement>;
  /** Key 칸 — 저장이 key 오류로 막히면 페이지가 여기로 초점을 옮긴다(WD-1992 리뷰 후속) */
  keyInputRef?: Ref<HTMLInputElement>;
  /** 이 섹션의 key 를 다른 섹션도 쓰는가 — 트리 전체를 봐야 알 수 있어 페이지가 정해 넘긴다 */
  isDuplicateKey?: boolean;
}

export function SectionPropertyEditor({
  section,
  onUpdate,
  labelInputRef,
  keyInputRef,
  isDuplicateKey = false,
}: SectionPropertyEditorProps) {
  // 접근성: 라벨↔입력 연결용 id 접두사 (#432).
  // 훅 규칙상 아래 early return 보다 반드시 위에서 호출해야 한다.
  const baseId = useId();

  if (!section) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-16 text-muted-foreground text-sm">
          <p>섹션을 선택하세요</p>
        </CardContent>
      </Card>
    );
  }

  const typeDef = getSectionTypeDef(section.type);
  const isStatic = section.static || section.type === 'divider';
  const isGroup = section.type === 'group';
  const isDivider = section.type === 'divider';

  // key 오류 문구 — 저장 검사와 같은 판정을 쓴다. 형식이 틀리면 형식부터, 맞으면 겹침을 알린다(WD-1992 리뷰 후속)
  const keyError = !isValidSectionKey(section.key)
    ? '영문 소문자, 숫자, 밑줄만 사용 가능'
    : isDuplicateKey
      ? '다른 섹션과 겹치는 Key입니다.'
      : null;

  // 이름이 비면(공백만 포함) 옆 Key 칸처럼 틀린 동안 늘 칸 아래에 알린다 — 저장 검사와 같은 판정(WD-1992)
  const isBlankLabel = isBlankSectionLabel(section.label);

  // 지시가 데이터에 없는 값을 요구할 때의 주의 문구 — 낱말·이유는 report-instruction-hints 참고 (WD-774).
  // 저장을 막는 검증이 아니라 가벼운 주의라 폼 검증과 엮지 않는다. 낱말이 없으면 빈 문자열이다.
  const unsupportedHint = formatUnsupportedValueHint(findUnsupportedValueWords(sectionText(section.instruction)));
  // 도움말 → 수치 출처 안내 → 주의(보일 때만) 순으로 지시 칸에 잇는다 — FormField 와 같은 규칙(WD-660)
  const instructionAria = linkedAriaProps(
    {
      desc: `${baseId}-instruction-guide`,
      hint: unsupportedHint ? `${baseId}-instruction-unsupported` : undefined,
    },
    { 'aria-describedby': `${baseId}-instruction-help` },
  );

  return (
    <Card>
      <CardContent className="pt-6 space-y-6">
        {/* Section key display */}
        <div className="font-mono text-xs text-muted-foreground">key: {sectionText(section.key)}</div>

        {/* Label + Key fields */}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-label`} className="text-sm font-medium">Label</Label>
            <Input
              id={`${baseId}-label`}
              ref={labelInputRef}
              // JSON 에서 온 섹션은 label 이 없을 수 있다 — undefined 면 비제어 칸이 돼 앞서 고른 섹션의 이름이 남는다(WD-1992)
              value={sectionText(section.label)}
              onChange={(e) => onUpdate({ label: e.target.value })}
              aria-invalid={isBlankLabel}
              aria-describedby={isBlankLabel ? `${baseId}-label-error` : undefined}
            />
            {isBlankLabel && (
              <p id={`${baseId}-label-error`} className="text-sm text-destructive">이름(label)을 입력하세요.</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-key`} className="text-sm font-medium">Key</Label>
            {/* key 오류(형식·겹침) 문구를 aria-describedby/aria-invalid 로 입력에 연결한다 (§J) */}
            <Input
              id={`${baseId}-key`}
              ref={keyInputRef}
              // label 과 같은 이유로 key 가 없거나 문자열이 아닌 섹션도 제어 칸으로 둔다
              value={sectionText(section.key)}
              onChange={(e) => onUpdate({ key: e.target.value })}
              className="font-mono"
              aria-invalid={!!keyError}
              aria-describedby={keyError ? `${baseId}-key-error` : undefined}
            />
            {keyError && (
              <p id={`${baseId}-key-error`} className="text-sm text-destructive">{keyError}</p>
            )}
          </div>
        </div>

        {/* Divider: minimal */}
        {isDivider && (
          <p className="text-xs text-muted-foreground">구분선은 섹션 간 시각적 구분을 위해 사용됩니다.</p>
        )}

        {/* Type + Required (non-divider, non-static) */}
        {!isDivider && !isStatic && !isGroup && (
          <>
            <div className="grid grid-cols-2 gap-3 items-end">
              <div className="space-y-1.5">
                <Label htmlFor={`${baseId}-type`} className="text-sm font-medium">타입</Label>
                <Select
                  value={section.type}
                  onValueChange={(value) => onUpdate({ type: value as SectionType })}
                >
                  {/* shadcn Select 는 루트가 아니라 SelectTrigger 가 실제 포커스 대상이라 id 를 여기 건다 */}
                  <SelectTrigger id={`${baseId}-type`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SECTION_TYPES
                      .filter(t => t.type !== 'group' && t.type !== 'divider')
                      .map(t => (
                        <SelectItem key={t.type} value={t.type}>
                          <t.icon aria-hidden="true" /> {t.label}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2 pb-1">
                {/* aria-label 은 유지한다 — 접근 가능한 이름을 '필수 항목'으로 고정해 기존 계약을 지키고,
                    htmlFor/id 는 라벨 클릭으로 토글되도록 하는 용도다 (#432) */}
                <Switch
                  id={`${baseId}-required`}
                  checked={section.required !== false}
                  onCheckedChange={(checked) => onUpdate({ required: checked })}
                  aria-label="필수 항목"
                />
                <Label htmlFor={`${baseId}-required`} className="text-sm">필수</Label>
              </div>
            </div>
          </>
        )}

        <Separator />

        {/* AI Instruction (non-divider, non-static) */}
        {!isDivider && !isStatic && (
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-instruction`} className="text-sm font-medium">AI 지시 (Instruction)</Label>
            <Textarea
              id={`${baseId}-instruction`}
              value={sectionText(section.instruction)}
              onChange={(e) => onUpdate({ instruction: e.target.value || undefined })}
              placeholder="이 섹션에서 AI가 분석할 내용을 지시하세요..."
              rows={4}
              className="resize-none"
              {...instructionAria}
            />
            {/* 도움말 문구 — aria-describedby 로 Textarea 에 연결 (§J) */}
            <p id={`${baseId}-instruction-help`} className="text-xs text-muted-foreground">
              이 지시는 AI 프롬프트에 포함되어 섹션 내용 생성을 안내합니다.
            </p>
            {/* 수치 출처 안내 — 리포트 수치는 조회(SQL) 결과에서만 오므로, 지시를 쓰기 전에 늘 보이게 둔다 (WD-774) */}
            <p id={`${baseId}-instruction-guide`} className="text-xs text-muted-foreground">
              {REPORT_NUMBER_SOURCE_GUIDE}
            </p>
            {/* 주의 문구 자리 — 라이브 영역을 늘 마운트해 두어 입력 중 주의가 생기거나 바뀔 때 읽히게 하고,
                key 로 섹션을 바꿀 때만 새로 마운트해 이미 저장돼 있던 주의를 「변경」으로 읽지 않게 한다 (WD-774).
                섹션 key 는 겹칠 수 있어(#361) 행 id 로 가른다 — key 가 같은 두 행 사이를 옮겨도 새로 마운트된다 (WD-1265) */}
            <div key={rowIdOf(section)} role="status" aria-live="polite">
              {unsupportedHint && (
                <p
                  id={`${baseId}-instruction-unsupported`}
                  data-testid="instruction-unsupported-hint"
                  className="flex items-start gap-1.5 text-xs text-warning"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0">{unsupportedHint}</span>
                </p>
              )}
            </div>
          </div>
        )}

        {/* Static content editor */}
        {isStatic && !isDivider && (
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-content`} className="text-sm font-medium">고정 텍스트</Label>
            <Textarea
              id={`${baseId}-content`}
              value={section.content ?? ''}
              onChange={(e) => onUpdate({ content: e.target.value || undefined })}
              placeholder="고정 텍스트를 입력하세요. 변수를 사용할 수 있습니다."
              rows={4}
              className="resize-none"
            />
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">사용 가능한 변수</p>
              <div className="flex flex-wrap gap-1">
                {TEMPLATE_VARIABLES.map(v => (
                  <Button
                    key={v.key}
                    variant="ghost"
                    size="sm"
                    className="px-2 text-xs font-mono"
                    onClick={() => {
                      const current = section.content ?? '';
                      onUpdate({ content: current + `{{${v.key}}}` });
                    }}
                    title={v.label}
                  >
                    {`{{${v.key}}}`}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Description (non-divider) */}
        {!isDivider && !isGroup && !isStatic && (
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-description`} className="text-sm font-medium">UI 설명 (Description)</Label>
            <Input
              id={`${baseId}-description`}
              value={section.description ?? ''}
              onChange={(e) => onUpdate({ description: e.target.value || undefined })}
              placeholder="편집 화면에서 보이는 도움말 (AI에게 전달되지 않음)"
            />
          </div>
        )}

        {/* Type guide (non-divider, non-static, non-group) */}
        {!isDivider && !isStatic && !isGroup && typeDef && (
          <div className="space-y-1.5">
            {/* 아래는 입력이 아니라 정적 안내 블록이므로 label 이 아니라 span 이다 (#432) */}
            <span className="block text-sm leading-none font-medium">타입 가이드</span>
            <div className="bg-muted rounded-md p-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-medium" style={{ color: 'var(--primary)' }}>
                <typeDef.icon aria-hidden="true" className="size-3.5" /> {typeDef.label}
              </span>
              {' — '}
              {typeDef.description}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

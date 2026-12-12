import type { ChannelConfigValues, ProactiveJobFormValues } from '@/lib/validations/proactive-job';

/**
 * 상세 폼의 기본값을 만든다(새 작업이면 빈 값, 기존 작업이면 저장된 config 를 폼 모양으로 보정). 페이지 파일은 컴포넌트만 내보내야 해서
 * (react-refresh) 시험에서 직접 부를 수 있게 따로 둔다.
 */
export function buildDefaultValues(job?: {
  name: string;
  prompt: string;
  templateId: number | null;
  cronExpression: string | null;
  timezone: string;
  triggerType?: string;
  config: Record<string, unknown>;
}): ProactiveJobFormValues {
  if (!job) {
    return {
      name: '',
      prompt: '',
      templateId: null,
      cronExpression: '0 9 * * *',
      timezone: 'Asia/Seoul',
      triggerType: 'SCHEDULE',
      config: { channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }] },
    };
  }

  // Normalize config.channels to new format
  const rawChannels = Array.isArray(job.config?.channels) ? job.config.channels : [];
  const channels = rawChannels.map((ch) => {
    if (typeof ch === 'string') {
      return { type: ch as ChannelConfigValues['type'], recipientUserIds: [], recipientEmails: [] };
    }
    const c = ch as { type?: string; recipientUserIds?: number[]; recipientEmails?: string[] };
    // WD-994: 받은 객체를 통째로 펼쳐 화면이 모르는 키(웹훅 url·secret, attachPdf 등)를 잃지 않게 한다 —
    // 스키마가 passthrough 라 저장 때 그대로 나간다. 배열 필드와 type 만 보정한다.
    return {
      ...(ch as Record<string, unknown>),
      type: (c.type ?? 'CHAT') as ChannelConfigValues['type'],
      recipientUserIds: c.recipientUserIds ?? [],
      recipientEmails: c.recipientEmails ?? [],
    } as ChannelConfigValues;
  });

  // Normalize anomaly config
  const rawAnomaly = job.config?.anomaly as Record<string, unknown> | undefined;
  const anomaly = rawAnomaly
    ? {
        // WD-1475: enabled 키 없음은 서버가 트리거 유형(ANOMALY·BOTH)만으로 계속 폴링하므로 폼도 유형을 따라 채운다(false 로 저장되면 폴링이 꺼진다).
        enabled:
          (rawAnomaly.enabled as boolean | undefined) ??
          (job.triggerType === 'ANOMALY' || job.triggerType === 'BOTH'),
        metrics: Array.isArray(rawAnomaly.metrics) ? rawAnomaly.metrics : [],
        sensitivity: ((rawAnomaly.sensitivity as string) ?? 'medium') as 'low' | 'medium' | 'high',
        cooldownMinutes: (rawAnomaly.cooldownMinutes as number) ?? 30,
      }
    : undefined;

  return {
    name: job.name,
    prompt: job.prompt,
    templateId: job.templateId ?? null,
    cronExpression: job.cronExpression ?? '',
    timezone: job.timezone ?? 'Asia/Seoul',
    triggerType: (job.triggerType as 'SCHEDULE' | 'ANOMALY' | 'BOTH') ?? 'SCHEDULE',
    config: { channels, anomaly },
  };
}

import type { ChannelConfigValues, ProactiveJobFormValues } from '@/lib/validations/proactive-job';

import { resolveChannelList } from './default-channels';

/** 폴링 주기를 정하지 않은 메트릭의 주기(초) — 서버 MetricPollerService 가 키 없음을 300초로 폴링하는 것과 같은 값이다. */
export const DEFAULT_POLLING_INTERVAL_SECONDS = 300;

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

  // 저장된 config.channels 를 새 형식(객체 목록)으로 보정한다 — 옛 형식(문자열 목록)도 읽는다.
  // WD-1485: 채널이 없음·null·빈 목록이면 서버가 채팅으로 보내므로 읽기 보기(개요 탭)와 같이 채팅을 채운다 —
  // 비워 두면 편집을 눌렀을 때 아무 채널도 체크되지 않아 보이는 것과 다르고, 그대로 저장하면 기본값이 사라진다.
  const rawChannels = resolveChannelList(job.config).channels;
  const normalized = rawChannels.map((ch) => {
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

  // WD-1488: 편집기는 채팅을 항상 켜 보이므로(해제 불가) 폼 값에도 채팅이 항상 들어 있어야 저장 값과 어긋나지 않는다.
  // 채팅이 하나도 없으면 맨 앞에 더하고, 이미 있으면(옛 문자열 형식 포함 — 위에서 정규화됨) 순서·수신자를 그대로 둬 중복을 막는다.
  const channels = normalized.some((c) => c.type === 'CHAT')
    ? normalized
    : [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] } as ChannelConfigValues, ...normalized];

  // 이상 탐지 설정을 폼 모양으로 보정한다
  const rawAnomaly = job.config?.anomaly as Record<string, unknown> | undefined;
  const isAnomalyTrigger = job.triggerType === 'ANOMALY' || job.triggerType === 'BOTH';
  // WD-1475: config.anomaly 가 아예 없어도 트리거가 ANOMALY·BOTH 면 기본 설정(켜짐)을 채운다 — 비워 두면 폼이 anomaly 를 저장하지 않아
  // 서버가 그 작업을 폴링하지 않는 채로 화면만 켜진 것처럼 보이기 때문이다.
  const anomaly =
    rawAnomaly || isAnomalyTrigger
      ? {
          // enabled 키 없음은 서버가 트리거 유형(ANOMALY·BOTH)만으로 계속 폴링하므로 폼도 유형을 따라 채운다(false 로 저장되면 폴링이 꺼진다).
          enabled: (rawAnomaly?.enabled as boolean | undefined) ?? isAnomalyTrigger,
          // 폴링 주기가 없는 옛 메트릭은 서버 기본값으로 채운다 — 비워 두면 스키마가 저장을 막는데, 이상 탐지가 꺼져 있으면 칸이 없어
          // 이유 없이 저장 버튼만 꺼져 보인다(WD-2097 리뷰 후속).
          metrics: (Array.isArray(rawAnomaly?.metrics) ? rawAnomaly.metrics : []).map((metric) => ({
            ...metric,
            pollingInterval: metric?.pollingInterval ?? DEFAULT_POLLING_INTERVAL_SECONDS,
          })),
          sensitivity: ((rawAnomaly?.sensitivity as string) ?? 'medium') as 'low' | 'medium' | 'high',
          cooldownMinutes: (rawAnomaly?.cooldownMinutes as number) ?? 30,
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

/**
 * WD-1475: 상세 폼의 anomaly.enabled 기본값 — 키가 없는 기존 설정을 폼이 false 로 채워 저장하면 서버 폴러(명시적 false 만 건너뜀)가
 * 그 작업의 이상 탐지를 조용히 끈다. 트리거 유형이 ANOMALY·BOTH 이면 키 없음은 켜짐으로 채운다.
 */
import { describe, expect, it } from 'vitest';

import { buildDefaultValues } from './buildDefaultValues';

const job = (triggerType: string, anomaly: Record<string, unknown>) => ({
  name: 'n',
  prompt: 'p',
  templateId: null,
  cronExpression: null,
  timezone: 'Asia/Seoul',
  triggerType,
  config: { channels: ['CHAT'], anomaly },
});

describe('buildDefaultValues anomaly.enabled', () => {
  it.each([
    ['ANOMALY', true],
    ['BOTH', true],
    ['SCHEDULE', false],
  ])('키가 없고 트리거가 %s 면 enabled=%s 로 채운다', (triggerType, expected) => {
    expect(buildDefaultValues(job(triggerType, { metrics: [] })).config.anomaly?.enabled).toBe(expected);
  });

  it.each([
    ['ANOMALY', true],
    ['BOTH', true],
    ['SCHEDULE', false],
  ])('anomaly 객체가 없고 트리거가 %s 면 기본 설정을 채운다(%s)', (triggerType, filled) => {
    const values = buildDefaultValues({ ...job(triggerType, {}), config: { channels: ['CHAT'] } });
    expect(values.config.anomaly !== undefined).toBe(filled);
    if (filled) {
      expect(values.config.anomaly).toMatchObject({ enabled: true, metrics: [], sensitivity: 'medium', cooldownMinutes: 30 });
    }
  });

  it('명시된 false 는 트리거와 상관없이 그대로 둔다', () => {
    expect(buildDefaultValues(job('ANOMALY', { enabled: false, metrics: [] })).config.anomaly?.enabled).toBe(false);
  });
});

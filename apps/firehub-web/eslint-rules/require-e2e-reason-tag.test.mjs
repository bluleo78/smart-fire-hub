// E2E 판정 태그 규칙 시험(WD-1429) — vitest 의 src/** 범위 밖이라 node:test + ESLint RuleTester 로 돌린다.
// 실행: node --test eslint-rules/require-e2e-reason-tag.test.mjs
import { describe, it } from 'node:test'

import { RuleTester } from 'eslint'

import rule from './require-e2e-reason-tag.js'

// RuleTester 가 node:test 의 describe/it 을 쓰도록 꽂는다.
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
})

const filename = '/r/e2e/pages/a.spec.ts'
const options = [{ baseline: {}, root: '/r' }]

tester.run('require-e2e-reason-tag', rule, {
  valid: [
    { filename, options, code: "test('x @wiring', async () => {})" },
    { filename, options, code: "test('x', { tag: '@layout' }, async () => {})" },
    { filename, options, code: "test('x', { tag: ['@smoke','@flow'] }, fn => {})" },
    { filename, options, code: "test.describe('g', { tag: '@input' }, () => { test('x', () => {}) })" },
    // 리터럴이 아닌 태그는 확인할 수 없어 단 것으로 본다.
    { filename, options, code: "test('x', { tag: SOME_CONST }, () => {})" },
    // test.step 은 대상이 아니다.
    { filename, options, code: "test.step('s', () => {})" },
    // 기준선 허용 범위 안(키는 root 기준 상대 경로).
    { filename, options: [{ baseline: { 'e2e/pages/a.spec.ts': 1 }, root: '/r' }], code: "test('x', () => {})" },
  ],
  invalid: [
    { filename, options, code: "test('x', () => {})", errors: 1 },
    { filename, options, code: "test('x', { tag: '@smoke' }, () => {})", errors: 1 },
    // 기준선(1)을 넘으면 파일의 태그 없는 테스트 전부를 보고한다.
    {
      filename,
      options: [{ baseline: { 'e2e/pages/a.spec.ts': 1 }, root: '/r' }],
      code: "test('x', () => {}); test('y', () => {})",
      errors: 2,
    },
    // 키 계산이 root 기준인지 확인 — 하위 앱 경로여도 'e2e/pages/a.spec.ts' 로 조회된다.
    {
      filename: '/r/apps/x/e2e/pages/a.spec.ts',
      options: [{ baseline: { 'e2e/pages/a.spec.ts': 0 }, root: '/r/apps/x' }],
      code: "test('x', () => {})",
      errors: 1,
    },
    // 기준선보다 줄었는데 기준선을 낮추지 않으면 오류 — 남은 여유로 새 태그 없는 테스트가 몰래 들어오지 않게(WD-1429 리뷰).
    {
      filename,
      options: [{ baseline: { 'e2e/pages/a.spec.ts': 2 }, root: '/r' }],
      code: "test('x', () => {})",
      errors: [{ messageId: 'stale' }],
    },
  ],
})

// E2E 태그 기준선 스크립트 시험(WD-1429) — 파싱 실패 파일을 조용히 빠뜨린 채 기준선을 만들지 않는지 본다.
// 임시 루트(--root)에 e2e/ 를 만들어 스크립트를 자식 프로세스로 돌린다. 임시 루트엔 eslint.config.js 가 없다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'e2e-tag-baseline.mjs')
const tmps = []

// 임시 루트를 만들고 e2e/ 아래에 파일을 쓴다 — 끝에서 모두 지운다.
function makeRoot(files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-tag-baseline-'))
  tmps.push(tmp)
  fs.mkdirSync(path.join(tmp, 'e2e'))
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(tmp, 'e2e', name), body)
  return tmp
}

function run(tmp, ...extra) {
  return spawnSync(process.execPath, [script, '--root', tmp, ...extra], { encoding: 'utf8' })
}

after(() => {
  for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
})

test('fatal 파일이 있으면 쓰기 모드는 exit 1·기준선 파일을 만들지 않는다', () => {
  const tmp = makeRoot({ 'broken.spec.ts': "test('a', () => {" })
  const r = run(tmp)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /E2E 파일 파싱 실패/)
  assert.match(r.stderr, /e2e\/broken\.spec\.ts/)
  assert.equal(fs.existsSync(path.join(tmp, 'e2e/untagged-baseline.json')), false)
})

test('fatal 파일이 있으면 --check 도 exit 1·기준선을 바꾸지 않는다', () => {
  const tmp = makeRoot({ 'broken.spec.ts': "test('a', () => {" })
  const baseline = path.join(tmp, 'e2e/untagged-baseline.json')
  fs.writeFileSync(baseline, '{}\n')
  const r = run(tmp, '--check')
  assert.equal(r.status, 1)
  assert.equal(fs.readFileSync(baseline, 'utf8'), '{}\n')
})

test('fatal 이 없으면 태그 없는 수를 기준선에 쓴다', () => {
  const tmp = makeRoot({ 'ok.spec.ts': "import { test } from '@playwright/test'\ntest('a', async () => {})\n" })
  const r = run(tmp)
  assert.equal(r.status, 0, r.stderr)
  const written = JSON.parse(fs.readFileSync(path.join(tmp, 'e2e/untagged-baseline.json'), 'utf8'))
  assert.deepEqual(written, { 'e2e/ok.spec.ts': 1 })
})

test('지워진 spec 의 키가 기준선에 남아 있으면 --check 가 exit 1·그 키를 「파일 없음」으로 알린다', () => {
  const tmp = makeRoot({ 'ok.spec.ts': "import { test } from '@playwright/test'\ntest('a', { tag: '@input' }, async () => {})\n" })
  fs.writeFileSync(path.join(tmp, 'e2e/untagged-baseline.json'), JSON.stringify({ 'e2e/gone.spec.ts': 3 }, null, 2) + '\n')
  const r = run(tmp, '--check')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /e2e\/gone\.spec\.ts: 기준선 3 → 지금 0 \(파일 없음\)/)
})

test('기준선과 같으면 --check 가 exit 0', () => {
  const tmp = makeRoot({ 'ok.spec.ts': "import { test } from '@playwright/test'\ntest('a', async () => {})\n" })
  fs.writeFileSync(path.join(tmp, 'e2e/untagged-baseline.json'), JSON.stringify({ 'e2e/ok.spec.ts': 1 }, null, 2) + '\n')
  const r = run(tmp, '--check')
  assert.equal(r.status, 0, r.stderr)
})

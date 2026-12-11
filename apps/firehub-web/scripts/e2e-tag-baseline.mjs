// E2E 판정 태그 기준선 갱신(WD-1429) — 파일별 「태그 없는 테스트 수」를 e2e/untagged-baseline.json 에 다시 쓴다.
// 이관으로 태그를 달거나 테스트를 옮긴 뒤 실행해 기준선을 낮춘다. 기준선을 올리는 데 쓰지 않는다(새 테스트엔 태그를 단다).
// 사용: apps/firehub-web 에서 `pnpm e2e:tag-baseline` (--check: 쓰지 않고 지금 수와 기준선이 다르면 exit 1)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'

import rule, { baselineKey, E2E_FILES } from '../eslint-rules/require-e2e-reason-tag.js'

// --root <경로>: 그 폴더를 루트로 쓴다(시험용 임시 루트). 없으면 스크립트 폴더의 부모.
const rootArgIdx = process.argv.indexOf('--root')
const customRoot = rootArgIdx >= 0
const root = customRoot ? path.resolve(process.argv[rootArgIdx + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const baselinePath = path.join(root, 'e2e/untagged-baseline.json')

// 기준선 없이(모두 0건 허용) 규칙만 돌려 파일별 위반 수를 센다. 파일 범위는 eslint.config.js 의 규칙 블록과 같다.
// --root 일 때는 임시 루트에 eslint.config.js 가 없으므로 설정 파일 탐색을 끄고 파서·플러그인을 직접 넣는다.
// 기본 실행은 지금처럼 eslint.config.js 를 쓴다(플러그인 이름 e2e·파서가 그대로라 결과가 바뀌지 않는다).
const eslint = new ESLint({
  cwd: root,
  ...(customRoot ? { overrideConfigFile: true } : {}),
  overrideConfig: {
    files: [E2E_FILES],
    ...(customRoot ? { languageOptions: { parser: tseslint.parser }, plugins: { e2e: { rules: { 'require-reason-tag': rule } } } } : {}),
    rules: { 'e2e/require-reason-tag': ['error', { baseline: {}, root }] },
  },
})
const results = await eslint.lintFiles(['e2e/**/*.ts'])

// 파싱 실패(fatal) 파일은 규칙이 돌지 않아 위반 0건으로 조용히 빠진다 — 기준선이 틀어지므로 쓰기·비교 전에 막는다.
const fatals = results.flatMap((r) => r.messages.filter((m) => m.fatal === true).map((m) => `  ${baselineKey(root, r.filePath)} ${m.line}:${m.column} ${m.message}`))
if (fatals.length) {
  console.error(['E2E 파일 파싱 실패 — 기준선을 만들 수 없습니다:', ...fatals].join('\n'))
  process.exit(1)
}
const counts = {}
for (const r of results) {
  const n = r.messages.filter((m) => m.ruleId === 'e2e/require-reason-tag').length
  if (n) counts[baselineKey(root, r.filePath)] = n
}
const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
const total = Object.values(sorted).reduce((a, b) => a + b, 0)
const next = JSON.stringify(sorted, null, 2) + '\n'

if (process.argv.includes('--check')) {
  const savedText = fs.readFileSync(baselinePath, 'utf8')
  if (savedText === next) {
    console.log(`기준선 일치 — 태그 없는 E2E ${total}건`)
    process.exit(0)
  }
  // 다른 키를 이름으로 알린다 — 특히 지워지거나 이름이 바뀐 spec 의 키는 lint 가 보지 않아,
  // 남겨 두면 같은 경로에 새로 생긴 파일이 그만큼 태그 없이 통과한다(WD-1429 리뷰 후속).
  const saved = JSON.parse(savedText)
  const diffs = [...new Set([...Object.keys(saved), ...Object.keys(sorted)])]
    .filter((k) => saved[k] !== sorted[k])
    .sort()
    .map((k) => `  ${k}: 기준선 ${saved[k] ?? 0} → 지금 ${sorted[k] ?? 0}${fs.existsSync(path.join(root, k)) ? '' : ' (파일 없음)'}`)
  console.error(['기준선이 지금과 다릅니다 — pnpm e2e:tag-baseline 으로 갱신하세요:', ...diffs].join('\n'))
  process.exit(1)
}
fs.writeFileSync(baselinePath, next)
console.log(`e2e/untagged-baseline.json 갱신 — ${Object.keys(sorted).length}개 파일, 태그 없는 E2E ${total}건`)

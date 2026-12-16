// @vitest-environment node
/**
 * 운영 빌드 청크 회귀 테스트 (WD-1279).
 *
 * 무엇을: 실제 vite 운영 빌드를 한 번 돌려, 첫 진입(index.html)이 무거운 라이브러리 청크
 *         (vendor-xyflow·vendor-markdown·vendor-codemirror·vendor-maplibre)를 preload·정적 import 하지 않는지,
 *         React 본체가 vendor-react 에 있는지 검증한다.
 * 왜: React 계열을 vendor-react 로 고정하지 않으면 React 가 라이브러리 청크 안에 들어가, 진입이 그 청크들을
 *     정적으로 import 했다. 청크 관계는 빌드 manifest(진입의 정적 import 그래프)로 본다 — 압축된 코드 문자열에 기대지 않게.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'

import { PROSE_SIBLING_TARGETS } from './vite-plugins/prose-sibling-selectors'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** 운영 빌드 한 번 — 수십 초까지 걸릴 수 있다 */
const BUILD_TIMEOUT = 180_000
/** 첫 진입에 실리면 안 되는 라이브러리 청크 */
const HEAVY_CHUNKS = ['vendor-xyflow', 'vendor-markdown', 'vendor-codemirror', 'vendor-maplibre']

/** vite manifest 의 한 항목 — 쓰는 필드만 */
interface ManifestChunk {
  file: string
  imports?: string[]
}

interface BuildResult {
  indexHtml: string
  /** 진입에서 정적 import 로 닿는 모든 청크 파일(assets/…) */
  entryStaticFiles: string[]
  /** 이름이 prefix 로 시작하는 .js 청크 파일명(없으면 undefined) */
  chunk(prefix: string): string | undefined
  /** assets 아래 .css 파일명 전부 */
  cssFiles: string[]
  read(name: string): string
}

let outDir: string | undefined
let savedE2E: string | undefined
let savedNodeEnv: string | undefined
let cached: Promise<BuildResult> | undefined

/** 진입부터 manifest 의 imports(정적 import)를 따라가 닿는 청크 파일을 모은다 */
function collectStaticFiles(manifest: Record<string, ManifestChunk>, entryKey: string): string[] {
  const seen = new Set<string>()
  const stack = [entryKey]
  while (stack.length > 0) {
    const key = stack.pop()!
    if (seen.has(key)) continue
    seen.add(key)
    stack.push(...(manifest[key]?.imports ?? []))
  }
  return [...seen].map((key) => manifest[key].file)
}

/** 한 번만 빌드해 결과를 캐시한다(빌드가 수 초 걸리므로 it 들이 공유). */
function buildOnce(): Promise<BuildResult> {
  if (!cached) {
    cached = (async () => {
      // E2E 플래그가 켜져 있으면 운영 빌드와 달라지므로 끈다(afterAll 에서 되돌린다)
      savedE2E = process.env.E2E
      delete process.env.E2E
      // vitest 는 NODE_ENV=test 를 켠다 — 운영 빌드와 같은 결과(React 운영 번들 선택 등)를 보려고 production 으로 둔다
      savedNodeEnv = process.env.NODE_ENV
      process.env.NODE_ENV = 'production'
      outDir = mkdtempSync(path.join(tmpdir(), 'firehub-web-build-'))
      const dir = outDir
      await build({
        configFile: path.join(APP_ROOT, 'vite.config.ts'),
        root: APP_ROOT,
        mode: 'production',
        logLevel: 'silent',
        build: { outDir: dir, emptyOutDir: true, manifest: true },
      })
      const indexHtml = readFileSync(path.join(dir, 'index.html'), 'utf8')
      const manifest = JSON.parse(readFileSync(path.join(dir, '.vite', 'manifest.json'), 'utf8')) as Record<
        string,
        ManifestChunk
      >
      const assets = readdirSync(path.join(dir, 'assets'))
      return {
        indexHtml,
        entryStaticFiles: collectStaticFiles(manifest, 'index.html'),
        chunk: (prefix: string) => assets.find((a) => a.startsWith(`${prefix}-`) && a.endsWith('.js')),
        cssFiles: assets.filter((a) => a.endsWith('.css')),
        read: (name: string) => readFileSync(path.join(dir, 'assets', name), 'utf8'),
      }
    })()
  }
  return cached
}

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true })
  if (savedE2E !== undefined) process.env.E2E = savedE2E
  // 빌드 전 값으로 되돌린다(원래 없었으면 지운다)
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = savedNodeEnv
})

describe('운영 빌드 vendor 청크', { timeout: BUILD_TIMEOUT }, () => {
  // 알림 패널(react-markdown·ReportModal)이 정적 import 되거나 React 가 라이브러리 청크에 묶이면 여기서 깨진다
  it.each(HEAVY_CHUNKS)('%s 는 첫 진입에서 정적 import·preload 되지 않는다', async (name) => {
    const { indexHtml, entryStaticFiles } = await buildOnce()
    expect(entryStaticFiles.filter((f) => path.basename(f).startsWith(`${name}-`))).toEqual([])
    expect(indexHtml).not.toMatch(new RegExp(`modulepreload[^>]*${name}-`))
  })

  it('React 본체는 vendor-react 청크에 있고 첫 진입이 그 청크를 받는다', async () => {
    const { indexHtml, entryStaticFiles, chunk, read } = await buildOnce()
    const react = chunk('vendor-react')
    expect(react).toBeDefined()
    expect(entryStaticFiles).toContain(`assets/${react}`)
    expect(indexHtml).toMatch(new RegExp(`modulepreload[^>]*${react}`))
    expect(read(react!)).toContain('react.transitional.element')
    const xyflow = chunk('vendor-xyflow')
    expect(xyflow).toBeDefined()
    expect(read(xyflow!)).not.toContain('react.transitional.element')
  })

  // WD-1561: prose-sibling-selectors 플러그인이 운영 CSS 의 typography 형제 규칙(:where(h2 + *))을
  // :where(h2 + :where(p,blockquote,…)) 꼴(블록 태그 목록)로 바꿨는지 실제 산출물로 지킨다 — typography 버전이 올라 선택자 꼴이 바뀌거나
  // 플러그인 순서가 바뀌어 조용히 빠지면(대화상자 열기 때 body 전체 형제 무효화가 되살아남) 여기서 깨진다.
  it('운영 CSS 의 typography 형제 규칙은 대상을 블록 태그 목록으로 좁힌다 (WD-1561·WD-1594)', async () => {
    const { cssFiles, read } = await buildOnce()
    const css = cssFiles.map((f) => read(f)).join('\n')
    expect(css).toMatch(new RegExp(String.raw`\.prose :where\(h2 ?\+ ?:where\(${PROSE_SIBLING_TARGETS}\)\)`))
    expect(css).not.toContain(':not(body')
    expect(css).not.toMatch(/\.prose(?:-[\w-]+)? :where\([^()]*\+ ?\*\)/)
  })

  it('라이브러리 청크는 계속 만들어진다(쓰는 화면에서 받는다)', async () => {
    const { chunk } = await buildOnce()
    for (const name of HEAVY_CHUNKS) expect(chunk(name), name).toBeDefined()
  })
})

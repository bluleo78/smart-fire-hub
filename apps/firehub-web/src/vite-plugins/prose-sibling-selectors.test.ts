import { describe, expect, it, vi } from 'vitest'

import { PROSE_SIBLING_TARGETS, proseSiblingSelectorsPlugin, rewriteProseSiblingSelectors } from './prose-sibling-selectors'

// WD-1561·WD-1594: typography 형제 규칙 대상 바꾸기 시험
const W = `:where(${PROSE_SIBLING_TARGETS})`

describe('rewriteProseSiblingSelectors', () => {
  it('대상 태그 목록은 정해진 순서·값이다 (div 제외)', () => {
    expect(PROSE_SIBLING_TARGETS).toBe('p,blockquote,h1,h2,h3,h4,h5,h6,img,picture,video,figure,ol,ul,dl,hr,table,pre,details')
  })

  it('공백 있는 원본 꼴을 바꾼다', () => {
    expect(
      rewriteProseSiblingSelectors('.prose :where(h2 + *):not(:where([class~="not-prose"], [class~="not-prose"] *))'),
    ).toBe(`.prose :where(h2 + ${W}):not(:where([class~="not-prose"], [class~="not-prose"] *))`)
  })

  it('압축 산출 꼴은 공백 없이 바꾼다', () => {
    expect(rewriteProseSiblingSelectors('.prose :where(hr+*):not(:where([class~=not-prose] *))')).toBe(
      `.prose :where(hr+${W}):not(:where([class~=not-prose] *))`,
    )
  })

  it('형제 규칙이 아닌 것과 :where 밖 유틸리티는 그대로 둔다', () => {
    const css = '.a + .b{x:1}.\\[\\&\\+\\*\\]\\:h-7 + *{y:2}'
    expect(rewriteProseSiblingSelectors(css)).toBe(css)
  })

  it('크기 변형(.prose-sm 등)도 바꾼다', () => {
    expect(rewriteProseSiblingSelectors('.prose-sm :where(h3+*){a:b}')).toBe(`.prose-sm :where(h3+${W}){a:b}`)
  })

  it('.prose 밖의 :where(… + *) 규칙은 그대로 둔다 (뜻 보존 논리가 .prose 에서만 성립)', () => {
    const css = ':where(#root + *){a:b}.x :where(.portal-anchor+*){c:d}'
    expect(rewriteProseSiblingSelectors(css)).toBe(css)
  })

  it('결과에 body 와 대상 * 가 남지 않는다', () => {
    const out = rewriteProseSiblingSelectors('.prose :where(h2 + *){a:b}.prose :where(h3+*){a:b}')
    expect(out).not.toContain('body')
    expect(out).not.toMatch(/\+ ?\*\)/)
  })

  it('두 번 적용해도 같다', () => {
    const once = rewriteProseSiblingSelectors('.prose :where(h2 + *){a:b}.prose :where(h3+*){a:b}')
    expect(rewriteProseSiblingSelectors(once)).toBe(once)
  })
})

describe('proseSiblingSelectorsPlugin', () => {
  it('generateBundle 은 해시 전에 안 바뀐 prose 형제 규칙이 남으면 빌드를 멈춘다', () => {
    const plugin = proseSiblingSelectorsPlugin()
    const error = vi.fn()
    const hook = plugin.generateBundle as (this: unknown, o: unknown, b: unknown) => void
    // 이미 바뀐 CSS·관계없는 CSS·JS 는 조용히 넘긴다
    hook.call({ error }, {}, {
      'a.css': { type: 'asset', source: `.prose :where(h2 + ${W}){a:b}` },
      'b.css': { type: 'asset', source: '.x{a:b}' },
      'a.js': { type: 'chunk', code: '.prose :where(h2 + *)' },
    })
    expect(error).not.toHaveBeenCalled()
    // transform 을 못 탄 CSS 는 오류
    hook.call({ error }, {}, { 'c.css': { type: 'asset', source: '.prose :where(h2 + *){a:b}' } })
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0][0]).toContain('c.css')
  })

  it('transform 훅은 css id(쿼리 포함)만 바꾸고 .ts id 는 그대로 둔다 (해시 전 적용)', () => {
    const plugin = proseSiblingSelectorsPlugin()
    const hook = plugin.transform as (this: unknown, code: string, id: string) => { code: string } | null
    const css = '.prose :where(h2 + *){a:b}'
    expect(hook.call({}, css, '/src/index.css')?.code).toBe(`.prose :where(h2 + ${W}){a:b}`)
    expect(hook.call({}, css, '/src/index.css?direct')?.code).toBe(`.prose :where(h2 + ${W}){a:b}`)
    expect(hook.call({}, css, '/src/a.ts')).toBeNull()
    expect(hook.call({}, '.a{b:c}', '/src/index.css')).toBeNull()
  })
})

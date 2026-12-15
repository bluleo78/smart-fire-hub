import { describe, expect, it } from 'vitest'

import { proseSiblingSelectorsPlugin, rewriteProseSiblingSelectors } from './prose-sibling-selectors'

// WD-1561: typography 형제 규칙 대상 바꾸기 시험
describe('rewriteProseSiblingSelectors', () => {
  it('공백 있는 원본 꼴을 바꾼다', () => {
    expect(
      rewriteProseSiblingSelectors('.prose :where(h2 + *):not(:where([class~="not-prose"], [class~="not-prose"] *))'),
    ).toBe('.prose :where(h2 + :not(body > *)):not(:where([class~="not-prose"], [class~="not-prose"] *))')
  })

  it('압축 산출 꼴은 공백 없이 바꾼다', () => {
    expect(rewriteProseSiblingSelectors('.prose :where(hr+*):not(:where([class~=not-prose] *))')).toBe(
      '.prose :where(hr+:not(body>*)):not(:where([class~=not-prose] *))',
    )
  })

  it('형제 규칙이 아닌 것과 :where 밖 유틸리티는 그대로 둔다', () => {
    const css = '.a + .b{x:1}.\\[\\&\\+\\*\\]\\:h-7 + *{y:2}'
    expect(rewriteProseSiblingSelectors(css)).toBe(css)
  })

  it('크기 변형(.prose-sm 등)도 바꾼다', () => {
    expect(rewriteProseSiblingSelectors('.prose-sm :where(h3+*){a:b}')).toBe('.prose-sm :where(h3+:not(body>*)){a:b}')
  })

  it('.prose 밖의 :where(… + *) 규칙은 그대로 둔다 (뜻 보존 논리가 .prose 에서만 성립)', () => {
    const css = ':where(#root + *){a:b}.x :where(.portal-anchor+*){c:d}'
    expect(rewriteProseSiblingSelectors(css)).toBe(css)
  })

  it('두 번 적용해도 같다', () => {
    const once = rewriteProseSiblingSelectors('.prose :where(h2 + *){a:b}.prose :where(h3+*){a:b}')
    expect(rewriteProseSiblingSelectors(once)).toBe(once)
  })
})

describe('proseSiblingSelectorsPlugin', () => {
  it('generateBundle 에서 css asset 만 바꾼다', () => {
    const plugin = proseSiblingSelectorsPlugin()
    const bundle: Record<string, unknown> = {
      'a.css': { type: 'asset', source: '.prose :where(h2 + *){a:b}' },
      'a.js': { type: 'chunk', code: '+ *)' },
    }
    const hook = plugin.generateBundle as (o: unknown, b: unknown) => void
    hook.call({}, {}, bundle)
    expect((bundle['a.css'] as { source: string }).source).toBe('.prose :where(h2 + :not(body > *)){a:b}')
    expect((bundle['a.js'] as { code: string }).code).toBe('+ *)')
  })
})

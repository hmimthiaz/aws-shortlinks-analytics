import { describe, expect, it } from 'vitest'
import { NEUTRAL_SITE } from '../config/site-load.js'
import { gitLogArgs, pageLastmod } from '../lib/site/lastmod.js'

const stub = () => '2026-12-04'

describe('pageLastmod', () => {
  it('gives every page the template date when the content file is older', () => {
    const out = pageLastmod({ ...NEUTRAL_SITE, updatedAt: '2026-12-01' }, stub)
    expect(Object.keys(out)).toEqual(['/', '/about', '/contact', '/terms', '/privacy'])
    expect(Object.values(out)).toEqual(Array(5).fill('2026-12-04'))
  })

  it('uses the newer content date for / and /about only', () => {
    const out = pageLastmod({ ...NEUTRAL_SITE, updatedAt: '2026-12-10' }, stub)
    expect(out).toEqual({
      '/': '2026-12-10',
      '/about': '2026-12-10',
      '/contact': '2026-12-04',
      '/terms': '2026-12-04',
      '/privacy': '2026-12-04',
    })
  })

  it('is empty without git dates or a content date', () => {
    expect(pageLastmod(NEUTRAL_SITE, () => undefined)).toEqual({})
  })

  it('falls back to the content date for / and /about when git has none', () => {
    const out = pageLastmod({ ...NEUTRAL_SITE, updatedAt: '2026-12-10' }, () => undefined)
    expect(out).toEqual({ '/': '2026-12-10', '/about': '2026-12-10' })
  })
})

describe('gitLogArgs', () => {
  it('passes the template, section code and shared CSS as pathspecs', () => {
    expect(gitLogArgs('about.html')).toEqual([
      'log',
      '-1',
      '--format=%cs',
      '--',
      'site/about.html',
      'lib/site',
      'site/site.css',
    ])
  })
})

import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) }
})

const APP_CSS = fileURLToPath(new URL('../app/app.css', import.meta.url))

describe('compileTailwindCss', () => {
  // The memo is module-level, so each test loads a fresh module to start cold.
  let compileTailwindCss: (inputPath: string) => string

  beforeEach(async () => {
    vi.resetModules()
    vi.mocked(execFileSync).mockClear()
    ;({ compileTailwindCss } = await import('../lib/tailwind.js'))
  })

  it('compiles app/app.css to a Tailwind string', () => {
    const css = compileTailwindCss(APP_CSS)
    expect(css.startsWith('/*! tailwindcss')).toBe(true)
  })

  it('returns the identical string from the memo without running the CLI again', () => {
    const first = compileTailwindCss(APP_CSS)
    expect(vi.mocked(execFileSync)).toHaveBeenCalledTimes(1)

    const start = performance.now()
    const second = compileTailwindCss(APP_CSS)
    const elapsed = performance.now() - start

    expect(second).toBe(first)
    expect(vi.mocked(execFileSync)).toHaveBeenCalledTimes(1)
    expect(elapsed).toBeLessThan(50)
  })
})

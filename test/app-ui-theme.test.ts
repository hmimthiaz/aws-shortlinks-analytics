import { describe, expect, it, vi } from 'vitest'
import { applyAppearance, readAppearance, saveAppearance, themeFor } from '../app/src/ui/theme.js'

const throwing = () => {
  throw new Error('denied')
}

describe('readAppearance', () => {
  it('reads stored values and defaults to system', () => {
    expect(readAppearance({ getItem: () => null })).toBe('system')
    expect(readAppearance({ getItem: () => 'light' })).toBe('light')
    expect(readAppearance({ getItem: () => 'dark' })).toBe('dark')
    expect(readAppearance({ getItem: () => 'blue' })).toBe('system')
    expect(readAppearance({ getItem: throwing })).toBe('system')
  })
})

describe('saveAppearance', () => {
  it('removes the key for system and stores light or dark', () => {
    const storage = { setItem: vi.fn(), removeItem: vi.fn() }
    saveAppearance(storage, 'system')
    expect(storage.removeItem).toHaveBeenCalledWith('theme')
    saveAppearance(storage, 'dark')
    expect(storage.setItem).toHaveBeenCalledWith('theme', 'dark')
  })

  it('does not throw when storage throws', () => {
    expect(() => saveAppearance({ setItem: throwing, removeItem: throwing }, 'dark')).not.toThrow()
    expect(() =>
      saveAppearance({ setItem: throwing, removeItem: throwing }, 'system'),
    ).not.toThrow()
  })
})

describe('themeFor', () => {
  it('maps appearance to a theme', () => {
    expect(themeFor('light')).toBe('nord')
    expect(themeFor('dark')).toBe('halloween')
    expect(themeFor('system')).toBeUndefined()
  })
})

describe('applyAppearance', () => {
  it('sets data-theme for light and dark, removes it for system', () => {
    const root = { setAttribute: vi.fn(), removeAttribute: vi.fn() }
    applyAppearance(root, 'light')
    expect(root.setAttribute).toHaveBeenCalledWith('data-theme', 'nord')
    applyAppearance(root, 'dark')
    expect(root.setAttribute).toHaveBeenCalledWith('data-theme', 'halloween')
    applyAppearance(root, 'system')
    expect(root.removeAttribute).toHaveBeenCalledWith('data-theme')
  })
})

import { describe, expect, it, vi } from 'vitest'
import {
  applyAppearance,
  browserStorage,
  readAppearance,
  saveAppearance,
  THEME_KEY,
  themeFor,
} from '../app/src/ui/theme.js'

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
    expect(themeFor('light')).toBe('dxb-light')
    expect(themeFor('dark')).toBe('dxb-dark')
    expect(themeFor('system')).toBeUndefined()
  })
})

describe('applyAppearance', () => {
  it('sets data-theme for light and dark, removes it for system', () => {
    const root = { setAttribute: vi.fn(), removeAttribute: vi.fn() }
    applyAppearance(root, 'light')
    expect(root.setAttribute).toHaveBeenCalledWith('data-theme', 'dxb-light')
    applyAppearance(root, 'dark')
    expect(root.setAttribute).toHaveBeenCalledWith('data-theme', 'dxb-dark')
    applyAppearance(root, 'system')
    expect(root.removeAttribute).toHaveBeenCalledWith('data-theme')
  })
})

describe('browserStorage', () => {
  it('falls back to no storage when reading localStorage throws', () => {
    const storage = browserStorage(() => {
      throw new Error('SecurityError')
    })
    expect(storage.getItem(THEME_KEY)).toBeNull()
    expect(() => storage.setItem(THEME_KEY, 'dark')).not.toThrow()
    expect(readAppearance(storage)).toBe('system')
  })
})

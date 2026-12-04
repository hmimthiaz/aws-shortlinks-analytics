export type Appearance = 'system' | 'light' | 'dark'

export const THEME_KEY = 'theme'

export function readAppearance(storage: Pick<Storage, 'getItem'>): Appearance {
  try {
    const stored = storage.getItem(THEME_KEY)
    return stored === 'light' || stored === 'dark' ? stored : 'system'
  } catch {
    return 'system'
  }
}

export function saveAppearance(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  value: Appearance,
): void {
  try {
    if (value === 'system') storage.removeItem(THEME_KEY)
    else storage.setItem(THEME_KEY, value)
  } catch {
    // Storage is unavailable (private mode): the choice only lasts for this page.
  }
}

export function themeFor(value: Appearance): 'dxb-light' | 'dxb-dark' | undefined {
  if (value === 'light') return 'dxb-light'
  if (value === 'dark') return 'dxb-dark'
  return undefined
}

export function applyAppearance(
  root: Pick<Element, 'setAttribute' | 'removeAttribute'>,
  value: Appearance,
): void {
  const theme = themeFor(value)
  if (theme) root.setAttribute('data-theme', theme)
  else root.removeAttribute('data-theme')
}

const NO_STORAGE: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
}

// Reading the localStorage global itself throws where the browser blocks storage.
export function browserStorage(
  read: () => Storage = () => globalThis.localStorage,
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  try {
    return read()
  } catch {
    return NO_STORAGE
  }
}

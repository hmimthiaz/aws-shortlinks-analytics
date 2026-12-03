export const SEARCH_MIN_CHARS = 2
export const SEARCH_MAX_CHARS = 100

export function searchText(...parts: (string | undefined)[]): string {
  return parts
    .map((part) => part?.trim().toLowerCase())
    .filter((part): part is string => part !== undefined && part !== '')
    .join(' ')
}

export function nameSearchOf(name: string | undefined): string | undefined {
  const normalised = searchText(name)
  return normalised === '' ? undefined : normalised
}

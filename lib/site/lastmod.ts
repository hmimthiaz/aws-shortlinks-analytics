import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { LoadedSite } from '../../config/site-load.js'
import { sitePages } from '../../src/shared/site-pages.js'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DATED_PATHS = new Set(['/', '/about'])

export function gitLogArgs(file: string): string[] {
  return ['log', '-1', '--format=%cs', '--', `site/${file}`, 'lib/site', 'site/site.css']
}

function gitDate(file: string): string | undefined {
  try {
    const out = execFileSync('git', gitLogArgs(file), { encoding: 'utf8', cwd: REPO_ROOT }).trim()
    return out === '' ? undefined : out
  } catch {
    return undefined
  }
}

export function pageLastmod(
  site: LoadedSite,
  options: { mcpPublished: boolean },
  run: (file: string) => string | undefined = gitDate,
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const { path, file } of sitePages(options)) {
    const git = run(file)
    const content = DATED_PATHS.has(path) ? site.updatedAt : undefined
    const date =
      git !== undefined && content !== undefined && content > git ? content : (git ?? content)
    if (date !== undefined) result[path] = date
  }
  return result
}

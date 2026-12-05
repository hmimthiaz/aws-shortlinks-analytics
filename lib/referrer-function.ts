import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { markdownPath, siteRoutes, type RouteOptions } from '../src/shared/site-pages.js'

const FILE = 'referrer-host.js'
const PLACEHOLDER = /^var MARKDOWN_PATHS = \{\}$/m

export function referrerFunctionCode(o: RouteOptions): string {
  const source = readFileSync(
    fileURLToPath(new URL(`./cloudfront-functions/${FILE}`, import.meta.url)),
    'utf8',
  )
  if (!PLACEHOLDER.test(source)) {
    throw new Error(`${FILE} is missing the line: var MARKDOWN_PATHS = {}`)
  }
  const paths = Object.fromEntries(
    siteRoutes(o)
      .filter((route) => route.kind === 'page')
      .map((route) => [route.path, markdownPath(route.path)]),
  )
  return source.replace(PLACEHOLDER, () => `var MARKDOWN_PATHS = ${JSON.stringify(paths)}`)
}

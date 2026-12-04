import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const compiled = new Map<string, string>()

export function compileTailwindCss(inputPath: string): string {
  const key = `${inputPath}:${statSync(inputPath).mtimeMs}`
  const hit = compiled.get(key)
  if (hit !== undefined) return hit
  const require = createRequire(import.meta.url)
  const manifestPath = require.resolve('@tailwindcss/cli/package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    bin: string | Record<string, string>
  }
  const binEntry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.tailwindcss
  if (!binEntry) throw new Error('@tailwindcss/cli has no tailwindcss bin')
  const bin = path.join(path.dirname(manifestPath), binEntry)
  const css = execFileSync(process.execPath, [bin, '--input', inputPath, '--minify'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  compiled.set(key, css)
  return css
}

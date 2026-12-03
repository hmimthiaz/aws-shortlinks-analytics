import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

export function buildAppPages(domain: string): Map<string, string> {
  const result = buildSync({
    entryPoints: [fileURLToPath(new URL('../app/src/main.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    outfile: 'app.js',
  })
  const js = result.outputFiles[0]?.text ?? ''
  const html = readFileSync(fileURLToPath(new URL('../app/index.html', import.meta.url)), 'utf8')
  const css = compileAppCss(fileURLToPath(new URL('../app/app.css', import.meta.url)))
  return new Map([
    ['index.html', html.replaceAll('{{SITE_NAME}}', domain)],
    ['app.css', css],
    ['app.js', js],
  ])
}

function compileAppCss(inputPath: string): string {
  const require = createRequire(import.meta.url)
  const manifestPath = require.resolve('@tailwindcss/cli/package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    bin: string | Record<string, string>
  }
  const binEntry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.tailwindcss
  if (!binEntry) throw new Error('@tailwindcss/cli has no tailwindcss bin')
  const bin = path.join(path.dirname(manifestPath), binEntry)
  return execFileSync(process.execPath, [bin, '--input', inputPath, '--minify'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

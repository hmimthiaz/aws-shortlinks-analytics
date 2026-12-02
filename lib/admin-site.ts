import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

export const ADMIN_DIR = fileURLToPath(new URL('../admin', import.meta.url))

export function buildAdminSite(domain: string): Map<string, string> {
  const result = buildSync({
    entryPoints: [fileURLToPath(new URL('../admin/src/main.ts', import.meta.url))],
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
  const html = readFileSync(fileURLToPath(new URL('../admin/index.html', import.meta.url)), 'utf8')
  const css = readFileSync(fileURLToPath(new URL('../admin/app.css', import.meta.url)), 'utf8')
  return new Map([
    ['index.html', html.replaceAll('{{SITE_NAME}}', domain)],
    ['app.css', css],
    ['app.js', js],
  ])
}

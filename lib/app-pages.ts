import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { compileTailwindCss } from './tailwind.js'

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
  const css = compileTailwindCss(fileURLToPath(new URL('../app/app.css', import.meta.url)))
  const favicon = readFileSync(new URL('../site/assets/brand/favicon.svg', import.meta.url), 'utf8')
  return new Map([
    ['index.html', html.replaceAll('{{SITE_NAME}}', domain)],
    ['app.css', css],
    ['app.js', js],
    ['favicon.svg', favicon],
  ])
}

export function appBinaryFiles(): Map<string, Buffer> {
  const brand = (name: string): Buffer =>
    readFileSync(new URL(`../site/assets/brand/${name}`, import.meta.url))
  return new Map([
    ['favicon.ico', brand('favicon.ico')],
    ['apple-touch-icon.png', brand('apple-touch-icon.png')],
  ])
}

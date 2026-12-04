import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { compileTailwindCss } from './tailwind.js'

function brandFile(name: string): Buffer {
  return readFileSync(new URL(`../site/assets/brand/${name}`, import.meta.url))
}

function bundle(entry: string, format: 'esm' | 'iife'): string {
  const result = buildSync({
    entryPoints: [fileURLToPath(new URL(`../app/src/${entry}`, import.meta.url))],
    bundle: true,
    write: false,
    format,
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    outfile: 'out.js',
  })
  return result.outputFiles[0]?.text ?? ''
}

export function buildAppPages(domain: string): Map<string, string> {
  const js = bundle('main.ts', 'esm')
  const html = readFileSync(fileURLToPath(new URL('../app/index.html', import.meta.url)), 'utf8')
  const css = compileTailwindCss(fileURLToPath(new URL('../app/app.css', import.meta.url)))
  const favicon = brandFile('favicon.svg').toString('utf8')
  return new Map([
    ['index.html', html.replaceAll('{{SITE_NAME}}', domain)],
    ['app.css', css],
    ['app.js', js],
    ['theme.js', bundle('theme-boot.ts', 'iife')],
    ['favicon.svg', favicon],
  ])
}

export function appBinaryFiles(): Map<string, Buffer> {
  return new Map([
    ['favicon.ico', brandFile('favicon.ico')],
    ['apple-touch-icon.png', brandFile('apple-touch-icon.png')],
    [
      'fonts/inter-latin.woff2',
      readFileSync(new URL('../site/assets/fonts/inter-latin.woff2', import.meta.url)),
    ],
  ])
}

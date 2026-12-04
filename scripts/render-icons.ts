import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { icons } from 'lucide'

const BRAND_DIR = 'site/assets/brand'
const ICO_SIZES = [16, 32, 48] as const
const SOURCE_SIZES = [16, 32, 48, 180, 192, 512] as const

type IconNode = readonly (readonly [string, Record<string, string | number>])[]

function renderNode(nodes: IconNode): string {
  return nodes
    .map(([tag, attrs]) => {
      const list = Object.entries(attrs)
        .map(([key, value]) => `${key}="${value}"`)
        .join(' ')
      return `<${tag} ${list}/>`
    })
    .join('')
}

export function logoSvg(opts: { size: number; radius: number; inset: number }): string {
  const { size, radius, inset } = opts
  const scale = (size - 2 * inset) / 24
  const mark = renderNode(icons.Link2 as unknown as IconNode)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" rx="${radius}" fill="#0a0a0a"/>` +
    `<g transform="translate(${inset} ${inset}) scale(${scale})" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">${mark}</g>` +
    `</svg>\n`
  )
}

export function packIco(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  const entries = Buffer.alloc(16 * images.length)
  let offset = header.length + entries.length
  images.forEach(({ size, png }, i) => {
    const at = i * 16
    const dimension = size >= 256 ? 0 : size
    entries.writeUInt8(dimension, at)
    entries.writeUInt8(dimension, at + 1)
    entries.writeUInt8(0, at + 2)
    entries.writeUInt8(0, at + 3)
    entries.writeUInt16LE(1, at + 4)
    entries.writeUInt16LE(32, at + 6)
    entries.writeUInt32LE(png.length, at + 8)
    entries.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([header, entries, ...images.map((image) => image.png)])
}

function writeSvgs(outDir: string): void {
  writeFileSync(join(BRAND_DIR, 'favicon.svg'), logoSvg({ size: 32, radius: 8, inset: 8 }))
  for (const size of SOURCE_SIZES) {
    writeFileSync(
      join(outDir, `icon-${size}.svg`),
      logoSvg({ size, radius: 0, inset: Math.round(size * 0.22) }),
    )
  }
  writeFileSync(
    join(outDir, 'icon-maskable-512.svg'),
    logoSvg({ size: 512, radius: 0, inset: Math.round(512 * 0.3) }),
  )
}

function writeIco(dir: string): void {
  const images = ICO_SIZES.map((size) => ({ size, png: readFileSync(join(dir, `${size}.png`)) }))
  writeFileSync(join(BRAND_DIR, 'favicon.ico'), packIco(images))
}

function main(): void {
  const [mode, dir] = process.argv.slice(2)
  if (!dir) throw new Error('Usage: icons <svg|ico> <dir>')
  if (mode === 'svg') writeSvgs(dir)
  else if (mode === 'ico') writeIco(dir)
  else throw new Error('Usage: icons <svg|ico> <dir>')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}

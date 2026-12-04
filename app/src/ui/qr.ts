import {
  QR_QUIET,
  QR_SVG_SIZE,
  qrDarkPath,
  qrMatrix,
  qrSvgText,
  qrUrl,
} from '../../../src/shared/qr.js'
import { h } from '../dom.js'
import { openDialog } from './dialog.js'
import { icon } from './icons.js'
import { toast } from './toast.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
const PNG_TARGET = 1000
const SCREEN_SIZE = 224

export function qrSvg(matrix: boolean[][], size: number, label: string): SVGSVGElement {
  const total = matrix.length + QR_QUIET * 2
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${total} ${total}`)
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('shape-rendering', 'crispEdges')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', label)
  const bg = document.createElementNS(SVG_NS, 'rect')
  bg.setAttribute('width', String(total))
  bg.setAttribute('height', String(total))
  bg.setAttribute('fill', '#fff')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('fill', '#000')
  path.setAttribute('d', qrDarkPath(matrix))
  svg.append(bg, path)
  return svg
}

export function qrPngScale(moduleCount: number): number {
  return Math.ceil(PNG_TARGET / (moduleCount + QR_QUIET * 2))
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = h('a', { href: url, download: filename })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function pngBlob(matrix: boolean[][]): Promise<Blob | null> {
  const scale = qrPngScale(matrix.length)
  const px = (matrix.length + QR_QUIET * 2) * scale
  const canvas = document.createElement('canvas')
  canvas.width = px
  canvas.height = px
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.resolve(null)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, px, px)
  ctx.fillStyle = '#000'
  matrix.forEach((cells, r) =>
    cells.forEach((dark, c) => {
      if (dark) ctx.fillRect((c + QR_QUIET) * scale, (r + QR_QUIET) * scale, scale, scale)
    }),
  )
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}

export function openQrDialog(domain: string, code: string): void {
  const shortLink = `${domain}/${code}`
  const url = qrUrl(domain, code)
  const matrix = qrMatrix(url)
  const base = `${domain}-${code}`

  const png = h(
    'button',
    { type: 'button', class: 'btn btn-sm btn-primary' },
    icon('download'),
    'PNG',
  )
  png.addEventListener('click', () => {
    void pngBlob(matrix).then((blob) => {
      if (blob) download(blob, `${base}.png`)
      else toast('Could not create the PNG', 'error')
    })
  })
  const svg = h('button', { type: 'button', class: 'btn btn-sm' }, 'SVG')
  svg.addEventListener('click', () => {
    download(new Blob([qrSvgText(matrix, QR_SVG_SIZE)], { type: 'image/svg+xml' }), `${base}.svg`)
  })
  const copy = h('button', { type: 'button', class: 'btn btn-sm' }, icon('copy'), 'Copy link')
  copy.addEventListener('click', () => {
    navigator.clipboard.writeText(url).then(
      () => toast('Copied', 'success'),
      () => toast('Could not copy the link', 'error'),
    )
  })

  openDialog([
    h('h3', { class: 'font-semibold text-base' }, 'QR code'),
    h(
      'p',
      { class: 'text-xs text-base-content/60 mt-1' },
      'Scanning it opens the short link, so scans count as clicks.',
    ),
    h(
      'div',
      { class: 'inline-block bg-white p-2 rounded-box border border-base-300 mt-4' },
      qrSvg(matrix, SCREEN_SIZE, `QR code for ${shortLink}`),
    ),
    h('div', { class: 'mono font-medium mt-3' }, shortLink),
    h('div', { class: 'flex flex-wrap gap-2 mt-3' }, png, svg, copy),
    h(
      'p',
      { class: 'text-[11px] text-base-content/50 mt-3' },
      'PNG is about 1,000 px, sharp enough for print. SVG scales to any size.',
    ),
    h(
      'div',
      { class: 'modal-action mt-2' },
      h('button', { type: 'button', class: 'btn btn-sm btn-ghost', 'data-cancel': '' }, 'Close'),
    ),
  ])
}

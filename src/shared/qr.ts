import qrcode from 'qrcode-generator'

export const QR_QUIET = 4
export const QR_SVG_SIZE = 1024
const SVG_NS = 'http://www.w3.org/2000/svg'

export function qrUrl(domain: string, code: string): string {
  return `https://${domain}/${encodeURIComponent(code)}`
}

export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const count = qr.getModuleCount()
  return Array.from({ length: count }, (_, row) =>
    Array.from({ length: count }, (_, col) => qr.isDark(row, col)),
  )
}

export function qrDarkPath(matrix: boolean[][]): string {
  let d = ''
  matrix.forEach((cells, r) =>
    cells.forEach((dark, c) => {
      if (dark) d += `M${c + QR_QUIET} ${r + QR_QUIET}h1v1h-1z`
    }),
  )
  return d
}

export function qrSvgText(matrix: boolean[][], size: number): string {
  const total = matrix.length + QR_QUIET * 2
  return (
    `<svg xmlns="${SVG_NS}" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="#fff"/>` +
    `<path fill="#000" d="${qrDarkPath(matrix)}"/></svg>`
  )
}

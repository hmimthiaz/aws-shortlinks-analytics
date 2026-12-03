import { readFileSync } from 'node:fs'
import { icons } from 'lucide'
import type { SocialNetwork } from '../../config/site-schema.js'

export const SOCIAL_LABELS: Record<SocialNetwork, string> = {
  linkedin: 'LinkedIn',
  github: 'GitHub',
  x: 'X',
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
  threads: 'Threads',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
  medium: 'Medium',
  website: 'Website',
}

const vendorFile = (path: string): string =>
  readFileSync(new URL(`../../vendor/${path}`, import.meta.url), 'utf8')

const escapeAttr = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

const pascalName = (name: string): string =>
  name
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')

type LucideNode = [string, Record<string, string | number>][]

export function lucideIcon(name: string, className = 'size-4'): string {
  const node = (icons as Record<string, LucideNode | undefined>)[pascalName(name)]
  if (!node) throw new Error(`Unknown icon: ${name}`)
  const children = node
    .map(([tag, attrs]) => {
      const rendered = Object.entries(attrs)
        .map(([key, value]) => `${key}="${escapeAttr(String(value))}"`)
        .join(' ')
      return `<${tag} ${rendered}/>`
    })
    .join('')
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${escapeAttr(className)}" aria-hidden="true">${children}</svg>`
}

export function fillIcons(html: string): string {
  return html.replace(
    /\{\{ICON:([a-z0-9-]+)(?:\|([^}]+))?\}\}/g,
    (_match, name: string, classes?: string) => lucideIcon(name, classes),
  )
}

const BRAND_FILES: Record<Exclude<SocialNetwork, 'website'>, string> = {
  linkedin: 'font-awesome/linkedin.svg',
  github: 'simple-icons/github.svg',
  x: 'simple-icons/x.svg',
  instagram: 'simple-icons/instagram.svg',
  facebook: 'simple-icons/facebook.svg',
  youtube: 'simple-icons/youtube.svg',
  threads: 'simple-icons/threads.svg',
  bluesky: 'simple-icons/bluesky.svg',
  mastodon: 'simple-icons/mastodon.svg',
  medium: 'simple-icons/medium.svg',
}

export function socialIcon(network: SocialNetwork, className = 'size-4'): string {
  if (network === 'website') return lucideIcon('globe', className)
  const source = vendorFile(BRAND_FILES[network])
  const viewBox = /viewBox="([^"]+)"/.exec(source)?.[1]
  if (!viewBox) throw new Error(`No viewBox in vendored icon: ${network}`)
  const paths = [...source.matchAll(/<path\b[^>]*?\sd="([^"]+)"/g)]
    .map((match) => `<path d="${match[1]}"/>`)
    .join('')
  return `<svg viewBox="${viewBox}" fill="currentColor" class="${escapeAttr(className)}" aria-hidden="true">${paths}</svg>`
}

export const githubMark = (className?: string): string => socialIcon('github', className)

const HEART_PATH =
  'M12 21s-7.5-4.6-10-9.3C.4 8.6 2.1 4.5 6 4.1c2.2-.2 3.8 1 6 3.3 2.2-2.3 3.8-3.5 6-3.3 3.9.4 5.6 4.5 4 7.6C19.5 16.4 12 21 12 21z'

export const HEART_SVG = `<svg viewBox="0 0 24 24" class="inline-block size-3.5 align-[-2px] text-accent" fill="currentColor" role="img" aria-label="love"><path d="${HEART_PATH}"/></svg>`

export function flagSvg(code: string): string {
  if (!/^[a-z]{2}$/.test(code)) throw new Error(`Unknown flag code: ${code}`)
  let source: string
  try {
    source = vendorFile(`flag-icons/4x3/${code}.svg`)
  } catch {
    throw new Error(`Unknown flag code: ${code}`)
  }
  const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()) ?? code
  const body = source.replace(/<\?xml[^>]*\?>/g, '').trim()
  return body.replace(/<svg\b([^>]*)>/, (_match, attrs: string) => {
    const kept = attrs.replace(/\s(?:id|width|height)="[^"]*"/g, '')
    return `<svg${kept} class="inline-block h-3 w-4 align-[-1px] rounded-[2px]" role="img" aria-label="${escapeAttr(name)}">`
  })
}

import { h } from './dom.js'

export interface Person {
  email: string
  name?: string
  picture?: string
}

export function personLabel(person: Person): string {
  return person.name ?? person.email
}

export function initials(person: Person): string {
  const words = (person.name ?? '').split(' ').filter(Boolean).slice(0, 2)
  const source = words.length > 0 ? words : [person.email]
  return source.map((word) => Array.from(word)[0]?.toUpperCase() ?? '').join('')
}

// The picture comes straight from Google, without a referrer; initials stand in if it fails.
export function avatar(person: Person, size: 'sm' | 'md'): HTMLElement {
  const width = size === 'sm' ? 'w-8' : 'w-12'
  const textSize = size === 'sm' ? 'text-xs' : 'text-base'
  const outer = h('div', { class: 'avatar', 'aria-hidden': 'true' })
  const inner = h('div', { class: `${width} rounded-full` })
  outer.append(inner)

  const showInitials = (): void => {
    outer.setAttribute('class', 'avatar avatar-placeholder')
    inner.setAttribute('class', `${width} rounded-full bg-neutral text-neutral-content`)
    inner.replaceChildren(h('span', { class: textSize }, initials(person)))
  }

  if (person.picture === undefined) {
    showInitials()
    return outer
  }
  const img = h('img', { src: person.picture, alt: '', referrerpolicy: 'no-referrer' })
  img.addEventListener('error', showInitials)
  inner.append(img)
  return outer
}

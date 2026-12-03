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
  const box = h('span', { class: `avatar avatar-${size}`, 'aria-hidden': 'true' })
  if (person.picture === undefined) {
    box.textContent = initials(person)
    return box
  }
  const img = h('img', { src: person.picture, alt: '', referrerpolicy: 'no-referrer' })
  img.addEventListener('error', () => {
    box.textContent = initials(person)
  })
  box.append(img)
  return box
}

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com'])

export function normaliseEmail(email: string): string {
  const lowered = email.trim().toLowerCase()
  const at = lowered.lastIndexOf('@')
  if (at === -1) throw new Error('Invalid email')
  let local = lowered.slice(0, at)
  let domain = lowered.slice(at + 1)
  if (GMAIL_DOMAINS.has(domain)) {
    const plus = local.indexOf('+')
    if (plus !== -1) local = local.slice(0, plus)
    local = local.replaceAll('.', '')
    domain = 'gmail.com'
  }
  if (local === '' || domain === '') throw new Error('Invalid email')
  return `${local}@${domain}`
}

export function emailDomain(emailNorm: string): string {
  return emailNorm.slice(emailNorm.lastIndexOf('@') + 1)
}

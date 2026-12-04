import { renderBlocks } from './blocks.js'
import { escapeHtml } from './html.js'
import { githubMark, lucideIcon, SOCIAL_LABELS, socialIcon } from './icons.js'
import { formatInline } from './inline.js'
import type { PageContext } from './sections.js'

const neutralIntro = (domain: string): string =>
  `${domain} runs aws-shortlinks-analytics, an open-source, invite-only link shortener. Members make short links that are checked before they go live, and click stats are counted without keeping anyone's IP address.`
const neutralDisclaimer = (siteName: string): string =>
  `${siteName} is an independent project, not affiliated with any government entity or brand.`
const BUILT_WITH = ['CloudFront', 'Lambda', 'DynamoDB', 'Cognito', 'S3', 'Athena']

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('')
    .toUpperCase()
}

function avatar(ctx: PageContext, name: string): string {
  const { operator } = ctx.values.site.content
  const photo =
    operator?.photo === undefined ? undefined : ctx.values.site.images.get(operator.photo)
  if (photo) {
    return `<img src="/site/assets/custom/${escapeHtml(photo.name)}" alt="" width="${photo.width}" height="${photo.height}" class="size-14 rounded-full object-cover" />`
  }
  return `<div class="grid size-14 shrink-0 place-items-center rounded-full bg-neutral text-lg font-bold text-neutral-content" aria-hidden="true">${escapeHtml(initials(name))}</div>`
}

function operatorCard(ctx: PageContext): string {
  const { operator, about } = ctx.values.site.content
  if (!operator) return ''
  const rawName = about?.signature ?? ctx.values.operatorName
  const name = escapeHtml(rawName)
  const title = operator.url
    ? `<a class="font-semibold" href="${escapeHtml(operator.url)}">${name}</a>`
    : `<span class="font-semibold">${name}</span>`
  const bio = operator.bio
    ? `<div class="text-sm text-base-content/60">${formatInline(operator.bio)}</div>`
    : ''
  const socials = (operator.socials ?? [])
    .map(({ network, url }) => {
      const label = SOCIAL_LABELS[network]
      return `<a href="${escapeHtml(url)}" rel="me" class="btn btn-ghost btn-sm btn-square" aria-label="${label}" title="${label}">${socialIcon(network, 'size-4')}</a>`
    })
    .join('')
  return `<div class="mt-8 flex flex-col gap-4 rounded-2xl border border-base-300 p-5 sm:flex-row sm:items-center">
        ${avatar(ctx, rawName)}
        <div class="min-w-0 flex-1">${title}${bio}</div>
        <div class="flex gap-1">${socials}</div>
      </div>`
}

function signature(ctx: PageContext): string {
  const { operator, about } = ctx.values.site.content
  if (operator || !about?.signature) return ''
  return `<p class="mt-6 font-semibold">— ${escapeHtml(about.signature)}</p>`
}

export function renderAboutStory(ctx: PageContext): string {
  const { about } = ctx.values.site.content
  const title = about?.title ? formatInline(about.title) : `About ${ctx.html.SITE_NAME}`
  const body = about?.blocks
    ? renderBlocks(about.blocks, { images: ctx.values.site.images })
    : `<p class="text-lg leading-relaxed text-base-content/75">${escapeHtml(neutralIntro(ctx.values.domain))}</p>`
  const disclaimer = about?.disclaimer
    ? formatInline(about.disclaimer)
    : neutralDisclaimer(ctx.html.SITE_NAME)
  return `<section class="mx-auto max-w-6xl px-4 pt-16">
      <div class="mx-auto max-w-3xl">
        <p class="text-sm font-semibold uppercase tracking-widest text-base-content/50">About</p>
        <h1 class="mt-2 text-4xl font-extrabold tracking-tight text-balance sm:text-5xl">${title}</h1>
        <div class="mt-6">${body}</div>
        ${operatorCard(ctx)}${signature(ctx)}
        <p class="mt-6 text-sm text-base-content/60">${disclaimer} <a class="link" href="/terms#independence">More</a>.</p>
      </div>
    </section>`
}

const principles = (sourceUrl: string) => [
  {
    icon: 'hand-heart',
    title: 'Invite-only, on purpose',
    text: 'Everyone who can make a link was invited or approved. That keeps the domain clean and trusted.',
  },
  {
    icon: 'eye-off',
    title: 'Counts, not people',
    text: "Click stats are useful without IP addresses or cookies on redirects, so we don't keep them.",
  },
  {
    icon: 'code-xml',
    title: 'Open by default',
    text: `Every line is <a class="link" href="${sourceUrl}">on GitHub</a> under MIT. You can read how it works, or run your own.`,
  },
]

export function renderAboutPrinciples(ctx: PageContext): string {
  const cards = principles(ctx.html.SOURCE_URL)
    .map(
      ({ icon, title, text }) => `<div class="card-soft p-6">
            ${lucideIcon(icon, 'size-6')}
            <h2 class="mt-3 font-bold">${title}</h2>
            <p class="mt-1 text-sm text-base-content/70">${text}</p>
          </div>`,
    )
    .join('\n          ')
  return `<section class="mx-auto mt-14 max-w-6xl px-4">
        <div class="mx-auto grid max-w-3xl gap-4 md:grid-cols-3">
          ${cards}
        </div>
      </section>`
}

export function renderAboutBuilt(ctx: PageContext): string {
  const badges = BUILT_WITH.map(
    (name) => `<span class="badge badge-lg border-base-300 bg-base-200">${name}</span>`,
  ).join('')
  return `<section class="mx-auto mt-16 max-w-6xl px-4">
      <div class="mx-auto max-w-3xl">
        <h2 class="text-2xl font-bold tracking-tight">How it's built</h2>
        <p class="mt-3 text-base-content/70">Serverless on AWS: redirects from Lambda, cached at CloudFront, links in DynamoDB, click logs to S3 as Parquet, queried with Athena. Sign-in with Google through Cognito.</p>
        <div class="mt-6 flex flex-wrap gap-2">${badges}</div>
        <div class="mt-6 flex flex-wrap gap-3">
          <a href="${ctx.html.SOURCE_URL}" class="btn btn-outline btn-sm">${githubMark('size-4')}View on GitHub</a>
          <a href="${ctx.html.README_URL}" class="btn btn-ghost btn-sm">Run your own ${lucideIcon('arrow-right', 'size-4')}</a>
        </div>
      </div>
    </section>`
}

import { z } from 'zod'

export const INLINE_LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g

const ROOT_PATH = /^\/(?![/\\])[^\s\\]*$/

export const isAllowedHref = (href: string): boolean => {
  if (href.startsWith('https://')) {
    try {
      new URL(href)
      return true
    } catch {
      return false
    }
  }
  if (href.startsWith('mailto:')) return z.email().safeParse(href.slice('mailto:'.length)).success
  return ROOT_PATH.test(href)
}

const LINK_MESSAGE = 'link must be https://, a /path or mailto:'

const text = (max: number) => z.string().trim().min(1).max(max)

export const inlineText = (max: number) =>
  text(max).refine(
    (value) => [...value.matchAll(INLINE_LINK)].every((match) => isAllowedHref(match[2] ?? '')),
    { message: LINK_MESSAGE },
  )

const httpsUrl = z
  .string()
  .max(2000)
  .refine(
    (value) => {
      try {
        return new URL(value).protocol === 'https:'
      } catch {
        return false
      }
    },
    { message: 'must be an https:// URL' },
  )

const imageName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|jpe?g|webp|avif)$/, {
  message:
    'must be a .png, .jpg, .jpeg, .webp or .avif file name (lower-case extension) in config/site-assets/',
})

export const SOCIAL_NETWORKS = [
  'linkedin',
  'github',
  'x',
  'instagram',
  'facebook',
  'youtube',
  'threads',
  'bluesky',
  'mastodon',
  'medium',
  'website',
] as const

const imageBlock = z
  .strictObject({
    type: z.literal('image'),
    src: imageName,
    alt: z.string().max(200),
    decorative: z.boolean().optional(),
    caption: inlineText(200).optional(),
    width: z.enum(['text', 'full']).default('text'),
  })
  .refine((block) => block.decorative === true || block.alt.trim().length > 0, {
    path: ['alt'],
    message: 'alt is required unless decorative is true',
  })

const blockSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('paragraph'), text: inlineText(2000) }),
  z.strictObject({ type: z.literal('heading'), text: inlineText(120) }),
  imageBlock,
  z.strictObject({
    type: z.literal('quote'),
    text: inlineText(2000),
    cite: text(120).optional(),
  }),
  z.strictObject({
    type: z.literal('list'),
    items: z.array(inlineText(2000)).min(1).max(20),
  }),
  z.strictObject({
    type: z.literal('timeline'),
    items: z
      .array(
        z.strictObject({
          date: text(40),
          title: inlineText(120),
          text: inlineText(2000).optional(),
          highlight: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(8),
  }),
  z.strictObject({
    type: z.literal('callout'),
    title: inlineText(120),
    text: inlineText(2000),
  }),
  z.strictObject({
    type: z.literal('button'),
    label: text(60),
    href: z.string().refine(isAllowedHref, { message: LINK_MESSAGE }),
  }),
])

const blocks = z.array(blockSchema).max(40)

export const siteContentSchema = z.strictObject({
  sourceUrl: httpsUrl.optional(),
  footerNote: inlineText(200).optional(),
  socialImage: imageName.optional(),
  operator: z
    .strictObject({
      url: httpsUrl.optional(),
      bio: inlineText(160).optional(),
      photo: imageName.optional(),
      socials: z
        .array(z.strictObject({ network: z.enum(SOCIAL_NETWORKS), url: httpsUrl }))
        .min(1)
        .max(11)
        .optional(),
    })
    .optional(),
  home: z
    .strictObject({
      badge: inlineText(120).optional(),
      headline: inlineText(120).optional(),
      headlineAccent: inlineText(120).optional(),
      intro: inlineText(2000).optional(),
      closingHeadline: inlineText(120).optional(),
      extraFaq: z
        .array(z.strictObject({ q: inlineText(120), a: inlineText(1000) }))
        .max(6)
        .optional(),
    })
    .optional(),
  about: z
    .strictObject({
      title: inlineText(120).optional(),
      blocks: blocks.optional(),
      signature: inlineText(120).optional(),
      disclaimer: inlineText(300).optional(),
    })
    .optional(),
  legal: z
    .strictObject({
      terms: z
        .strictObject({
          independenceExtra: inlineText(2000).optional(),
          extraBlocks: blocks.optional(),
        })
        .optional(),
      privacy: z.strictObject({ extraBlocks: blocks.optional() }).optional(),
    })
    .optional(),
})

export type SiteContent = z.infer<typeof siteContentSchema>
export type Block = z.infer<typeof blockSchema>
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number]

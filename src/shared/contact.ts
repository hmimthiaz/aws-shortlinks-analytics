export const CONTACT_TOPICS = ['question', 'harm', 'misuse', 'data', 'invite', 'other'] as const

export type ContactTopic = (typeof CONTACT_TOPICS)[number]

/** A contact message as the admin messages API sends it. */
export interface MessageView {
  id: string
  receivedAt: string
  topic: ContactTopic
  name: string
  email: string
  message: string
  shortLink?: string
  score?: number
  read: boolean
  expiresAt: string
}

export const CONTACT_TOPIC_LABELS: Readonly<Record<ContactTopic, string>> = {
  question: 'Question',
  harm: 'Harmful link',
  misuse: 'Offensive or fake name',
  data: 'My data',
  invite: 'Joining',
  other: 'Something else',
}

/** Topics that are about one short link, so the form asks for it. */
export const TOPICS_WITH_SHORT_LINK: ReadonlySet<ContactTopic> = new Set(['harm', 'misuse'])

export const CONTACT_LIMITS = {
  nameMax: 100,
  emailMax: 254,
  messageMin: 10,
  messageMax: 2000,
} as const

export const CONTACT_ERRORS = {
  topic: 'Choose a topic.',
  name: `Enter your name (up to ${CONTACT_LIMITS.nameMax} characters).`,
  email: 'Enter a valid email address.',
  message: `Write at least ${CONTACT_LIMITS.messageMin} characters (up to ${CONTACT_LIMITS.messageMax.toLocaleString('en-US')}).`,
} as const

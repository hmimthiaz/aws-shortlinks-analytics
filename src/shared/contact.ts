export const CONTACT_TOPICS = ['question', 'harm', 'data', 'invite', 'other'] as const

export type ContactTopic = (typeof CONTACT_TOPICS)[number]

export const CONTACT_TOPIC_LABELS: Readonly<Record<ContactTopic, string>> = {
  question: 'Question',
  harm: 'Harmful link',
  data: 'My data',
  invite: 'Joining',
  other: 'Something else',
}

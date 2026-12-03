import { z } from 'zod'
import { MAX_DESTINATION_LENGTH } from '../shared/destination.js'

export const fetcherInputSchema = z.strictObject({
  url: z.string().max(MAX_DESTINATION_LENGTH),
  domain: z.string().min(1).max(253),
  maxHops: z.int().min(0),
  fetchTimeoutMs: z.int().positive(),
  budgetMs: z.int().positive(),
})

export type FetcherInput = z.infer<typeof fetcherInputSchema>

export const REFUSAL_REASONS = ['hop_not_allowed', 'too_many_redirects', 'private_address'] as const

export const fetcherOutputSchema = z.strictObject({
  outcome: z.enum(['reached', 'unreachable', 'refused']),
  addresses: z.array(z.string().max(MAX_DESTINATION_LENGTH)),
  reason: z.enum(REFUSAL_REASONS).optional(),
})

export type FetcherOutput = z.infer<typeof fetcherOutputSchema>

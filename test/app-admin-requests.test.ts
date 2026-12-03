import { describe, expect, it } from 'vitest'
import { answerError, shortId } from '../app/src/admin-requests-view.js'

describe('shortId', () => {
  it('shortens long ids and keeps short ones', () => {
    expect(shortId('112233445566779001')).toBe('1122…9001')
    expect(shortId('12345')).toBe('12345')
  })
})

describe('answerError', () => {
  it('maps known codes', () => {
    expect(answerError('already_member', {}).text).toBe('This person is already a member.')
    expect(answerError('blocked', {}).text).toBe('This person is blocked.')
    expect(answerError('request_not_pending', {})).toEqual({
      text: 'This request was already answered.',
      reload: true,
    })
    expect(answerError('request_changed', { message: 'x' }).reload).toBe(true)
    expect(answerError('other', {}).reload).toBe(false)
  })
})

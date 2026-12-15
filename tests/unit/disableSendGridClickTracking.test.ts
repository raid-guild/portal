import assert from 'node:assert/strict'
import test from 'node:test'

import { disableSendGridClickTracking } from '../../src/email/disableSendGridClickTracking'

const readSMTPAPI = (headers: Record<string, unknown>) =>
  JSON.parse(String(headers['X-SMTPAPI']))

test('adds a SendGrid click tracking override when there are no headers', () => {
  const message = disableSendGridClickTracking({ to: 'test@example.com' })
  const smtpapi = readSMTPAPI(message.headers as Record<string, unknown>)

  assert.equal(message.to, 'test@example.com')
  assert.deepEqual(smtpapi.filters.clicktrack.settings, { enable: 0, enable_text: false })
})

test('preserves unrelated message headers', () => {
  const message = disableSendGridClickTracking({
    headers: { 'X-Custom': 'keep me' },
  })

  assert.equal(message.headers?.['X-Custom'], 'keep me')
  assert.ok(message.headers?.['X-SMTPAPI'])
})

test('merges a case-insensitive existing SMTPAPI header', () => {
  const message = disableSendGridClickTracking({
    headers: {
      'x-smtpapi': JSON.stringify({
        category: ['portal'],
        filters: { clicktrack: { settings: { enable: 1, extra: true } } },
      }),
    },
  })
  const smtpapi = readSMTPAPI(message.headers as Record<string, unknown>)

  assert.equal(message.headers?.['x-smtpapi'], undefined)
  assert.deepEqual(smtpapi.category, ['portal'])
  assert.deepEqual(smtpapi.filters.clicktrack.settings, {
    enable: 0,
    enable_text: false,
    extra: true,
  })
})

test('replaces a malformed SMTPAPI header without dropping other headers', () => {
  const message = disableSendGridClickTracking({
    headers: { 'X-Custom': 'keep me', 'x-smtpapi': '{broken' },
  })
  const smtpapi = readSMTPAPI(message.headers as Record<string, unknown>)

  assert.equal(message.headers?.['X-Custom'], 'keep me')
  assert.equal(message.headers?.['x-smtpapi'], undefined)
  assert.deepEqual(smtpapi.filters.clicktrack.settings, { enable: 0, enable_text: false })
})

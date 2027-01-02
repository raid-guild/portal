import { createHmac } from 'node:crypto'
import { APIError, type Access, type CollectionConfig, type PayloadRequest } from 'payload'

import { consumeRateLimitBuckets, inquiryClientIP, type RateLimitPool } from './inquiryAbuse'

const limits = {
  login: { sourceMax: 60, unknownMax: 240, subjectMax: 10, windowSeconds: 600 },
  forgotPassword: { sourceMax: 12, unknownMax: 60, subjectMax: 3, windowSeconds: 900 },
  resetPassword: { sourceMax: 15, unknownMax: 60, subjectMax: 5, windowSeconds: 900 },
  unlock: { sourceMax: 15, unknownMax: 15, subjectMax: 5, windowSeconds: 600 },
} as const

type AuthOperation = keyof typeof limits
type AuthInput = { email?: unknown; password?: unknown; token?: unknown }

function explicitAdmin(user: PayloadRequest['user']): boolean {
  return Array.isArray(user?.roles) && user.roles.includes('admin')
}

export const canUnlockUser: Access = ({ req: { user } }) => explicitAdmin(user)

function retryableError(req: PayloadRequest, retryAfter: number, status: 429 | 503): never {
  req.responseHeaders ??= new Headers()
  req.responseHeaders.set('Retry-After', String(retryAfter))
  throw new APIError(
    status === 429
      ? 'Too many authentication attempts. Please wait before trying again.'
      : 'Authentication is temporarily unavailable. Please try again shortly.',
    status,
    { code: status === 429 ? 'auth-rate-limit' : 'auth-protection-unavailable', retryAfter },
    true,
  )
}

export async function enforceAuthProtection(
  operation: AuthOperation,
  req: PayloadRequest,
  data: AuthInput,
  pool?: RateLimitPool | null,
): Promise<void> {
  // A contributor must never exhaust an administrator's unlock budget.
  if (operation === 'unlock' && !explicitAdmin(req.user)) {
    throw new APIError('You do not have permission to unlock accounts.', 403, undefined, true)
  }

  const secret = process.env.AUTH_RATE_LIMIT_SECRET || process.env.PAYLOAD_SECRET
  if (!secret) return retryableError(req, 60, 503)

  const ip = inquiryClientIP(req.headers, process.env.AUTH_TRUSTED_IP_HEADER ?? '')
  const source = operation === 'unlock' ? String(req.user?.id) : ip
  const email = typeof data.email === 'string' ? data.email.toLowerCase().trim() : ''
  const hasOversizedEmail = operation !== 'resetPassword' && email.length > 320
  const token =
    typeof data.token === 'string' && /^[a-f0-9]{40}$/.test(data.token) ? data.token : ''
  const subject = operation === 'resetPassword' ? token : hasOversizedEmail ? '' : email
  const key = (kind: 'source' | 'subject', value: string) =>
    createHmac('sha256', secret).update(`portal-auth:${operation}:${kind}:${value}`).digest('hex')

  const { sourceMax, unknownMax, subjectMax, windowSeconds } = limits[operation]
  await consumeRateLimitBuckets(
    req,
    {
      sourceKey: key('source', source),
      subjectKey: key('subject', subject),
      sourceMax: source === 'unknown' ? unknownMax : sourceMax,
      subjectMax,
      windowSeconds,
    },
    {
      unavailable: (request) => retryableError(request, 60, 503),
      exceeded: (request, retryAfter) => retryableError(request, retryAfter, 429),
    },
    pool,
  )

  if (hasOversizedEmail) {
    throw new APIError('The authentication request is invalid.', 400, undefined, true)
  }

  // Validate before Payload uses a reset token as a database query value.
  if (
    operation === 'resetPassword' &&
    (!token || typeof data.password !== 'string' || !data.password || data.password.length > 1024)
  ) {
    throw new APIError('The password reset request is invalid or expired.', 400, undefined, true)
  }
}

export const protectUserAuth: NonNullable<CollectionConfig<'users'>['hooks']>['beforeOperation'] = [
  async ({ operation, args, req }) => {
    if (
      operation === 'login' ||
      operation === 'forgotPassword' ||
      operation === 'resetPassword' ||
      operation === 'unlock'
    ) {
      await enforceAuthProtection(operation, req, args.data)
    }
  },
]

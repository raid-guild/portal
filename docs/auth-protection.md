# Portal authentication protection

Only users with an explicit administrator role can unlock a Portal account.
The Users collection applies the same limits to supported REST, GraphQL and
Payload operations. PostgreSQL stores counters outside the request transaction,
so a failed authentication attempt still consumes quota.

| Operation | Window | Source budget | Shared fallback budget | Subject budget |
| --- | --- | --- | --- | --- |
| Sign in | 10 minutes | 60 per IP | 240 | 10 per email |
| Request password reset | 15 minutes | 12 per IP | 60 | 3 per email |
| Complete password reset | 15 minutes | 15 per IP | 60 | 5 per reset token |
| Unlock an account | 10 minutes | 15 per administrator | — | 5 per target email |

Use the same `AUTH_RATE_LIMIT_SECRET` on all replicas. Configure an independent
private random secret of at least 32 characters. The app uses `PAYLOAD_SECRET`
if omitted. Counter keys use HMAC and exclude plaintext email addresses, IP
addresses, and reset tokens. The counter table is created by the existing
inquiry protection migration. Exhausted requests return REST 429 with
`Retry-After`. If the database is unavailable, operations fail closed with
REST 503 and `Retry-After`.

Set `AUTH_TRUSTED_IP_HEADER` only when every ingress path strips any client
value and supplies exactly one verified IP. Leave it empty if direct origin
access or header spoofing is possible. Missing or invalid values enter a shared
fallback bucket, so a spike in unidentified traffic may temporarily throttle
other unidentified requests. Account quotas apply across sources.

Profile queries support a user ID lookup. Private user fields are unavailable
for filtering and sorting through the profile relationship. Reset tokens and reset expiry fields have explicit read protection on the Users
collection. Payload reserves password hashes and salts internally.

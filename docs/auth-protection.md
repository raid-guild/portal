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

## User relationships

User relationships accept filters and sorts by relationship ID. The same policy
applies when the requested path reaches a user through another collection. The
guard runs before collections execute caller-supplied filters, sorting, counts,
distinct queries, version queries, join options or bulk operations. It derives
relationship paths from the sanitized Payload schema and includes internal and
plugin collections.

REST relationship population returns user IDs at every depth. Explicit public
projections such as post bylines continue to select the fields they need.
Direct user reads and GraphQL's user resolvers retain the existing self and
administrator access rules. Authentication internals are unavailable as query
fields or caller-supplied recovery data. Payload's password and recovery
operations retain access through the database adapter.

The authorization integration test covers the user relationships, nested paths,
versions, a public ID lookup, direct administrator reads and normal password
recovery with a synthetic account.

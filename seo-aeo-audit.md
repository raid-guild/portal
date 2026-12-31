# Portal metadata audit — blocked

Scope: self-canonicals on `/`, `/projects`, `/modules`, `/wiki`; descriptive titles and descriptions on the latter three. Homepage CMS title/description preserved. No body, data, layout, image, schema, robots, date, or authorization changes.

Audited content hash: `346245796484e5b83fc58eca495224afb900b169bbfb46a8e603258633a5c304` (sorted four source paths, NUL, bytes, NUL; SHA-256). Per-file hashes are in the JSON audit.

- Source tests: `node --test tests/public-metadata-source.test.mjs` — 4/4 pass.
- Whitespace: `git diff --check` — pass.
- Metadata describes existing visible content; modules explicitly says a verified account is required to open modules, without claiming its tools are publicly accessible.
- Canonical destinations: `https://portal.raidguild.org/`, `/projects`, `/modules`, `/wiki`.

## Publication blocker

The Docker executable is unavailable and dependencies are not installed. Required `corepack pnpm test:e2e`, rendered HTML checks, build, and browser verification have not been run. Source checks alone do not establish production correctness or indexing. Keep this PR draft until the mandatory E2E flow passes and one canonical with the intended metadata is confirmed in each public route's raw HTML.

No claimed AI-search visibility improvement. Unchanged author/date/image/schema/CTA fields are outside this patch.

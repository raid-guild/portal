import { randomUUID } from 'node:crypto'

import { expect, test } from '@playwright/test'
import pg from 'pg'

import { getDirectoryRoles } from '../../src/access/roles'
import { adminEmail, adminPassword, databaseURL, postgresDb } from './env'

test('member directory exposes only membership and contributor roles', () => {
  expect(
    getDirectoryRoles(['admin', 'member', 'editor', 'agent', 'contributor', 'unverified']),
  ).toEqual(['member', 'contributor'])
  expect(getDirectoryRoles(null)).toEqual([])
})

test('Portal enforces unlock access, validates resets and persists authentication limits', async ({
  request,
  playwright,
}) => {
  const localDatabase = new URL(databaseURL)
  expect(['localhost', '127.0.0.1']).toContain(localDatabase.hostname)
  expect(localDatabase.pathname).toBe('/' + encodeURIComponent(postgresDb))

  const database = new pg.Pool({ connectionString: databaseURL })
  const client = await playwright.request.newContext({
    baseURL: test.info().project.use.baseURL,
    extraHTTPHeaders: { 'x-e2e-client-ip': '192.0.2.44' },
  })
  const suffix = randomUUID()
  const email = `integration-${suffix}@example.com`
  const password = `Test-${randomUUID()}!`
  const replacement = `New-${randomUUID()}!`
  let id: number | undefined
  let profileID: number | undefined
  let roleID: number | undefined
  let skillID: number | undefined
  try {
    const adminCredentials = { email: adminEmail, password: adminPassword }
    let login = await request.post('/api/users/login', { data: adminCredentials })
    if (
      login.status() === 401 &&
      !(await database.query('SELECT id FROM users LIMIT 1')).rowCount
    ) {
      const firstAdmin = await request.post('/api/users/first-register', {
        data: { ...adminCredentials, name: 'Playwright Admin' },
      })
      expect(firstAdmin.ok()).toBeTruthy()
      login = await request.post('/api/users/login', { data: adminCredentials })
    }
    expect(login.ok()).toBeTruthy()

    const created = await request.post('/api/users', {
      data: { email, password, roles: ['member'] },
    })
    expect(created.status()).toBe(201)
    id = (await created.json()).doc.id

    const role = await request.post('/api/profileRoles', {
      data: { title: `Authentication Test Role ${suffix}` },
    })
    expect(role.status()).toBe(201)
    roleID = (await role.json()).doc.id

    const skill = await request.post('/api/profileSkills', {
      data: { title: `Authentication Test Skill ${suffix}` },
    })
    expect(skill.status()).toBe(201)
    skillID = (await skill.json()).doc.id

    const profile = await request.post('/api/profiles', {
      data: {
        bio: 'Profile for the Portal authentication integration test.',
        profileRoles: [roleID],
        profileSkills: [skillID],
        displayName: 'Authentication Test',
        handle: `auth-test-${suffix}`,
        user: id,
        status: 'active',
        visibility: 'public',
      },
    })
    expect(profile.status()).toBe(201)
    profileID = (await profile.json()).doc.id
    const profileLookup = await client.get('/api/profiles', {
      params: { 'where[user][equals]': String(id) },
    })
    expect(profileLookup.ok()).toBeTruthy()
    expect((await profileLookup.json()).docs.map(({ id }: { id: number }) => id)).toContain(
      profileID,
    )
    expect((await client.get('/api/profiles', { params: { sort: 'user.email' } })).status()).toBe(
      400,
    )

    for (const filter of [
      'where[user.email][equals]',
      'where[AND][0][Or][0][user.email][equals]',
    ]) {
      const privateFilter = await client.get('/api/profiles', {
        params: { [filter]: email },
      })
      expect(privateFilter.status()).toBe(400)
      expect((await privateFilter.json()).errors?.[0]?.message).toBe(
        'User relationships can be queried by ID only.',
      )
    }

    // The same policy applies across collections and the paths through them.
    const userRelationships = [
      ['contentReactions', 'user'],
      ['dailyBriefs', 'authors'],
      ['dailyEngagements', 'user'],
      ['dailyEngagements', 'commentApprovedBy'],
      ['feedbackSubmissions', 'submittedBy'],
      ['inquiries', 'submitterUser'],
      ['newsletterCampaigns', 'createdBy'],
      ['newsletterCampaigns', 'updatedBy'],
      ['notificationPreferences', 'user'],
      ['notifications', 'recipient'],
      ['pointEvents', 'recipient'],
      ['pointEvents', 'issuedBy'],
      ['posts', 'authors'],
      ['profileBadges', 'awardedByUser'],
      ['profiles', 'user'],
      ['spotlights', 'createdBy'],
      ['wikiTopics', 'generatedBy'],
      ['profileBadges', 'profiles.user'],
      ['newsletterCampaigns', 'post.authors'],
    ]
    for (const [collection, path] of userRelationships) {
      const denied = await client.get(`/api/${collection}`, {
        params: { sort: `${path}.name` },
      })
      expect(denied.status(), `${collection} ${path}`).toBe(400)
      expect((await denied.json()).errors?.[0]?.message).toBe(
        'User relationships can be queried by ID only.',
      )
    }

    const countDenied = await client.get('/api/profiles/count', {
      params: { 'where[user.name][equals]': 'An example user' },
    })
    expect(countDenied.status()).toBe(400)

    const versionDenied = await request.get('/api/posts/versions', {
      params: { sort: 'version.authors.name' },
    })
    expect(versionDenied.status()).toBe(400)

    const adminProfile = await request.get(`/api/profiles/${profileID}`, {
      params: { depth: 2 },
    })
    expect(adminProfile.ok()).toBeTruthy()
    expect((await adminProfile.json()).user).toBe(id)

    const directUser = await request.get(`/api/users/${id}`)
    expect((await directUser.json()).email).toBe(email)

    const recoveryFieldWrite = await request.patch(`/api/users/${id}`, {
      data: { resetPasswordExpiration: '2027-01-01T00:00:00.000Z' },
    })
    expect(recoveryFieldWrite.status()).toBe(400)

    const recovery = await client.post('/api/users/forgot-password', { data: { email } })
    expect(recovery.status()).toBe(200)
    const recoveryBody = await recovery.json()
    expect(Object.keys(recoveryBody)).toEqual(['message'])
    const { rows } = await database.query('SELECT reset_password_token FROM users WHERE id = $1', [
      id,
    ])
    const token = rows[0].reset_password_token as string
    expect(token).toMatch(/^[a-f0-9]{40}$/)
    const directUserDuringRecovery = await request.get(`/api/users/${id}`)
    const userDuringRecovery = await directUserDuringRecovery.json()
    expect(userDuringRecovery).not.toHaveProperty('resetPasswordToken')
    expect(userDuringRecovery).not.toHaveProperty('resetPasswordExpiration')

    const invalidReset = await client.post('/api/users/reset-password', {
      data: { token: 'invalid-token', password: replacement },
    })
    expect(invalidReset.status()).toBe(400)
    const reset = await client.post('/api/users/reset-password', {
      data: { token, password: replacement },
    })
    expect(reset.status()).toBe(200)
    const replay = await client.post('/api/users/reset-password', {
      data: { token, password: replacement },
    })
    expect(replay.status()).toBe(403)
    expect(
      (
        await client.post('/api/users/login', {
          data: { email, password: replacement },
        })
      ).status(),
    ).toBe(200)

    await database.query(
      "UPDATE users SET lock_until = NOW() + INTERVAL '10 minutes' WHERE id = $1",
      [id],
    )
    const denied = await client.post('/api/users/unlock', { data: { email } })
    expect(denied.status()).toBe(403)
    const adminUnlock = await request.post('/api/users/unlock', { data: { email } })
    expect(adminUnlock.status()).toBe(200)
    expect(
      (await database.query('SELECT lock_until FROM users WHERE id = $1', [id])).rows[0].lock_until,
    ).toBeNull()

    const missingEmail = `missing-${suffix}@example.com`
    for (let attempt = 0; attempt < 10; attempt++) {
      const failed = await client.post('/api/users/login', {
        data: { email: missingEmail, password },
      })
      expect(failed.status()).toBe(401)
    }
    const limited = await client.post('/api/users/login', {
      data: { email: `${' '.repeat(321)}${missingEmail.toUpperCase()} `, password },
    })
    expect(limited.status()).toBe(429)
    expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0)

    const limitedGraphQL = await client.post('/api/graphql', {
      data: {
        query:
          'mutation Login($email: String!, $password: String!) { loginUser(email: $email, password: $password) { token } }',
        variables: { email: missingEmail, password },
      },
    })
    expect((await limitedGraphQL.json()).errors?.[0]?.message).toBe(
      'Too many authentication attempts. Please wait before trying again.',
    )
  } finally {
    if (profileID) await request.delete(`/api/profiles/${profileID}`)
    if (skillID) await request.delete(`/api/profileSkills/${skillID}`)
    if (roleID) await request.delete(`/api/profileRoles/${roleID}`)
    if (id) await request.delete(`/api/users/${id}`)
    await client.dispose()
    await database.end()
  }
})

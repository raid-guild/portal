import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import crypto from 'crypto'
import { installInquiryChallenge } from './inquiry-challenge'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import jwt from 'jsonwebtoken'
import { privateKeyToAccount } from 'viem/accounts'

import { renderPortalPostEmail } from '@/modules/newsletter/renderPortalPostEmail'
import { normalizePortalTitle } from '@/utilities/generateMeta'
import { POSTS_META_DESCRIPTION } from '@/utilities/postsMetadata'
import { getCohortPresentationStatus, selectCohortCards } from '@/cohorts/selectFeaturedCohort'
import type { Cohort } from '@/payload-types'

import {
  adminEmail,
  adminPassword,
  agentRegistrationSecret,
  commentText,
  externalModuleLaunchSecret,
  payloadSecret,
  seededPosts,
  targetPost,
} from './env'

const manualReviewMode = process.env.E2E_MANUAL_REVIEW === 'true'

test('cohort cards use published dates to show the running and next cohorts', () => {
  const now = Date.parse('2026-10-30T00:00:00.000Z')
  const cohort = (
    id: number,
    status: Cohort['programStatus'],
    startsAt?: string,
    endsAt?: string,
  ) => ({ id, slug: `cohort-${id}`, programStatus: status, startsAt, endsAt }) as Cohort
  const running = cohort(16, 'upcoming', '2026-10-05T00:00:00.000Z', '2026-11-04T00:00:00.000Z')
  const future = cohort(17, 'upcoming', '2026-11-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z')
  const cards = selectCohortCards([future, running], now)
  expect(cards.current).toMatchObject({ id: 16, programStatus: 'active' })
  expect(cards.current).not.toBe(running)
  expect(running.programStatus).toBe('upcoming')
  expect(cards.next?.id).toBe(17)
  expect(getCohortPresentationStatus(running, Date.parse(running.startsAt!))).toBe('active')
  expect(getCohortPresentationStatus(running, Date.parse(running.endsAt!))).toBe('complete')
  expect(getCohortPresentationStatus(future, now)).toBe('upcoming')

  const explicit = cohort(1, 'active', '2026-10-01T00:00:00.000Z')
  expect(selectCohortCards([running, explicit, future], now).current?.id).toBe(1)
  expect(
    selectCohortCards([running, future], Date.parse('2026-11-03T00:00:00.000Z')).current?.id,
  ).toBe(16)
  expect(
    selectCohortCards([running, future], Date.parse('2026-11-04T00:00:00.000Z')).current?.id,
  ).toBe(17)
  expect(
    selectCohortCards([running, future], Date.parse('2026-12-02T00:00:00.000Z')).current,
  ).toBeNull()

  const past = cohort(2, 'upcoming', '2026-09-01T00:00:00.000Z', '2026-09-30T00:00:00.000Z')
  const noEnd = cohort(3, 'upcoming', '2026-10-01T00:00:00.000Z')
  const reversed = cohort(4, 'upcoming', '2026-11-10T00:00:00.000Z', '2026-11-01T00:00:00.000Z')
  const undated = cohort(5, 'upcoming')
  expect(selectCohortCards([past, noEnd, reversed, undated], now)).toMatchObject({
    current: null,
    next: { id: 5 },
  })
  expect(getCohortPresentationStatus(noEnd, now)).toBe('upcoming')
  expect(getCohortPresentationStatus(reversed, now)).toBe('upcoming')
  const futureWithoutEnd = cohort(10, 'upcoming', '2026-11-05T00:00:00.000Z')
  expect(selectCohortCards([undated, futureWithoutEnd], now).next?.id).toBe(10)
  expect(
    getCohortPresentationStatus(
      cohort(11, 'upcoming', 'invalid', running.endsAt || undefined),
      now,
    ),
  ).toBe('upcoming')
  expect(
    getCohortPresentationStatus(
      cohort(6, 'gathering-interest', running.startsAt || undefined, running.endsAt || undefined),
      now,
    ),
  ).toBe('gathering-interest')
  expect(selectCohortCards([cohort(8, 'upcoming'), cohort(7, 'upcoming')], now).next?.id).toBe(7)
  expect(
    selectCohortCards(
      [
        { ...cohort(13, 'upcoming'), slug: 'a' },
        { ...cohort(12, 'upcoming'), slug: 'b' },
      ],
      now,
    ).next?.id,
  ).toBe(13)
  expect(selectCohortCards([past, cohort(9, 'gathering-interest')], now).next?.id).toBe(9)
})

test('newsletter links attribute portal visits without changing authored destinations', () => {
  const links = [
    '/posts/another?ref=member#details',
    'https://portal.raidguild.org/posts/authored?utm_source=partner&utm_campaign=launch@TrackLink',
    'https://example.org/read?ref=member',
    'mailto:hello@raidguild.org',
  ]
  const email = renderPortalPostEmail({
    portalURL: 'https://portal.raidguild.org',
    post: {
      slug: 'the-seams',
      content: {
        root: {
          children: links.map((url) => ({
            type: 'link',
            fields: { url },
            children: [{ type: 'text', text: 'Read more' }],
          })),
        },
      },
    },
    subject: 'The seams',
  })
  const hrefs = Array.from(email.html.matchAll(/href="([^"]+)"/g), ([, href]) =>
    href.replace(/&amp;/g, '&'),
  )

  expect(hrefs).toHaveLength(5)
  expect(hrefs[0]).toBe(
    'https://portal.raidguild.org/posts/another?ref=member&utm_source=raidguild_newsletter&utm_medium=email&utm_campaign=the-seams#details@TrackLink',
  )
  expect(hrefs[1]).toBe(
    'https://portal.raidguild.org/posts/authored?utm_source=partner&utm_campaign=launch&utm_medium=email@TrackLink',
  )
  expect(hrefs[2]).toBe('https://example.org/read?ref=member@TrackLink')
  expect(hrefs[3]).toBe('mailto:hello@raidguild.org')
  expect(hrefs[4]).toBe(
    'https://portal.raidguild.org/posts/the-seams?utm_source=raidguild_newsletter&utm_medium=email&utm_campaign=the-seams@TrackLink',
  )
  expect(email.text).toContain(
    'https://portal.raidguild.org/posts/the-seams?utm_source=raidguild_newsletter&utm_medium=email&utm_campaign=the-seams',
  )
  expect(email.postURL).toBe('https://portal.raidguild.org/posts/the-seams')
})

const daoWalletTestAccount = privateKeyToAccount(
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
)

type CapturedPlausibleEvent = {
  name: string
  props?: Record<string, boolean | number | string>
}

async function installPlausibleCapture(page: Page) {
  await page.route('**/js/pa-*.js', async (route) => {
    await route.fulfill({
      body: '',
      contentType: 'application/javascript',
      status: 200,
    })
  })
  await page.addInitScript(() => {
    const storageKey = 'playwright_plausible_events'
    let capturedEvents: CapturedPlausibleEvent[] = []

    try {
      capturedEvents = JSON.parse(window.sessionStorage.getItem(storageKey) || '[]')
    } catch {
      capturedEvents = []
    }

    const plausible = (
      name: string,
      options?: { props?: Record<string, boolean | number | string> },
    ) => {
      capturedEvents.push({ name, props: options?.props })
      window.sessionStorage.setItem(storageKey, JSON.stringify(capturedEvents))
    }

    Object.assign(plausible, { init: () => undefined })
    window.plausible = plausible
  })
}

async function capturedPlausibleEvents(page: Page, name?: string) {
  const events = await page.evaluate(() => {
    const value = window.sessionStorage.getItem('playwright_plausible_events') || '[]'
    return JSON.parse(value) as CapturedPlausibleEvent[]
  })

  return name ? events.filter((event) => event.name === name) : events
}

async function maybeFill(page: Page, label: RegExp, value: string) {
  const field = page.getByLabel(label)

  if (await field.count()) {
    await field.fill(value)
  }
}

async function fillFirst(locator: Locator, value: string) {
  await expect(locator.first()).toBeVisible()
  await locator.first().fill(value)
}

async function fillVisiblePasswordFields(page: Page, value: string) {
  const namedPassword = page.locator('input[name="password"]')
  const namedConfirmPassword = page.locator('input[name="confirmPassword"]')

  if (await namedPassword.count()) {
    await fillFirst(namedPassword, value)
  }

  if (await namedConfirmPassword.count()) {
    await fillFirst(namedConfirmPassword, value)
    return
  }

  const visiblePasswordInputs = page.locator('input[type="password"]:visible')
  const count = await visiblePasswordInputs.count()

  for (let index = 0; index < count; index += 1) {
    await visiblePasswordInputs.nth(index).fill(value)
  }
}

function lexicalContent(content: string) {
  return {
    root: {
      children: [
        {
          children: [
            {
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              text: content,
              type: 'text',
              version: 1,
            },
          ],
          direction: 'ltr',
          format: '',
          indent: 0,
          textFormat: 0,
          type: 'paragraph',
          version: 1,
        },
      ],
      direction: 'ltr',
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  }
}

function lexicalContentWithInteractiveEmbed({
  caption,
  height,
  title,
  url,
}: {
  caption: string
  height: number
  title: string
  url: string
}) {
  const content = lexicalContent('Interactive workshop artifact.')

  content.root.children.push({
    fields: {
      blockName: '',
      blockType: 'interactiveEmbed',
      caption,
      height,
      showOpenLink: true,
      title,
      url,
    },
    format: '',
    type: 'block',
    version: 2,
  } as any)

  return content
}

function lexicalLinkContent(label: string, url: string) {
  return {
    root: {
      children: [
        {
          children: [
            {
              children: [
                {
                  detail: 0,
                  format: 0,
                  mode: 'normal',
                  style: '',
                  text: label,
                  type: 'text',
                  version: 1,
                },
              ],
              direction: 'ltr',
              fields: {
                linkType: 'custom',
                newTab: false,
                url,
              },
              format: '',
              indent: 0,
              type: 'link',
              version: 2,
            },
          ],
          direction: 'ltr',
          format: '',
          indent: 0,
          textFormat: 0,
          type: 'paragraph',
          version: 1,
        },
      ],
      direction: 'ltr',
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  }
}

function lexicalListContent(items: string[]) {
  return {
    root: {
      children: [
        {
          children: items.map((item, index) => ({
            children: [
              {
                detail: 0,
                format: 0,
                mode: 'normal',
                style: '',
                text: item,
                type: 'text',
                version: 1,
              },
            ],
            direction: 'ltr',
            format: '',
            indent: 0,
            type: 'listitem',
            value: index + 1,
            version: 1,
          })),
          direction: 'ltr',
          format: '',
          indent: 0,
          listType: 'bullet',
          start: 1,
          tag: 'ul',
          type: 'list',
          version: 1,
        },
      ],
      direction: 'ltr',
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  }
}

async function verifyOrdinaryContentHeaderThemes(browser: Browser) {
  const context = await browser.newContext()
  const page = await context.newPage()
  for (const theme of ['raidguild-dark', 'raidguild-light']) {
    await page.goto('/login')
    await page.evaluate((value) => window.localStorage.setItem('payload-theme', value), theme)
    for (const route of ['/posts', '/search', `/posts/${seededPosts[0].slug}`]) {
      const response = await page.goto(route)
      expect(response?.ok(), `Expected content route ${route} to load successfully`).toBeTruthy()
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await expect(page.locator('[data-portal-header]')).toHaveAttribute('data-theme', theme)
    }
  }
  await context.close()
}

test('defaults to the system theme and persists explicit theme preferences', async ({
  browser,
}) => {
  const context = await browser.newContext({ colorScheme: 'light' })
  const page = await context.newPage()

  await page.addInitScript(() => {
    if (window.localStorage.getItem('payload-theme') === null) {
      window.localStorage.setItem('payload-theme', 'constructor')
    }
  })
  await page.goto('/login')
  const header = page.locator('[data-portal-header]')

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-light')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-light')
  await expect(page.locator('html')).toHaveCSS('opacity', '1')
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('payload-theme')))
    .toBeNull()

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-dark')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-light')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-light')

  const loadedFonts = await page.evaluate(async () => {
    const requests = [
      '400 24px "Venture Beyond Extended"',
      '900 24px "Venture Beyond Extended"',
      'italic 400 24px "Venture Beyond Extended"',
      'italic 900 24px "Venture Beyond Extended"',
      '400 24px "Venture Beyond Retalic Extended"',
      '900 24px "Venture Beyond Retalic Extended"',
      '400 16px "Ubuntu"',
      'italic 400 16px "Ubuntu"',
      '400 12px "Ubuntu Mono"',
      '700 12px "Ubuntu Mono"',
    ]
    return Promise.all(
      requests.map(async (request) => {
        const faces = await document.fonts.load(request, 'RaidGuild')
        return faces.length > 0 && faces.every((face) => face.status === 'loaded')
      }),
    )
  })
  expect(loadedFonts).toEqual(Array(10).fill(true))
  const extendedFaces = await page.evaluate(() =>
    Array.from(document.styleSheets).flatMap((sheet) => {
      try {
        return Array.from(sheet.cssRules)
          .filter((rule): rule is CSSFontFaceRule => rule instanceof CSSFontFaceRule)
          .filter((rule) => /Venture Beyond (?:Retalic )?Extended/.test(rule.style.fontFamily))
          .map((rule) => ({
            family: rule.style.fontFamily,
            style: rule.style.fontStyle,
            stretch: rule.style.fontStretch,
            sizeAdjust: rule.style.getPropertyValue('size-adjust'),
          }))
      } catch {
        return []
      }
    }),
  )
  expect(extendedFaces).toHaveLength(3)
  expect(extendedFaces).toEqual(
    expect.arrayContaining([
      {
        family: '"Venture Beyond Extended"',
        style: 'normal',
        stretch: '125%',
        sizeAdjust: '105.4%',
      },
      {
        family: '"Venture Beyond Extended"',
        style: 'italic',
        stretch: '125%',
        sizeAdjust: '105.4%',
      },
      {
        family: '"Venture Beyond Retalic Extended"',
        style: 'normal',
        stretch: '125%',
        sizeAdjust: '105.4%',
      },
    ]),
  )
  await expect(page.locator('body')).toHaveCSS('font-family', /Ubuntu/)
  const displayHeading = page.locator('h1').first()
  await expect(displayHeading).toHaveCSS('font-family', /Venture Beyond Extended/)
  await expect(displayHeading).toHaveCSS('font-weight', '700')
  await expect(displayHeading).toHaveCSS('text-transform', 'uppercase')
  await expect(displayHeading).toHaveCSS('font-synthesis', 'none')
  await page.evaluate(() => {
    const samples = document.createElement('div')
    samples.id = 'portal-font-role-samples'
    samples.innerHTML = '<span id="role-top" class="portal-heading-top">Venture</span><span id="role-bottom" class="portal-heading-bottom">Beyond</span><div class="map-dashboard-screen"><span id="role-map" class="portal-heading-top">Map</span></div>'
    document.body.append(samples)
  })
  const top = page.locator('#role-top')
  const bottom = page.locator('#role-bottom')
  await expect(top).toHaveCSS('font-family', /Venture Beyond Retalic Extended/)
  await expect(top).toHaveCSS('font-weight', '900')
  await expect(top).toHaveCSS('font-stretch', '125%')
  await expect(top).toHaveCSS('font-style', 'normal')
  await expect(top).toHaveCSS('letter-spacing', /^(normal|0px)$/)
  await expect(bottom).toHaveCSS('font-family', /Venture Beyond Extended/)
  await expect(bottom).toHaveCSS('font-weight', '900')
  await expect(bottom).toHaveCSS('font-stretch', '125%')
  await expect(bottom).toHaveCSS('font-style', 'italic')
  await expect(bottom).toHaveCSS('letter-spacing', /^(normal|0px)$/)
  await expect(bottom).toHaveCSS('font-synthesis', 'none')
  await expect(page.locator('#role-map')).not.toHaveCSS('font-family', /Venture Beyond Retalic Extended/)

  await page.evaluate(() => window.localStorage.setItem('payload-theme', 'light'))
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-light')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-light')
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('payload-theme')))
    .toBe('raidguild-light')

  await expect(page.locator('[data-portal-header] .portal-logo-ink')).toBeVisible()
  await expect(page.locator('[data-portal-header] .portal-logo-default')).toBeHidden()

  await expect(displayHeading).toHaveCSS('font-family', /Venture Beyond Extended/)
  await expect(displayHeading).toHaveCSS('font-weight', '700')

  await page.evaluate(() => window.localStorage.removeItem('payload-theme'))
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-light')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-light')

  await page.getByRole('combobox', { name: 'Select a theme' }).click()
  await expect(page.getByRole('option', { name: 'System' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.evaluate(() => window.localStorage.setItem('payload-theme', 'auto'))
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-light')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-light')

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-dark')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-dark')

  await page.getByRole('combobox', { name: 'Select a theme' }).click()
  await expect(page.getByRole('option', { name: 'RaidGuild Dark' })).toBeVisible()
  await expect(page.getByRole('option', { name: 'RaidGuild Light' })).toBeVisible()
  await expect(page.getByRole('option', { name: 'RaidGuild AI' })).toBeVisible()
  await page.getByRole('option', { name: 'RaidGuild Classic' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-classic')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-classic')
  await expect(page.locator('html')).toHaveCSS('opacity', '1')
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('payload-theme')))
    .toBe('raidguild-classic')

  await expect(displayHeading).toHaveCSS('font-family', /RaidGuild Classic Uncial/)
  await expect(displayHeading).toHaveCSS('text-transform', 'none')

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-classic')

  await page.getByRole('combobox', { name: 'Select a theme' }).click()
  await page.getByRole('option', { name: 'RaidGuild AI' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-ai')
  await expect(header).toHaveAttribute('data-theme', 'raidguild-ai')
  await expect(page.locator('html')).toHaveCSS('opacity', '1')
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('payload-theme')))
    .toBe('raidguild-ai')

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'raidguild-ai')

  await context.close()
})

async function expectSeedButton(page: Page, timeout = 15000) {
  await expect(page.getByText(/without clearing existing CMS content/i)).toBeVisible({ timeout })
  await expect(page.getByRole('button', { name: /upsert portal starter content/i })).toBeVisible({
    timeout,
  })
}

async function createFirstAdmin(page: Page) {
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/create-first-user/)

  if (await page.locator('input[name="email"]').count()) {
    await fillFirst(page.locator('input[name="email"]'), adminEmail)
  } else {
    await fillFirst(page.getByLabel(/email/i), adminEmail)
  }

  await maybeFill(page, /^name$/i, 'Playwright Admin')
  await fillVisiblePasswordFields(page, adminPassword)

  await page
    .getByRole('button', {
      name: /create( first user)?|continue|create/i,
    })
    .first()
    .click({ force: true })

  try {
    await expectSeedButton(page, 5000)
    return
  } catch {
    const response = await page.request.post('/api/users/first-register', {
      data: {
        email: adminEmail,
        password: adminPassword,
        name: 'Playwright Admin',
      },
    })

    if (!response.ok()) {
      throw new Error(`First user registration failed with status ${response.status()}`)
    }

    await page.goto('/admin')
  }

  await expectSeedButton(page)
}

async function seedDatabase(page: Page) {
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: /upsert portal starter content/i }).click()
  await expect(page.getByText(/portal starter content upserted/i)).toBeVisible({ timeout: 120000 })
}

async function verifyAdminInquiryLinks(page: Page) {
  for (const collection of ['inquiries', 'sponsorInquiries']) {
    await page.goto(`/admin/collections/${collection}/create`)
    await page.locator('input[name="name"]').fill('Admin link regression fixture')
    await page.locator('input[name="email"]').fill(`${crypto.randomUUID()}@example.com`)
    if (collection === 'inquiries') {
      await page.locator('#field-type').getByRole('combobox').click()
      await page.getByRole('option', { name: 'General guild inquiry', exact: true }).click()
      await page.locator('textarea[name="message"]').fill('Admin inquiry with a link.')
    } else {
      await page.locator('input[name="organization"]').fill('Local fixture')
      await page.locator('textarea[name="opportunity"]').fill('Admin sponsor inquiry with a link.')
    }
    await page.getByRole('button', { name: 'Add Link', exact: true }).click()
    await page.locator('input[name="links.0.label"]').fill('Fixture')
    await page.locator('input[name="links.0.url"]').fill('https://example.com/')
    const saved = page.waitForResponse(
      (response) =>
        response.url().includes(`/api/${collection}`) && response.request().method() === 'POST',
    )
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const response = await saved
    expect(response.status()).toBe(201)
    // Assert the actual admin link row ID was sent and replaced on create.
    const form = await new Response(response.request().postData(), {
      headers: { 'content-type': response.request().headers()['content-type'] },
    }).formData()
    const submitted = JSON.parse(String(form.get('_payload')))
    expect(submitted.links[0].id).toEqual(expect.any(String))
    const { doc } = await response.json()
    expect(doc.links).toHaveLength(1)
    expect(doc.links[0]).toMatchObject({ label: 'Fixture', url: 'https://example.com/' })
    expect(doc.links[0].id).not.toBe(submitted.links[0].id)
    await expect(page).toHaveURL(new RegExp(`/admin/collections/${collection}/${doc.id}$`))
    await page.reload()
    await expect(page.locator('input[name="links.0.url"]')).toHaveValue('https://example.com/')
  }
}

async function loginPortalUser(page: Page, email: string, password: string) {
  await page.goto('/login')
  await fillFirst(page.getByLabel(/^email$/i), email)
  await fillFirst(page.getByLabel(/^password$/i), password)
  await page.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(page).toHaveURL(/\/dashboard/)
}

async function getApprovedCommentCount(page: Page) {
  const response = await page.request.get('/api/comments', {
    params: {
      depth: '0',
      limit: '10',
      'where[content][equals]': commentText,
      'where[isApproved][equals]': 'true',
    },
  })

  expect(response.ok()).toBeTruthy()

  const body = await response.json()

  return body.docs.length as number
}

async function expectVerticalOrder(locators: Locator[]) {
  const boxes: { y: number }[] = []

  for (const locator of locators) {
    await expect(locator).toBeVisible()
    const box = await locator.boundingBox()
    expect(box).not.toBeNull()
    boxes.push(box!)
  }

  for (let index = 1; index < boxes.length; index += 1) {
    expect(boxes[index].y).toBeGreaterThanOrEqual(boxes[index - 1].y)
  }
}

async function verifySeededPosts(adminPage: Page, page: Page) {
  const postsResponse = await page.goto('/posts')
  const postsURL = new URL('/posts', postsResponse!.url()).toString()
  await expect(page.getByRole('heading', { name: 'Posts' })).toBeVisible()
  await expect(page).toHaveTitle('RaidGuild Portal Posts')
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    'content',
    POSTS_META_DESCRIPTION,
  )
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', postsURL)
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', postsURL)

  const paginatedResponse = await page.goto('/posts/page/2')
  const paginatedURL = new URL('/posts/page/2', paginatedResponse!.url()).toString()
  await expect(page).toHaveTitle('RaidGuild Portal Posts Page 2')
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    'content',
    POSTS_META_DESCRIPTION,
  )
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', paginatedURL)
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', paginatedURL)

  const paddedPageResponse = await page.goto('/posts/page/01')
  const normalizedPageURL = new URL('/posts/page/1', paddedPageResponse!.url()).toString()
  await expect(page).toHaveTitle('RaidGuild Portal Posts Page 1')
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', normalizedPageURL)
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
    'content',
    normalizedPageURL,
  )

  const unsafePageResponse = await page.goto('/posts/page/9007199254740993')
  expect(unsafePageResponse?.status()).toBe(404)

  await page.goto('/posts')

  for (const post of seededPosts) {
    await expect(page.getByRole('link', { name: post.title })).toBeVisible()
    await expect(
      page
        .getByRole('article')
        .filter({ has: page.getByRole('link', { name: post.title }) })
        .getByLabel('Post visibility: Public'),
    ).toBeVisible()

    const response = await page.goto(`/posts/${post.slug}`)

    expect(
      response?.ok(),
      `Expected seeded post page /posts/${post.slug} to respond successfully`,
    ).toBeTruthy()
    await expect(page.getByRole('heading', { exact: true, name: post.title })).toBeVisible()
    await expect(page).toHaveTitle(normalizePortalTitle(post.title))
    const canonicalURL = new URL(`/posts/${post.slug}`, response!.url()).toString()
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonicalURL)
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'article')
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', canonicalURL)
    // A post-hydration router.refresh() used to append a second copy of the head
    // metadata, so wait for the page to settle before counting the tags.
    await page.waitForLoadState('networkidle')
    for (const selector of [
      'title',
      'link[rel="canonical"]',
      'meta[property="og:type"]',
      'meta[property="og:url"]',
    ]) {
      await expect(
        page.locator(selector),
        `Expected a single ${selector} in the document`,
      ).toHaveCount(1)
    }
    const structuredData = await page.locator('script[type="application/ld+json"]').textContent()
    const schemas = JSON.parse(structuredData || '[]') as Array<Record<string, unknown>>
    expect(schemas.map((schema) => schema['@type'])).toEqual(
      expect.arrayContaining(['BreadcrumbList', expect.stringMatching(/^(Article|BlogPosting)$/)]),
    )
    expect(schemas.find((schema) => schema['@type'] === 'BreadcrumbList')).toBeTruthy()
    expect(
      schemas.find((schema) => ['Article', 'BlogPosting'].includes(String(schema['@type'])))?.url,
    ).toBe(canonicalURL)
    const postArticle = page
      .getByRole('article')
      .filter({ has: page.getByRole('heading', { exact: true, name: post.title }) })
    await expect(postArticle.getByLabel('Post visibility: Public')).toBeVisible()
    const cohortCard = postArticle.getByRole('region', { name: 'RaidGuild cohort' })
    const commentsHeading = page.getByRole('heading', { name: 'Comments' })
    await expect(cohortCard.getByRole('link', { name: 'Join the cohort' })).toBeVisible()
    await expect(cohortCard.getByText(/\d+ days until Cohort 8 starts/)).toBeVisible()
    await expect(cohortCard.getByText('Starts June 1, 2030')).toBeVisible()
    await expectVerticalOrder([cohortCard, commentsHeading])
  }

  const suffix = Date.now()
  const generalPostSlug = `general-inquiry-footer-${suffix}`
  const generalPostResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalContent('A public post without the cohort category.'),
      publishedAt: new Date().toISOString(),
      slug: generalPostSlug,
      title: `General inquiry footer ${suffix}`,
      visibility: 'public',
    },
  })
  expect(generalPostResponse.status()).toBe(201)

  await installPlausibleCapture(page)
  await page.goto(`/posts/${generalPostSlug}`)
  const generalCard = page.getByRole('region', { name: 'Work with RaidGuild' })
  const generalLink = generalCard.getByRole('link', { name: 'Make a general inquiry' })
  await expect(generalLink).toHaveAttribute('href', '/inquire/general')
  await expect(page.getByRole('region', { name: 'RaidGuild cohort' })).toHaveCount(0)
  await expectVerticalOrder([generalCard, page.getByRole('heading', { name: 'Comments' })])
  await generalLink.click()
  await expect(page).toHaveURL(/\/inquire\/general$/)
  expect(await capturedPlausibleEvents(page, 'Inquiry CTA Clicked')).toContainEqual({
    name: 'Inquiry CTA Clicked',
    props: {
      form_variant: 'typed',
      inquiry_type: 'general',
      placement: 'post_footer_general_inquiry',
      post_slug: generalPostSlug,
    },
  })
}

test('keeps the homepage headline intact on narrow screens', async ({ page }) => {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    const headline = page.locator('h1.portal-home-title')
    await expect(headline).toBeVisible()
    await expect(headline).toHaveCSS('overflow-wrap', 'normal')
    await expect(headline).toHaveCSS('word-break', 'normal')
    const sizes = await headline.evaluate((element) => ({
      client: element.clientWidth,
      scroll: element.scrollWidth,
      fontSize: parseFloat(getComputedStyle(element).fontSize),
    }))
    expect(sizes.scroll).toBeLessThanOrEqual(sizes.client + 1)
    expect(sizes.fontSize).toBeLessThanOrEqual(40)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
})

test('normalizes legacy article title suffixes', () => {
  expect(normalizePortalTitle('Article | RaidGuild | RaidGuild Portal')).toBe(
    'Article | RaidGuild Portal',
  )
  expect(normalizePortalTitle('RaidGuild field notes')).toBe(
    'RaidGuild field notes | RaidGuild Portal',
  )
})

async function verifyCohortHub(adminPage: Page, publicPage: Page) {
  const cohortPath = '/cohorts/agentic-guild-operations'

  const cohortPageResponse = await publicPage.goto(cohortPath)
  const cohortURL = new URL(cohortPath, cohortPageResponse!.url()).toString()
  await expect(publicPage.locator('link[rel="canonical"]')).toHaveAttribute('href', cohortURL)
  await expect(publicPage.locator('meta[name="twitter:card"]')).toHaveAttribute(
    'content',
    'summary_large_image',
  )
  const cohortSchema = JSON.parse(
    (await publicPage.locator('script[type="application/ld+json"]').first().textContent()) || '{}',
  ) as Record<string, unknown>
  expect(cohortSchema['@type']).toBe('WebPage')
  expect(cohortSchema.url).toBe(cohortURL)
  await expect(
    publicPage.getByRole('heading', { name: 'Agentic Guild Operations', exact: true }),
  ).toBeVisible()
  await expect(publicPage.getByText('Agents that strengthen real community work')).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Starter topics' })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Announcements' })).toBeVisible()
  await expect(
    publicPage.getByRole('link', { name: /Cohort Project Spike Portal Update/ }),
  ).toBeVisible()
  await expect(publicPage.getByText('Cohort Project Spike Sync').first()).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Log in to join' })).toHaveAttribute(
    'href',
    /\/login\?next=%2Fcohorts%2Fagentic-guild-operations/,
  )

  const cohortResponse = await publicPage.request.get('/api/cohorts', {
    params: {
      depth: '0',
      limit: '1',
      'where[slug][equals]': 'agentic-guild-operations',
    },
  })
  expect(cohortResponse.ok()).toBeTruthy()
  const cohort = (await cohortResponse.json()).docs[0]
  expect(cohort?.id).toBeTruthy()

  const enrichedCohortResponse = await adminPage.request.patch(`/api/cohorts/${cohort.id}`, {
    data: {
      _status: 'published',
      contextLinks: [
        {
          summary: 'External context remains explicit and editor curated.',
          title: 'E2E cohort reference',
          url: 'https://www.raidguild.org/',
        },
      ],
      explorationVideoURL: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
    },
  })
  expect(enrichedCohortResponse.ok()).toBeTruthy()

  await publicPage.goto(cohortPath)
  await expect(publicPage.locator('iframe[title*="what we are exploring"]')).toHaveAttribute(
    'src',
    'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE',
  )
  await expect(publicPage.getByRole('link', { name: /E2E cohort reference/ })).toHaveAttribute(
    'target',
    '_blank',
  )

  const anonymousCommitment = await publicPage.request.post('/api/cohortCommitments', {
    data: { cohort: cohort.id },
  })
  expect([401, 403]).toContain(anonymousCommitment.status())

  await adminPage.goto('/dashboard')
  await expect(adminPage.getByRole('heading', { name: 'Join Cohort 8' })).toBeVisible()
  await expect(adminPage.getByText('Agents that strengthen real community work')).toBeVisible()
  await adminPage.getByRole('link', { name: 'Join the cohort' }).click()
  await expect(adminPage).toHaveURL(new RegExp(`${cohortPath}$`))

  await adminPage.getByRole('button', { name: 'Join the cohort' }).click()
  await expect(
    adminPage.getByRole('heading', { name: 'You are connected to this cohort.' }),
  ).toBeVisible()

  const duplicateCommitment = await adminPage.request.post('/api/cohortCommitments', {
    data: { cohort: cohort.id },
  })
  expect(duplicateCommitment.ok()).toBeFalsy()

  await adminPage.getByRole('button', { name: 'Withdraw commitment' }).click()
  await expect(adminPage.getByRole('heading', { name: 'Rejoin this cohort' })).toBeVisible()
  await adminPage.getByRole('button', { name: 'Join the cohort' }).click()
  await expect(
    adminPage.getByRole('heading', { name: 'You are connected to this cohort.' }),
  ).toBeVisible()

  const gatheringInterestResponse = await adminPage.request.patch(`/api/cohorts/${cohort.id}`, {
    data: {
      _status: 'published',
      enrollmentStatus: 'closed',
      programStatus: 'gathering-interest',
    },
  })
  expect(gatheringInterestResponse.ok()).toBeTruthy()

  await publicPage.goto(cohortPath)
  await expect(publicPage.getByText('Gathering interest').first()).toBeVisible()
  await expect(
    publicPage.getByRole('heading', { name: 'Help shape this future cohort' }),
  ).toBeVisible()
  await publicPage.getByRole('link', { name: "I'm interested" }).click()
  await expect(publicPage).toHaveURL(/context=cohort-interest.*intent=interested/)
  await expect(publicPage.locator('textarea[name="message"]')).toHaveValue(
    "I'm interested in Cohort 8.",
  )

  await publicPage.goto(cohortPath)
  await publicPage.getByRole('link', { name: 'Suggest a topic' }).click()
  await expect(publicPage.locator('textarea[name="message"]')).toHaveValue(
    'I would like to suggest a future topic for Cohort 8: ',
  )

  await publicPage.goto('/')
  await expect(publicPage.getByText('Future cohort · Gathering interest')).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Signal interest' })).toBeVisible()

  const restoreCohortResponse = await adminPage.request.patch(`/api/cohorts/${cohort.id}`, {
    data: {
      _status: 'published',
      enrollmentStatus: 'open',
      programStatus: 'upcoming',
    },
  })
  expect(restoreCohortResponse.ok()).toBeTruthy()

  await verifyCohortCards(adminPage, publicPage, cohort, cohortPath)
}

async function verifyCohortCards(
  adminPage: Page,
  publicPage: Page,
  cohort: { id: number; startsAt?: string | null; endsAt?: string | null },
  cohortPath: string,
) {
  const now = Date.now()
  const daysFromNow = (days: number) => new Date(now + days * 24 * 60 * 60 * 1000).toISOString()
  const nextCohortResponse = await adminPage.request.post('/api/cohorts', {
    data: {
      _status: 'published',
      cohortNumber: 9,
      enrollmentStatus: 'open',
      programStatus: 'upcoming',
      slug: 'e2e-next-cohort',
      startsAt: daysFromNow(3),
      endsAt: daysFromNow(33),
      summary: 'An upcoming cohort with its own commitment state.',
      theme: 'Future guild work',
      title: 'E2E Next Cohort',
      visibility: 'public',
      visualVariant: 'guild',
    },
  })
  expect(nextCohortResponse.ok()).toBeTruthy()
  const nextCohort = (await nextCohortResponse.json()).doc
  try {
    const runningResponse = await adminPage.request.patch(`/api/cohorts/${cohort.id}`, {
      data: {
        _status: 'published',
        endsAt: daysFromNow(5),
        programStatus: 'upcoming',
        startsAt: daysFromNow(-25),
      },
    })
    expect(runningResponse.ok()).toBeTruthy()

    await publicPage.goto('/')
    const publicCurrentCard = publicPage.getByRole('region', { name: 'Current cohort: Cohort 8' })
    await expect(publicCurrentCard).toBeVisible()
    await expect(
      publicCurrentCard.getByRole('heading', { name: 'Cohort 8 is underway' }),
    ).toBeVisible()
    await expect(publicCurrentCard.locator(`a[href="${cohortPath}"]`)).toBeVisible()
    const publicNextCard = publicPage.getByRole('region', { name: 'Next cohort: Cohort 9' })
    await expect(publicNextCard).toBeVisible()
    await expect(publicNextCard.getByRole('heading', { name: 'Join Cohort 9' })).toBeVisible()
    await expect(publicNextCard.getByRole('link', { name: 'Join the cohort' })).toHaveAttribute(
      'href',
      '/cohorts/e2e-next-cohort',
    )
    await publicPage.goto(cohortPath)
    await expect(publicPage.getByText('Active', { exact: true })).toBeVisible()
    const publicCohortAPI = await publicPage.request.get(`/api/cohorts/${cohort.id}`)
    expect(publicCohortAPI.ok()).toBeTruthy()
    expect((await publicCohortAPI.json()).programStatus).toBe('upcoming')
    await publicPage.goto('/')
    const screenshotDir = process.env.E2E_COHORT_SCREENSHOTS_DIR
    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true })
      await publicPage.screenshot({
        path: join(screenshotDir, 'public-cohorts.png'),
        fullPage: true,
      })
      const viewport = publicPage.viewportSize()
      await publicPage.setViewportSize({ width: 390, height: 844 })
      await publicPage.screenshot({
        path: join(screenshotDir, 'public-cohorts-mobile.png'),
        fullPage: true,
      })
      if (viewport) await publicPage.setViewportSize(viewport)
    }

    const activeResponse = await adminPage.request.patch(`/api/cohorts/${cohort.id}`, {
      data: { _status: 'published', programStatus: 'active' },
    })
    expect(activeResponse.ok()).toBeTruthy()
    await adminPage.goto('/dashboard')
    const currentCard = adminPage.getByRole('region', { name: 'Current cohort: Cohort 8' })
    const nextCard = adminPage.getByRole('region', { name: 'Next cohort: Cohort 9' })
    await expect(currentCard.getByText('Committed')).toBeVisible()
    await expect(currentCard.getByRole('link', { name: 'Open your cohort' })).toHaveAttribute(
      'href',
      cohortPath,
    )
    await expect(nextCard.getByText('Enrollment open')).toBeVisible()
    await expect(nextCard.getByRole('link', { name: 'Join the cohort' })).toHaveAttribute(
      'href',
      '/cohorts/e2e-next-cohort',
    )
    if (screenshotDir) {
      await adminPage.screenshot({
        path: join(screenshotDir, 'dashboard-cohorts.png'),
        fullPage: true,
      })
      const viewport = adminPage.viewportSize()
      await adminPage.setViewportSize({ width: 390, height: 844 })
      await adminPage.screenshot({
        path: join(screenshotDir, 'dashboard-cohorts-mobile.png'),
        fullPage: true,
      })
      if (viewport) await adminPage.setViewportSize(viewport)
    }
  } finally {
    await adminPage.request.patch(`/api/cohorts/${cohort.id}`, {
      data: {
        _status: 'published',
        endsAt: cohort.endsAt || null,
        programStatus: 'upcoming',
        startsAt: cohort.startsAt || null,
      },
    })
    await adminPage.request.delete(`/api/cohorts/${nextCohort.id}`)
  }
}

async function verifyPostJoinCTAAnalytics(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const slug = `join-cta-analytics-${suffix}`
  const linkLabel = `Join from post ${suffix}`

  const response = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalLinkContent(linkLabel, '/join'),
      publishedAt: new Date().toISOString(),
      slug,
      title: `Join CTA analytics ${suffix}`,
      visibility: 'public',
    },
  })

  expect(response.status()).toBe(201)

  await installPlausibleCapture(publicPage)
  await publicPage.goto(`/posts/${slug}`)
  await publicPage.getByRole('link', { name: linkLabel }).click()
  await expect(publicPage).toHaveURL(/\/join$/)

  expect(await capturedPlausibleEvents(publicPage, 'Join CTA Clicked')).toEqual([
    {
      name: 'Join CTA Clicked',
      props: {
        placement: 'post-body',
        post_slug: slug,
        target_path: '/join',
      },
    },
  ])
}

async function verifyMapDashboard(adminPage: Page, browser: Browser, publicPage: Page) {
  await publicPage.goto('/dashboard/map')
  await expect(publicPage).toHaveURL(/\/join/)

  const suffix = Date.now()
  const password = `MapDashboard-${suffix}!`
  const email = `map-dashboard-${suffix}@example.com`

  const [roleResponse, skillResponse] = await Promise.all([
    adminPage.request.get('/api/profileRoles', {
      params: {
        depth: '0',
        limit: '1',
        'where[slug][equals]': 'warrior',
      },
    }),
    adminPage.request.get('/api/profileSkills', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
  ])

  expect(roleResponse.ok()).toBeTruthy()
  expect(skillResponse.ok()).toBeTruthy()

  const role = (await roleResponse.json()).docs[0]
  const skill = (await skillResponse.json()).docs[0]

  expect(role?.id).toBeTruthy()
  expect(skill?.id).toBeTruthy()

  const userResponse = await adminPage.request.post('/api/users', {
    data: {
      email,
      name: 'Map Dashboard Member',
      password,
      roles: ['member'],
    },
  })

  expect(userResponse.status()).toBe(201)
  const user = await userResponse.json()
  const userID = user.doc?.id || user.id

  const profileResponse = await adminPage.request.post('/api/profiles', {
    data: {
      bio: 'A member walking the map dashboard.',
      displayName: 'Map Dashboard Member',
      handle: `map-dashboard-${suffix}`,
      profileRoles: [role.id],
      profileSkills: [skill.id],
      status: 'active',
      user: userID,
      visibility: 'authenticated',
    },
  })

  expect(profileResponse.status()).toBe(201)

  const context = await browser.newContext()
  try {
    const mapPage = await context.newPage()

    await loginPortalUser(mapPage, email, password)
    await mapPage.goto('/dashboard/map')
    await expect(mapPage.getByAltText(/raidguild adventure map with forests/i)).toBeVisible()
    await expect(mapPage.getByRole('dialog', { name: /choose your guild form/i })).toBeVisible()

    await mapPage.getByRole('button', { name: /warrior/i }).click()
    await expect(mapPage.getByRole('dialog', { name: /choose your guild form/i })).toHaveCount(0)
    const warriorSprite = mapPage.getByLabel(/warrior form/i)
    await expect(warriorSprite).toBeVisible()

    const beforeWalk = await warriorSprite.boundingBox()
    expect(beforeWalk).toBeTruthy()
    await mapPage.keyboard.down('ArrowRight')
    await mapPage.waitForTimeout(350)
    await mapPage.keyboard.up('ArrowRight')
    const afterWalk = await warriorSprite.boundingBox()
    expect(afterWalk).toBeTruthy()
    expect(afterWalk!.x).toBeGreaterThan(beforeWalk!.x + 8)

    await expect(mapPage.getByRole('button', { name: /travel to slop swamp/i })).toBeDisabled()

    await mapPage.keyboard.down('ArrowRight')
    await mapPage.keyboard.down('ArrowUp')
    await mapPage.waitForTimeout(1150)
    await mapPage.keyboard.up('ArrowUp')
    await mapPage.keyboard.up('ArrowRight')

    await expect(mapPage.getByRole('region', { name: /nearby map location/i })).toContainText(
      'The Mine',
      { timeout: 10000 },
    )
    await mapPage.getByRole('button', { name: /inspect cave-in/i }).click()
    await expect(mapPage.getByRole('dialog', { name: /the mine/i })).toBeVisible({
      timeout: 10000,
    })
    await expect(mapPage.getByText(/there has been a cave-in/i)).toBeVisible()

    const leaderboardResponse = await mapPage.request.get('/api/portal/leaderboard/points')
    expect(leaderboardResponse.ok()).toBeTruthy()
    const leaderboardBody = await leaderboardResponse.json()
    expect(Array.isArray(leaderboardBody.entries)).toBeTruthy()
  } finally {
    await context.close()
  }
}

async function verifyPublishedPostsArchiveOrdering(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const oldPostTitles = Array.from(
    { length: 13 },
    (_, index) => `Archive backfill ${index} ${suffix}`,
  )
  const latestTitle = `Latest public archive post ${suffix}`

  for (const [index, title] of oldPostTitles.entries()) {
    const response = await adminPage.request.post('/api/posts', {
      data: {
        _status: 'published',
        content: lexicalContent(`Older archive post ${index}.`),
        publishedAt: new Date(Date.UTC(2025, 0, index + 1, 12)).toISOString(),
        slug: `archive-backfill-${index}-${suffix}`,
        title,
      },
    })

    expect(response.status(), `old archive post ${index} should be created`).toBe(201)
  }

  const latestResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalContent('Newest archive post.'),
      publishedAt: new Date().toISOString(),
      slug: `latest-public-archive-post-${suffix}`,
      title: latestTitle,
    },
  })

  expect(latestResponse.status()).toBe(201)

  await publicPage.goto('/posts')
  await expect(publicPage.getByRole('link', { name: latestTitle })).toBeVisible()
  const latestPostRow = publicPage.getByRole('article', { name: latestTitle })
  await expect(latestPostRow.getByRole('link', { name: 'Read post' })).toBeVisible()
  await expect(latestPostRow.locator('img')).toBeVisible()
  await expect(publicPage.getByRole('link', { name: oldPostTitles[0] })).toHaveCount(0)
}

async function verifyPublicPostsRSSFeed(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const publicTitle = `RSS public post ${suffix}`
  const memberTitle = `RSS member post ${suffix}`
  const draftTitle = `RSS draft post ${suffix}`
  const publicDescription = `RSS public description ${suffix}`

  const publicPostResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalContent('Public RSS post content fallback.'),
      meta: {
        description: publicDescription,
      },
      publishedAt: new Date().toISOString(),
      slug: `rss-public-post-${suffix}`,
      title: publicTitle,
      visibility: 'public',
    },
  })

  expect(publicPostResponse.status()).toBe(201)

  const memberPostResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalContent('Member RSS post content should stay private.'),
      publishedAt: new Date().toISOString(),
      slug: `rss-member-post-${suffix}`,
      title: memberTitle,
      visibility: 'member',
    },
  })

  expect(memberPostResponse.status()).toBe(201)

  const draftPostResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'draft',
      content: lexicalContent('Draft RSS post content should stay private.'),
      slug: `rss-draft-post-${suffix}`,
      title: draftTitle,
      visibility: 'public',
    },
  })

  expect(draftPostResponse.status()).toBe(201)

  const feedResponse = await publicPage.request.get('/feed.xml')
  expect(feedResponse.ok()).toBeTruthy()
  expect(feedResponse.headers()['content-type']).toContain('application/rss+xml')

  const feedXML = await feedResponse.text()
  expect(feedXML).toContain('<rss version="2.0"')
  expect(feedXML).toContain('RaidGuild Portal Posts')
  expect(feedXML).toContain(targetPost.title)
  expect(feedXML).toContain(publicTitle)
  expect(feedXML).toContain(publicDescription)
  expect(feedXML).not.toContain(memberTitle)
  expect(feedXML).not.toContain(draftTitle)
}

async function verifyPublicLLMsText(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const publicTitle = `LLMS public post ${suffix}`
  const memberTitle = `LLMS member post ${suffix}`
  const draftTitle = `LLMS draft post ${suffix}`
  const publicDescription = `LLMS public description ${suffix}`

  const publicPostResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalContent('Public llms.txt post content fallback.'),
      meta: {
        description: publicDescription,
      },
      publishedAt: new Date().toISOString(),
      slug: `llms-public-post-${suffix}`,
      title: publicTitle,
      visibility: 'public',
    },
  })

  expect(publicPostResponse.status()).toBe(201)

  const memberPostResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalContent('Member llms.txt post content should stay private.'),
      publishedAt: new Date().toISOString(),
      slug: `llms-member-post-${suffix}`,
      title: memberTitle,
      visibility: 'member',
    },
  })

  expect(memberPostResponse.status()).toBe(201)

  const draftPostResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'draft',
      content: lexicalContent('Draft llms.txt post content should stay private.'),
      slug: `llms-draft-post-${suffix}`,
      title: draftTitle,
      visibility: 'public',
    },
  })

  expect(draftPostResponse.status()).toBe(201)

  const llmsResponse = await publicPage.request.get('/llms.txt')
  expect(llmsResponse.ok()).toBeTruthy()
  expect(llmsResponse.headers()['content-type']).toContain('text/markdown')

  const llmsText = await llmsResponse.text()
  expect(llmsText).toContain('# RaidGuild Portal')
  expect(llmsText).toContain('## Posts And Articles')
  expect(llmsText).toContain(targetPost.title)
  expect(llmsText).toContain(publicTitle)
  expect(llmsText).toContain(publicDescription)
  expect(llmsText).not.toContain(memberTitle)
  expect(llmsText).not.toContain(draftTitle)
  expect(llmsText).not.toContain('/admin')
  expect(llmsText).not.toContain('/next/preview')
  expect(llmsText).not.toContain('sourceArtifact')

  const htmlResponse = await publicPage.request.get('/')
  expect(htmlResponse.headers()['content-type']).toContain('text/html')
  expect(htmlResponse.headers().link).toContain('</llms.txt>; rel="service-doc"')
  expect(htmlResponse.headers().link).toContain('</sitemap.xml>; rel="sitemap"')

  const markdownHeaders = { Accept: 'text/html, text/markdown; q=0.9' }
  const homeMarkdown = await publicPage.request.get('/', { headers: markdownHeaders })
  expect(homeMarkdown.headers()['content-type']).toContain('text/markdown')
  expect(await homeMarkdown.text()).toContain('# RaidGuild Portal')

  const listMarkdown = await publicPage.request.get('/posts', { headers: markdownHeaders })
  expect(listMarkdown.headers()['content-type']).toContain('text/markdown')
  expect(await listMarkdown.text()).toContain(publicTitle)

  const detailMarkdown = await publicPage.request.get(`/posts/llms-public-post-${suffix}`, {
    headers: markdownHeaders,
  })
  expect(detailMarkdown.headers()['content-type']).toContain('text/markdown')
  expect(await detailMarkdown.text()).toContain(publicTitle)

  const privateMarkdown = await publicPage.request.get(`/posts/llms-member-post-${suffix}`, {
    headers: markdownHeaders,
  })
  expect(privateMarkdown.status()).toBe(404)
  expect(await privateMarkdown.text()).not.toContain(memberTitle)

  for (const excludedPath of ['/admin', '/api/users', '/login', '/dashboard', '/me']) {
    const excludedResponse = await publicPage.request.get(excludedPath, {
      headers: { Accept: 'text/markdown' },
      maxRedirects: 0,
    })
    expect(excludedResponse.headers()['content-type'] || '').not.toContain('text/markdown')
  }
}

async function verifyCrawlerDiscovery(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const publicSlug = `sitemap-public-post-${suffix}`
  const memberSlug = `sitemap-member-post-${suffix}`
  const draftSlug = `sitemap-draft-post-${suffix}`

  for (const data of [
    {
      _status: 'published',
      content: lexicalContent('Public sitemap content.'),
      publishedAt: new Date().toISOString(),
      slug: publicSlug,
      title: `Sitemap public post ${suffix}`,
      visibility: 'public',
    },
    {
      _status: 'published',
      content: lexicalContent('Member sitemap content.'),
      publishedAt: new Date().toISOString(),
      slug: memberSlug,
      title: `Sitemap member post ${suffix}`,
      visibility: 'member',
    },
    {
      _status: 'draft',
      content: lexicalContent('Draft sitemap content.'),
      slug: draftSlug,
      title: `Sitemap draft post ${suffix}`,
      visibility: 'public',
    },
  ]) {
    const response = await adminPage.request.post('/api/posts', { data })
    expect(response.status()).toBe(201)
  }

  const robotsResponse = await publicPage.request.get('/robots.txt')
  expect(robotsResponse.ok()).toBeTruthy()
  expect(robotsResponse.headers()['content-type']).toContain('text/plain')

  const robotsText = await robotsResponse.text()
  expect(robotsText).toContain('Allow: /')
  expect(robotsText).toContain('Disallow: /admin/')
  expect(robotsText).toContain('Disallow: /api/')
  expect(robotsText).toContain('Host: https://portal.raidguild.org')
  expect(robotsText).toContain('Sitemap: https://portal.raidguild.org/sitemap.xml')
  expect(robotsText).toContain('Content-Signal: search=yes, ai-input=yes, ai-train=no')
  for (const agent of [
    'GPTBot',
    'ChatGPT-User',
    'OAI-SearchBot',
    'Google-Extended',
    'ClaudeBot',
    'Claude-Web',
    'anthropic-ai',
    'PerplexityBot',
    'CCBot',
    'Amazonbot',
    'Bytespider',
    'Applebot-Extended',
    'cohere-ai',
  ]) {
    expect(robotsText).toContain(`User-agent: ${agent}\nAllow: /`)
  }
  expect(robotsText).toMatch(
    /Sitemap: https:\/\/portal\.raidguild\.org\/sitemaps\/sitemap\/posts-\d+\.xml/,
  )
  // Module detail pages require authentication, so anonymous sitemap generation must not query
  // the modules collection or advertise module-detail shards.
  expect(robotsText).not.toContain('/sitemaps/sitemap/modules-')

  const sitemapURLs = [...robotsText.matchAll(/^Sitemap: (https:\/\/[^\s]+)$/gm)].map(
    (match) => match[1],
  )
  const sitemapXMLDocuments: string[] = []

  for (const path of [
    '/sitemaps/sitemap/posts-0',
    '/sitemaps/sitemap/modules-0.xml',
    '/sitemaps/sitemap/posts-999999.xml',
  ]) {
    expect((await publicPage.request.get(path)).status()).toBe(404)
  }

  for (const sitemapURL of sitemapURLs) {
    const response = await publicPage.request.get(new URL(sitemapURL).pathname)
    expect(response.ok()).toBeTruthy()
    expect(response.headers()['content-type']).toContain('application/xml')

    const cachedResponse = await publicPage.request.get(new URL(sitemapURL).pathname)
    expect(cachedResponse.ok()).toBeTruthy()
    expect(cachedResponse.headers()['x-nextjs-cache']).toBe('HIT')

    const xml = await response.text()
    expect(xml).toContain('<urlset')
    expect([...xml.matchAll(/<loc>/g)].length).toBeLessThanOrEqual(5000)
    sitemapXMLDocuments.push(xml)
  }

  const sitemapXML = sitemapXMLDocuments.join('\n')
  expect(sitemapXML).toContain('<loc>https://portal.raidguild.org/</loc>')
  expect(sitemapXML).toContain(`<loc>https://portal.raidguild.org/posts/${publicSlug}</loc>`)
  expect(sitemapXML).not.toContain(memberSlug)
  expect(sitemapXML).not.toContain(draftSlug)

  const locations = [...sitemapXML.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])
  expect(locations.length).toBeGreaterThan(1)
  expect(new Set(locations).size).toBe(locations.length)
  expect(locations.every((url) => url.startsWith('https://portal.raidguild.org/'))).toBe(true)

  for (const excludedPath of ['/admin', '/api/', '/login', '/me/', '/search', '/next/preview']) {
    expect(locations.some((url) => new URL(url).pathname.startsWith(excludedPath))).toBe(false)
  }
}

async function verifyAdminPostPublishPersists(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const title = `Admin publish persistence ${suffix}`
  const slug = `admin-publish-persistence-${suffix}`

  const createResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'draft',
      content: lexicalContent(
        'This draft should stay published after using the admin publish action.',
      ),
      slug,
      title,
    },
  })

  expect(createResponse.status()).toBe(201)

  const createdPostsResponse = await adminPage.request.get('/api/posts', {
    params: {
      depth: '0',
      limit: '1',
      'where[slug][equals]': slug,
    },
  })

  expect(createdPostsResponse.ok()).toBeTruthy()
  const createdPostsBody = await createdPostsResponse.json()
  const draftPost = createdPostsBody.docs[0]

  expect(draftPost?.id).toBeTruthy()

  await adminPage.goto(`/admin/collections/posts/${draftPost.id}`)
  await expect(adminPage.getByText(/Status:\s*Draft/)).toBeVisible()

  await adminPage.getByRole('button', { name: /publish changes/i }).click()
  await expect(adminPage.getByText(/Status:\s*Published/)).toBeVisible({ timeout: 30000 })

  await adminPage.reload()
  await expect(adminPage.getByText(/Status:\s*Published/)).toBeVisible({ timeout: 30000 })

  const publicApiResponse = await publicPage.request.get('/api/posts', {
    params: {
      depth: '0',
      limit: '1',
      'where[slug][equals]': slug,
      'where[_status][equals]': 'published',
    },
  })

  expect(publicApiResponse.ok()).toBeTruthy()
  const publicApiBody = await publicApiResponse.json()
  expect(publicApiBody.docs).toHaveLength(1)

  await publicPage.goto(`/posts/${slug}`)
  await expect(publicPage.getByRole('heading', { exact: true, name: title })).toBeVisible()

  const listTitle = `Lexical list regression ${suffix}`
  const listSlug = `lexical-list-regression-${suffix}`
  const listResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalListContent(['First list item', 'Second list item']),
      publishedAt: new Date().toISOString(),
      slug: listSlug,
      title: listTitle,
    },
  })

  expect(listResponse.status()).toBe(201)

  const listResponseBody = await listResponse.json()
  const listPost = listResponseBody.doc ?? listResponseBody

  expect(listPost?.id).toBeTruthy()

  await adminPage.goto(`/admin/collections/posts/${listPost.id}`)
  await expect(adminPage.getByText(/Something went wrong/i)).toHaveCount(0)
  await expect(adminPage.getByRole('heading', { exact: true, name: listTitle })).toBeVisible()

  await publicPage.goto(`/posts/${listSlug}`)
  await expect(
    publicPage.getByRole('listitem').filter({ hasText: 'First list item' }),
  ).toBeVisible()
}

async function verifyInteractivePostEmbed(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const title = `Interactive artifact post ${suffix}`
  const slug = `interactive-artifact-post-${suffix}`
  const artifactTitle = 'RaidGuild BD thread journeys'
  const artifactURL = 'https://portal-artifacts-production.up.railway.app/bd-thread-journeys/'
  const unsafeArtifactURL = 'https://example.com/unapproved-artifact/'

  const approvedNewsletter = renderPortalPostEmail({
    portalURL: 'https://portal.raidguild.org',
    post: {
      content: lexicalContentWithInteractiveEmbed({
        caption: 'Approved newsletter fallback.',
        height: 560,
        title: artifactTitle,
        url: artifactURL,
      }),
      slug,
    },
    subject: title,
  })
  expect(approvedNewsletter.text).toContain(`${artifactTitle} ${artifactURL}`)

  const unsafeNewsletter = renderPortalPostEmail({
    portalURL: 'https://portal.raidguild.org',
    post: {
      content: lexicalContentWithInteractiveEmbed({
        caption: 'Unsafe newsletter fallback.',
        height: 560,
        title: artifactTitle,
        url: unsafeArtifactURL,
      }),
      slug,
    },
    subject: title,
  })
  expect(unsafeNewsletter.html).not.toContain(unsafeArtifactURL)
  expect(unsafeNewsletter.text).not.toContain(unsafeArtifactURL)

  const invalidResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      content: lexicalContentWithInteractiveEmbed({
        caption: 'Unapproved embed must be rejected.',
        height: 560,
        title: artifactTitle,
        url: unsafeArtifactURL,
      }),
      slug: `${slug}-invalid`,
      title: `${title} invalid`,
      visibility: 'public',
    },
  })

  expect(invalidResponse.status()).toBe(400)

  const createResponse = await adminPage.request.post('/api/posts', {
    data: {
      _status: 'published',
      artifactKind: 'embed',
      content: lexicalContentWithInteractiveEmbed({
        caption: 'Concept demonstration from a RaidGuild content workshop.',
        height: 560,
        title: artifactTitle,
        url: artifactURL,
      }),
      slug,
      title,
      visibility: 'public',
    },
  })

  expect(createResponse.status()).toBe(201)

  await publicPage.goto(`/posts/${slug}`)
  const iframe = publicPage.locator(`iframe[title="${artifactTitle}"]`)
  await expect(iframe).toHaveAttribute('src', artifactURL)
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer')
  await expect(iframe).toHaveAttribute('height', '560')
  await expect(
    publicPage.getByText('Concept demonstration from a RaidGuild content workshop.'),
  ).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Open interactive' })).toHaveAttribute(
    'href',
    artifactURL,
  )
}

async function verifyPublicHome(adminPage: Page, page: Page) {
  const commerceResponse = await adminPage.request.post('/api/modules', {
    data: {
      name: 'RaidGuild Store and Commerce',
      slug: 'commerce',
      summary: 'Browse the RaidGuild store and member workspace.',
      category: 'tools',
      visibility: 'public',
      status: 'active',
      enabled: true,
      moduleKind: 'external',
      authMode: 'signed_launch',
      externalCallbackURL:
        'https://raidguild-commerce-production.up.railway.app/api/auth/portal/callback',
      launchAudience: 'raidguild-commerce',
      launchSecretEnvKey: 'E2E_EXTERNAL_MODULE_LAUNCH_SECRET',
    },
  })
  expect(commerceResponse.status(), JSON.stringify(await commerceResponse.json())).toBe(201)

  const fixtures = [
    {
      name: 'Handbook',
      slug: 'handbook',
      category: 'knowledge',
      visibility: 'public',
      entryRoute: 'https://handbook.raidguild.org/',
    },
    {
      name: 'Featured Game One',
      slug: 'featured-game-one',
      category: 'games',
      visibility: 'public',
      entryRoute: 'https://example.com/game-one',
    },
    {
      name: 'Featured Game Two',
      slug: 'featured-game-two',
      category: 'games',
      visibility: 'public',
      entryRoute: 'https://example.com/game-two',
    },
    {
      name: 'Private Featured Game',
      slug: 'private-featured-game',
      category: 'games',
      visibility: 'member',
      entryRoute: 'https://example.com/private-game',
    },
    {
      name: 'Disabled Featured Game',
      slug: 'disabled-featured-game',
      category: 'games',
      visibility: 'public',
      entryRoute: 'https://example.com/disabled-game',
      enabled: false,
    },
    {
      name: 'Archived Featured Game',
      slug: 'archived-featured-game',
      category: 'games',
      visibility: 'public',
      entryRoute: 'https://example.com/archived-game',
      status: 'archived',
    },
  ] as const
  for (const fixture of fixtures) {
    const response = await adminPage.request.post('/api/modules', {
      data: {
        status: 'active',
        enabled: true,
        ...fixture,
        summary: `E2E fixture for ${fixture.name}.`,
        moduleKind: 'external',
        authMode: 'none',
      },
    })
    expect(response.status(), JSON.stringify(await response.json())).toBe(201)
  }

  await page.goto('/')
  const featured = page.getByRole('region', { name: 'Featured Modules' })
  await expect(featured.getByRole('heading', { name: 'RaidGuild Store' })).toBeVisible()
  await expect(featured.getByRole('link', { name: 'Visit store RaidGuild Store' })).toHaveAttribute(
    'href',
    'https://raidguild-commerce-production.up.railway.app/',
  )
  await expect(featured.getByRole('heading', { name: 'Handbook' })).toBeVisible()
  await expect(featured.getByRole('link', { name: 'Open module Handbook' })).toHaveAttribute(
    'href',
    'https://handbook.raidguild.org/',
  )
  const publicGameNames = ['Featured Game One', 'Featured Game Two']
  const publicGamesShown = await Promise.all(
    publicGameNames.map((name) => featured.getByRole('heading', { name }).count()),
  )
  expect(publicGamesShown.reduce((sum, count) => sum + count, 0)).toBe(1)
  await expect(featured.locator('article')).toHaveCount(3)
  await expect(featured.getByText('Private Featured Game')).toHaveCount(0)
  await expect(featured.getByText('Disabled Featured Game')).toHaveCount(0)
  await expect(featured.getByText('Archived Featured Game')).toHaveCount(0)
  await adminPage.goto('/dashboard')
  const memberFeatured = adminPage.getByRole('region', { name: 'Featured Modules' })
  await expect(memberFeatured.getByRole('heading', { name: 'RaidGuild Store' })).toBeVisible()
  await expect(
    memberFeatured.getByRole('link', { name: 'Launch app RaidGuild Store' }),
  ).toHaveAttribute('href', '/api/modules/commerce/launch')
  await expect(memberFeatured.getByRole('heading', { name: 'Handbook' })).toBeVisible()
  await expect(memberFeatured.locator('article')).toHaveCount(3)
  await expect(adminPage.getByRole('heading', { name: 'RaidGuild Status' })).toHaveCount(0)
  if (process.env.E2E_CAPTURE_FEATURED === '1') {
    await featured.screenshot({ path: 'test-results/featured-public-desktop.png' })
    await memberFeatured.screenshot({ path: 'test-results/featured-member-desktop.png' })
    await page.setViewportSize({ width: 390, height: 844 })
    await adminPage.setViewportSize({ width: 390, height: 844 })
    await featured.screenshot({ path: 'test-results/featured-public-mobile.png' })
    await memberFeatured.screenshot({ path: 'test-results/featured-member-mobile.png' })
    await page.setViewportSize({ width: 1280, height: 720 })
    await adminPage.setViewportSize({ width: 1280, height: 720 })
  }
  const header = page.locator('header').first()

  await expect(header.getByRole('link', { name: 'Posts' })).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: 'A digital coworking space for builders' }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Join RaidGuild' })).toBeVisible()
  await expect(page.getByText('Bringing a project or bounty?')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Sponsor an opportunity' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Next public session' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Upcoming Sessions' })).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Weekly Brief: Project Spike Momentum' }),
  ).toBeVisible()
  await expect(
    page.getByText('The weekly media export will appear here when it is attached.'),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Join for daily briefs' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'View sessions' }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'RaidGuild Cohorts' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Find a Team' })).toHaveCount(0)
  await expect(page.getByText('Agents that strengthen real community work')).toBeVisible()
  const nextCohortCard = page.getByRole('region', { name: 'Next cohort: Cohort 8' })
  await expect(nextCohortCard.getByRole('link', { name: 'Join the cohort' })).toHaveAttribute(
    'href',
    '/cohorts/agentic-guild-operations',
  )
  await expect(page.getByRole('heading', { name: 'Ready to participate?' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Join the portal' })).toBeVisible()
}

async function verifySeededProjectSpike(page: Page) {
  await page.goto('/projects')
  await expect(page.getByRole('heading', { name: 'Active project spikes' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Cohort Project Spike Portal' })).toBeVisible()
  await page
    .getByRole('article')
    .filter({ hasText: 'Cohort Project Spike Portal' })
    .getByRole('link', { name: 'View project' })
    .click()

  await expect(page).toHaveURL(/\/projects\/cohort-project-spike-portal/)
  await expect(page.getByRole('heading', { name: 'Cohort Project Spike Portal' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What is happening' })).toBeVisible()
  await expect(page.getByText('Defining the project spike object')).toBeVisible()
  await expect(page.getByText('Calendar and session coordination')).toBeVisible()
  await expect(
    page.getByText('Group narrowed the portal around project spikes instead of broad PM tooling.'),
  ).toBeVisible()
  await expect(page.getByText('Cohort Project Spike Sync')).toBeVisible()
  await expect(page.getByText('Discord #cohort-voice')).toBeVisible()
  await expect(page.getByText('Render the Update Brief')).toBeVisible()
}

async function verifyServerSideListSearch(authenticatedPage: Page, publicPage: Page) {
  await authenticatedPage.goto('/members?q=Warrior')
  await expect(authenticatedPage.getByRole('heading', { name: 'Member directory' })).toBeVisible()
  await expect(authenticatedPage.getByRole('link', { name: /Playwright Admin/ })).toBeVisible()

  await publicPage.goto('/projects?q=Cohort')
  await expect(publicPage.getByRole('heading', { name: 'Active project spikes' })).toBeVisible()
  await expect(
    publicPage.getByRole('heading', { name: 'Cohort Project Spike Portal' }),
  ).toBeVisible()

  await publicPage.goto('/events?q=Cohort')
  await expect(publicPage.getByRole('heading', { name: 'Cohort sessions' })).toBeVisible()
  await expect(publicPage.getByText('Cohort Project Spike Sync')).toBeVisible()
}

async function verifyContributionRequests(adminPage: Page, browser: Browser, publicPage: Page) {
  const suffix = Date.now()
  const title = `Good first contribution ${suffix}`
  const slug = `good-first-contribution-${suffix}`

  const [projectResponse, eventResponse, profileResponse, skillResponse] = await Promise.all([
    adminPage.request.get('/api/projects', {
      params: {
        depth: '0',
        limit: '1',
        'where[slug][equals]': 'cohort-project-spike-portal',
      },
    }),
    adminPage.request.get('/api/events', {
      params: {
        depth: '0',
        limit: '1',
        'where[title][equals]': 'Cohort Project Spike Sync',
      },
    }),
    adminPage.request.get('/api/profiles', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
    adminPage.request.get('/api/profileSkills', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
  ])

  expect(projectResponse.ok()).toBeTruthy()
  expect(eventResponse.ok()).toBeTruthy()
  expect(profileResponse.ok()).toBeTruthy()
  expect(skillResponse.ok()).toBeTruthy()

  const project = (await projectResponse.json()).docs?.[0]
  const event = (await eventResponse.json()).docs?.[0]
  const profile = (await profileResponse.json()).docs?.[0]
  const skill = (await skillResponse.json()).docs?.[0]

  expect(project?.id).toBeTruthy()
  expect(event?.id).toBeTruthy()
  expect(profile?.id).toBeTruthy()
  expect(skill?.id).toBeTruthy()

  const requestResponse = await adminPage.request.post('/api/contributionRequests', {
    data: {
      title,
      slug,
      summary: 'Help polish a small, well-scoped portal contribution.',
      body: 'This should be visible from the linked project, session, and request detail page.',
      owner: profile.id,
      project: project.id,
      profileSkills: [skill.id],
      relatedEvents: [event.id],
      requestStatus: 'open',
      requestType: 'good_first_contribution',
      responseURL: `/projects/${project.slug}`,
      publishedAt: new Date().toISOString(),
      visibility: 'public',
      _status: 'published',
    },
  })

  expect(requestResponse.status()).toBe(201)
  const requestBody = await requestResponse.json()
  const requestID = requestBody.doc?.id || requestBody.id
  expect(requestID).toBeTruthy()

  await publicPage.goto(`/projects/${project.slug}`)
  await expect(publicPage.getByRole('heading', { name: 'Contribution Requests' })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: title })).toBeVisible()
  await expect(
    publicPage.getByText('Good first contribution', { exact: true }).first(),
  ).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Comments' })).toHaveCount(0)

  const projectCommentContent = `Project comment ${suffix}`
  const anonymousProjectCommentResponse = await publicPage.request.post('/api/comments', {
    data: {
      content: `Anonymous ${projectCommentContent}`,
      parent: {
        relationTo: 'projects',
        value: project.id,
      },
    },
  })
  expect(anonymousProjectCommentResponse.status()).toBe(403)

  const projectCommentResponse = await adminPage.request.post('/api/comments', {
    data: {
      content: projectCommentContent,
      isApproved: true,
      parent: {
        relationTo: 'projects',
        value: project.id,
      },
      publishedAt: new Date().toISOString(),
    },
  })
  expect(projectCommentResponse.status()).toBe(201)

  await adminPage.goto(`/projects/${project.slug}`)
  await expect(adminPage.getByRole('heading', { name: 'Comments' })).toBeVisible()
  await expect(adminPage.getByText(projectCommentContent)).toBeVisible()

  await publicPage.goto(`/projects/${project.slug}`)
  await expect(publicPage.getByRole('heading', { name: 'Comments' })).toHaveCount(0)
  await expect(publicPage.getByText(projectCommentContent)).toHaveCount(0)

  await publicPage.goto(`/events/${event.id}`)
  await expect(publicPage.getByRole('heading', { name: 'Contribution Requests' })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: title })).toBeVisible()

  const detailResponse = await publicPage.goto(`/requests/${slug}`)
  expect(detailResponse?.ok()).toBeTruthy()
  await expect(publicPage.getByRole('heading', { name: title })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Useful Skills' })).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Respond' })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Comments' })).toBeVisible()

  const commentContent = `Request comment ${suffix}`
  const commentResponse = await adminPage.request.post('/api/comments', {
    data: {
      content: commentContent,
      isApproved: true,
      parent: {
        relationTo: 'contributionRequests',
        value: requestID,
      },
      publishedAt: new Date().toISOString(),
    },
  })

  expect(commentResponse.status()).toBe(201)

  await publicPage.goto(`/requests/${slug}`)
  await expect(publicPage.getByText(commentContent)).toBeVisible()

  const stewardPassword = 'ChangeMe123!'
  const stewardEmail = `project-steward-${suffix}@example.com`
  const stewardDisplayName = `Project Steward ${suffix}`
  const stewardHandle = `project-steward-${suffix}`
  const stewardProjectTitle = `Stewarded Project ${suffix}`
  const stewardProjectSlug = `stewarded-project-${suffix}`
  const stewardActivityTitle = `Steward activity ${suffix}`
  const stewardRequestTitle = `Steward request ${suffix}`
  const stewardRequestSlug = `steward-request-${suffix}`

  const roleResponse = await adminPage.request.get('/api/profileRoles', {
    params: {
      depth: '0',
      limit: '1',
    },
  })
  expect(roleResponse.ok()).toBeTruthy()
  const roleID = (await roleResponse.json()).docs?.[0]?.id
  expect(roleID).toBeTruthy()

  const stewardUserResponse = await adminPage.request.post('/api/users', {
    data: {
      email: stewardEmail,
      name: stewardDisplayName,
      password: stewardPassword,
      roles: ['member'],
    },
  })
  expect(stewardUserResponse.status()).toBe(201)
  const stewardUser = await stewardUserResponse.json()
  const stewardUserID = stewardUser.doc?.id || stewardUser.id

  const stewardProfileResponse = await adminPage.request.post('/api/profiles', {
    data: {
      bio: 'A member profile stewarding a project surface.',
      displayName: stewardDisplayName,
      handle: stewardHandle,
      profileRoles: [roleID],
      profileSkills: [skill.id],
      status: 'active',
      user: stewardUserID,
      visibility: 'public',
    },
  })
  expect(stewardProfileResponse.status()).toBe(201)
  const stewardProfile = await stewardProfileResponse.json()
  const stewardProfileID = stewardProfile.doc?.id || stewardProfile.id

  const stewardProjectResponse = await adminPage.request.post('/api/projects', {
    data: {
      title: stewardProjectTitle,
      summary: 'A project maintained by a member steward.',
      lastActiveAt: new Date().toISOString(),
      projectStatus: 'active',
      publishedAt: new Date().toISOString(),
      slug: stewardProjectSlug,
      stewards: [stewardProfileID],
      visibility: 'public',
      _status: 'published',
    },
  })
  expect(stewardProjectResponse.status()).toBe(201)
  const stewardProject = await stewardProjectResponse.json()
  const stewardProjectID = stewardProject.doc?.id || stewardProject.id

  const stewardContext = await browser.newContext()
  const stewardPage = await stewardContext.newPage()
  await stewardPage.goto('/login')
  await fillFirst(stewardPage.getByLabel(/^email$/i), stewardEmail)
  await fillFirst(stewardPage.getByLabel(/^password$/i), stewardPassword)
  await stewardPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(stewardPage).toHaveURL(/\/dashboard/)

  const stewardProjectPatchResponse = await stewardPage.request.patch(
    `/api/projects/${stewardProjectID}`,
    {
      data: {
        contributors: [stewardProfileID],
        resources: [
          {
            label: 'Steward notes',
            resourceType: 'doc',
            url: 'https://example.com/steward-notes',
          },
        ],
      },
    },
  )
  expect(stewardProjectPatchResponse.status()).toBe(200)

  const stewardActivityResponse = await stewardPage.request.post('/api/activityItems', {
    data: {
      activityType: 'contribution',
      body: 'The project steward attached a factual update.',
      happenedAt: new Date().toISOString(),
      relatedProject: stewardProjectID,
      title: stewardActivityTitle,
      visibility: 'public',
      _status: 'published',
    },
  })
  expect(stewardActivityResponse.status()).toBe(201)

  const stewardRequestResponse = await stewardPage.request.post('/api/contributionRequests', {
    data: {
      title: stewardRequestTitle,
      slug: stewardRequestSlug,
      summary: 'A project steward can publish a project-scoped request.',
      body: 'This request is tied to a stewarded project.',
      owner: stewardProfileID,
      project: stewardProjectID,
      requestStatus: 'open',
      requestType: 'help_wanted',
      visibility: 'public',
      _status: 'published',
    },
  })
  expect(stewardRequestResponse.status()).toBe(201)

  await stewardPage.goto(`/projects/${stewardProjectSlug}`)
  await stewardPage.getByRole('link', { name: 'Manage project' }).click()
  await expect(stewardPage).toHaveURL(new RegExp(`/projects/${stewardProjectSlug}/edit`))
  await fillFirst(
    stewardPage.getByLabel('Summary'),
    'A project maintained by a member steward through the frontend.',
  )
  await fillFirst(stewardPage.getByLabel('Primary CTA label'), 'Open steward notes')
  await fillFirst(stewardPage.getByLabel('Primary CTA URL'), 'https://example.com/steward-notes')
  await stewardPage.getByRole('button', { name: 'Save project' }).click()
  await expect(stewardPage).toHaveURL(new RegExp(`/projects/${stewardProjectSlug}`))
  await expect(stewardPage.getByRole('link', { name: 'Open steward notes' })).toBeVisible()

  await stewardPage.goto(`/requests/new?project=${stewardProjectID}`)
  await expect(stewardPage.getByLabel('Publish immediately')).toBeChecked()
  await stewardContext.close()

  await publicPage.goto(`/projects/${stewardProjectSlug}`)
  await expect(publicPage.getByText(stewardDisplayName).first()).toBeVisible()
  await expect(publicPage.getByText(stewardActivityTitle)).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: stewardRequestTitle })).toBeVisible()
}

async function verifyMemberOnlyProjectVisibility(
  adminPage: Page,
  browser: Browser,
  publicPage: Page,
) {
  const moduleSlug = `member-only-module-${Date.now()}`
  const memberOnlyProjectTitle = 'Member Only Project Spike'
  const memberOnlyProjectSlug = 'member-only-project-spike'
  const memberOnlyEventTitle = 'Member Only Planning Session'
  const memberOnlyPostTitle = 'Member Only Field Note'
  const memberOnlyPostSlug = 'member-only-field-note'
  const memberEmail = 'project-member@example.com'
  const contributorEmail = 'project-contributor@example.com'
  const agentEmail = 'project-agent@example.com'
  const editorEmail = 'project-editor@example.com'
  const password = 'ChangeMe123!'
  const startsAt = new Date(Date.now() + 36 * 60 * 60 * 1000)

  const projectResponse = await adminPage.request.post('/api/projects', {
    data: {
      title: memberOnlyProjectTitle,
      summary: 'A project spike that should only be visible to users with the member role.',
      currentState: [
        {
          body: 'Member-only collaboration details are visible after member login.',
        },
      ],
      lastActiveAt: new Date().toISOString(),
      projectStatus: 'active',
      publishedAt: new Date().toISOString(),
      slug: memberOnlyProjectSlug,
      slugLock: true,
      visibility: 'member',
      _status: 'published',
    },
  })

  expect(projectResponse.status()).toBe(201)

  const eventResponse = await adminPage.request.post('/api/events', {
    data: {
      title: memberOnlyEventTitle,
      summary: 'A planning session that should only be visible to users with the member role.',
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 30 * 60 * 1000).toISOString(),
      sessionType: 'workshop',
      publishedAt: new Date().toISOString(),
      visibility: 'member',
      _status: 'published',
    },
  })

  expect(eventResponse.status()).toBe(201)
  const eventBody = await eventResponse.json()
  const memberOnlyEventID = eventBody.doc?.id || eventBody.id
  expect(memberOnlyEventID).toBeTruthy()
  const memberTranscript = '# Member planning transcript'
  const memberTranscriptSave = await adminPage.request.post('/api/events/artifacts/ingest', {
    data: {
      eventID: memberOnlyEventID,
      transcript: {
        markdown: memberTranscript,
        sourceSessionID: '64702ca2-a6ba-448d-b9c4-b924cbeae222',
      },
    },
  })
  expect(memberTranscriptSave.ok()).toBeTruthy()

  const postResponse = await adminPage.request.post('/api/posts', {
    data: {
      title: memberOnlyPostTitle,
      slug: memberOnlyPostSlug,
      content: lexicalContent('Member-only post details are visible after member login.'),
      publishedAt: new Date().toISOString(),
      visibility: 'member',
      _status: 'published',
    },
  })

  expect(postResponse.status()).toBe(201)

  const moduleResponse = await adminPage.request.post('/api/modules', {
    data: {
      name: 'Member Only Module',
      slug: moduleSlug,
      summary: 'A module that should only be visible to users with the member role.',
      status: 'active',
      visibility: 'member',
      enabled: true,
    },
  })

  expect(moduleResponse.status()).toBe(201)

  const memberResponse = await adminPage.request.post('/api/users', {
    data: {
      email: memberEmail,
      name: 'Project Member',
      password,
      roles: ['member'],
    },
  })

  expect(memberResponse.status()).toBe(201)

  const contributorResponse = await adminPage.request.post('/api/users', {
    data: {
      email: contributorEmail,
      name: 'Project Contributor',
      password,
      roles: ['contributor'],
    },
  })

  expect(contributorResponse.status()).toBe(201)

  const agentResponse = await adminPage.request.post('/api/users', {
    data: {
      email: agentEmail,
      name: 'Project Agent',
      password,
      roles: ['agent'],
    },
  })

  expect(agentResponse.status()).toBe(201)

  const editorResponse = await adminPage.request.post('/api/users', {
    data: {
      email: editorEmail,
      name: 'Project Editor',
      password,
      roles: ['editor'],
    },
  })

  expect(editorResponse.status()).toBe(201)

  await publicPage.goto('/projects')
  await expect(publicPage.getByRole('heading', { name: memberOnlyProjectTitle })).toHaveCount(0)
  const publicDetailResponse = await publicPage.goto(`/projects/${memberOnlyProjectSlug}`)
  expect(publicDetailResponse?.status()).toBe(404)
  await publicPage.goto('/events')
  await expect(publicPage.getByText(memberOnlyEventTitle)).toHaveCount(0)
  const publicEventDetailResponse = await publicPage.goto(`/events/${memberOnlyEventID}`)
  expect(publicEventDetailResponse?.status()).toBe(404)
  expect((await publicPage.request.get(`/api/events/${memberOnlyEventID}/transcript`)).status()).toBe(404)
  await publicPage.goto('/posts')
  await expect(publicPage.getByRole('link', { name: memberOnlyPostTitle })).toHaveCount(0)
  const publicPostDetailResponse = await publicPage.goto(`/posts/${memberOnlyPostSlug}`)
  expect(publicPostDetailResponse?.status()).toBe(200)
  await expect(
    publicPage.getByRole('heading', { name: 'This post requires Portal access' }),
  ).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: memberOnlyPostTitle })).toHaveCount(0)

  const contributorContext = await browser.newContext()
  const contributorPage = await contributorContext.newPage()
  await contributorPage.goto('/login')
  await fillFirst(contributorPage.getByLabel(/^email$/i), contributorEmail)
  await fillFirst(contributorPage.getByLabel(/^password$/i), password)
  await contributorPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(contributorPage).toHaveURL(/\/dashboard/)
  await contributorPage.goto('/projects')
  await expect(contributorPage.getByRole('heading', { name: memberOnlyProjectTitle })).toHaveCount(
    0,
  )
  const contributorDetailResponse = await contributorPage.goto(`/projects/${memberOnlyProjectSlug}`)
  expect(contributorDetailResponse?.status()).toBe(404)
  await contributorPage.goto('/events')
  await expect(contributorPage.getByText(memberOnlyEventTitle)).toHaveCount(0)
  const contributorEventDetailResponse = await contributorPage.goto(`/events/${memberOnlyEventID}`)
  expect(contributorEventDetailResponse?.status()).toBe(404)
  expect((await contributorPage.request.get(`/api/events/${memberOnlyEventID}/transcript`)).status()).toBe(404)
  await contributorPage.goto('/posts')
  await expect(contributorPage.getByRole('link', { name: memberOnlyPostTitle })).toHaveCount(0)
  const contributorPostDetailResponse = await contributorPage.goto(`/posts/${memberOnlyPostSlug}`)
  expect(contributorPostDetailResponse?.status()).toBe(200)
  await expect(
    contributorPage.getByRole('heading', { name: 'This post requires Portal access' }),
  ).toBeVisible()
  await expect(contributorPage.getByRole('heading', { name: memberOnlyPostTitle })).toHaveCount(0)
  await contributorPage.goto('/modules')
  await expect(contributorPage.getByText('Member Only Module')).toHaveCount(0)
  const contributorModuleDetailResponse = await contributorPage.goto(`/modules/${moduleSlug}`)
  expect(contributorModuleDetailResponse?.status()).toBe(404)
  await expect(contributorPage.getByRole('heading', { name: 'Member Only Module' })).toHaveCount(0)
  await contributorContext.close()

  const memberContext = await browser.newContext()
  const memberPage = await memberContext.newPage()
  await memberPage.goto('/login')
  await fillFirst(memberPage.getByLabel(/^email$/i), memberEmail)
  await fillFirst(memberPage.getByLabel(/^password$/i), password)
  await memberPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(memberPage).toHaveURL(/\/dashboard/)
  await memberPage.goto('/projects')
  await expect(memberPage.getByRole('heading', { name: memberOnlyProjectTitle })).toBeVisible()
  await memberPage.goto(`/projects/${memberOnlyProjectSlug}`)
  await expect(memberPage.getByRole('heading', { name: memberOnlyProjectTitle })).toBeVisible()
  await expect(memberPage.getByText('Member-only collaboration details')).toBeVisible()
  await memberPage.goto('/events')
  await expect(memberPage.getByText(memberOnlyEventTitle)).toBeVisible()
  await memberPage.goto(`/events/${memberOnlyEventID}`)
  await expect(memberPage.getByRole('heading', { name: memberOnlyEventTitle })).toBeVisible()
  const memberTranscriptResponse = await memberPage.request.get(`/api/events/${memberOnlyEventID}/transcript`)
  expect(memberTranscriptResponse.status()).toBe(200)
  expect(await memberTranscriptResponse.text()).toBe(memberTranscript)
  await memberPage.goto('/posts')
  await expect(memberPage.getByRole('link', { name: memberOnlyPostTitle })).toBeVisible()
  await expect(memberPage.getByRole('link', { name: 'Members' })).toBeVisible()
  await memberPage.goto('/posts?visibility=member')
  await expect(memberPage.getByRole('link', { name: memberOnlyPostTitle })).toBeVisible()
  await memberPage.goto(`/posts/${memberOnlyPostSlug}`)
  await expect(
    memberPage.getByRole('heading', { exact: true, name: memberOnlyPostTitle }),
  ).toBeVisible()
  await expect(memberPage.getByText('Member-only post details')).toBeVisible()
  await expect(memberPage.getByRole('region', { name: 'RaidGuild cohort' })).toHaveCount(0)
  await memberPage.goto('/modules')
  await expect(memberPage.getByText('Member Only Module')).toBeVisible()
  await memberPage.goto(`/modules/${moduleSlug}`)
  await expect(memberPage.getByRole('heading', { name: 'Member Only Module' })).toBeVisible()
  await expect(
    memberPage.getByText('A module that should only be visible to users with the member role.'),
  ).toBeVisible()
  await memberContext.close()

  const agentContext = await browser.newContext()
  const agentPage = await agentContext.newPage()
  await agentPage.goto('/login')
  await fillFirst(agentPage.getByLabel(/^email$/i), agentEmail)
  await fillFirst(agentPage.getByLabel(/^password$/i), password)
  await agentPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(agentPage).toHaveURL(/\/dashboard/)
  await agentPage.goto('/projects')
  await expect(agentPage.getByRole('heading', { name: memberOnlyProjectTitle })).toBeVisible()
  await agentPage.goto('/events')
  await expect(agentPage.getByText(memberOnlyEventTitle)).toBeVisible()
  await agentPage.goto('/posts?visibility=member')
  await expect(agentPage.getByRole('link', { name: memberOnlyPostTitle })).toBeVisible()

  const agentDraftResponse = await agentPage.request.post('/api/posts', {
    data: {
      title: 'Agent member visibility draft',
      slug: 'agent-member-visibility-draft',
      content: lexicalContent('Agent-authored member visibility draft.'),
      visibility: 'member',
    },
  })

  expect(agentDraftResponse.status()).toBe(201)
  const agentDraftBody = await agentDraftResponse.json()
  expect(agentDraftBody.doc?.visibility || agentDraftBody.visibility).toBe('member')
  expect(agentDraftBody.doc?._status || agentDraftBody._status).toBe('draft')

  const agentPublishedSuffix = Date.now()
  const agentPublishedResponse = await agentPage.request.post('/api/posts', {
    data: {
      title: 'Agent published visibility post',
      slug: `agent-published-visibility-post-${agentPublishedSuffix}`,
      content: lexicalContent('Agent-authored published post.'),
      publishedAt: new Date().toISOString(),
      visibility: 'member',
      _status: 'published',
    },
  })

  expect(agentPublishedResponse.status()).toBe(201)
  const agentPublishedBody = await agentPublishedResponse.json()
  expect(agentPublishedBody.doc?.visibility || agentPublishedBody.visibility).toBe('member')
  expect(agentPublishedBody.doc?._status || agentPublishedBody._status).toBe('published')
  await verifyAgentWikiPublish(agentPage, publicPage)
  await agentContext.close()

  const editorContext = await browser.newContext()
  const editorPage = await editorContext.newPage()
  await editorPage.goto('/login')
  await fillFirst(editorPage.getByLabel(/^email$/i), editorEmail)
  await fillFirst(editorPage.getByLabel(/^password$/i), password)
  await editorPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(editorPage).toHaveURL(/\/dashboard/)

  const editorDraftResponse = await editorPage.request.post('/api/posts', {
    data: {
      title: 'Editor member visibility draft',
      slug: 'editor-member-visibility-draft',
      content: lexicalContent('Editor-authored member visibility draft.'),
      visibility: 'member',
      _status: 'draft',
    },
  })

  expect(editorDraftResponse.status()).toBe(201)
  const editorDraftBody = await editorDraftResponse.json()
  expect(editorDraftBody.doc?.visibility || editorDraftBody.visibility).toBe('member')
  expect(editorDraftBody.doc?._status || editorDraftBody._status).toBe('draft')
  await editorContext.close()
}

async function verifyAgentWikiPublish(agentPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const title = `Agent Published Wiki ${suffix}`
  const slug = `agent-published-wiki-${suffix}`
  const claim = `Agent-authored wiki claim ${suffix}`
  const possibleTopic = `Possible wiki topic ${suffix}`

  const response = await agentPage.request.post('/api/wikiPages', {
    data: {
      title,
      slug,
      summary: 'A source-backed wiki page published by an agent role.',
      body: lexicalContent('Agent-published wiki body.'),
      keyClaims: [
        {
          claim,
          sourceLabel: 'E2E source',
        },
      ],
      possibleTopics: [
        {
          topic: possibleTopic,
        },
      ],
      sourceArtifacts: [
        {
          label: 'E2E artifact',
          sourceType: 'external',
          url: 'https://example.com/wiki-source',
        },
      ],
      lastReviewedAt: new Date().toISOString(),
      publishedAt: new Date().toISOString(),
      reviewStatus: 'reviewed',
      visibility: 'public',
      _status: 'published',
    },
  })

  expect(response.status()).toBe(201)
  const body = await response.json()
  expect(body.doc?._status || body._status).toBe('published')

  const adminVisibilityResponse = await agentPage.request.post('/api/wikiPages', {
    data: {
      title: `Agent Admin Wiki ${suffix}`,
      slug: `agent-admin-wiki-${suffix}`,
      summary: 'Agents should not be able to create admin-only wiki pages.',
      visibility: 'admin',
      _status: 'draft',
    },
  })

  expect(adminVisibilityResponse.status()).toBe(403)

  const unreviewedPublishResponse = await agentPage.request.post('/api/wikiPages', {
    data: {
      title: `Agent Unreviewed Published Wiki ${suffix}`,
      slug: `agent-unreviewed-published-wiki-${suffix}`,
      summary: 'Published wiki pages must be reviewed first.',
      body: lexicalContent('Unreviewed wiki body.'),
      publishedAt: new Date().toISOString(),
      reviewStatus: 'needs_review',
      visibility: 'public',
      _status: 'published',
    },
  })

  expect(unreviewedPublishResponse.status()).toBe(400)

  await publicPage.goto('/wiki')
  await expect(publicPage.getByRole('heading', { exact: true, name: 'Wiki' })).toBeVisible()
  await expect(publicPage.getByRole('link', { name: title })).toBeVisible()

  await publicPage.goto(`/wiki/${slug}`)
  await expect(publicPage.getByRole('heading', { name: title })).toBeVisible()
  await expect(publicPage.getByText(claim)).toBeVisible()
  await expect(publicPage.getByText(possibleTopic)).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Open source' })).toHaveAttribute(
    'href',
    'https://example.com/wiki-source',
  )
}

async function verifyBadgesFeature(adminPage: Page, browser: Browser, publicPage: Page) {
  const suffix = Date.now()
  const badgeTitle = `E2E Recognition ${suffix}`
  const badgeSlug = `e2e-recognition-${suffix}`
  const memberBadgeTitle = `E2E Member Recognition ${suffix}`
  const privateBadgeTitle = `E2E Private Recognition ${suffix}`
  const awardedNames = [`Badge Holder Alpha ${suffix}`, `Badge Holder Beta ${suffix}`]
  const unbadgedName = `Badge Filter Control ${suffix}`
  const password = 'ChangeMe123!'

  const [rolesResponse, skillsResponse] = await Promise.all([
    adminPage.request.get('/api/profileRoles', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
    adminPage.request.get('/api/profileSkills', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
  ])

  expect(rolesResponse.ok()).toBeTruthy()
  expect(skillsResponse.ok()).toBeTruthy()
  const rolesBody = await rolesResponse.json()
  const skillsBody = await skillsResponse.json()
  const roleID = rolesBody.docs?.[0]?.id
  const skillID = skillsBody.docs?.[0]?.id
  expect(roleID).toBeTruthy()
  expect(skillID).toBeTruthy()

  const profileIDs: (number | string)[] = []
  const awardedProfiles: {
    email: string
    handle: string
    id: number | string
    userID: number | string
  }[] = []

  for (const displayName of [...awardedNames, unbadgedName]) {
    const handle = displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const email = `${handle}@example.com`
    const userResponse = await adminPage.request.post('/api/users', {
      data: {
        email,
        name: displayName,
        password,
        roles: ['member'],
      },
    })

    expect(userResponse.status()).toBe(201)
    const userBody = await userResponse.json()
    const userID = userBody.doc?.id || userBody.id
    expect(userID).toBeTruthy()

    const profileResponse = await adminPage.request.post('/api/profiles', {
      data: {
        bio: 'A profile used to verify badge display and badge filtering.',
        displayName,
        handle,
        profileRoles: [roleID],
        profileSkills: [skillID],
        status: 'active',
        user: userID,
        visibility: 'public',
      },
    })

    expect(profileResponse.status()).toBe(201)
    const profileBody = await profileResponse.json()
    const profileID = profileBody.doc?.id || profileBody.id
    expect(profileID).toBeTruthy()

    if (displayName !== unbadgedName) {
      profileIDs.push(profileID)
      awardedProfiles.push({
        email,
        handle,
        id: profileID,
        userID,
      })
    }
  }

  const badgeResponse = await adminPage.request.post('/api/badges', {
    data: {
      title: badgeTitle,
      slug: badgeSlug,
      description: 'A deterministic badge for e2e recognition checks.',
      category: 'contribution',
      fallbackIcon: 'spark',
      displayStyle: 'featured',
      sortOrder: 5,
      visibility: 'public',
    },
  })

  expect(badgeResponse.status()).toBe(201)
  const badgeBody = await badgeResponse.json()
  const badgeID = badgeBody.doc?.id || badgeBody.id
  expect(badgeID).toBeTruthy()

  const memberBadgeResponse = await adminPage.request.post('/api/badges', {
    data: {
      title: memberBadgeTitle,
      slug: `e2e-member-recognition-${suffix}`,
      description: 'A deterministic member-visible badge for e2e recognition checks.',
      category: 'community',
      fallbackIcon: 'shield',
      displayStyle: 'standard',
      sortOrder: 6,
      visibility: 'public',
    },
  })

  expect(memberBadgeResponse.status()).toBe(201)
  const memberBadgeBody = await memberBadgeResponse.json()
  const memberBadgeID = memberBadgeBody.doc?.id || memberBadgeBody.id
  expect(memberBadgeID).toBeTruthy()

  const privateBadgeResponse = await adminPage.request.post('/api/badges', {
    data: {
      title: privateBadgeTitle,
      slug: `e2e-private-recognition-${suffix}`,
      description: 'A deterministic private badge for e2e recognition checks.',
      category: 'community',
      fallbackIcon: 'shield',
      displayStyle: 'standard',
      sortOrder: 7,
      visibility: 'public',
    },
  })

  expect(privateBadgeResponse.status()).toBe(201)
  const privateBadgeBody = await privateBadgeResponse.json()
  const privateBadgeID = privateBadgeBody.doc?.id || privateBadgeBody.id
  expect(privateBadgeID).toBeTruthy()

  const agentResponse = await adminPage.request.post('/api/users', {
    data: {
      email: `badge-agent-${suffix}@example.com`,
      name: `Badge Agent ${suffix}`,
      password,
      roles: ['agent'],
    },
  })

  expect(agentResponse.status()).toBe(201)
  const agentBody = await agentResponse.json()
  const agentID = agentBody.doc?.id || agentBody.id
  expect(agentID).toBeTruthy()

  const agentContext = await browser.newContext()
  const agentPage = await agentContext.newPage()
  await agentPage.goto('/login')
  await fillFirst(agentPage.getByLabel(/^email$/i), `badge-agent-${suffix}@example.com`)
  await fillFirst(agentPage.getByLabel(/^password$/i), password)
  await agentPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(agentPage).toHaveURL(/\/dashboard/)

  const awardResponse = await agentPage.request.post('/api/profileBadges', {
    data: {
      awardedByUser: awardedProfiles[1].userID,
      badge: badgeID,
      featured: true,
      note: 'Agent-issued batch badge award.',
      profiles: profileIDs,
      source: 'admin',
      visibility: 'public',
    },
  })

  expect(awardResponse.status()).toBe(201)
  const awardBody = await awardResponse.json()
  const awardedByUser = awardBody.doc?.awardedByUser || awardBody.awardedByUser
  const awardedByUserID =
    awardedByUser && typeof awardedByUser === 'object' ? awardedByUser.id : awardedByUser
  expect(awardBody.doc?.source || awardBody.source).toBe('agent')
  expect(String(awardedByUserID)).toBe(String(agentID))
  expect(awardBody.doc?.profiles || awardBody.profiles).toHaveLength(2)
  const awardID = awardBody.doc?.id || awardBody.id
  expect(awardID).toBeTruthy()

  const badgeNotificationsResponse = await adminPage.request.get('/api/notifications', {
    params: {
      depth: '0',
      limit: '10',
      'where[relatedBadgeAward][equals]': String(awardID),
      'where[type][equals]': 'badge_awarded',
    },
  })
  expect(badgeNotificationsResponse.ok()).toBeTruthy()
  const badgeNotificationsBody = await badgeNotificationsResponse.json()
  expect(badgeNotificationsBody.docs).toHaveLength(2)
  expect(badgeNotificationsBody.docs?.[0]).toMatchObject({
    deliveryChannel: 'in_app',
    emailStatus: 'none',
    title: `Badge awarded: ${badgeTitle}`,
  })

  const memberAwardResponse = await agentPage.request.post('/api/profileBadges', {
    data: {
      badge: memberBadgeID,
      note: 'Agent-issued member-visible badge award.',
      profiles: [awardedProfiles[0].id],
      source: 'admin',
      visibility: 'member',
    },
  })

  expect(memberAwardResponse.status()).toBe(201)
  const memberAwardBody = await memberAwardResponse.json()
  expect(memberAwardBody.doc?.source || memberAwardBody.source).toBe('agent')

  const privateAwardResponse = await agentPage.request.post('/api/profileBadges', {
    data: {
      badge: privateBadgeID,
      note: 'Agent-issued private badge award.',
      profiles: [awardedProfiles[0].id],
      source: 'admin',
      visibility: 'private',
    },
  })

  expect(privateAwardResponse.status()).toBe(201)
  const privateAwardBody = await privateAwardResponse.json()
  expect(privateAwardBody.doc?.source || privateAwardBody.source).toBe('agent')
  await agentContext.close()

  await publicPage.goto('/badges')
  await expect(publicPage.getByRole('heading', { name: 'Badges' })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: badgeTitle })).toBeVisible()
  await expect(publicPage.getByText('2 members have received this badge')).toBeVisible()

  await adminPage.goto('/members')
  await expect(adminPage.getByRole('link', { name: 'Browse badges' })).toHaveAttribute(
    'href',
    '/badges',
  )
  await adminPage.getByLabel('Badge').selectOption({ label: badgeTitle })
  await expect(adminPage.getByRole('link', { name: awardedNames[0] })).toBeVisible()
  await expect(adminPage.getByRole('link', { name: awardedNames[1] })).toBeVisible()
  await expect(adminPage.getByRole('link', { name: unbadgedName })).toHaveCount(0)

  await publicPage.goto(`/members/${awardedProfiles[0].handle}`)
  await expect(publicPage.getByRole('heading', { name: awardedNames[0] })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Badges' })).toBeVisible()
  await expect(publicPage.getByText(badgeTitle)).toBeVisible()
  await expect(publicPage.getByText(memberBadgeTitle)).toHaveCount(0)
  await expect(publicPage.getByText(privateBadgeTitle)).toHaveCount(0)

  const memberContext = await browser.newContext()
  const memberPage = await memberContext.newPage()
  await memberPage.goto('/login')
  await fillFirst(memberPage.getByLabel(/^email$/i), awardedProfiles[0].email)
  await fillFirst(memberPage.getByLabel(/^password$/i), password)
  await memberPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(memberPage).toHaveURL(/\/dashboard/)
  await memberPage.goto(`/members/${awardedProfiles[0].handle}`)
  await expect(memberPage.getByText(badgeTitle)).toBeVisible()
  await expect(memberPage.getByText(memberBadgeTitle)).toBeVisible()
  await expect(memberPage.getByText(privateBadgeTitle)).toHaveCount(0)
  await memberContext.close()
}

async function verifySeededSessions(page: Page) {
  await page.goto('/events')
  await expect(page.getByRole('heading', { name: 'Cohort sessions' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible()
  await expect(page.getByText('Cohort Project Spike Sync')).toBeVisible()
  await expect(page.getByText('Discord #cohort-voice')).toBeVisible()
  await expect(page.getByText('Cohort Project Spike Portal')).toBeVisible()
  await expect(page.getByText('Defining the project spike object')).toBeVisible()
  await expect(
    page
      .getByRole('article')
      .filter({ hasText: 'Cohort Project Spike Sync' })
      .getByRole('link', { name: 'Add to calendar' }),
  ).toBeVisible()
}

async function verifySessionDetailVisibility(adminPage: Page, browser: Browser, publicPage: Page) {
  const suffix = Date.now()
  const pastStart = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const pastEnd = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  const publishedAt = new Date().toISOString()
  const publicTitle = `Public Fireside Detail ${suffix}`
  const authenticatedTitle = `Authenticated Fireside Detail ${suffix}`
  const failedDiscordTitle = `Failed Discord Detail ${suffix}`
  const hostEmail = `session-host-${suffix}@example.com`
  const hostPassword = 'session-host-password'

  const [rolesResponse, skillsResponse] = await Promise.all([
    adminPage.request.get('/api/profileRoles', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
    adminPage.request.get('/api/profileSkills', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
  ])

  expect(rolesResponse.ok()).toBeTruthy()
  expect(skillsResponse.ok()).toBeTruthy()
  const rolesBody = await rolesResponse.json()
  const skillsBody = await skillsResponse.json()
  const roleID = rolesBody.docs?.[0]?.id
  const skillID = skillsBody.docs?.[0]?.id
  expect(roleID).toBeTruthy()
  expect(skillID).toBeTruthy()

  const hostUserResponse = await adminPage.request.post('/api/users', {
    data: {
      email: hostEmail,
      name: 'Session Host',
      password: hostPassword,
      roles: ['member'],
    },
  })
  expect(hostUserResponse.status()).toBe(201)
  const hostUserBody = await hostUserResponse.json()
  const hostUserID = hostUserBody.doc?.id || hostUserBody.id
  expect(hostUserID).toBeTruthy()

  const hostProfileResponse = await adminPage.request.post('/api/profiles', {
    data: {
      bio: 'Hosts local session comment checks.',
      displayName: 'Session Host',
      handle: `session-host-${suffix}`,
      profileRoles: [roleID],
      profileSkills: [skillID],
      status: 'active',
      user: hostUserID,
      visibility: 'public',
    },
  })
  expect(hostProfileResponse.status()).toBe(201)
  const hostProfileBody = await hostProfileResponse.json()
  const hostProfileID = hostProfileBody.doc?.id || hostProfileBody.id
  expect(hostProfileID).toBeTruthy()

  const publicResponse = await adminPage.request.post('/api/events', {
    data: {
      title: publicTitle,
      summary: 'A public session with member-visible source material.',
      startsAt: pastStart,
      endsAt: pastEnd,
      sessionType: 'fireside',
      sourceArtifactURL: 'https://example.com/source-artifact',
      sourceStatus: 'processed',
      hostProfiles: [hostProfileID],
      resources: [
        {
          label: `Session notes ${suffix}`,
          resourceType: 'notes',
          url: 'https://example.com/session-notes',
        },
        {
          label: `Session recording ${suffix}`,
          resourceType: 'artifact',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        },
      ],
      visibility: 'public',
      _status: 'published',
      publishedAt,
    },
  })
  expect(publicResponse.status()).toBe(201)
  const publicEventBody = await publicResponse.json()
  const publicEventID = publicEventBody.doc?.id || publicEventBody.id
  expect(publicEventID).toBeTruthy()

  const authenticatedResponse = await adminPage.request.post('/api/events', {
    data: {
      title: authenticatedTitle,
      summary: 'An authenticated session hidden from anonymous visitors.',
      startsAt: pastStart,
      endsAt: pastEnd,
      sessionType: 'fireside',
      sourceArtifactURL: 'https://example.com/authenticated-source-artifact',
      sourceStatus: 'processed',
      visibility: 'authenticated',
      _status: 'published',
      publishedAt,
    },
  })
  expect(authenticatedResponse.status()).toBe(201)
  const authenticatedEventBody = await authenticatedResponse.json()
  const authenticatedEventID = authenticatedEventBody.doc?.id || authenticatedEventBody.id
  expect(authenticatedEventID).toBeTruthy()

  const failedDiscordResponse = await adminPage.request.post('/api/events', {
    data: {
      title: failedDiscordTitle,
      summary: 'A public session whose Discord sync failed during creation.',
      startsAt: pastStart,
      endsAt: pastEnd,
      discordSyncError: JSON.stringify({ code: 50035, message: 'Invalid Form Body' }),
      discordSyncStatus: 'failed',
      sessionType: 'workshop',
      visibility: 'public',
      _status: 'published',
      publishedAt,
    },
  })
  expect(failedDiscordResponse.status()).toBe(201)
  const failedDiscordEventBody = await failedDiscordResponse.json()
  const failedDiscordEventID = failedDiscordEventBody.doc?.id || failedDiscordEventBody.id
  expect(failedDiscordEventID).toBeTruthy()

  await publicPage.goto(`/events/${publicEventID}`)
  await expect(publicPage.getByRole('heading', { name: publicTitle })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Session Notes' })).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Comments' })).toBeVisible()
  await expect(publicPage.getByText('Log in to leave a comment.')).toBeVisible()
  await expect(publicPage.getByRole('button', { name: /submit comment/i })).toHaveCount(0)
  await expect(publicPage.getByText('Continue In The Portal')).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'Source Material' })).toHaveCount(0)
  await expect(publicPage.getByRole('heading', { name: 'Resources' })).toHaveCount(0)

  const anonymousAuthenticatedResponse = await publicPage.goto(`/events/${authenticatedEventID}`)
  expect(anonymousAuthenticatedResponse?.status()).toBe(404)
  await expect(publicPage.getByRole('heading', { name: authenticatedTitle })).toHaveCount(0)

  await adminPage.goto(`/events/${publicEventID}`)
  await expect(adminPage.getByRole('heading', { name: publicTitle })).toBeVisible()
  await expect(adminPage.getByRole('heading', { name: 'Session Notes' })).toBeVisible()
  await expect(adminPage.getByRole('heading', { name: 'Comments' })).toBeVisible()
  await expect(adminPage.getByText('Posting as Playwright Admin')).toBeVisible()
  await expect(adminPage.getByRole('button', { name: /submit comment/i })).toBeVisible()
  await expect(adminPage.getByRole('link', { name: 'Edit session' })).toBeVisible()
  await expect(adminPage.getByRole('heading', { name: 'Source Material' })).toBeVisible()
  await expect(adminPage.getByRole('link', { name: 'Source artifact' })).toBeVisible()
  await expect(adminPage.getByRole('heading', { name: 'Resources' })).toBeVisible()
  await expect(adminPage.getByRole('link', { name: `Session notes ${suffix}` })).toBeVisible()
  await expect(adminPage.locator(`iframe[title="Session recording ${suffix}"]`)).toHaveAttribute(
    'src',
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
  )
  await expect(adminPage.getByRole('link', { name: 'Open video' })).toBeVisible()
  await expect(adminPage.getByRole('heading', { name: 'Derived Posts' })).toBeVisible()
  await expect(adminPage.getByText('No published posts have been derived')).toBeVisible()
  await expect(adminPage.getByRole('heading', { name: 'Related Context' })).toBeVisible()
  await expect(adminPage.getByText('No related projects or threads')).toBeVisible()

  await adminPage.goto(`/events/${authenticatedEventID}`)
  await expect(adminPage.getByRole('heading', { name: authenticatedTitle })).toBeVisible()
  await expect(adminPage.getByRole('heading', { name: 'Source Material' })).toBeVisible()

  const eventCommentContent = `Session comment ${suffix}`
  const eventCommentResponse = await adminPage.request.post('/api/comments', {
    data: {
      author: {
        email: `spoofed-session-comment-${suffix}@example.com`,
        name: 'Spoofed Session Commenter',
      },
      content: eventCommentContent,
      parent: {
        relationTo: 'events',
        value: publicEventID,
      },
    },
  })
  expect(eventCommentResponse.status()).toBe(201)
  const eventCommentBody = await eventCommentResponse.json()
  const eventCommentID = eventCommentBody.doc?.id || eventCommentBody.id
  expect(eventCommentID).toBeTruthy()

  await publicPage.goto(`/events/${publicEventID}`)
  await expect(publicPage.getByText(eventCommentContent)).toBeVisible()
  await expect(publicPage.getByText('Playwright Admin')).toBeVisible()
  await expect(publicPage.getByText('Spoofed Session Commenter')).toHaveCount(0)

  const hostContext = await browser.newContext()
  const hostPage = await hostContext.newPage()
  await loginPortalUser(hostPage, hostEmail, hostPassword)
  await hostPage.goto(`/events/${publicEventID}`)
  await expect(hostPage.getByText(eventCommentContent)).toBeVisible()
  await expect(hostPage.getByRole('link', { name: 'Edit session' })).toBeVisible()
  const hostPatchResponse = await hostPage.request.patch(`/api/events/${publicEventID}`, {
    data: {
      resources: [
        {
          label: `Host-updated notes ${suffix}`,
          resourceType: 'notes',
          url: 'https://example.com/host-updated-notes',
        },
      ],
    },
  })
  expect(hostPatchResponse.ok()).toBeTruthy()
  await hostPage.getByRole('button', { name: /hide comment/i }).click()
  await expect(hostPage.getByText('Comment hidden.')).toBeVisible()

  const hiddenHostReadResponse = await hostPage.request.get('/api/comments', {
    params: {
      depth: '0',
      limit: '10',
      'where[id][equals]': String(eventCommentID),
    },
  })
  expect(hiddenHostReadResponse.ok()).toBeTruthy()
  const hiddenHostReadBody = await hiddenHostReadResponse.json()
  expect(hiddenHostReadBody.docs).toHaveLength(0)
  await hostContext.close()

  await publicPage.goto(`/events/${publicEventID}`)
  await expect(publicPage.getByText(eventCommentContent)).toHaveCount(0)

  const hiddenAdminReadResponse = await adminPage.request.get('/api/comments', {
    params: {
      depth: '0',
      limit: '10',
      'where[id][equals]': String(eventCommentID),
    },
  })
  expect(hiddenAdminReadResponse.ok()).toBeTruthy()
  const hiddenAdminReadBody = await hiddenAdminReadResponse.json()
  expect(hiddenAdminReadBody.docs).toHaveLength(1)

  await publicPage.goto(`/events/${failedDiscordEventID}`)
  await expect(publicPage.getByRole('heading', { name: failedDiscordTitle })).toBeVisible()
  await expect(publicPage.getByText('Discord Sync Failed', { exact: true })).toHaveCount(0)

  await adminPage.goto(`/events/${failedDiscordEventID}`)
  await expect(adminPage.getByRole('heading', { name: failedDiscordTitle })).toBeVisible()
  await expect(adminPage.getByText('Discord Sync Failed', { exact: true })).toBeVisible()
  await expect(adminPage.getByText('Invalid Form Body (50035)')).toBeVisible()
}

async function verifySessionTypeCreation(page: Page) {
  const sessionTypes = ['brownbag', 'workshop', 'all-hands', 'demo', 'pitch', 'fireside']
  const suffix = Date.now()
  const profileResponse = await page.request.get('/api/profiles?limit=1')
  expect(profileResponse.ok()).toBeTruthy()
  const profileBody = await profileResponse.json()
  const legacySpeakerID = profileBody.docs?.[0]?.id
  expect(legacySpeakerID).toBeTruthy()

  for (const [index, sessionType] of sessionTypes.entries()) {
    const startsAt = new Date(Date.now() + (index + 2) * 60 * 60 * 1000).toISOString()
    const response = await page.request.post('/api/events/create', {
      data: {
        durationMinutes: 30,
        sessionType,
        startsAt,
        summary: `Regression coverage for ${sessionType} session creation.`,
        syncDiscord: false,
        title: `Playwright ${sessionType} session ${suffix}`,
        visibility: 'public',
      },
    })

    expect(response.ok(), `${sessionType} session creation should succeed`).toBeTruthy()

    const cmsStartsAt = new Date(Date.now() + (index + 10) * 60 * 60 * 1000)
    const cmsResponse = await page.request.post('/api/events', {
      data: {
        _status: 'published',
        endsAt: new Date(cmsStartsAt.getTime() + 30 * 60 * 1000).toISOString(),
        publishedAt: new Date().toISOString(),
        sessionType,
        startsAt: cmsStartsAt.toISOString(),
        summary: `CMS API regression coverage for ${sessionType} session creation.`,
        title: `Playwright CMS ${sessionType} session ${suffix}`,
        visibility: 'public',
      },
    })

    expect(cmsResponse.ok(), `${sessionType} CMS event creation should succeed`).toBeTruthy()
  }

  const recurringStartsAt = new Date(Date.now() + 18 * 60 * 60 * 1000).toISOString()
  const recurringResponse = await page.request.post('/api/events/create', {
    data: {
      durationMinutes: 60,
      recurrenceCadence: 'weekly',
      recurrenceUntil: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
      seriesKey: `playwright-weekly-${suffix}`,
      seriesTitle: 'Playwright Weekly Series',
      sessionType: 'workshop',
      startsAt: recurringStartsAt,
      summary: 'Regression coverage for recurring session metadata.',
      syncDiscord: false,
      title: `Playwright recurring session ${suffix}`,
      visibility: 'public',
    },
  })

  expect(recurringResponse.ok(), 'recurring session creation should succeed').toBeTruthy()
  const recurringBody = await recurringResponse.json()
  const recurringEvent = recurringBody.event
  expect(recurringEvent.seriesKey).toBe(`playwright-weekly-${suffix}`)
  expect(recurringEvent.seriesTitle).toBe('Playwright Weekly Series')
  expect(recurringEvent.recurrenceCadence).toBe('weekly')

  const linkedDiscordURL = 'https://discord.com/events/684227450204323876/1392189117151973487'
  const linkedDiscordResponse = await page.request.post('/api/events/create', {
    data: {
      durationMinutes: 60,
      joinURL: linkedDiscordURL,
      sessionType: 'demo',
      startsAt: new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString(),
      summary: 'Regression coverage for linking an existing Discord scheduled event.',
      syncDiscord: true,
      title: `Playwright linked Discord session ${suffix}`,
      visibility: 'public',
    },
  })

  expect(linkedDiscordResponse.ok(), 'linked Discord session creation should succeed').toBeTruthy()
  const linkedDiscordBody = await linkedDiscordResponse.json()
  expect(linkedDiscordBody.event.discordEventURL).toBe(linkedDiscordURL)
  expect(linkedDiscordBody.event.discordScheduledEventID).toBe('1392189117151973487')
  expect(linkedDiscordBody.event.discordSyncStatus).toBe('synced')
  expect(linkedDiscordBody.event.joinURL).toBe(linkedDiscordURL)

  const explicitDiscordURL = 'https://discord.com/events/684227450204323876/1392189117151973487'
  const explicitDiscordResponse = await page.request.post('/api/events/create', {
    data: {
      discordEventURL: explicitDiscordURL,
      durationMinutes: 30,
      joinURL: 'https://example.com/backup-room',
      sessionType: 'demo',
      startsAt: new Date(Date.now() + 22 * 60 * 60 * 1000).toISOString(),
      summary: 'Regression coverage for explicit Discord event URLs.',
      syncDiscord: true,
      title: `Playwright explicit Discord session ${suffix}`,
      visibility: 'public',
    },
  })

  expect(explicitDiscordResponse.ok(), 'explicit Discord event URL should succeed').toBeTruthy()
  const explicitDiscordBody = await explicitDiscordResponse.json()
  expect(explicitDiscordBody.event.discordEventURL).toBe(explicitDiscordURL)
  expect(explicitDiscordBody.event.discordScheduledEventID).toBe('1392189117151973487')
  expect(explicitDiscordBody.event.discordSyncStatus).toBe('synced')
  expect(explicitDiscordBody.event.joinURL).toBe('https://example.com/backup-room')

  const invalidDiscordResponse = await page.request.post('/api/events/create', {
    data: {
      discordEventURL: 'ftp://discord.com/events/684227450204323876/1392189117151973487',
      durationMinutes: 30,
      sessionType: 'demo',
      startsAt: new Date(Date.now() + 23 * 60 * 60 * 1000).toISOString(),
      summary: 'Regression coverage for invalid explicit Discord event URLs.',
      syncDiscord: true,
      title: `Playwright invalid Discord session ${suffix}`,
      visibility: 'public',
    },
  })

  expect(invalidDiscordResponse.status()).toBe(400)

  const externalJoinURL = 'https://example.com/session-room'
  const externalJoinResponse = await page.request.post('/api/events/create', {
    data: {
      durationMinutes: 30,
      joinURL: externalJoinURL,
      sessionType: 'demo',
      startsAt: new Date(Date.now() + 21 * 60 * 60 * 1000).toISOString(),
      summary: 'Regression coverage for non-Discord join links.',
      syncDiscord: false,
      title: `Playwright external join session ${suffix}`,
      visibility: 'public',
    },
  })

  expect(externalJoinResponse.ok(), 'external join session creation should succeed').toBeTruthy()
  const externalJoinBody = await externalJoinResponse.json()
  expect(externalJoinBody.event.joinURL).toBe(externalJoinURL)
  expect(externalJoinBody.event.discordEventURL).toBeFalsy()
  expect(externalJoinBody.event.discordScheduledEventID).toBeFalsy()
  expect(externalJoinBody.event.discordSyncStatus).toBe('not_configured')

  const legacySpeakerStartsAt = new Date(Date.now() + 19 * 60 * 60 * 1000).toISOString()
  const legacySpeakerResponse = await page.request.post('/api/events/create', {
    data: {
      durationMinutes: 30,
      sessionType: 'brownbag',
      speaker: legacySpeakerID,
      startsAt: legacySpeakerStartsAt,
      summary: 'Regression coverage for legacy speaker profile linkage.',
      syncDiscord: false,
      title: `Playwright legacy speaker session ${suffix}`,
      visibility: 'public',
    },
  })
  expect(legacySpeakerResponse.ok(), 'legacy speaker session creation should succeed').toBeTruthy()
  const legacySpeakerBody = await legacySpeakerResponse.json()
  const relatedProfileIDs = (legacySpeakerBody.event.relatedProfiles || []).map(
    (profile: number | { id: number }) => (typeof profile === 'number' ? profile : profile.id),
  )
  expect(relatedProfileIDs).toContain(legacySpeakerID)

  await page.goto('/events')
  await expect(page.getByText('Playwright Weekly Series / Weekly')).toBeVisible()
}

async function verifyLiveSessionHighlight(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const startsAt = new Date(Date.now() - 5 * 60 * 1000)
  const title = `Playwright Live Session ${suffix}`
  const response = await adminPage.request.post('/api/events', {
    data: {
      _status: 'published',
      endsAt: new Date(Date.now() + 25 * 60 * 1000).toISOString(),
      publishedAt: new Date().toISOString(),
      sessionType: 'demo',
      startsAt: startsAt.toISOString(),
      summary: 'Regression coverage for the live session section.',
      title,
      visibility: 'public',
    },
  })

  expect(response.status()).toBe(201)

  await publicPage.goto('/events')
  await expect(
    publicPage.locator('section').filter({ hasText: title }).locator('.portal-kicker', {
      hasText: 'Live Now',
    }),
  ).toBeVisible()
  await expect(publicPage.getByRole('article').filter({ hasText: title })).toBeVisible()
  await expect(
    publicPage.getByRole('article').filter({ hasText: title }).getByText('Live now'),
  ).toBeVisible()
}

async function verifyEventArtifactIngest(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const title = `Playwright Artifact Event ${suffix}`
  const discordScheduledEventID = `discord-event-${suffix}`
  const startsAt = new Date(Date.now() + 20 * 60 * 60 * 1000)
  const response = await adminPage.request.post('/api/events', {
    data: {
      _status: 'published',
      discordScheduledEventID,
      endsAt: new Date(startsAt.getTime() + 30 * 60 * 1000).toISOString(),
      publishedAt: new Date().toISOString(),
      sessionType: 'workshop',
      startsAt: startsAt.toISOString(),
      title,
      visibility: 'public',
    },
  })

  expect(response.status()).toBe(201)

  const unauthorizedResponse = await publicPage.request.post('/api/events/artifacts/ingest', {
    data: {
      discord: {
        scheduledEventID: discordScheduledEventID,
      },
    },
  })

  expect(unauthorizedResponse.status()).toBe(401)

  const ingestResponse = await adminPage.request.post('/api/events/artifacts/ingest', {
    data: {
      artifacts: {
        artifactID: `artifact-${suffix}`,
        recordingURL: 'https://example.com/recording',
        summaryURL: 'https://example.com/summary',
        transcriptURL: 'https://example.com/transcript',
      },
      discord: {
        scheduledEventID: discordScheduledEventID,
      },
    },
  })

  expect(ingestResponse.ok()).toBeTruthy()
  const ingestBody = await ingestResponse.json()
  expect(ingestBody.matchedBy).toBe('discordScheduledEventID')
  expect(ingestBody.eventID).toBeTruthy()
  const ingestedEventResponse = await adminPage.request.get(`/api/events/${ingestBody.eventID}`)
  expect(ingestedEventResponse.ok()).toBeTruthy()
  const ingestedEvent = await ingestedEventResponse.json()
  expect(ingestedEvent).toMatchObject({
    recordingURL: 'https://example.com/recording',
    sourceArtifactID: `artifact-${suffix}`,
    sourceArtifactURL: 'https://example.com/summary',
    sourceStatus: 'summarized',
    summaryArtifactURL: 'https://example.com/summary',
    transcriptArtifactURL: 'https://example.com/transcript',
  })

  const activityResponse = await adminPage.request.get('/api/activityItems', {
    params: {
      depth: '0',
      limit: '1',
      'where[sourceKey][equals]': `event:${ingestBody.eventID}:artifact-ingested`,
    },
  })
  expect(activityResponse.ok()).toBeTruthy()
  const activityBody = await activityResponse.json()
  expect(activityBody.docs?.[0]).toMatchObject({
    activityType: 'event',
    relatedEvent: ingestBody.eventID,
    sourceKey: `event:${ingestBody.eventID}:artifact-ingested`,
    sourceLabel: 'Session summary',
    sourceURL: 'https://example.com/summary',
    title: `Added session artifacts: ${title}`,
    visibility: 'public',
    _status: 'published',
  })

  const transcript = '# Recorded session\n\nPrivate transcript fixture.'
  const sourceSessionID = '64702ca2-a6ba-448d-b9c4-b924cbeae222'
  const transcriptRequest = {
    eventID: ingestBody.eventID,
    transcript: { markdown: transcript, sourceSessionID },
  }
  const saved = await adminPage.request.post('/api/events/artifacts/ingest', { data: transcriptRequest })
  expect(saved.status()).toBe(200)
  expect((await saved.json()).transcript).toBe('stored')
  const publicTranscript = await publicPage.request.get(`/api/events/${ingestBody.eventID}/transcript`)
  expect(publicTranscript.status()).toBe(200)
  expect(await publicTranscript.text()).toBe(transcript)
  expect(publicTranscript.headers()['cache-control']).toContain('no-store')

  const duplicate = await adminPage.request.post('/api/events/artifacts/ingest', { data: transcriptRequest })
  expect((await duplicate.json()).transcript).toBe('unchanged')
  const conflicting = await adminPage.request.post('/api/events/artifacts/ingest', {
    data: { eventID: ingestBody.eventID, transcript: { markdown: 'Different body', sourceSessionID } },
  })
  expect(conflicting.status()).toBe(409)

  const memberOnly = await adminPage.request.patch(`/api/events/${ingestBody.eventID}`, {
    data: { visibility: 'member' },
  })
  expect(memberOnly.ok()).toBeTruthy()
  const denied = await publicPage.request.get(`/api/events/${ingestBody.eventID}/transcript`)
  expect(denied.status()).toBe(404)
  const adminTranscript = await adminPage.request.get(`/api/events/${ingestBody.eventID}/transcript`)
  expect(adminTranscript.status()).toBe(200)

  const racingEvent = await adminPage.request.post('/api/events', {
    data: {
      _status: 'published',
      publishedAt: new Date().toISOString(),
      sessionType: 'workshop',
      startsAt: startsAt.toISOString(),
      title: `Playwright transcript race ${suffix}`,
      visibility: 'member',
    },
  })
  expect(racingEvent.status()).toBe(201)
  const racingEventBody = await racingEvent.json()
  const racingEventID = racingEventBody.doc?.id || racingEventBody.id
  const candidates = Array.from({ length: 8 }, (_, index) => `# Concurrent transcript ${index}`)
  const attempts = await Promise.all(candidates.map((markdown) =>
    adminPage.request.post('/api/events/artifacts/ingest', {
      data: { eventID: racingEventID, transcript: { markdown, sourceSessionID } },
    }),
  ))
  expect(attempts.filter((attempt) => attempt.status() === 200)).toHaveLength(1)
  expect(attempts.filter((attempt) => attempt.status() === 409)).toHaveLength(candidates.length - 1)
  const winner = attempts.findIndex((attempt) => attempt.status() === 200)
  const persisted = await adminPage.request.get(`/api/events/${racingEventID}/transcript`)
  expect(persisted.status()).toBe(200)
  expect(await persisted.text()).toBe(candidates[winner])
}

async function verifyPortalSkillEndpoint(page: Page) {
  const discoveryResponse = await page.request.get('/api/portal/skills')

  expect(discoveryResponse.ok()).toBeTruthy()

  const discoveryBody = await discoveryResponse.json()
  expect(discoveryBody.skills).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aliases: expect.arrayContaining(['portal-memory-publisher']),
        name: 'portal-ops-skill',
        route: '/api/portal/skills/portal-ops-skill',
      }),
    ]),
  )

  const response = await page.request.get('/api/portal/skills/portal-ops-skill')

  expect(response.ok()).toBeTruthy()

  const body = await response.json()

  expect(body.name).toBe('portal-ops-skill')
  expect(body.version).toBe('6')
  expect(body.aliases).toContain('portal-memory-publisher')
  expect(body.files['SKILL.md']).toContain('Portal Ops Skill')
  expect(body.files['SKILL.md']).toContain('Cohort Page Setup')
  expect(body.files['SKILL.md']).toContain(
    'Event Create Idempotency And Approved Duplicate Cleanup',
  )
  expect(body.files['SKILL.md']).toContain('Wiki Page Creation')
  expect(body.files['references/portal-cms-model.md']).toContain('## cohorts')
  expect(body.files['references/portal-cms-model.md']).toContain('activityItems')
  expect(body.files['references/portal-cms-model.md']).toContain('wikiPages')
  expect(body.files['references/example-digest-mapping.md']).toContain('Cohort Project Spike Sync')

  const aliasResponse = await page.request.get('/api/portal/skills/portal-memory-publisher')
  expect(aliasResponse.ok()).toBeTruthy()
  expect((await aliasResponse.json()).name).toBe('portal-ops-skill')
}

async function verifyAgentRegistrationFlow(page: Page) {
  const email = 'portal-memory-agent@example.com'
  const password = 'PlaywrightAgentSecret123!'

  const missingSecretResponse = await page.request.post('/api/agent/register', {
    data: {
      email: `missing-secret-${email}`,
      name: 'Missing Secret Agent',
      password,
    },
  })

  expect(missingSecretResponse.status()).toBe(401)

  const invalidSecretResponse = await page.request.post('/api/agent/register', {
    data: {
      email: `invalid-secret-${email}`,
      name: 'Invalid Secret Agent',
      password,
    },
    headers: {
      Authorization: 'Bearer wrong-secret',
    },
  })

  expect(invalidSecretResponse.status()).toBe(401)

  const registerResponse = await page.request.post('/api/agent/register', {
    data: {
      email,
      name: 'Portal Memory Agent',
      password,
    },
    headers: {
      Authorization: `Bearer ${agentRegistrationSecret}`,
    },
  })

  expect(registerResponse.status()).toBe(201)
  const registerBody = await registerResponse.json()
  expect(registerBody.user.roles).toContain('agent')

  const loginResponse = await page.request.post('/api/users/login', {
    data: {
      email,
      password,
    },
  })

  expect(loginResponse.ok()).toBeTruthy()

  const meResponse = await page.request.get('/api/users/me')
  expect(meResponse.ok()).toBeTruthy()

  const meBody = await meResponse.json()
  expect(meBody.user.roles).toContain('agent')
}

async function submitSponsorInquiry(publicPage: Page, adminPage: Page) {
  await installPlausibleCapture(publicPage)
  await installInquiryChallenge(publicPage)
  await publicPage.goto('/sponsor')
  await expect(
    publicPage.getByRole('heading', { name: 'Bring an opportunity to the cohort.' }),
  ).toBeVisible()
  await fillFirst(publicPage.getByLabel(/^name$/i), 'Sponsor Lead')
  await fillFirst(publicPage.getByLabel(/^email$/i), 'sponsor@example.com')
  await fillFirst(publicPage.getByLabel(/organization/i), 'OpenClaw Labs')
  await publicPage.getByLabel(/sponsor type/i).selectOption('bounty-paid-work')
  await publicPage.getByLabel(/budget range/i).selectOption('1k-5k')
  await fillFirst(
    publicPage.getByLabel(/what are you bringing/i),
    'A scoped bounty for contributors to package a reusable agent workflow template.',
  )
  await fillFirst(
    publicPage.getByLabel(/what kind of contributors/i),
    'TypeScript builders, product thinkers, and documentation support.',
  )
  await publicPage.getByLabel(/timeline/i).selectOption('this-month')
  await publicPage.getByLabel(/preferred next step/i).selectOption('talk-to-someone')
  await fillFirst(publicPage.getByLabel(/link label/i), 'Opportunity brief')
  await fillFirst(publicPage.getByLabel(/relevant link/i), 'https://example.com/opportunity')
  await publicPage.getByLabel(/mentioned publicly/i).check()
  await publicPage.getByRole('button', { name: /submit sponsor inquiry/i }).click()
  await expect(publicPage.getByRole('heading', { name: 'Sponsor inquiry received' })).toBeVisible()

  const startEvents = await capturedPlausibleEvents(publicPage, 'Inquiry Started')
  expect(startEvents).toEqual([
    {
      name: 'Inquiry Started',
      props: {
        form_variant: 'legacy_sponsor',
        inquiry_type: 'sponsor',
      },
    },
  ])
  const submissionEvents = await capturedPlausibleEvents(publicPage, 'Inquiry Submitted')
  expect(submissionEvents).toEqual([
    {
      name: 'Inquiry Submitted',
      props: {
        budget_range: '1k-5k',
        form_variant: 'legacy_sponsor',
        has_link: 'yes',
        inquiry_type: 'sponsor',
        timeline: 'this-month',
      },
    },
  ])

  await adminPage.goto('/admin/collections/sponsorInquiries')
  await expect(adminPage.getByText('OpenClaw Labs')).toBeVisible({
    timeout: 30000,
  })
  await expect(adminPage.getByRole('link', { name: 'Sponsor Lead' })).toBeVisible()
}

async function submitGeneralInquiry(publicPage: Page, adminPage: Page) {
  await installInquiryChallenge(publicPage)
  const suffix = Date.now()
  const email = `inquiry-${suffix}@example.com`

  await installPlausibleCapture(publicPage)
  await publicPage.goto('/join')
  const generalInquiryLink = publicPage.getByRole('link', { name: 'Not sure yet?' })
  await expect(generalInquiryLink).toBeVisible()
  await generalInquiryLink.click()

  await publicPage.goto('/inquire/general?utm_source=e2e&utm_medium=test&utm_campaign=funnel')
  await expect(publicPage.getByRole('heading', { name: 'Talk to the guild.' })).toBeVisible()
  await fillFirst(publicPage.getByLabel(/^name$/i), 'Inquiry Visitor')
  await fillFirst(publicPage.getByLabel(/^email$/i), email)
  await fillFirst(publicPage.getByLabel(/organization/i), 'Signal Workshop')
  await fillFirst(publicPage.getByLabel(/role \/ title/i), 'Builder')
  await fillFirst(
    publicPage.getByLabel(/what should we know/i),
    'I want to understand where a new collaborator should plug into current guild work.',
  )
  await fillFirst(publicPage.getByLabel(/link label/i), 'Context')
  await fillFirst(publicPage.getByLabel(/relevant link/i), 'https://example.com/context')

  let shouldFailInquiry = true
  await publicPage.route('**/api/inquiries', async (route) => {
    if (shouldFailInquiry) {
      shouldFailInquiry = false
      await route.fulfill({
        body: JSON.stringify({ message: 'Temporary test failure.' }),
        contentType: 'application/json',
        status: 503,
      })
      return
    }

    await route.continue()
  })

  await publicPage.getByRole('button', { name: /start inquiry/i }).click()
  await expect(publicPage.getByText(/Inquiry submission is temporarily unavailable/)).toBeVisible()
  await publicPage.getByRole('button', { name: /start inquiry/i }).click()

  await expect(
    publicPage.getByRole('heading', { name: 'Continue your RaidGuild intake' }),
  ).toBeVisible()
  const createAccountLink = publicPage.getByRole('link', { name: 'Create account' })
  await expect(createAccountLink).toHaveAttribute(
    'href',
    new RegExp(`/join\\?email=${encodeURIComponent(email)}`),
  )
  await expect(createAccountLink).toHaveAttribute('href', /inquiryType=general/)

  const inquiryEvents = await capturedPlausibleEvents(publicPage)
  expect(inquiryEvents).toContainEqual({
    name: 'Inquiry CTA Clicked',
    props: {
      form_variant: 'typed',
      inquiry_type: 'general',
      placement: 'join_funnel',
    },
  })
  expect(inquiryEvents.filter((event) => event.name === 'Inquiry Started')).toEqual([
    {
      name: 'Inquiry Started',
      props: {
        form_variant: 'typed',
        inquiry_type: 'general',
      },
    },
  ])
  expect(inquiryEvents.filter((event) => event.name === 'Inquiry Failed')).toEqual([
    {
      name: 'Inquiry Failed',
      props: {
        error_stage: 'api',
        form_variant: 'typed',
        inquiry_type: 'general',
        status_code: '503',
      },
    },
  ])
  expect(inquiryEvents.filter((event) => event.name === 'Inquiry Submitted')).toEqual([
    {
      name: 'Inquiry Submitted',
      props: {
        budget_range: 'not_applicable',
        form_variant: 'typed',
        has_link: 'yes',
        inquiry_type: 'general',
        timeline: 'not_applicable',
      },
    },
  ])
  expect(JSON.stringify(inquiryEvents)).not.toContain(email)
  expect(JSON.stringify(inquiryEvents)).not.toContain('Signal Workshop')
  expect(JSON.stringify(inquiryEvents)).not.toContain('https://example.com/context')

  await createAccountLink.click()
  await expect(publicPage).toHaveURL(/\/join\?.*inquiryType=general/)
  await fillFirst(publicPage.getByLabel(/^display name$/i), 'Inquiry Visitor')
  await fillFirst(publicPage.getByLabel(/^password$/i), 'password123')
  await publicPage.waitForTimeout(3100)
  await publicPage.getByRole('button', { name: /create account/i }).click()
  await expect(publicPage).toHaveURL(/\/dashboard\/?$/)

  const completedEvents = await capturedPlausibleEvents(publicPage)
  expect(completedEvents).toContainEqual({
    name: 'Inquiry Account Clicked',
    props: {
      form_variant: 'typed',
      inquiry_type: 'general',
    },
  })
  expect(completedEvents).toContainEqual({
    name: 'Account Created',
    props: {
      inquiry_type: 'general',
      signup_context: 'inquiry',
    },
  })

  await adminPage.goto('/admin/collections/inquiries')
  await expect(adminPage.getByText('Signal Workshop')).toBeVisible({
    timeout: 30000,
  })

  const createdUserResponse = await publicPage.request.get('/api/users/me')
  expect(createdUserResponse.ok()).toBeTruthy()
  const createdUser = await createdUserResponse.json()
  const createdUserID = createdUser.user?.id
  expect(createdUserID).toBeTruthy()

  const inquiryResponse = await adminPage.request.get('/api/inquiries', {
    params: {
      depth: '0',
      limit: '1',
      'where[email][equals]': email,
    },
  })
  expect(inquiryResponse.ok()).toBeTruthy()
  const inquiryBody = await inquiryResponse.json()
  expect(inquiryBody.docs?.[0]).toMatchObject({
    accountLinkStatus: 'linked',
    email,
    sourceRoute: '/inquire/general',
    submitterUser: createdUserID,
    type: 'general',
    utmCampaign: 'funnel',
    utmMedium: 'test',
    utmSource: 'e2e',
  })
}

async function verifyCMSManagedPageCopy(adminPage: Page, publicPage: Page) {
  const copyResponse = await adminPage.request.get('/api/pageCopy', {
    params: {
      depth: '0',
      limit: '1',
      'where[key][equals]': 'inquire-client',
    },
  })
  expect(copyResponse.ok()).toBeTruthy()
  const copyBody = await copyResponse.json()
  const copyID = copyBody.docs?.[0]?.id
  expect(copyID).toBeTruthy()

  const headline = `CMS build intake ${Date.now()}`
  const updateResponse = await adminPage.request.patch(`/api/pageCopy/${copyID}`, {
    data: {
      headline,
      messageLabel: 'What should this CMS-managed form ask?',
    },
  })
  expect(updateResponse.ok()).toBeTruthy()

  await publicPage.goto('/inquire/client')
  await expect(publicPage.getByRole('heading', { name: headline })).toBeVisible({
    timeout: 30000,
  })
  await expect(publicPage.getByLabel('What should this CMS-managed form ask?')).toBeVisible()
}

async function verifyJoinFormEmailErrors(page: Page) {
  await page.goto('/join')
  await fillFirst(page.getByLabel(/^display name$/i), 'Email Test')
  await fillFirst(page.getByLabel(/^email$/i), 'samkuhlmann@odyssy')
  await fillFirst(page.getByLabel(/^password$/i), 'password123')
  await page.getByRole('button', { name: /create account/i }).click()
  await expect(page.getByText('Enter a valid email address.')).toBeVisible()
}

async function verifyPortalLoginRedirect(page: Page) {
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Return to the current brief.' })).toBeVisible()
  await expect(page.getByRole('link', { name: /forgot password/i })).toBeVisible()
  await fillFirst(page.getByLabel(/^email$/i), adminEmail)
  await fillFirst(page.getByLabel(/^password$/i), adminPassword)
  await page.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(page).toHaveURL(/\/dashboard/)
  await expect(page.getByText('Member Home')).toBeVisible()
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible()
}

async function verifyPasswordResetPages(browser: Browser) {
  const context = await browser.newContext()
  const page = await context.newPage()

  await page.goto('/forgot-password')
  await expect(page.getByRole('heading', { name: /reset your password/i })).toBeVisible()

  await page.goto('/reset-password')
  await expect(page.getByRole('heading', { name: /choose a new password/i })).toBeVisible()
  await expect(page.getByText(/reset token is missing/i)).toBeVisible()

  await context.close()
}

async function verifyContributorAdminCreateAccess(page: Page) {
  const email = 'contributor-create@example.com'
  const password = 'ChangeMe123!'

  const createResponse = await page.request.post('/api/users', {
    data: {
      email,
      name: 'Contributor Create',
      password,
      signupElapsedMs: 4000,
    },
  })

  expect(createResponse.status()).toBe(201)
  const createdUser = await createResponse.json()
  const createdUserID = createdUser.doc?.id || createdUser.id
  expect(createdUserID).toBeTruthy()
  expect(createdUser.doc?.roles || createdUser.roles).toContain('unverified')

  await page.goto('/login')
  await fillFirst(page.getByLabel(/^email$/i), email)
  await fillFirst(page.getByLabel(/^password$/i), password)
  await page.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(page).toHaveURL(/\/dashboard/)

  await page.goto('/projects')
  await expect(page.getByRole('link', { name: 'Create project' })).toHaveCount(0)

  await page.goto('/me')
  await expect(page.getByRole('heading', { name: 'Profile wizard' })).toBeVisible()
  await expect(page.getByText('Email not verified', { exact: true })).toBeVisible()
  await expect(
    page.getByText(/Verify your email before creating or editing your profile/),
  ).toBeVisible()
  await expect(page.getByLabel(/^display name$/i)).not.toBeVisible()
  await expect(page.getByRole('button', { name: 'Next' })).not.toBeVisible()

  const emailVerificationToken = signAccountEmailVerificationToken({
    email,
    exp: Date.now() + 1000 * 60 * 30,
    purpose: 'account-email',
    userID: String(createdUserID),
  })
  await page.goto(
    `/me?next=%2Fprojects&verifyEmailToken=${encodeURIComponent(emailVerificationToken)}`,
  )
  await expect(page.getByText('Email verified.', { exact: true })).toBeVisible()
  await expect(page.getByLabel(/^display name$/i)).toBeVisible()
  await expect(page).toHaveURL(/\/me\?next=%2Fprojects$/)

  const verifiedUserResponse = await page.request.get(`/api/users/${createdUserID}`)
  expect(verifiedUserResponse.ok()).toBeTruthy()
  const verifiedUser = await verifiedUserResponse.json()
  expect(verifiedUser.roles).toContain('contributor')
  expect(verifiedUser.roles).not.toContain('unverified')

  await page.goto('/projects')
  await page.getByRole('link', { name: 'Create project' }).click()
  await expect(page).toHaveURL(/\/admin\/collections\/projects\/create/)
  await expect(page.getByText('Creating new Project')).toBeVisible()
  const sidebar = page.locator('aside').first()
  await expect(sidebar.getByRole('link', { name: 'Projects' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Events' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Posts' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Profiles' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Media' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Users' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Pages' })).toBeVisible()
  await expect(sidebar.getByRole('link', { name: 'Redirects' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Forms' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Form Submissions' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Search Results' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Sponsor Inquiries' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Point Events' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Profile Skills' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Profile Roles' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Header' })).toHaveCount(0)
  await expect(sidebar.getByRole('link', { name: 'Footer' })).toHaveCount(0)

  await page.goto('/events')
  await page.getByRole('link', { name: 'Create session' }).click()
  await expect(page).toHaveURL(/\/events\/new/)
  await expect(page.getByRole('heading', { name: 'Create session' })).toBeVisible()

  await page.goto('/posts')
  await page.getByRole('link', { name: 'Create post' }).click()
  await expect(page).toHaveURL(/\/admin\/collections\/posts\/(create|\d+)/)
  await expect(page.getByText(/Creating new Post|Status:\s*Draft/)).toBeVisible()
}

async function createProfileAndVerifyContributorCreateLinks(page: Page) {
  const profileHandle = `playwright-admin-${Date.now()}`

  await installPlausibleCapture(page)
  await page.goto('/me')
  await expect(page.getByRole('heading', { name: 'Profile wizard' })).toBeVisible()
  await fillFirst(page.getByLabel(/^display name$/i), 'Playwright Admin')
  await fillFirst(page.getByLabel(/^handle$/i), profileHandle)
  await fillFirst(
    page.getByLabel(/^bio$/i),
    'Testing member-facing profile creation and public directory display.',
  )
  await fillFirst(page.getByLabel(/^location$/i), 'Denver')
  await page.getByRole('button', { name: /next/i }).click()

  await page.getByLabel(/^Warrior$/i).check()
  await page.getByRole('button', { name: /next/i }).click()

  await page.getByLabel(/^Frontend Dev$/i).check()
  await page.getByRole('button', { name: /next/i }).click()

  await fillFirst(page.getByLabel(/^website$/i), 'https://example.com')
  await fillFirst(page.getByLabel(/^x$/i), 'playwright')
  await page.getByRole('button', { name: /save profile/i }).click()
  await expect(page.getByText('Profile saved.')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Save image' })).toBeVisible()

  const imageInput = page.getByLabel('Image', { exact: true })
  await imageInput.setInputFiles('public/assets/image.png')
  await page.route('**/api/media', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 403, body: JSON.stringify({ message: 'Forbidden' }) })
      return
    }
    await route.continue()
  })
  await page.getByRole('button', { name: 'Save image' }).click()
  await expect(page.getByText('Verify your email before uploading an avatar.')).toBeVisible()
  await page.unroute('**/api/media')

  await page.getByRole('button', { name: 'Save image' }).click()
  await expect(page.getByText('Avatar saved.')).toBeVisible()
  expect(await capturedPlausibleEvents(page, 'Profile Completed')).toEqual([
    {
      name: 'Profile Completed',
      props: {
        inquiry_type: 'not_applicable',
        signup_context: 'unknown',
      },
    },
  ])

  await page.goto('/members')
  await expect(page.getByRole('link', { name: 'Playwright Admin' })).toBeVisible()
  await expect(page.getByText(`@${profileHandle}`)).toBeVisible()
  await page.getByRole('link', { name: 'Playwright Admin' }).click()
  await expect(page).toHaveURL(new RegExp(`/members/${profileHandle}/?$`))
  await expect(page.getByRole('heading', { name: 'Playwright Admin' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Website' })).toBeVisible()

  await page.goto('/projects')
  await expect(page.getByRole('link', { name: 'Create project' })).toHaveAttribute(
    'href',
    '/admin/collections/projects/create',
  )

  await page.goto('/events')
  await expect(page.getByRole('link', { name: 'Create session' })).toHaveAttribute(
    'href',
    '/events/new',
  )
  await page.getByRole('link', { name: 'Create session' }).click()
  await expect(page).toHaveURL(/\/events\/new/)
  const sessionTitle = `Playwright Brownbag ${Date.now()}`
  await fillFirst(page.getByLabel(/^title$/i), sessionTitle)
  await page.getByRole('button', { name: /^create session$/i }).click()
  await expect(page).toHaveURL(/\/events/)
  await expect(page.getByText(sessionTitle)).toBeVisible()

  await page.goto('/posts')
  await expect(page.getByRole('link', { name: 'Create post' })).toHaveAttribute(
    'href',
    '/admin/collections/posts/create',
  )

  await page.goto('/admin/collections/projects/create')
  await expect(page).toHaveURL(/\/admin\/collections\/projects\/create/)
  await expect(page.getByText('Creating new Project')).toBeVisible()
  await expect(page.getByRole('textbox', { name: /title/i }).first()).toBeVisible()

  await page.goto('/admin/collections/events/create')
  await expect(page).toHaveURL(/\/admin\/collections\/events\/create/)
  await expect(page.getByText('Creating new Event')).toBeVisible()
  await expect(page.getByRole('textbox', { name: /title/i }).first()).toBeVisible()

  await page.goto('/admin/collections/posts/create')
  await expect(page).toHaveURL(/\/admin\/collections\/posts\/(create|\d+)/)
  await expect(page.getByText(/Creating new Post|Status:\s*Draft/)).toBeVisible()
  await expect(page.getByRole('textbox', { name: /title/i }).first()).toBeVisible()

  return profileHandle
}

async function verifyRecentContributors(page: Page, profileHandle: string) {
  const profileResponse = await page.request.get('/api/profiles', {
    params: {
      depth: '0',
      limit: '1',
      'where[handle][equals]': profileHandle,
    },
  })
  expect(profileResponse.ok()).toBeTruthy()

  const profileBody = await profileResponse.json()
  const profileID = profileBody.docs[0]?.id
  expect(profileID).toBeTruthy()

  const relatedOnlyTitle = `Related but not credited ${Date.now()}`
  const relatedOnlyResponse = await page.request.post('/api/activityItems', {
    data: {
      activityType: 'discussion',
      happenedAt: new Date().toISOString(),
      relatedProfiles: [profileID],
      sourceLabel: 'Playwright dashboard coverage',
      title: relatedOnlyTitle,
      visibility: 'public',
      _status: 'published',
    },
  })
  expect(relatedOnlyResponse.status()).toBe(201)

  await page.goto('/')
  await expect(page.getByText(relatedOnlyTitle)).toHaveCount(0)

  const creditedTitle = `Shipped recent Portal dashboard work ${Date.now()}`
  const latestActivityDate = new Date().toISOString()
  const creditedResponse = await page.request.post('/api/activityItems', {
    data: {
      activityType: 'contribution',
      creditedProfiles: [profileID],
      happenedAt: latestActivityDate,
      relatedProfiles: [profileID],
      sourceLabel: 'Playwright dashboard coverage',
      title: creditedTitle,
      visibility: 'public',
      _status: 'published',
    },
  })
  expect(creditedResponse.status()).toBe(201)

  await page.goto('/')
  const populatedSection = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Recent Contributors' }),
  })
  await expect(populatedSection.getByText('Playwright Admin', { exact: true })).toBeVisible()
  await expect(populatedSection.getByText(creditedTitle)).toBeVisible()
  await expect(populatedSection.getByText(/Contribution/)).toBeVisible()
}

async function verifyDAOWalletOwnership(page: Page, profileHandle: string) {
  const account = daoWalletTestAccount

  await page.goto(`/me?walletVerified=${Date.now()}#wallet`)
  await expect(page.getByRole('heading', { name: 'Verify your member wallet' })).toBeVisible()
  await expect(page.getByText(/address connected to your RaidGuild DAO membership/i)).toBeVisible()
  await expect(page.getByText('No DAO member wallet is connected.')).toBeVisible()

  const challengeResponse = await page.request.post('/api/profiles/wallet', {
    data: {
      address: account.address,
      intent: 'challenge',
    },
  })
  expect(challengeResponse.ok()).toBeTruthy()
  expect(challengeResponse.headers()['cache-control']).toContain('no-store')

  const challenge = await challengeResponse.json()
  expect(challenge.address).toBe(account.address)
  expect(challenge.message).toContain('Verify this address as the RaidGuild DAO member address')
  expect(challenge.message).toContain('Chain ID: 100')

  const tamperedResponse = await page.request.post('/api/profiles/wallet', {
    data: {
      address: account.address,
      intent: 'verify',
      message: `${challenge.message}\nTampered`,
      signature: await account.signMessage({ message: challenge.message }),
    },
  })
  expect(tamperedResponse.status()).toBe(403)

  const signature = await account.signMessage({ message: challenge.message })
  const verificationResponse = await page.request.post('/api/profiles/wallet', {
    data: {
      address: account.address,
      intent: 'verify',
      message: challenge.message,
      signature,
    },
  })
  expect(verificationResponse.ok()).toBeTruthy()

  const verification = await verificationResponse.json()
  expect(verification.address).toBe(account.address)
  expect(verification.walletVerifiedAt).toBeTruthy()

  const replayResponse = await page.request.post('/api/profiles/wallet', {
    data: {
      address: account.address,
      intent: 'verify',
      message: challenge.message,
      signature,
    },
  })
  expect(replayResponse.status()).toBe(403)

  const profileResponse = await page.request.get('/api/profiles', {
    params: {
      depth: '0',
      limit: '1',
      'where[handle][equals]': profileHandle,
    },
  })
  expect(profileResponse.ok()).toBeTruthy()

  const profile = (await profileResponse.json()).docs?.[0]
  expect(profile.walletAddress).toBe(account.address)
  expect(profile.walletVerifiedAt).toBe(verification.walletVerifiedAt)
  expect(profile.walletVerificationChallengeHash).toBeFalsy()

  await page.goto(`/me?walletVerified=${Date.now()}#wallet`)
  await expect(page.getByText('Verified wallet', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Change verified wallet' })).toBeVisible()
}

async function verifyProfileClaimFlow(adminPage: Page, browser: Browser) {
  const email = 'legacy-profile@example.com'
  const password = 'ChangeMe123!'
  const displayName = 'Legacy Profile Claim'
  const handle = 'legacy-profile-claim'

  const [skillsResponse, rolesResponse] = await Promise.all([
    adminPage.request.get('/api/profileSkills', {
      params: {
        limit: '1',
      },
    }),
    adminPage.request.get('/api/profileRoles', {
      params: {
        limit: '1',
      },
    }),
  ])

  expect(skillsResponse.ok()).toBeTruthy()
  expect(rolesResponse.ok()).toBeTruthy()

  const skillsBody = await skillsResponse.json()
  const rolesBody = await rolesResponse.json()
  const skillID = skillsBody.docs[0]?.id
  const roleID = rolesBody.docs[0]?.id

  expect(skillID).toBeTruthy()
  expect(roleID).toBeTruthy()

  const profileResponse = await adminPage.request.post('/api/profiles', {
    data: {
      bio: 'Imported from the legacy CRM and waiting for the owner to claim it.',
      claimEmail: email,
      claimStatus: 'unclaimed',
      displayName,
      handle,
      profileRoles: [roleID],
      profileSkills: [skillID],
      status: 'active',
      visibility: 'public',
    },
  })

  expect(profileResponse.status()).toBe(201)
  const profileBody = await profileResponse.json()
  const profileID = profileBody.doc?.id || profileBody.id
  expect(profileID).toBeTruthy()

  const userResponse = await adminPage.request.post('/api/users', {
    data: {
      email,
      name: 'Legacy Profile Owner',
      password,
    },
  })

  expect(userResponse.status()).toBe(201)
  const createdUser = await userResponse.json()
  const createdUserID = createdUser.doc?.id || createdUser.id
  expect(createdUserID).toBeTruthy()

  const claimContext = await browser.newContext()
  const claimPage = await claimContext.newPage()

  await claimPage.goto('/login')
  await fillFirst(claimPage.getByLabel(/^email$/i), email)
  await fillFirst(claimPage.getByLabel(/^password$/i), password)
  await claimPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(claimPage).toHaveURL(/\/dashboard/)

  await claimPage.goto(`/members/${handle}`)
  await expect(claimPage.getByRole('heading', { name: displayName })).toBeVisible()
  await expect(claimPage.getByRole('heading', { name: 'Is this you?' })).toBeVisible()
  await claimPage.getByRole('button', { name: 'Email claim link' }).click()
  await expect(claimPage.getByText('Verification email sent.')).toBeVisible()

  await claimPage.goto('/me')
  await expect(claimPage.getByRole('heading', { name: 'Claim an existing profile' })).toBeVisible()
  await expect(claimPage.getByText(displayName)).toBeVisible()
  await expect(claimPage.getByText(`@${handle}`)).toBeVisible()

  const unverifiedClaimResponse = await claimPage.request.post('/api/profiles/claim', {
    data: { profileID },
  })
  expect(unverifiedClaimResponse.status()).toBe(403)

  const claimToken = signProfileClaimToken({
    email,
    exp: Date.now() + 1000 * 60 * 30,
    profileID: String(profileID),
    userID: String(createdUserID),
  })
  const claimPath = `/me?claimProfile=${encodeURIComponent(
    String(profileID),
  )}&claimToken=${encodeURIComponent(claimToken)}`

  await claimContext.clearCookies()
  await claimPage.goto(claimPath)
  await expect(claimPage).toHaveURL(/\/login\?next=/)
  await fillFirst(claimPage.getByLabel(/^email$/i), email)
  await fillFirst(claimPage.getByLabel(/^password$/i), password)
  await claimPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(claimPage.getByText('Profile connected')).toBeVisible()
  await expect(claimPage.getByText(displayName)).toBeVisible()
  await expect(claimPage.getByText('Email verified', { exact: true })).toBeVisible()

  const claimedUserResponse = await adminPage.request.get(`/api/users/${createdUserID}`)
  expect(claimedUserResponse.ok()).toBeTruthy()
  const claimedUser = await claimedUserResponse.json()
  expect(claimedUser.roles).toContain('contributor')
  expect(claimedUser.roles).toContain('member')
  expect(claimedUser.roles).not.toContain('unverified')
  expect(claimedUser.emailVerifiedAt).toBeTruthy()

  await claimContext.close()
}

function signProfileClaimToken(payload: {
  email: string
  exp: number
  profileID: string
  userID: string
}) {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = crypto
    .createHmac('sha256', payloadSecret)
    .update(encodedPayload)
    .digest('base64url')

  return `${encodedPayload}.${signature}`
}

function signAccountEmailVerificationToken(payload: {
  email: string
  exp: number
  purpose: 'account-email'
  userID: string
}) {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = crypto
    .createHmac('sha256', payloadSecret)
    .update(encodedPayload)
    .digest('base64url')

  return `${encodedPayload}.${signature}`
}

async function verifyLegacyMemberImport(adminPage: Page) {
  const suffix = Date.now()
  const sourceCRMID = `legacy-${suffix}`
  const displayName = `Legacy Import ${suffix}`
  const handle = `legacy${suffix.toString(36).slice(-6)}`
  const email = `${handle}@example.com`
  const csv = [
    'member_id,name,email,eth_address,primary_class_key,guild_classes,skills,application_skills,introduction,github,twitter,discord,telegram',
    `${sourceCRMID},"${displayName}",${email},0x0000000000000000000000000000000000000000,FRONTEND_DEV,"PROJECT_MANAGEMENT, COMMUNITY","SOLIDITY (SECONDARY), CONTENT (SECONDARY)",UX_RESEARCH,"Imported legacy profile with\nquoted multiline bio.",${handle},@${handle},legacy-discord,legacy-telegram`,
  ].join('\n')

  const dryRunResponse = await adminPage.request.post('/api/profiles/import-legacy?dryRun=true', {
    data: { csv },
  })

  expect(dryRunResponse.ok()).toBeTruthy()
  const dryRunBody = await dryRunResponse.json()
  expect(dryRunBody).toMatchObject({
    created: 1,
    dryRun: true,
    total: 1,
    updated: 0,
  })

  const importResponse = await adminPage.request.post('/api/profiles/import-legacy', {
    data: { csv },
  })

  expect(importResponse.ok()).toBeTruthy()
  const importBody = await importResponse.json()
  expect(importBody).toMatchObject({
    created: 1,
    dryRun: false,
    total: 1,
    updated: 0,
  })

  const profileResponse = await adminPage.request.get('/api/profiles', {
    params: {
      depth: '2',
      limit: '1',
      'where[sourceCRMID][equals]': sourceCRMID,
    },
  })

  expect(profileResponse.ok()).toBeTruthy()
  const profileBody = await profileResponse.json()
  const importedProfile = profileBody.docs[0]

  expect(importedProfile).toMatchObject({
    claimEmail: email,
    claimStatus: 'unclaimed',
    contact: {
      x: handle,
    },
    displayName,
    handle,
    sourceCRMID,
    visibility: 'public',
  })
  expect(importedProfile.profileSkills.length).toBeGreaterThan(0)
  expect(importedProfile.profileRoles.length).toBeGreaterThan(0)

  await adminPage.goto('/members')
  await expect(adminPage.getByText(displayName)).toBeVisible()
  await adminPage.goto(`/members/${handle}`)
  await expect(adminPage.getByRole('heading', { name: displayName })).toBeVisible()
}

async function verifyAnonymousPublicMemberProfile(adminPage: Page, publicPage: Page) {
  const suffix = Date.now()
  const displayName = `Public Profile ${suffix}`
  const handle = `public-profile-${suffix}`
  const privatePostTitle = `Private profile post ${suffix}`
  const publicEventTitle = `Public profile session ${suffix}`
  const publicPostTitle = `Public profile post ${suffix}`
  const publicProjectTitle = `Public profile project ${suffix}`
  const startsAt = new Date(Date.now() + 48 * 60 * 60 * 1000)

  const userResponse = await adminPage.request.post('/api/users', {
    data: {
      email: `public-profile-${suffix}@example.com`,
      name: displayName,
      password: 'ChangeMe123!',
      roles: ['member'],
    },
  })

  expect(userResponse.status()).toBe(201)
  const userBody = await userResponse.json()
  const userID = userBody.doc?.id || userBody.id
  const [rolesResponse, skillsResponse] = await Promise.all([
    adminPage.request.get('/api/profileRoles', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
    adminPage.request.get('/api/profileSkills', {
      params: {
        depth: '0',
        limit: '1',
      },
    }),
  ])

  expect(rolesResponse.ok()).toBeTruthy()
  expect(skillsResponse.ok()).toBeTruthy()
  const rolesBody = await rolesResponse.json()
  const skillsBody = await skillsResponse.json()
  const roleID = rolesBody.docs?.[0]?.id
  const skillID = skillsBody.docs?.[0]?.id
  expect(roleID).toBeTruthy()
  expect(skillID).toBeTruthy()

  const profileResponse = await adminPage.request.post('/api/profiles', {
    data: {
      bio: 'A public profile that anonymous visitors should be able to view.',
      displayName,
      handle,
      profileRoles: [roleID],
      profileSkills: [skillID],
      status: 'active',
      user: userID,
      visibility: 'public',
    },
  })

  expect(profileResponse.status()).toBe(201)
  const profileBody = await profileResponse.json()
  const profileID = profileBody.doc?.id || profileBody.id

  const projectResponse = await adminPage.request.post('/api/projects', {
    data: {
      title: publicProjectTitle,
      summary: 'Public project associated with a member profile.',
      contributors: [profileID],
      currentState: [{ body: 'Visible on the anonymous profile page.' }],
      lastActiveAt: new Date().toISOString(),
      projectStatus: 'active',
      publishedAt: new Date().toISOString(),
      slug: `public-profile-project-${suffix}`,
      visibility: 'public',
      _status: 'published',
    },
  })

  expect(projectResponse.status()).toBe(201)

  const eventResponse = await adminPage.request.post('/api/events', {
    data: {
      title: publicEventTitle,
      summary: 'Public session associated with a member profile.',
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 30 * 60 * 1000).toISOString(),
      relatedProfiles: [profileID],
      sessionType: 'demo',
      publishedAt: new Date().toISOString(),
      visibility: 'public',
      _status: 'published',
    },
  })

  expect(eventResponse.status()).toBe(201)

  const publicPostResponse = await adminPage.request.post('/api/posts', {
    data: {
      title: publicPostTitle,
      slug: `public-profile-post-${suffix}`,
      authors: [userID],
      content: lexicalContent('Public post associated with a member profile.'),
      publishedAt: new Date().toISOString(),
      visibility: 'public',
      _status: 'published',
    },
  })

  expect(publicPostResponse.status()).toBe(201)

  const privatePostResponse = await adminPage.request.post('/api/posts', {
    data: {
      title: privatePostTitle,
      slug: `private-profile-post-${suffix}`,
      authors: [userID],
      content: lexicalContent('Member-only post associated with a member profile.'),
      publishedAt: new Date().toISOString(),
      visibility: 'member',
      _status: 'published',
    },
  })

  expect(privatePostResponse.status()).toBe(201)

  const response = await publicPage.goto(`/members/${handle}`)
  expect(response?.ok()).toBeTruthy()
  await expect(publicPage.getByRole('heading', { name: displayName })).toBeVisible()
  await expect(publicPage.getByText(publicProjectTitle)).toBeVisible()
  await expect(publicPage.getByText(publicEventTitle)).toBeVisible()
  await expect(publicPage.getByText(publicPostTitle)).toBeVisible()
  await expect(publicPage.getByText(privatePostTitle)).toHaveCount(0)
}

async function verifyDashboardBrief(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('link', { name: /New Page/i })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open account menu' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'My Profile' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Open account menu' }).click()
  await expect(page.getByRole('menuitem', { name: 'My profile' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Inbox' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Admin' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Logout' })).toBeVisible()

  await expect(page.getByText('Member Home')).toBeVisible()
  const welcomeHeading = page.getByRole('heading', { name: /welcome/i })
  const tavernKeeper = page.getByRole('img', { name: 'Tavern keeper' })
  await expect(welcomeHeading).toBeVisible()
  await expect(tavernKeeper).toBeVisible()
  await expect(tavernKeeper).toHaveAttribute('src', '/assets/map/characters/tavern-keeper.svg')
  const welcomeHeadingBox = await welcomeHeading.boundingBox()
  const tavernKeeperBox = await tavernKeeper.boundingBox()
  expect(welcomeHeadingBox).not.toBeNull()
  expect(tavernKeeperBox).not.toBeNull()
  expect(tavernKeeperBox!.x).toBeLessThan(welcomeHeadingBox!.x)
  await expect(page.getByRole('heading', { name: "This Week's Sessions" })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Full schedule' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Meet Members' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Highlighted Thread' })).toBeVisible()
  await expect(page.getByText('No highlighted thread is set.')).toBeVisible()

  await expect(page.getByText('This Week In The Guild')).toBeVisible()
  await expect(page.getByText('Weekly', { exact: true })).toBeVisible()
  await expect(page.getByText('Project Spike Portal', { exact: true })).toBeVisible()
  await expect(page.getByText('Cohort Project Spike Sync').first()).toBeVisible()
  await expect(page.getByRole('link', { name: 'Join next session' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Add to calendar' }).first()).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Weekly Brief: Project Spike Momentum' }),
  ).toBeVisible()
  await expect(page.getByText('Project spikes over project management:')).toBeVisible()
  await expect(page.getByText('Calendar is the public pull:')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Ways to Engage' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Join RaidGuild' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'View sessions' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Featured Modules' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'RaidGuild Status' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Next Profile Step' })).toBeVisible()

  const portalNavigation = page.getByRole('navigation', { name: 'Portal sections' })
  await expect(portalNavigation).toBeVisible()
  await expect(
    portalNavigation.getByRole('link', { name: /sessions.*total sessions/i }),
  ).toHaveAttribute('href', '/events')
  await expect(
    portalNavigation.getByRole('link', { name: /modules.*total modules/i }),
  ).toHaveAttribute('href', '/modules')
  await expect(portalNavigation.getByRole('link', { name: /posts.*total posts/i })).toHaveAttribute(
    'href',
    '/posts',
  )
  await expect(
    portalNavigation.getByRole('link', { name: /wiki pages.*total wiki pages/i }),
  ).toHaveAttribute('href', '/wiki')
  await expect(page.getByRole('heading', { name: 'Explore more Portal surfaces' })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Explore more Portal surfaces' })).toHaveCount(
    0,
  )

  const dashboardMembersHeading = page.getByRole('heading', { name: 'Meet Members' })
  const nextProfileStepHeading = page.getByRole('heading', { name: 'Next Profile Step' })
  const dashboardMembersBox = await dashboardMembersHeading.boundingBox()
  const nextProfileStepBox = await nextProfileStepHeading.boundingBox()
  expect(dashboardMembersBox).not.toBeNull()
  expect(nextProfileStepBox).not.toBeNull()
  expect(Math.abs(dashboardMembersBox!.y - nextProfileStepBox!.y)).toBeLessThanOrEqual(1)
  expect(dashboardMembersBox!.x).toBeLessThan(nextProfileStepBox!.x)

  await expectVerticalOrder([
    portalNavigation,
    page.getByRole('heading', { name: "This Week's Sessions" }),
    page.getByRole('heading', { name: 'Highlighted Thread' }),
    page.getByText('This Week In The Guild'),
    dashboardMembersHeading,
    nextProfileStepHeading,
  ])
}

async function verifyModulesFeature(adminPage: Page, browser: Browser, publicPage: Page) {
  const moduleSuffix = Date.now()
  const explorerRoleSlug = `explorer-role-${moduleSuffix}`
  const explorerSkillSlug = `explorer-skill-${moduleSuffix}`
  const explorerProfileHandle = `graph-profile-${moduleSuffix}`
  const explorerProfileName = `Graph Profile ${moduleSuffix}`
  const explorerEmail = `graph-profile-${moduleSuffix}@example.com`
  const explorerPassword = 'Password123!'
  const externalModuleSlug = `external-e2e-module-${moduleSuffix}`
  const externalModuleAudience = `external-e2e-audience-${moduleSuffix}`
  const externalModuleCallbackURL = `https://external.example.com/portal/callback/${moduleSuffix}`
  const unverifiedLaunchEmail = `external-launch-unverified-${moduleSuffix}@example.com`
  const unverifiedLaunchPassword = 'Password123!'
  const archivedModuleResponse = await adminPage.request.post('/api/modules', {
    data: {
      name: 'Archived E2E Module',
      slug: `archived-e2e-module-${moduleSuffix}`,
      summary: 'An enabled archived module should not appear on the member-facing index.',
      status: 'archived',
      visibility: 'authenticated',
      enabled: true,
    },
  })
  expect(archivedModuleResponse.status()).toBe(201)

  const disabledModuleSlug = `disabled-e2e-module-${moduleSuffix}`
  const disabledModuleResponse = await adminPage.request.post('/api/modules', {
    data: {
      name: `Disabled E2E Module ${moduleSuffix}`,
      slug: disabledModuleSlug,
      summary: 'A disabled module must not resolve through a member-facing detail route.',
      status: 'active',
      visibility: 'authenticated',
      enabled: false,
    },
  })
  expect(disabledModuleResponse.status()).toBe(201)

  const invalidExternalModuleResponse = await adminPage.request.post('/api/modules', {
    data: {
      name: `Invalid External E2E Module ${moduleSuffix}`,
      slug: `invalid-external-e2e-module-${moduleSuffix}`,
      summary: 'A signed external module missing required launch configuration.',
      status: 'active',
      visibility: 'authenticated',
      enabled: true,
      moduleKind: 'external',
      authMode: 'signed_launch',
    },
  })
  expect(invalidExternalModuleResponse.status()).toBe(400)

  const externalModuleResponse = await adminPage.request.post('/api/modules', {
    data: {
      name: 'External E2E Module',
      slug: externalModuleSlug,
      summary: 'An external module that should launch through a signed Portal token.',
      status: 'active',
      visibility: 'authenticated',
      enabled: true,
      featured: true,
      sortOrder: 10,
      moduleKind: 'external',
      authMode: 'signed_launch',
      externalCallbackURL: externalModuleCallbackURL,
      launchAudience: externalModuleAudience,
      launchSecretEnvKey: 'E2E_EXTERNAL_MODULE_LAUNCH_SECRET',
      launchTokenTTLSeconds: 120,
      includeEmailInLaunch: true,
      includeRolesInLaunch: true,
      includeProfileInLaunch: true,
      includeHandleInLaunch: true,
      includeWalletsInLaunch: true,
      includeCredentialsInLaunch: true,
    },
  })
  expect(externalModuleResponse.status()).toBe(201)
  const externalModule = await externalModuleResponse.json()
  const externalModuleID = externalModule.doc?.id || externalModule.id
  expect(externalModuleID).toBeTruthy()

  const adminMeResponse = await adminPage.request.get('/api/users/me')
  expect(adminMeResponse.ok()).toBeTruthy()
  const adminMe = await adminMeResponse.json()
  const adminUserID = adminMe.user?.id || adminMe.id
  expect(adminUserID).toBeTruthy()
  const verifyAdminResponse = await adminPage.request.patch(`/api/users/${adminUserID}`, {
    data: {
      emailVerifiedAt: new Date().toISOString(),
      roles: ['admin', 'member'],
    },
  })
  expect(verifyAdminResponse.ok()).toBeTruthy()

  const [launchProfileResponse, cohortGradBadgeResponse] = await Promise.all([
    adminPage.request.get('/api/profiles', {
      params: {
        depth: '0',
        limit: '1',
        'where[user][equals]': String(adminUserID),
      },
    }),
    adminPage.request.get('/api/badges', {
      params: {
        depth: '0',
        limit: '1',
        'where[slug][equals]': 'cohort-grad',
      },
    }),
  ])
  expect(launchProfileResponse.ok()).toBeTruthy()
  expect(cohortGradBadgeResponse.ok()).toBeTruthy()
  const launchProfileID = (await launchProfileResponse.json()).docs?.[0]?.id
  const cohortGradBadgeID = (await cohortGradBadgeResponse.json()).docs?.[0]?.id
  expect(launchProfileID).toBeTruthy()
  expect(cohortGradBadgeID).toBeTruthy()

  const cohortGradAwardResponse = await adminPage.request.post('/api/profileBadges', {
    data: {
      awardedAt: new Date().toISOString(),
      badge: cohortGradBadgeID,
      note: 'E2E signed module credential coverage.',
      profiles: [launchProfileID],
      source: 'cohort',
      visibility: 'private',
    },
  })
  expect(cohortGradAwardResponse.status()).toBe(201)

  const unverifiedLaunchUserResponse = await adminPage.request.post('/api/users', {
    data: {
      email: unverifiedLaunchEmail,
      name: 'Unverified External Launch User',
      password: unverifiedLaunchPassword,
      roles: ['contributor'],
    },
  })
  expect(unverifiedLaunchUserResponse.status()).toBe(201)

  const explorerRoleResponse = await adminPage.request.post('/api/profileRoles', {
    data: {
      title: `Explorer Role ${moduleSuffix}`,
      slug: explorerRoleSlug,
      description: 'Role used to verify the Portal Graph.',
    },
  })
  expect(explorerRoleResponse.status()).toBe(201)
  const explorerRole = await explorerRoleResponse.json()

  const explorerSkillResponse = await adminPage.request.post('/api/profileSkills', {
    data: {
      title: `Explorer Skill ${moduleSuffix}`,
      slug: explorerSkillSlug,
      description: 'Skill used to verify the Portal Graph.',
    },
  })
  expect(explorerSkillResponse.status()).toBe(201)
  const explorerSkill = await explorerSkillResponse.json()

  const explorerUserResponse = await adminPage.request.post('/api/users', {
    data: {
      email: explorerEmail,
      name: explorerProfileName,
      password: explorerPassword,
      roles: ['contributor'],
    },
  })
  expect(explorerUserResponse.status()).toBe(201)
  const explorerUser = await explorerUserResponse.json()
  const explorerUserID = explorerUser.doc?.id || explorerUser.id
  expect(explorerUserID).toBeTruthy()

  const explorerProfileResponse = await adminPage.request.post('/api/profiles', {
    data: {
      bio: 'A visible profile used to verify graph side-panel links.',
      claimStatus: 'claimed',
      displayName: explorerProfileName,
      handle: explorerProfileHandle,
      profileRoles: [explorerRole.doc?.id || explorerRole.id],
      profileSkills: [explorerSkill.doc?.id || explorerSkill.id],
      status: 'active',
      user: explorerUser.doc?.id || explorerUser.id,
      visibility: 'public',
    },
  })
  expect(explorerProfileResponse.status()).toBe(201)

  const verifyExplorerResponse = await adminPage.request.patch(`/api/users/${explorerUserID}`, {
    data: {
      emailVerifiedAt: new Date().toISOString(),
    },
  })
  expect(verifyExplorerResponse.ok()).toBeTruthy()

  await publicPage.goto('/modules')
  await expect(publicPage.getByRole('heading', { name: 'Portal modules' })).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Join to access modules' })).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Log in' })).toBeVisible()
  await expect(publicPage.getByText('Portal Graph')).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Join to explore' })).toBeVisible()
  await expect(publicPage.getByText('Infinite Wiki')).toHaveCount(0)

  const publicLaunchResponse = await publicPage.request.get(
    `/api/modules/${externalModuleSlug}/launch`,
    {
      maxRedirects: 0,
    },
  )
  expect(publicLaunchResponse.status()).toBe(401)

  const missingModuleResponse = await publicPage.goto(`/modules/missing-e2e-module-${moduleSuffix}`)
  expect(missingModuleResponse?.status()).toBe(404)
  await expect(publicPage.getByRole('heading', { name: '404' })).toBeVisible()

  const archivedModuleDetailResponse = await publicPage.goto(
    `/modules/archived-e2e-module-${moduleSuffix}`,
  )
  expect(archivedModuleDetailResponse?.status()).toBe(404)

  const disabledModuleDetailResponse = await publicPage.goto(`/modules/${disabledModuleSlug}`)
  expect(disabledModuleDetailResponse?.status()).toBe(404)

  const protectedModuleResponse = await publicPage.goto(`/modules/${externalModuleSlug}`)
  expect(protectedModuleResponse?.status()).toBe(200)
  await expect(
    publicPage.getByRole('heading', { name: 'This page requires Portal access' }),
  ).toBeVisible()
  await expect(publicPage.getByRole('heading', { name: 'External E2E Module' })).toHaveCount(0)
  await expect(
    publicPage.getByText('An external module that should launch through a signed Portal token.'),
  ).toHaveCount(0)
  const protectedModuleLogin = publicPage.getByRole('link', { name: 'Log in' })
  await expect(protectedModuleLogin).toHaveAttribute(
    'href',
    `/login?next=${encodeURIComponent(`/modules/${externalModuleSlug}`)}`,
  )
  await protectedModuleLogin.click()
  await fillFirst(publicPage.getByLabel(/^email$/i), adminEmail)
  await fillFirst(publicPage.getByLabel(/^password$/i), adminPassword)
  await publicPage.getByRole('button', { name: /log in to the brief/i }).click()
  await expect(publicPage).toHaveURL(new RegExp(`/modules/${externalModuleSlug}$`))
  await expect(publicPage.getByRole('heading', { name: 'External E2E Module' })).toBeVisible()
  await publicPage.context().clearCookies()

  const unverifiedContext = await browser.newContext()
  const unverifiedPage = await unverifiedContext.newPage()
  await loginPortalUser(unverifiedPage, unverifiedLaunchEmail, unverifiedLaunchPassword)
  const unverifiedLaunchResponse = await unverifiedPage.request.get(
    `/api/modules/${externalModuleSlug}/launch`,
    {
      maxRedirects: 0,
    },
  )
  expect(unverifiedLaunchResponse.status()).toBe(403)
  await unverifiedContext.close()

  await publicPage.goto('/portal-graph')
  await expect(publicPage.getByRole('heading', { name: 'Portal Graph' })).toBeVisible()
  await expect(publicPage.getByRole('link', { name: 'Join to explore' })).toBeVisible()

  const publicModulesResponse = await publicPage.request.get('/api/modules')
  if (publicModulesResponse.ok()) {
    const publicModulesBody = await publicModulesResponse.json()
    expect(publicModulesBody.docs).toHaveLength(0)
  } else {
    expect(publicModulesResponse.status()).toBeGreaterThanOrEqual(400)
  }

  await adminPage.goto('/modules')
  await expect(
    adminPage.getByRole('heading', { name: 'Good things, made by the guild.' }),
  ).toBeVisible()
  await expect(adminPage.getByRole('link', { name: 'Manage modules' })).toBeVisible()
  await expect(
    adminPage.getByRole('heading', { name: 'Get notified when new modules go live' }),
  ).toBeVisible()
  await expect(adminPage.getByText(`Email: ${adminEmail}`)).toBeVisible()
  const moduleSignupButton = adminPage.getByRole('button', { name: 'Notify me by email' })
  if (await moduleSignupButton.count()) {
    await moduleSignupButton.click()
    await expect(
      adminPage.getByText(`Module announcement emails are on for ${adminEmail}.`),
    ).toBeVisible()
  } else {
    await expect(adminPage.getByRole('button', { name: 'Email alerts on' })).toBeVisible()
  }
  await expect(adminPage.getByText('Portal Graph')).toBeVisible()
  await expect(adminPage.getByText('External E2E Module')).toBeVisible()
  const externalModuleArticle = adminPage.getByRole('article', { name: 'External E2E Module' })
  await expect(
    externalModuleArticle.getByRole('link', { exact: true, name: 'External E2E Module' }),
  ).toHaveAttribute('href', `/modules/${externalModuleSlug}`)
  await expect(externalModuleArticle.locator('img')).toBeVisible()
  await expect(
    externalModuleArticle.getByRole('link', { name: 'View details for External E2E Module' }),
  ).toHaveAttribute('href', `/modules/${externalModuleSlug}`)
  await expect(externalModuleArticle.getByRole('link', { name: 'Launch app' })).toHaveAttribute(
    'href',
    `/api/modules/${externalModuleSlug}/launch`,
  )
  await expect(externalModuleArticle.locator('a a')).toHaveCount(0)
  const linkNames = await externalModuleArticle
    .locator('a')
    .evaluateAll((links) =>
      links.map((link) => link.getAttribute('aria-label') ?? link.textContent?.trim() ?? ''),
    )
  expect(linkNames.indexOf('Launch app')).toBeLessThan(
    linkNames.indexOf('View details for External E2E Module'),
  )
  await expect(adminPage.getByText('Uses Portal sign-in')).toBeVisible()
  await expect(adminPage.getByRole('link', { name: 'Launch app' })).toBeVisible()
  await expect(adminPage.getByText('Infinite Wiki')).toBeVisible()
  await expect(adminPage.getByText('Bounty Board')).toBeVisible()
  await expect(adminPage.getByText('Leaderboard')).toBeVisible()
  await expect(adminPage.getByText('Archived E2E Module')).toHaveCount(0)
  await expect(adminPage.getByText('Coming soon')).toHaveCount(2)
  await expect(adminPage.getByRole('link', { name: 'Open module' })).toHaveCount(4)

  const artifactName = `E2E Standalone Artifact ${moduleSuffix}`
  const gameName = `E2E Arcade Game ${moduleSuffix}`
  for (const data of [
    {
      name: artifactName,
      slug: `e2e-artifact-${moduleSuffix}`,
      category: 'analytics',
      entryRoute: 'https://portal-artifacts-production.up.railway.app/desert-walker/',
    },
    {
      name: gameName,
      slug: `e2e-game-${moduleSuffix}`,
      category: 'games',
      entryRoute: 'https://example.com/game',
    },
  ]) {
    const result = await adminPage.request.post('/api/modules', {
      data: {
        ...data,
        summary: 'A discoverable cabinet experience.',
        moduleKind: 'external',
        authMode: 'none',
        enabled: true,
        status: 'prototype',
        visibility: 'authenticated',
      },
    })
    expect(result.status()).toBe(201)
  }
  // The collection must respond to the actual global switcher in every destination.
  for (const destination of ['tools', 'artifacts', 'arcade']) {
    await adminPage.goto(`/modules?view=${destination}`)
    const palettes: string[][] = []
    for (const theme of ['Light', 'Dark']) {
      await adminPage.getByRole('combobox', { name: 'Select a theme' }).click()
      await adminPage.getByRole('option', { name: `RaidGuild ${theme}`, exact: true }).click()
      await expect(adminPage.locator('html')).toHaveAttribute(
        'data-theme',
        `raidguild-${theme.toLowerCase()}`,
      )
      palettes.push(
        await adminPage
          .locator('main')
          .evaluate((main) => [
            getComputedStyle(main).backgroundColor,
            getComputedStyle(main.querySelector('article')!).backgroundColor,
            getComputedStyle(main.querySelector('h1')!).color,
            getComputedStyle(main.querySelector('input')!).color,
          ]),
      )
      await adminPage.evaluate(() => window.scrollTo(0, 0))
      await adminPage.screenshot({
        path: test.info().outputPath(`modules-${destination}-${theme.toLowerCase()}.png`),
      })
    }
    for (let index = 0; index < palettes[0].length; index += 1) {
      expect(palettes[0][index]).not.toBe(palettes[1][index])
    }
  }
  await adminPage.goto('/modules?view=tools')
  const destinations = adminPage.getByRole('navigation', { name: 'Module destinations' })
  await expect(destinations.getByRole('link', { name: /^Arcade/ })).toHaveCount(0)
  await adminPage
    .getByRole('button', { name: 'Add External E2E Module to favorites', exact: true })
    .click()
  await adminPage.goto('/modules?view=arcade')
  await adminPage.getByRole('button', { name: `Add ${gameName} to favorites`, exact: true }).click()
  await destinations.getByRole('link', { name: /^Favorites/ }).click()
  await expect(
    adminPage.getByRole('article', { name: 'External E2E Module', exact: true }),
  ).toBeVisible()
  await expect(adminPage.getByRole('article', { name: gameName, exact: true })).toBeVisible()
  await expect(adminPage.getByRole('article', { name: artifactName, exact: true })).toHaveCount(0)
  await adminPage.reload()
  await expect(
    adminPage.getByRole('button', { name: `Remove ${gameName} from favorites`, exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')
  await adminPage.getByRole('searchbox', { name: 'Search modules' }).fill(gameName)
  await expect(
    adminPage.getByRole('article', { name: 'External E2E Module', exact: true }),
  ).toHaveCount(0)
  await adminPage.getByRole('searchbox', { name: 'Search modules' }).fill('')
  await adminPage
    .getByRole('button', { name: `Remove ${gameName} from favorites`, exact: true })
    .click()
  await adminPage
    .getByRole('button', { name: 'Remove External E2E Module from favorites', exact: true })
    .click()
  await expect(adminPage.getByRole('heading', { name: 'Your favorites start here.' })).toBeVisible()
  await adminPage.reload()
  await expect(adminPage.getByRole('heading', { name: 'Your favorites start here.' })).toBeVisible()
  await adminPage.evaluate(() => localStorage.setItem('raidguild:module-favorites:v1', '{broken'))
  await adminPage.reload()
  await expect(adminPage.getByRole('heading', { name: 'Your favorites start here.' })).toBeVisible()
  await adminPage.goto('/modules?view=tools')
  await adminPage.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'raidguild:module-favorites:v1')
        throw new DOMException('Storage disabled', 'SecurityError')
      return original.call(this, key, value)
    }
  })
  await adminPage
    .getByRole('button', { name: 'Add External E2E Module to favorites', exact: true })
    .click()
  await expect(
    adminPage.getByText('Browser storage is unavailable. Favorites will last for this visit only.'),
  ).toBeVisible()
  await destinations.getByRole('link', { name: /^Favorites/ }).click()
  await expect(
    adminPage.getByRole('article', { name: 'External E2E Module', exact: true }),
  ).toBeVisible()
  await adminPage.reload()
  await adminPage.goto('/modules?view=artifacts')
  await expect(adminPage.getByRole('article', { name: artifactName })).toBeVisible()
  await expect(adminPage.getByRole('article', { name: 'External E2E Module' })).toHaveCount(0)
  await adminPage.getByRole('searchbox', { name: 'Search modules' }).fill('no-such-experience')
  await expect(adminPage.getByText('Nothing here matches yet.')).toBeVisible()
  await adminPage.getByRole('button', { name: 'Clear filters' }).click()
  await expect(adminPage.getByRole('article', { name: artifactName })).toBeVisible()
  await adminPage.getByRole('link', { name: 'Enter the arcade' }).click()
  await expect(adminPage).toHaveURL(/view=arcade/)
  await expect(adminPage.getByRole('article', { name: gameName })).toBeVisible()
  await expect(adminPage.getByRole('article', { name: artifactName })).toHaveCount(0)
  await adminPage.setViewportSize({ width: 390, height: 844 })
  await expect(
    adminPage
      .getByRole('navigation', { name: 'Module destinations' })
      .getByRole('link', { name: /^Tools/ }),
  ).toBeVisible()
  expect(
    await adminPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true)
  await adminPage.setViewportSize({ width: 1280, height: 720 })

  await adminPage.goto(`/modules/${externalModuleSlug}`)
  await expect(adminPage.getByRole('heading', { name: 'External E2E Module' })).toBeVisible()
  await expect(adminPage.getByRole('link', { name: 'Back to modules' })).toHaveAttribute(
    'href',
    '/modules',
  )
  await expect(adminPage.getByRole('link', { name: 'Launch app' })).toHaveAttribute(
    'href',
    `/api/modules/${externalModuleSlug}/launch`,
  )

  await adminPage.goto(`/modules/archived-e2e-module-${moduleSuffix}`)
  await expect(adminPage.getByRole('heading', { name: '404' })).toBeVisible()

  await adminPage.goto(`/modules/${disabledModuleSlug}`)
  await expect(adminPage.getByRole('heading', { name: '404' })).toBeVisible()

  await adminPage.goto(`/modules/missing-e2e-module-${moduleSuffix}`)
  await expect(adminPage.getByRole('heading', { name: '404' })).toBeVisible()

  const launchResponse = await adminPage.request.get(`/api/modules/${externalModuleSlug}/launch`, {
    maxRedirects: 0,
  })
  expect(launchResponse.status()).toBe(302)
  const location = launchResponse.headers().location
  expect(location).toBeTruthy()
  const redirectURL = new URL(location!)
  expect(`${redirectURL.origin}${redirectURL.pathname}`).toBe(externalModuleCallbackURL)
  const launchToken = redirectURL.searchParams.get('token')
  expect(launchToken).toBeTruthy()
  const launchClaims = jwt.verify(launchToken!, externalModuleLaunchSecret, {
    algorithms: ['HS256'],
    audience: externalModuleAudience,
  }) as jwt.JwtPayload
  expect(launchClaims.typ).toBe('portal_module_launch')
  expect(launchClaims.moduleSlug).toBe(externalModuleSlug)
  expect(launchClaims.email).toBe(adminEmail)
  expect(launchClaims.roles).toContain('admin')
  expect(launchClaims.credentials).toEqual(['cohort_grad', 'member'])
  expect(launchClaims.wallets).toEqual([
    {
      address: daoWalletTestAccount.address,
      chainId: 100,
      verifiedAt: expect.any(String),
    },
  ])
  expect(launchClaims.sub).toMatch(/^user:/)
  expect(launchClaims.userID).toBeTruthy()
  expect(launchClaims.launchState).toBeUndefined()

  const requestedState = 'a3'.repeat(32)
  const stateLaunch = await adminPage.request.get(
    `/api/modules/${externalModuleSlug}/launch?state=${requestedState}`,
    { maxRedirects: 0 },
  )
  expect(stateLaunch.status()).toBe(302)
  const stateToken = new URL(stateLaunch.headers().location!).searchParams.get('token')
  expect(stateToken).toBeTruthy()
  const stateClaims = jwt.verify(stateToken!, externalModuleLaunchSecret, {
    algorithms: ['HS256'],
    audience: externalModuleAudience,
  }) as jwt.JwtPayload
  expect(stateClaims.launchState).toBe(requestedState)
  for (const invalidState of ['short', 'g'.repeat(64), `${requestedState}&state=${requestedState}`]) {
    const invalidLaunch = await adminPage.request.get(
      `/api/modules/${externalModuleSlug}/launch?state=${invalidState}`,
      { maxRedirects: 0 },
    )
    expect(invalidLaunch.status()).toBe(400)
  }

  const credentiallessContext = await browser.newContext()
  try {
    const credentiallessPage = await credentiallessContext.newPage()
    await loginPortalUser(credentiallessPage, explorerEmail, explorerPassword)
    const credentiallessLaunchResponse = await credentiallessPage.request.get(
      `/api/modules/${externalModuleSlug}/launch`,
      { maxRedirects: 0 },
    )
    expect(credentiallessLaunchResponse.status()).toBe(302)
    const credentiallessLocation = credentiallessLaunchResponse.headers().location
    expect(credentiallessLocation).toBeTruthy()
    const credentiallessToken = new URL(credentiallessLocation!).searchParams.get('token')
    expect(credentiallessToken).toBeTruthy()
    const credentiallessClaims = jwt.verify(credentiallessToken!, externalModuleLaunchSecret, {
      algorithms: ['HS256'],
      audience: externalModuleAudience,
    }) as jwt.JwtPayload
    expect(credentiallessClaims.credentials).toBeUndefined()
    expect(credentiallessClaims.wallets).toBeUndefined()
  } finally {
    await credentiallessContext.close()
  }

  const disableIdentityClaimsResponse = await adminPage.request.patch(
    `/api/modules/${externalModuleID}`,
    {
      data: {
        includeCredentialsInLaunch: false,
        includeWalletsInLaunch: false,
      },
    },
  )
  expect(disableIdentityClaimsResponse.ok()).toBeTruthy()
  const privateClaimsLaunchResponse = await adminPage.request.get(
    `/api/modules/${externalModuleSlug}/launch`,
    { maxRedirects: 0 },
  )
  expect(privateClaimsLaunchResponse.status()).toBe(302)
  const privateClaimsLocation = privateClaimsLaunchResponse.headers().location
  expect(privateClaimsLocation).toBeTruthy()
  const privateClaimsToken = new URL(privateClaimsLocation!).searchParams.get('token')
  expect(privateClaimsToken).toBeTruthy()
  const privateClaims = jwt.verify(privateClaimsToken!, externalModuleLaunchSecret, {
    algorithms: ['HS256'],
    audience: externalModuleAudience,
  }) as jwt.JwtPayload
  expect(privateClaims.credentials).toBeUndefined()
  expect(privateClaims.wallets).toBeUndefined()

  await adminPage.goto('/portal-graph')
  await expect(adminPage.getByRole('heading', { name: 'Portal Graph' })).toBeVisible()
  await fillFirst(adminPage.getByPlaceholder('Find a role, skill, or profile'), explorerProfileName)
  await adminPage.getByRole('button', { name: 'Focus' }).click()
  await expect(adminPage.getByRole('link', { name: 'View profile' })).toBeVisible()
  await expect(adminPage.getByRole('link', { name: 'View profile' })).toHaveAttribute(
    'href',
    `/members/${explorerProfileHandle}`,
  )
}

async function verifyDailyVibeCheck(page: Page, browser: Browser) {
  const anonymousContext = await browser.newContext()
  try {
    const anonymousPage = await anonymousContext.newPage()
    const anonymousResponse = await anonymousPage.request.get('/api/daily-engagements/today/notes')
    expect(anonymousResponse.status()).toBe(401)
  } finally {
    await anonymousContext.close()
  }

  const suffix = Date.now()
  const today = new Date().toISOString()
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const password = `DailyNotes-${suffix}!`
  const [skillsResponse, rolesResponse] = await Promise.all([
    page.request.get('/api/profileSkills', { params: { limit: '1' } }),
    page.request.get('/api/profileRoles', { params: { limit: '1' } }),
  ])
  expect(skillsResponse.ok()).toBeTruthy()
  expect(rolesResponse.ok()).toBeTruthy()
  const skillID = (await skillsResponse.json()).docs[0]?.id
  const roleID = (await rolesResponse.json()).docs[0]?.id
  expect(skillID).toBeTruthy()
  expect(roleID).toBeTruthy()

  const unverifiedEmail = `daily-notes-unverified-${suffix}@example.com`
  const unverifiedResponse = await page.request.post('/api/users', {
    data: {
      email: unverifiedEmail,
      name: 'Daily Notes Unverified',
      password,
      roles: [],
    },
  })
  expect(unverifiedResponse.status()).toBe(201)

  const unverifiedContext = await browser.newContext()
  try {
    const unverifiedPage = await unverifiedContext.newPage()
    const loginResponse = await unverifiedPage.request.post('/api/users/login', {
      data: {
        email: unverifiedEmail,
        password,
      },
    })
    expect(loginResponse.ok()).toBeTruthy()
    const notesResponse = await unverifiedPage.request.get('/api/daily-engagements/today/notes')
    expect(notesResponse.status()).toBe(403)
  } finally {
    await unverifiedContext.close()
  }

  const lockedEmail = `daily-notes-locked-${suffix}@example.com`
  const lockedUserResponse = await page.request.post('/api/users', {
    data: {
      email: lockedEmail,
      name: 'Daily Notes Locked',
      password,
      roles: ['member'],
    },
  })
  expect(lockedUserResponse.status()).toBe(201)

  const lockedContext = await browser.newContext()
  try {
    const lockedPage = await lockedContext.newPage()
    const loginResponse = await lockedPage.request.post('/api/users/login', {
      data: {
        email: lockedEmail,
        password,
      },
    })
    expect(loginResponse.ok()).toBeTruthy()
    const notesResponse = await lockedPage.request.get('/api/daily-engagements/today/notes')
    expect(notesResponse.status()).toBe(403)
    const notesBody = await notesResponse.json()
    expect(notesBody).toMatchObject({
      locked: true,
    })
  } finally {
    await lockedContext.close()
  }

  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: 'Featured Modules' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'RaidGuild Status' })).toHaveCount(0)

  await page.goto('/dashboard/map')
  await expect(page.getByRole('dialog', { name: /choose your guild form/i })).toBeVisible()
  await page.getByRole('button', { name: /warrior/i }).click()
  const sprite = page.getByLabel(/warrior form/i)
  await expect(sprite).toBeVisible()
  // Walk the safe path around the grove and the lake to the points check-in.
  const waypoints: Array<[number, number]> = [
    [760, 640], [760, 620], [740, 600], [740, 580], [640, 480], [640, 460],
    [600, 420], [460, 420], [440, 400], [400, 400], [340, 340], [320, 340],
    [280, 300], [160, 300],
  ]
  for (const [targetX, targetY] of waypoints) {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const position = await sprite.evaluate((element) => ({
        x: parseFloat((element as HTMLElement).style.left) * 19.2,
        y: parseFloat((element as HTMLElement).style.top) * 10.8,
      }))
      const dx = targetX - position.x
      const dy = targetY - position.y
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) break
      const keys = [
        ...(Math.abs(dx) >= 10 ? [dx < 0 ? 'ArrowLeft' : 'ArrowRight'] : []),
        ...(Math.abs(dy) >= 10 ? [dy < 0 ? 'ArrowUp' : 'ArrowDown'] : []),
      ]
      const remaining = Math.min(
        ...(Math.abs(dx) >= 10 ? [Math.abs(dx)] : []),
        ...(Math.abs(dy) >= 10 ? [Math.abs(dy)] : []),
      )
      const speedPerAxis = keys.length === 2 ? 230 / Math.SQRT2 : 230
      const pulseMs = Math.max(18, Math.min(45, Math.floor(((remaining - 4) / speedPerAxis) * 1000)))
      for (const key of keys) await page.keyboard.down(key)
      await page.waitForTimeout(pulseMs)
      for (const key of keys) await page.keyboard.up(key)
    }
    const reached = await sprite.evaluate((element) => ({
      x: parseFloat((element as HTMLElement).style.left) * 19.2,
      y: parseFloat((element as HTMLElement).style.top) * 10.8,
    }))
    expect(Math.abs(reached.x - targetX), `Map x waypoint ${targetX}`).toBeLessThan(10)
    expect(Math.abs(reached.y - targetY), `Map y waypoint ${targetY}`).toBeLessThan(10)
  }
  const nearbyPond = page.getByRole('region', { name: /nearby map location/i })
  await expect(nearbyPond).toContainText('The Pond of Points')
  await nearbyPond.getByRole('button', { name: 'Check in' }).click()
  const pond = page.getByRole('dialog', { name: /the pond of points/i })
  await expect(pond.getByRole('button', { name: 'Vibe check' })).toBeVisible()
  await pond.getByRole('button', { name: 'Vibe check' }).click()
  const vibeDialog = page.getByRole('dialog', { name: /what are you on today/i })
  await vibeDialog.getByRole('button', { name: /learning/i }).click()
  await vibeDialog.getByPlaceholder('What did you notice today?').fill('E2E vibe note for point award.')
  await vibeDialog.getByLabel(/Show my note to other checked-in members today/i).check()
  const initialCheckInResponsePromise = page.waitForResponse((response) =>
    response.url().includes('/api/daily-engagements/check-in') && response.request().method() === 'POST',
  )
  await vibeDialog.getByRole('button', { name: /Check in \+5/i }).click()
  const initialCheckInResponse = await initialCheckInResponsePromise
  expect(initialCheckInResponse.ok()).toBeTruthy()
  const initialCheckInBody = await initialCheckInResponse.json()
  expect(initialCheckInBody).toMatchObject({ pointsAwarded: 5 })
  expect(initialCheckInBody.dailyEngagement).toMatchObject({
    comment: 'E2E vibe note for point award.',
    commentShareWithMembers: true,
    vibe: 'learning',
  })
  await expect(pond.getByRole('button', { name: 'Vibe checked' })).toBeVisible()

  const duplicateResponse = await page.request.post('/api/daily-engagements/check-in', {
    data: {
      vibe: 'raiding',
    },
  })
  expect(duplicateResponse.ok()).toBeTruthy()
  const duplicateBody = await duplicateResponse.json()
  expect(duplicateBody).toMatchObject({
    alreadyCheckedIn: true,
    pointsAwarded: 0,
  })

  const pointEventsResponse = await page.request.get('/api/pointEvents', {
    params: {
      depth: '0',
      limit: '10',
      'where[reason][equals]': 'Daily vibe check',
      'where[status][equals]': 'valid',
    },
  })
  expect(pointEventsResponse.ok()).toBeTruthy()
  const pointEventsBody = await pointEventsResponse.json()
  expect(pointEventsBody.docs).toHaveLength(1)
  expect(pointEventsBody.docs[0]).toMatchObject({
    amount: 5,
    reason: 'Daily vibe check',
    source: 'system',
    status: 'valid',
  })

  const checkedInMemberEmail = `daily-notes-checked-${suffix}@example.com`
  const checkedInMemberResponse = await page.request.post('/api/users', {
    data: {
      email: checkedInMemberEmail,
      name: 'Daily Notes Checked',
      password,
      roles: ['member'],
    },
  })
  expect(checkedInMemberResponse.status()).toBe(201)
  const checkedInMember = await checkedInMemberResponse.json()
  const checkedInMemberID = checkedInMember.doc?.id || checkedInMember.id

  const noteVariants = [
    {
      comment: `Visible shared note ${suffix}`,
      commentShareWithMembers: true,
      commentStatus: 'approved',
      engagementDate: today,
      name: 'Visible Member',
      profileVisibility: 'authenticated',
      status: 'valid',
    },
    {
      comment: `Private shared note ${suffix}`,
      commentShareWithMembers: true,
      commentStatus: 'approved',
      engagementDate: today,
      name: 'Private Note Member',
      profileVisibility: 'private',
      status: 'valid',
    },
    {
      comment: `Hidden note ${suffix}`,
      commentShareWithMembers: true,
      commentStatus: 'hidden',
      engagementDate: today,
      name: 'Hidden Note Member',
      profileVisibility: 'authenticated',
      status: 'valid',
    },
    {
      comment: `Rejected note ${suffix}`,
      commentShareWithMembers: true,
      commentStatus: 'rejected',
      engagementDate: today,
      name: 'Rejected Note Member',
      profileVisibility: 'authenticated',
      status: 'valid',
    },
    {
      comment: `No consent note ${suffix}`,
      commentShareWithMembers: false,
      commentStatus: 'approved',
      engagementDate: today,
      name: 'No Consent Member',
      profileVisibility: 'authenticated',
      status: 'valid',
    },
    {
      comment: `Old note ${suffix}`,
      commentShareWithMembers: true,
      commentStatus: 'approved',
      engagementDate: yesterday,
      name: 'Old Note Member',
      profileVisibility: 'authenticated',
      status: 'valid',
    },
    {
      comment: `Void note ${suffix}`,
      commentShareWithMembers: true,
      commentStatus: 'approved',
      engagementDate: today,
      name: 'Void Note Member',
      profileVisibility: 'authenticated',
      status: 'void',
    },
  ] as const

  for (const [index, variant] of noteVariants.entries()) {
    const userResponse = await page.request.post('/api/users', {
      data: {
        email: `daily-notes-source-${index}-${suffix}@example.com`,
        name: variant.name,
        password,
        roles: ['member'],
      },
    })
    expect(userResponse.status()).toBe(201)
    const userBody = await userResponse.json()
    const userID = userBody.doc?.id || userBody.id

    const profileResponse = await page.request.post('/api/profiles', {
      data: {
        bio: 'Profile fixture for daily vibe note visibility coverage.',
        displayName: variant.name,
        handle: `daily-notes-${index}-${suffix}`,
        profileRoles: [roleID],
        profileSkills: [skillID],
        status: 'active',
        user: userID,
        visibility: variant.profileVisibility,
      },
    })
    expect(profileResponse.status()).toBe(201)
    const profileBody = await profileResponse.json()
    const profileID = profileBody.doc?.id || profileBody.id

    const engagementResponse = await page.request.post('/api/dailyEngagements', {
      data: {
        checkedIn: true,
        comment: variant.comment,
        commentShareWithMembers: variant.commentShareWithMembers,
        commentStatus: variant.commentStatus,
        engagementDate: variant.engagementDate,
        profile: profileID,
        status: variant.status,
        user: userID,
        vibe: 'raiding',
      },
    })
    expect(engagementResponse.status()).toBe(201)
  }

  const checkedInContext = await browser.newContext()
  try {
    const checkedInPage = await checkedInContext.newPage()
    const loginResponse = await checkedInPage.request.post('/api/users/login', {
      data: {
        email: checkedInMemberEmail,
        password,
      },
    })
    expect(loginResponse.ok()).toBeTruthy()

    const checkInResponse = await checkedInPage.request.post('/api/daily-engagements/check-in', {
      data: {
        comment: 'Checked-in viewer note without sharing.',
        vibe: 'vibing',
      },
    })
    expect(checkInResponse.ok()).toBeTruthy()
    const checkInBody = await checkInResponse.json()
    expect(checkInBody.dailyEngagement).toMatchObject({
      commentShareWithMembers: false,
      commentStatus: 'pending_review',
    })

    const notesResponse = await checkedInPage.request.get('/api/daily-engagements/today/notes')
    expect(notesResponse.ok()).toBeTruthy()
    const notesBody = await notesResponse.json()
    const notes = notesBody.entries as Array<{ displayName: string; handle?: string; note: string }>
    const noteTexts = notes.map((note) => note.note)

    expect(noteTexts).toContain('E2E vibe note for point award.')
    expect(noteTexts).toContain(`Visible shared note ${suffix}`)
    expect(noteTexts).toContain(`Private shared note ${suffix}`)
    expect(noteTexts).not.toContain(`Hidden note ${suffix}`)
    expect(noteTexts).not.toContain(`Rejected note ${suffix}`)
    expect(noteTexts).not.toContain(`No consent note ${suffix}`)
    expect(noteTexts).not.toContain(`Old note ${suffix}`)
    expect(noteTexts).not.toContain(`Void note ${suffix}`)
    expect(noteTexts).not.toContain('Checked-in viewer note without sharing.')

    const privateNote = notes.find((note) => note.note === `Private shared note ${suffix}`)
    expect(privateNote).toMatchObject({
      displayName: 'Member',
    })
    expect(privateNote?.handle).toBeUndefined()
  } finally {
    await checkedInContext.close()
  }
}

async function verifyInboxAndNotificationPreferences(page: Page) {
  const meResponse = await page.request.get('/api/users/me')
  expect(meResponse.ok()).toBeTruthy()
  const meBody = await meResponse.json()
  const userID = meBody.user?.id
  expect(userID).toBeTruthy()

  const existingNotificationsResponse = await page.request.get('/api/notifications', {
    params: {
      depth: '0',
      limit: '100',
      'where[recipient][equals]': String(userID),
      'where[status][equals]': 'unread',
    },
  })
  expect(existingNotificationsResponse.ok()).toBeTruthy()
  const existingNotificationsBody = await existingNotificationsResponse.json()
  for (const notification of existingNotificationsBody.docs || []) {
    const archiveResponse = await page.request.patch(`/api/notifications/${notification.id}`, {
      data: {
        status: 'archived',
      },
    })
    expect(archiveResponse.ok()).toBeTruthy()
  }

  const notificationTitle = `E2E Inbox Notice ${Date.now()}`
  const notificationResponse = await page.request.post('/api/notifications', {
    data: {
      actionLabel: 'Open dashboard',
      actionURL: '/dashboard',
      body: 'A deterministic notification for inbox e2e coverage.',
      priority: 'normal',
      recipient: userID,
      status: 'unread',
      title: notificationTitle,
      type: 'system',
    },
  })
  expect(notificationResponse.status()).toBe(201)

  await page.goto('/dashboard')
  await page.getByRole('button', { name: 'Open account menu' }).click()
  const inboxItem = page.getByRole('menuitem', { name: /Inbox/ })
  await expect(inboxItem).toBeVisible()
  await expect(inboxItem).toContainText('1')
  await inboxItem.click()

  await expect(page).toHaveURL(/\/inbox/)
  await expect(page.getByRole('heading', { exact: true, name: 'Inbox' })).toBeVisible()
  await expect(page.getByText(notificationTitle)).toBeVisible()
  await expect(page.getByText('A deterministic notification for inbox e2e coverage.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open dashboard' })).toHaveAttribute(
    'href',
    '/dashboard',
  )
  await page.getByRole('button', { name: 'Mark read' }).click()
  await expect(page.getByRole('button', { name: 'Mark read' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Archive' }).click()
  await expect(page.getByText('Archived')).toBeVisible()

  await page.goto('/me#notifications')
  await expect(page.getByRole('heading', { name: 'Notification preferences' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Inbox/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Daily check-in/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Badges/ })).toBeVisible()
  await expect(
    page.getByText(/Verify your account email to enable email notifications/i),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await expect(page.getByText('Preferences saved.')).toBeVisible()

  const hookSuffix = Date.now()
  const hookEventTitle = `E2E Hook Session ${hookSuffix}`
  const hookEventResponse = await page.request.post('/api/events', {
    data: {
      endsAt: new Date(Date.now() + 27 * 60 * 60 * 1000).toISOString(),
      sessionType: 'demo',
      startsAt: new Date(Date.now() + 26 * 60 * 60 * 1000).toISOString(),
      summary: 'A published session that should create an inbox notification.',
      title: hookEventTitle,
      visibility: 'public',
      _status: 'published',
    },
  })
  expect(hookEventResponse.status()).toBe(201)
  const hookEventBody = await hookEventResponse.json()
  const hookEventID = hookEventBody.doc?.id || hookEventBody.id
  const hookEventNotificationsResponse = await page.request.get('/api/notifications', {
    params: {
      depth: '0',
      limit: '1',
      'where[recipient][equals]': String(userID),
      'where[relatedEvent][equals]': String(hookEventID),
      'where[type][equals]': 'event_published',
    },
  })
  expect(hookEventNotificationsResponse.ok()).toBeTruthy()
  const hookEventNotificationsBody = await hookEventNotificationsResponse.json()
  expect(hookEventNotificationsBody.docs?.[0]).toMatchObject({
    actionURL: `/events/${hookEventID}`,
    deliveryChannel: 'in_app',
    emailStatus: 'none',
    title: `New session: ${hookEventTitle}`,
  })
  const hookEventActivityResponse = await page.request.get('/api/activityItems', {
    params: {
      depth: '0',
      limit: '1',
      'where[sourceKey][equals]': `event:${hookEventID}:published`,
    },
  })
  expect(hookEventActivityResponse.ok()).toBeTruthy()
  const hookEventActivityBody = await hookEventActivityResponse.json()
  expect(hookEventActivityBody.docs?.[0]).toMatchObject({
    activityType: 'event',
    relatedEvent: hookEventID,
    sourceKey: `event:${hookEventID}:published`,
    sourceLabel: 'Portal session',
    title: `Scheduled session: ${hookEventTitle}`,
    visibility: 'public',
    _status: 'published',
  })

  const hookBriefTitle = `E2E Hook Brief ${hookSuffix}`
  const hookBriefResponse = await page.request.post('/api/dailyBriefs', {
    data: {
      briefDate: new Date().toISOString(),
      briefType: 'weekly',
      sections: [
        {
          body: 'Notification hook coverage for a published brief.',
          heading: 'Hook coverage',
        },
      ],
      summary: 'A published brief that should create an inbox notification.',
      title: hookBriefTitle,
      visibility: 'authenticated',
      _status: 'published',
    },
  })
  expect(hookBriefResponse.status()).toBe(201)
  const hookBriefBody = await hookBriefResponse.json()
  const hookBriefID = hookBriefBody.doc?.id || hookBriefBody.id
  const hookBriefNotificationsResponse = await page.request.get('/api/notifications', {
    params: {
      depth: '0',
      limit: '1',
      'where[recipient][equals]': String(userID),
      'where[relatedBrief][equals]': String(hookBriefID),
      'where[type][equals]': 'brief_published',
    },
  })
  expect(hookBriefNotificationsResponse.ok()).toBeTruthy()
  const hookBriefNotificationsBody = await hookBriefNotificationsResponse.json()
  expect(hookBriefNotificationsBody.docs?.[0]).toMatchObject({
    actionURL: '/dashboard',
    deliveryChannel: 'in_app',
    emailStatus: 'none',
    title: `New weekly brief: ${hookBriefTitle}`,
  })

  const reminderUnauthorizedResponse = await page.request.post('/api/notifications/reminders/run', {
    data: {
      dryRun: true,
    },
  })
  expect(reminderUnauthorizedResponse.status()).toBe(401)

  const reminderEventTitle = `E2E Reminder Session ${hookSuffix}`
  const reminderStartsAt = new Date(Date.now() + 65 * 60 * 1000)
  const reminderEventResponse = await page.request.post('/api/events', {
    data: {
      endsAt: new Date(reminderStartsAt.getTime() + 30 * 60 * 1000).toISOString(),
      sessionType: 'demo',
      startsAt: reminderStartsAt.toISOString(),
      summary: 'A session that should receive a one-hour reminder notification.',
      title: reminderEventTitle,
      visibility: 'public',
      _status: 'published',
    },
  })
  expect(reminderEventResponse.status()).toBe(201)
  const reminderEventBody = await reminderEventResponse.json()
  const reminderEventID = reminderEventBody.doc?.id || reminderEventBody.id
  const reminderResponse = await page.request.post('/api/notifications/reminders/run', {
    data: {
      lookaheadMinutes: 15,
      windows: ['1h'],
    },
    headers: {
      authorization: `Bearer ${agentRegistrationSecret}`,
    },
  })
  expect(reminderResponse.ok()).toBeTruthy()
  const reminderBody = await reminderResponse.json()
  expect(reminderBody.results?.[0]).toMatchObject({
    eventsMatched: 1,
    window: '1h',
  })

  const reminderNotificationsResponse = await page.request.get('/api/notifications', {
    params: {
      depth: '0',
      limit: '1',
      'where[recipient][equals]': String(userID),
      'where[relatedEvent][equals]': String(reminderEventID),
      'where[type][equals]': 'event_reminder',
    },
  })
  expect(reminderNotificationsResponse.ok()).toBeTruthy()
  const reminderNotificationsBody = await reminderNotificationsResponse.json()
  expect(reminderNotificationsBody.docs?.[0]).toMatchObject({
    actionURL: `/events/${reminderEventID}`,
    deliveryChannel: 'in_app',
    emailStatus: 'none',
    priority: 'high',
    title: `${reminderEventTitle} starts in 1 hour`,
  })

  const emailDispatchUnauthorizedResponse = await page.request.post(
    '/api/notifications/email/run',
    {
      data: {
        dryRun: true,
      },
    },
  )
  expect(emailDispatchUnauthorizedResponse.status()).toBe(401)

  const emailNotificationTitle = `E2E Email Notification ${hookSuffix}`
  const emailNotificationResponse = await page.request.post('/api/notifications', {
    data: {
      actionLabel: 'Open inbox',
      actionURL: '/inbox',
      body: 'A deterministic pending email notification for dispatcher coverage.',
      deliveryChannel: 'email',
      emailStatus: 'pending',
      priority: 'normal',
      recipient: userID,
      status: 'unread',
      title: emailNotificationTitle,
      type: 'system',
    },
  })
  expect(emailNotificationResponse.status()).toBe(201)
  const emailNotificationBody = await emailNotificationResponse.json()
  const emailNotificationID = emailNotificationBody.doc?.id || emailNotificationBody.id

  const skippedEmailDispatchResponse = await page.request.post('/api/notifications/email/run', {
    data: {
      limit: 10,
    },
    headers: {
      authorization: `Bearer ${agentRegistrationSecret}`,
    },
  })
  expect(skippedEmailDispatchResponse.ok()).toBeTruthy()
  const skippedEmailNotificationResponse = await page.request.get(
    `/api/notifications/${emailNotificationID}`,
    {
      params: {
        depth: '0',
      },
    },
  )
  expect(skippedEmailNotificationResponse.ok()).toBeTruthy()
  const skippedEmailNotificationBody = await skippedEmailNotificationResponse.json()
  expect(skippedEmailNotificationBody.emailStatus).toBe('skipped')

  const verifiedEmail = `notification-dispatch-${hookSuffix}@example.com`
  const verifiedUserResponse = await page.request.post('/api/users', {
    data: {
      email: verifiedEmail,
      emailVerifiedAt: new Date().toISOString(),
      name: `Notification Dispatch ${hookSuffix}`,
      password: 'ChangeMe123!',
      roles: ['member'],
    },
  })
  expect(verifiedUserResponse.status()).toBe(201)
  const verifiedUserBody = await verifiedUserResponse.json()
  const verifiedUserID = verifiedUserBody.doc?.id || verifiedUserBody.id
  const modulePreferenceResponse = await page.request.post('/api/notificationPreferences', {
    data: {
      moduleAnnouncements: 'email',
      user: verifiedUserID,
    },
  })
  expect(modulePreferenceResponse.status()).toBe(201)
  const modulePreferenceBody = await modulePreferenceResponse.json()
  expect(modulePreferenceBody.doc?.emailEnabled ?? modulePreferenceBody.emailEnabled).toBe(true)
  const moduleNotificationTitle = `E2E Announced Module ${hookSuffix}`
  const moduleNotificationSlug = `e2e-announced-module-${hookSuffix}`
  const moduleNotificationResponse = await page.request.post('/api/modules', {
    data: {
      enabled: true,
      entryRoute: '/modules',
      name: moduleNotificationTitle,
      slug: moduleNotificationSlug,
      status: 'experimental',
      summary: 'A module that should create an opted-in email notification.',
      visibility: 'authenticated',
    },
  })
  expect(moduleNotificationResponse.status()).toBe(201)
  const moduleNotificationBody = await moduleNotificationResponse.json()
  const moduleNotificationID = moduleNotificationBody.doc?.id || moduleNotificationBody.id
  const moduleNotificationsResponse = await page.request.get('/api/notifications', {
    params: {
      depth: '0',
      limit: '1',
      'where[recipient][equals]': String(verifiedUserID),
      'where[relatedModule][equals]': String(moduleNotificationID),
      'where[type][equals]': 'module_published',
    },
  })
  expect(moduleNotificationsResponse.ok()).toBeTruthy()
  const moduleNotificationsBody = await moduleNotificationsResponse.json()
  const moduleNotification = moduleNotificationsBody.docs?.[0]
  expect(moduleNotification).toMatchObject({
    actionLabel: 'Open module',
    actionURL: '/modules',
    deliveryChannel: 'email',
    emailStatus: 'pending',
    title: `New module: ${moduleNotificationTitle}`,
  })
  const sendableNotificationResponse = await page.request.post('/api/notifications', {
    data: {
      actionLabel: 'Open inbox',
      actionURL: '/inbox',
      body: 'A deterministic sendable email notification for dispatcher coverage.',
      deliveryChannel: 'email',
      emailStatus: 'pending',
      priority: 'normal',
      recipient: verifiedUserID,
      status: 'unread',
      title: `E2E Sendable Email Notification ${hookSuffix}`,
      type: 'system',
    },
  })
  expect(sendableNotificationResponse.status()).toBe(201)
  const sendableNotificationBody = await sendableNotificationResponse.json()
  const sendableNotificationID = sendableNotificationBody.doc?.id || sendableNotificationBody.id
  const sentEmailDispatchResponse = await page.request.post('/api/notifications/email/run', {
    data: {
      limit: 10,
    },
    headers: {
      authorization: `Bearer ${agentRegistrationSecret}`,
    },
  })
  expect(sentEmailDispatchResponse.ok()).toBeTruthy()
  const sentEmailNotificationResponse = await page.request.get(
    `/api/notifications/${sendableNotificationID}`,
    {
      params: {
        depth: '0',
      },
    },
  )
  expect(sentEmailNotificationResponse.ok()).toBeTruthy()
  const sentEmailNotificationBody = await sentEmailNotificationResponse.json()
  expect(sentEmailNotificationBody).toMatchObject({
    emailStatus: 'sent',
  })
  expect(sentEmailNotificationBody.emailedAt).toBeTruthy()
  const sentModuleNotificationResponse = await page.request.get(
    `/api/notifications/${moduleNotification.id}`,
    {
      params: {
        depth: '0',
      },
    },
  )
  expect(sentModuleNotificationResponse.ok()).toBeTruthy()
  const sentModuleNotificationBody = await sentModuleNotificationResponse.json()
  expect(sentModuleNotificationBody).toMatchObject({
    emailStatus: 'sent',
  })
  expect(sentModuleNotificationBody.emailedAt).toBeTruthy()

  const digestUnauthorizedResponse = await page.request.post(
    '/api/notifications/digests/weekly/run',
    {
      data: {
        dryRun: true,
      },
    },
  )
  expect(digestUnauthorizedResponse.status()).toBe(401)

  const digestActivityTitle = `E2E Digest Activity ${hookSuffix}`
  const digestSince = new Date(Date.now() - 60 * 60 * 1000)
  const digestUntil = new Date(Date.now() + 60 * 60 * 1000)
  const digestNotificationStartedAt = new Date().toISOString()
  const digestActivityResponse = await page.request.post('/api/activityItems', {
    data: {
      activityType: 'insight',
      body: 'A deterministic activity item for weekly digest coverage.',
      happenedAt: new Date().toISOString(),
      title: digestActivityTitle,
      visibility: 'authenticated',
      _status: 'published',
    },
  })
  expect(digestActivityResponse.status()).toBe(201)

  const digestResponse = await page.request.post('/api/notifications/digests/weekly/run', {
    data: {
      limit: 20,
      since: digestSince.toISOString(),
      until: digestUntil.toISOString(),
    },
    headers: {
      authorization: `Bearer ${agentRegistrationSecret}`,
    },
  })
  expect(digestResponse.ok()).toBeTruthy()
  const digestBody = await digestResponse.json()
  expect(digestBody.created).toBeGreaterThanOrEqual(1)

  const digestNotificationsResponse = await page.request.get('/api/notifications', {
    params: {
      depth: '0',
      limit: '1',
      sort: '-createdAt',
      'where[createdAt][greater_than_equal]': digestNotificationStartedAt,
      'where[recipient][equals]': String(userID),
      'where[type][equals]': 'weekly_digest',
    },
  })
  expect(digestNotificationsResponse.ok()).toBeTruthy()
  const digestNotificationsBody = await digestNotificationsResponse.json()
  expect(digestNotificationsBody.docs?.[0]).toMatchObject({
    actionURL: '/dashboard',
    deliveryChannel: 'in_app',
    emailStatus: 'none',
    title: 'Your weekly RaidGuild portal digest',
  })
  expect(digestNotificationsBody.docs?.[0]?.body).toContain('activity update')
  expect(digestNotificationsBody.docs?.[0]?.metadata?.counts?.activityItems).toBeGreaterThanOrEqual(
    1,
  )

  const invalidWeeklyDigestResponse = await page.request.post(
    '/api/notifications/digests/weekly/run',
    {
      data: {
        until: 'not-a-date',
      },
      headers: {
        authorization: `Bearer ${agentRegistrationSecret}`,
      },
    },
  )
  expect(invalidWeeklyDigestResponse.status()).toBe(400)

  const activityDigestUnauthorizedResponse = await page.request.post(
    '/api/notifications/digests/activity/run',
    {
      data: {
        dryRun: true,
      },
    },
  )
  expect(activityDigestUnauthorizedResponse.status()).toBe(401)

  const preferenceResponse = await page.request.get('/api/notificationPreferences', {
    params: {
      depth: '0',
      limit: '1',
      'where[user][equals]': String(userID),
    },
  })
  expect(preferenceResponse.ok()).toBeTruthy()
  const preferenceBody = await preferenceResponse.json()
  const preferenceID = preferenceBody.docs?.[0]?.id
  expect(preferenceID).toBeTruthy()
  const activityPreferenceResponse = await page.request.patch(
    `/api/notificationPreferences/${preferenceID}`,
    {
      data: {
        activityDigestFrequency: 'daily',
      },
    },
  )
  expect(activityPreferenceResponse.ok()).toBeTruthy()

  const invalidActivityDigestResponse = await page.request.post(
    '/api/notifications/digests/activity/run',
    {
      data: {
        until: 'not-a-date',
      },
      headers: {
        authorization: `Bearer ${agentRegistrationSecret}`,
      },
    },
  )
  expect(invalidActivityDigestResponse.status()).toBe(400)

  const activityDigestResponse = await page.request.post(
    '/api/notifications/digests/activity/run',
    {
      data: {
        limit: 20,
        since: digestSince.toISOString(),
        until: digestUntil.toISOString(),
      },
      headers: {
        authorization: `Bearer ${agentRegistrationSecret}`,
      },
    },
  )
  expect(activityDigestResponse.ok()).toBeTruthy()
  const activityDigestBody = await activityDigestResponse.json()
  expect(activityDigestBody.created).toBeGreaterThanOrEqual(1)

  const activityDigestNotificationsResponse = await page.request.get('/api/notifications', {
    params: {
      depth: '0',
      limit: '1',
      sort: '-createdAt',
      'where[createdAt][greater_than_equal]': digestNotificationStartedAt,
      'where[recipient][equals]': String(userID),
      'where[type][equals]': 'activity_digest',
    },
  })
  expect(activityDigestNotificationsResponse.ok()).toBeTruthy()
  const activityDigestNotificationsBody = await activityDigestNotificationsResponse.json()
  expect(activityDigestNotificationsBody.docs?.[0]).toMatchObject({
    actionURL: '/dashboard',
    deliveryChannel: 'in_app',
    emailStatus: 'none',
    title: 'Your RaidGuild activity digest',
  })
  expect(activityDigestNotificationsBody.docs?.[0]?.metadata?.count).toBeGreaterThanOrEqual(1)
}

async function verifyFeedbackWidget(page: Page) {
  const feedbackTitle = `E2E Feedback ${Date.now()}`

  await page.goto('/dashboard')
  await page.getByLabel('Send feedback').click()
  await expect(page).toHaveURL(/\/feedback\?from=%2Fdashboard/)

  await page.getByLabel(/type/i).selectOption('bug')
  await fillFirst(page.getByLabel(/title/i), feedbackTitle)
  await fillFirst(
    page.getByLabel(/what happened/i),
    'The floating widget should create a triageable feedback record.',
  )
  await expect(page.getByLabel(/page/i)).toHaveValue('/dashboard')
  await page.getByRole('button', { name: /submit feedback/i }).click()

  await expect(page.getByRole('heading', { name: /thanks for the signal/i })).toBeVisible()

  const response = await page.request.get('/api/feedbackSubmissions', {
    params: {
      depth: '0',
      limit: '1',
      'where[title][equals]': feedbackTitle,
    },
  })

  expect(response.ok()).toBeTruthy()

  const body = await response.json()

  expect(body.docs?.[0]).toMatchObject({
    pageURL: '/dashboard',
    status: 'new',
    title: feedbackTitle,
    type: 'bug',
  })
}

/**
 * Clicks a reaction control and waits for the POST /api/reactions round trip to
 * finish before returning. The button updates optimistically, so asserting on the
 * button alone passes while the request is still in flight -- a following reload
 * would abort it, and the browser would never store the portal_anon_id cookie the
 * server sets for anonymous visitors.
 */
async function clickReaction(page: Page, control: Locator) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes('/api/reactions') && res.request().method() === 'POST',
    ),
    control.click(),
  ])

  expect(
    response.ok(),
    `Expected POST /api/reactions to succeed, got ${response.status()}`,
  ).toBeTruthy()

  return response
}

async function verifyLikesAndBookmarks(adminPage: Page, browser: Browser) {
  const suffix = Date.now()
  const password = `Reactions-${suffix}!`

  const postResponse = await adminPage.request.get('/api/posts', {
    params: {
      depth: '0',
      limit: '1',
      'where[slug][equals]': targetPost.slug,
    },
  })
  expect(postResponse.ok()).toBeTruthy()
  const postID = (await postResponse.json()).docs?.[0]?.id
  expect(postID).toBeTruthy()

  const createEvent = async (title: string) => {
    const response = await adminPage.request.post('/api/events', {
      data: {
        _status: 'published',
        endsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        publishedAt: new Date().toISOString(),
        sessionType: 'demo',
        startsAt: new Date().toISOString(),
        summary: 'Fixture event for content reactions e2e coverage.',
        title,
        visibility: 'public',
      },
    })
    expect(response.status()).toBe(201)
    const body = await response.json()
    return (body.doc?.id ?? body.id) as number
  }

  const bookmarkEventTitle = `Reactions Bookmark Event ${suffix}`
  const bookmarkEventID = await createEvent(bookmarkEventTitle)
  const adoptionEventID = await createEvent(`Reactions Adoption Event ${suffix}`)

  const createVerifiedMember = async (email: string, name: string) => {
    const response = await adminPage.request.post('/api/users', {
      data: {
        email,
        emailVerifiedAt: new Date().toISOString(),
        name,
        password,
        roles: ['member'],
      },
    })
    expect(response.status()).toBe(201)
    const body = await response.json()
    return (body.doc?.id ?? body.id) as number
  }

  const memberAEmail = `reactions-member-a-${suffix}@example.com`
  const memberBEmail = `reactions-member-b-${suffix}@example.com`
  const memberCEmail = `reactions-member-c-${suffix}@example.com`
  await createVerifiedMember(memberAEmail, 'Reactions Member A')
  const memberBUserID = await createVerifiedMember(memberBEmail, 'Reactions Member B')
  const memberCUserID = await createVerifiedMember(memberCEmail, 'Reactions Member C')

  // --- Anonymous: the heart works without an account, the count goes 0 -> 1,
  // it survives a reload via the portal_anon_id cookie, clicking again
  // un-likes it, and the bookmark control is a sign-in link instead of a
  // working toggle. Uses a dedicated browser context rather than a shared
  // "public" page, since a page reused across many earlier checks in the
  // full suite is not guaranteed to still be anonymous by the time it gets
  // here. ---
  const anonContext = await browser.newContext()
  const anonPage = await anonContext.newPage()
  await anonPage.goto(`/posts/${targetPost.slug}`)

  const anonLikeButton = anonPage.getByRole('button', { exact: true, name: 'Like' })
  await expect(anonLikeButton).toBeVisible()
  await expect(anonLikeButton).toHaveAttribute('aria-pressed', 'false')
  await expect(anonLikeButton.locator('span')).toHaveText('0')

  await expect(
    anonPage.getByRole('link', { exact: true, name: 'Sign in to save this' }),
  ).toBeVisible()
  await expect(anonPage.getByRole('button', { exact: true, name: 'Bookmark' })).toHaveCount(0)

  await clickReaction(anonPage, anonLikeButton)
  const anonLikedButton = anonPage.getByRole('button', { exact: true, name: 'Remove like' })
  await expect(anonLikedButton).toBeVisible()
  await expect(anonLikedButton).toHaveAttribute('aria-pressed', 'true')
  await expect(anonLikedButton.locator('span')).toHaveText('1')

  await anonPage.reload()
  const anonLikedAfterReload = anonPage.getByRole('button', {
    exact: true,
    name: 'Remove like',
  })
  await expect(anonLikedAfterReload).toBeVisible()
  await expect(anonLikedAfterReload.locator('span')).toHaveText('1')

  await clickReaction(anonPage, anonLikedAfterReload)
  const anonUnlikedButton = anonPage.getByRole('button', { exact: true, name: 'Like' })
  await expect(anonUnlikedButton).toBeVisible()
  await expect(anonUnlikedButton).toHaveAttribute('aria-pressed', 'false')
  await expect(anonUnlikedButton.locator('span')).toHaveText('0')

  // --- Member: a user created via POST /api/users likes the post and
  // bookmarks a fresh event; aria-pressed flips and the count is right. ---
  const memberAContext = await browser.newContext()
  const memberAPage = await memberAContext.newPage()
  const memberALoginResponse = await memberAPage.request.post('/api/users/login', {
    data: { email: memberAEmail, password },
  })
  expect(memberALoginResponse.ok()).toBeTruthy()

  await memberAPage.goto(`/posts/${targetPost.slug}`)
  const memberALikeButton = memberAPage.getByRole('button', { exact: true, name: 'Like' })
  await expect(memberALikeButton).toBeVisible()
  await clickReaction(memberAPage, memberALikeButton)
  const memberALikedButton = memberAPage.getByRole('button', {
    exact: true,
    name: 'Remove like',
  })
  await expect(memberALikedButton).toHaveAttribute('aria-pressed', 'true')
  await expect(memberALikedButton.locator('span')).toHaveText('1')

  await memberAPage.goto(`/events/${bookmarkEventID}`)
  const memberABookmarkButton = memberAPage.getByRole('button', {
    exact: true,
    name: 'Bookmark',
  })
  await expect(memberABookmarkButton).toBeVisible()
  await clickReaction(memberAPage, memberABookmarkButton)
  const memberABookmarkedButton = memberAPage.getByRole('button', {
    exact: true,
    name: 'Remove bookmark',
  })
  await expect(memberABookmarkedButton).toBeVisible()
  await expect(memberABookmarkedButton).toHaveAttribute('aria-pressed', 'true')
  await expect(memberABookmarkedButton.locator('span')).toHaveText('Saved')

  // --- Adoption: an anonymous like followed by signing in reassigns the
  // anonymous row to the member instead of creating a second one, so the
  // same human is never counted twice. Adoption runs inside the reactions
  // route (src/app/(frontend)/api/reactions/route.ts), triggered by the
  // next authenticated write -- not by the page read that follows sign-in --
  // so a plain reload right after login still reads the pre-adoption row.
  const adoptionContext = await browser.newContext()
  try {
    const adoptionPage = await adoptionContext.newPage()
    await adoptionPage.goto(`/events/${adoptionEventID}`)

    const adoptionAnonLikeButton = adoptionPage.getByRole('button', {
      exact: true,
      name: 'Like',
    })
    await expect(adoptionAnonLikeButton).toBeVisible()
    await clickReaction(adoptionPage, adoptionAnonLikeButton)
    const adoptionAnonLikedButton = adoptionPage.getByRole('button', {
      exact: true,
      name: 'Remove like',
    })
    await expect(adoptionAnonLikedButton).toHaveAttribute('aria-pressed', 'true')
    await expect(adoptionAnonLikedButton.locator('span')).toHaveText('1')

    const adoptionLoginResponse = await adoptionPage.request.post('/api/users/login', {
      data: { email: memberCEmail, password },
    })
    expect(adoptionLoginResponse.ok()).toBeTruthy()

    await adoptionPage.reload()
    // Not yet adopted: the row is still anonymous, so the now-signed-in
    // member reads as not having liked it, even though the public count
    // (still 1) has not changed either.
    const preAdoptionButton = adoptionPage.getByRole('button', { exact: true, name: 'Like' })
    await expect(preAdoptionButton).toBeVisible()
    await expect(preAdoptionButton.locator('span')).toHaveText('1')

    // The member's next reactions write adopts the anonymous row instead of
    // creating a duplicate (the route treats the resulting 23505 collision
    // as success), so the count stays at 1, not 2.
    await clickReaction(adoptionPage, preAdoptionButton)
    const adoptedButton = adoptionPage.getByRole('button', { exact: true, name: 'Remove like' })
    await expect(adoptedButton).toHaveAttribute('aria-pressed', 'true')
    await expect(adoptedButton.locator('span')).toHaveText('1')

    const adoptedRowsResponse = await adminPage.request.get('/api/contentReactions', {
      params: {
        depth: '0',
        limit: '10',
        'where[kind][equals]': 'like',
        'where[targetCollection][equals]': 'events',
        'where[targetId][equals]': String(adoptionEventID),
      },
    })
    expect(adoptedRowsResponse.ok()).toBeTruthy()
    const adoptedRows = (await adoptedRowsResponse.json()).docs
    expect(adoptedRows).toHaveLength(1)
    expect(adoptedRows[0]).toMatchObject({
      actorType: 'member',
      anonymousId: null,
      user: memberCUserID,
    })
  } finally {
    await adoptionContext.close()
  }

  // --- A second member likes the post and the count reaches 2; repeating
  // the same idempotent write does not add a third row. ---
  const memberBContext = await browser.newContext()
  const memberBPage = await memberBContext.newPage()
  const memberBLoginResponse = await memberBPage.request.post('/api/users/login', {
    data: { email: memberBEmail, password },
  })
  expect(memberBLoginResponse.ok()).toBeTruthy()

  await memberBPage.goto(`/posts/${targetPost.slug}`)
  const memberBLikeButton = memberBPage.getByRole('button', { exact: true, name: 'Like' })
  await expect(memberBLikeButton).toBeVisible()
  await expect(memberBLikeButton.locator('span')).toHaveText('1')
  await clickReaction(memberBPage, memberBLikeButton)
  const memberBLikedButton = memberBPage.getByRole('button', {
    exact: true,
    name: 'Remove like',
  })
  await expect(memberBLikedButton).toHaveAttribute('aria-pressed', 'true')
  await expect(memberBLikedButton.locator('span')).toHaveText('2')

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const repeatResponse = await memberBPage.request.post('/api/reactions', {
      data: { active: true, kind: 'like', targetCollection: 'posts', targetId: postID },
    })
    expect(repeatResponse.ok()).toBeTruthy()
    const repeatBody = await repeatResponse.json()
    expect(repeatBody).toMatchObject({ liked: true, likeCount: 2 })
  }

  // --- /me/saved lists the member's own likes and bookmarks, filterable by
  // ?kind= and ?type=; un-liking removes the post from the like filter. ---
  await memberAPage.goto('/me/saved')
  await expect(memberAPage.getByRole('heading', { exact: true, name: 'Saved' })).toBeVisible()
  await expect(memberAPage.getByText(targetPost.title)).toBeVisible()
  await expect(memberAPage.getByText(bookmarkEventTitle)).toBeVisible()

  await memberAPage.goto('/me/saved?type=events')
  await expect(memberAPage.getByText(bookmarkEventTitle)).toBeVisible()
  await expect(memberAPage.getByText(targetPost.title)).toHaveCount(0)

  await memberAPage.goto('/me/saved?kind=like')
  await expect(memberAPage.getByText(targetPost.title)).toBeVisible()
  await expect(memberAPage.getByText(bookmarkEventTitle)).toHaveCount(0)

  await memberAPage.goto(`/posts/${targetPost.slug}`)
  const memberAUnlikeButton = memberAPage.getByRole('button', {
    exact: true,
    name: 'Remove like',
  })
  await expect(memberAUnlikeButton).toBeVisible()
  await clickReaction(memberAPage, memberAUnlikeButton)
  await expect(memberAPage.getByRole('button', { exact: true, name: 'Like' })).toBeVisible()

  await memberAPage.goto('/me/saved?kind=like')
  await expect(memberAPage.getByText(targetPost.title)).toHaveCount(0)
  await expect(memberAPage.getByText('No likes yet.')).toBeVisible()

  // --- Access isolation on GET /api/contentReactions: anonymous gets
  // nothing, a member sees only their own rows, the admin sees everything. ---
  // Anonymous read access is `false`, so Payload refuses the request outright
  // rather than returning an empty list -- no reaction rows leak to the public API.
  const anonReadResponse = await anonPage.request.get('/api/contentReactions', {
    params: { depth: '0', limit: '10' },
  })
  expect(anonReadResponse.status()).toBe(403)
  expect((await anonReadResponse.json()).docs).toBeUndefined()

  const memberReadResponse = await memberBPage.request.get('/api/contentReactions', {
    params: { depth: '0', limit: '50' },
  })
  expect(memberReadResponse.ok()).toBeTruthy()
  const memberReadBody = await memberReadResponse.json()
  expect(memberReadBody.docs).toHaveLength(1)
  expect(memberReadBody.docs[0]).toMatchObject({
    kind: 'like',
    targetCollection: 'posts',
    targetId: postID,
    user: memberBUserID,
  })

  const adminReadResponse = await adminPage.request.get('/api/contentReactions', {
    params: { depth: '0', limit: '50' },
  })
  expect(adminReadResponse.ok()).toBeTruthy()
  const adminReadBody = await adminReadResponse.json()
  // memberA's post-like was removed above; the admin still sees memberA's
  // event bookmark, memberB's post like, and memberC's adopted event like --
  // three rows across three different actors, unlike the member-scoped read.
  expect(adminReadBody.docs).toHaveLength(3)
  const adminReadUserIDs = new Set(
    adminReadBody.docs.map((doc: { user: null | number }) => doc.user),
  )
  expect(adminReadUserIDs.size).toBe(3)

  await anonContext.close()
  await memberAContext.close()
  await memberBContext.close()
}

test('isolated cohort cards show current and next with separate commitments', async ({
  browser,
  page,
}) => {
  test.skip(
    process.env.E2E_COHORT_ISOLATED !== '1',
    'Run with E2E_COHORT_ISOLATED=1 and a fresh E2E database',
  )

  await createFirstAdmin(page)
  await seedDatabase(page)
  const meResponse = await page.request.get('/api/users/me')
  expect(meResponse.ok()).toBeTruthy()
  const me = await meResponse.json()
  expect(me.user?.id).toBeTruthy()
  const [roleResponse, skillResponse] = await Promise.all([
    page.request.get('/api/profileRoles?depth=0&limit=1'),
    page.request.get('/api/profileSkills?depth=0&limit=1'),
  ])
  expect(roleResponse.ok()).toBeTruthy()
  expect(skillResponse.ok()).toBeTruthy()
  const roleID = (await roleResponse.json()).docs?.[0]?.id
  const skillID = (await skillResponse.json()).docs?.[0]?.id
  expect(roleID, 'Seeded profile role is required for the cohort fixture').toBeTruthy()
  expect(skillID, 'Seeded profile skill is required for the cohort fixture').toBeTruthy()
  const profileResponse = await page.request.post('/api/profiles', {
    data: {
      bio: 'Cohort cards integration test profile.',
      displayName: 'Playwright Admin',
      handle: 'cohort-cards-admin',
      profileRoles: [roleID],
      profileSkills: [skillID],
      status: 'active',
      user: me.user.id,
      visibility: 'public',
    },
  })
  const profileBody = await profileResponse.json()
  expect(profileBody, 'Cohort fixture profile should be valid').toMatchObject({
    doc: { id: expect.any(Number) },
  })
  expect(profileResponse.status()).toBe(201)

  const cohortPath = '/cohorts/agentic-guild-operations'
  const cohortResponse = await page.request.get('/api/cohorts', {
    params: { depth: '0', limit: '1', 'where[slug][equals]': 'agentic-guild-operations' },
  })
  expect(cohortResponse.ok()).toBeTruthy()
  const cohort = (await cohortResponse.json()).docs?.[0]
  expect(cohort?.id, 'Seeded cohort is required for the cards fixture').toBeTruthy()
  const commitmentResponse = await page.request.post('/api/cohortCommitments', {
    data: { cohort: cohort.id, profile: profileBody.doc.id, status: 'committed' },
  })
  expect(commitmentResponse.status(), JSON.stringify(await commitmentResponse.json())).toBe(201)

  const publicContext = await browser.newContext()
  try {
    await verifyCohortCards(page, await publicContext.newPage(), cohort, cohortPath)
  } finally {
    await publicContext.close()
  }
})

test('supports onboarding, seeding, and comment moderation', async ({ browser, page }) => {
  await createFirstAdmin(page)
  await seedDatabase(page)
  await test.step('admin inquiry links persist in both collections', async () => {
    await verifyAdminInquiryLinks(page)
  })
  await verifyOrdinaryContentHeaderThemes(browser)
  await verifyDashboardBrief(page)
  await verifyInboxAndNotificationPreferences(page)
  await verifyFeedbackWidget(page)
  const adminProfileHandle = await createProfileAndVerifyContributorCreateLinks(page)
  await verifyDailyVibeCheck(page, browser)
  await verifyDAOWalletOwnership(page, adminProfileHandle)
  await verifyRecentContributors(page, adminProfileHandle)
  await verifyProfileClaimFlow(page, browser)
  await verifyLegacyMemberImport(page)

  const loginContext = await browser.newContext()
  const loginPage = await loginContext.newPage()
  await verifyPortalLoginRedirect(loginPage)
  await loginContext.close()

  const contributorContext = await browser.newContext()
  const contributorPage = await contributorContext.newPage()
  await verifyContributorAdminCreateAccess(contributorPage)
  await contributorContext.close()

  const publicContext = await browser.newContext()
  const publicPage = await publicContext.newPage()

  await verifyModulesFeature(page, browser, publicPage)
  await verifyPublicHome(page, publicPage)
  await verifyAnonymousPublicMemberProfile(page, publicPage)
  await verifyMemberOnlyProjectVisibility(page, browser, publicPage)
  await verifyBadgesFeature(page, browser, publicPage)
  await verifyPublishedPostsArchiveOrdering(page, publicPage)
  await verifyPublicPostsRSSFeed(page, publicPage)
  await verifyCrawlerDiscovery(page, publicPage)
  await verifyPublicLLMsText(page, publicPage)
  await verifyAdminPostPublishPersists(page, publicPage)
  await verifySeededPosts(page, publicPage)
  await verifyCohortHub(page, publicPage)
  await verifyInteractivePostEmbed(page, publicPage)
  await verifyPostJoinCTAAnalytics(page, publicPage)
  await verifyCMSManagedPageCopy(page, publicPage)
  await verifyMapDashboard(page, browser, publicPage)
  await verifySeededProjectSpike(publicPage)
  await verifyServerSideListSearch(page, publicPage)
  await verifyContributionRequests(page, browser, publicPage)
  await verifySeededSessions(publicPage)
  await verifySessionDetailVisibility(page, browser, publicPage)
  await verifySessionTypeCreation(page)
  await verifyLiveSessionHighlight(page, publicPage)
  await verifyEventArtifactIngest(page, publicPage)
  await verifyPortalSkillEndpoint(publicPage)
  await verifyAgentRegistrationFlow(publicPage)
  await verifyPasswordResetPages(browser)
  await verifyJoinFormEmailErrors(publicPage)
  await verifyLikesAndBookmarks(page, browser)

  const inquiryContext = await browser.newContext()
  const inquiryPage = await inquiryContext.newPage()
  await submitGeneralInquiry(inquiryPage, page)
  await inquiryContext.close()

  await submitSponsorInquiry(publicPage, page)

  const commentPublicContext = await browser.newContext()
  const commentPublicPage = await commentPublicContext.newPage()
  await commentPublicPage.goto(`/posts/${targetPost.slug}`)
  await expect(commentPublicPage.getByRole('heading', { name: 'Comments' })).toBeVisible()
  await expect(commentPublicPage.getByText('Log in to leave a comment.')).toBeVisible()
  await expect(commentPublicPage.getByRole('button', { name: /submit comment/i })).toHaveCount(0)

  await page.goto(`/posts/${targetPost.slug}`)
  await expect(page.getByRole('heading', { name: 'Comments' })).toBeVisible()
  await expect(page.getByText('Posting as Playwright Admin')).toBeVisible()
  await expect(page.getByLabel(/^name$/i)).toHaveCount(0)
  await expect(page.getByLabel(/^email$/i)).toHaveCount(0)

  await fillFirst(page.getByLabel(/comment/i), commentText)
  await page.getByRole('button', { name: /submit comment/i }).click()

  await expect(page.getByText(/comment submitted successfully/i)).toBeVisible()
  await expect(page.getByText(commentText)).toBeVisible()

  await expect
    .poll(async () => getApprovedCommentCount(publicPage), {
      timeout: 30000,
    })
    .toBe(1)

  await expect
    .poll(
      async () => {
        await commentPublicPage.reload()
        return commentPublicPage.getByText(commentText).count()
      },
      {
        timeout: 30000,
      },
    )
    .toBe(1)

  if (manualReviewMode) {
    await commentPublicPage.bringToFront()
    await commentPublicPage.pause()
  }

  await commentPublicContext.close()
  await publicContext.close()
})

import { randomFillSync, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { expect, test } from '@playwright/test'
import sharp from 'sharp'

import { adminEmail, adminPassword } from './env'

test('validates uploaded media and retires direct upload grants', async ({
  request,
  playwright,
}) => {
  test.skip(process.env.MEDIA_UPLOADS_PAUSED === 'true', 'Requires open isolated uploads')

  const adminData = { email: adminEmail, password: adminPassword }
  const initialized = await request.get('/api/users/init')
  if (!(await initialized.json()).initialized) {
    const register = await request.post('/api/users/first-register', {
      data: { ...adminData, name: 'Media Test Admin' },
    })
    expect(register.ok()).toBeTruthy()
  }
  expect((await request.post('/api/users/login', { data: adminData })).ok()).toBeTruthy()
  const suffix = randomUUID()
  const filename = `media-protection-${suffix}.png`
  const image = await sharp({
    create: { width: 32, height: 32, channels: 3, background: '#267dd5' },
  })
    .png()
    .toBuffer()
  const unverified = await playwright.request.newContext({
    baseURL: test.info().project.use.baseURL,
  })
  let memberID: number | undefined
  let uploadedID: number | undefined
  try {
    for (const file of [
      { name: `document-${suffix}.txt`, mimeType: 'text/plain', buffer: Buffer.from('plain text') },
      { name: filename, mimeType: 'image/png', buffer: Buffer.from('plain text') },
      { name: filename, mimeType: 'image/jpeg', buffer: image },
    ]) {
      expect((await request.post('/api/media', { multipart: { file } })).status()).toBe(400)
    }
    expect(
      (
        await request.get('/api/media/paste-url', { params: { src: 'https://example.com/' } })
      ).status(),
    ).toBe(400)
    expect((await request.post('/api/portal-media-direct-upload', { data: {} })).status()).toBe(404)

    const credentials = { email: `media-${suffix}@example.com`, password: `Test-${suffix}` }
    const newMember = await request.post('/api/users', {
      data: { ...credentials, roles: ['unverified'] },
    })
    expect(newMember.status()).toBe(201)
    memberID = (await newMember.json()).doc.id
    expect((await unverified.post('/api/users/login', { data: credentials })).status()).toBe(200)
    const file = { name: filename, mimeType: 'image/png', buffer: image }
    expect((await unverified.post('/api/media', { multipart: { file } })).status()).toBe(403)

    // An incompressible raster exceeds Next's 10 MiB proxy buffering default.
    const pixels = randomFillSync(Buffer.alloc(2048 * 2048 * 3))
    const largeImage = await sharp(pixels, { raw: { width: 2048, height: 2048, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer()
    expect(largeImage.length).toBeGreaterThan(10 * 1024 * 1024)
    const upload = await request.post('/api/media', {
      multipart: { file: { ...file, buffer: largeImage } },
    })
    expect(upload.status()).toBe(201)
    const { doc } = await upload.json()
    uploadedID = doc.id
    const inline = await request.get(doc.url)
    expect((await inline.body()).equals(largeImage)).toBe(true)
    const head = await request.head(doc.url)
    expect(head.status()).toBe(200)
    expect(head.headers()['content-length']).toBe(String(largeImage.length))
    expect((await head.body()).length).toBe(0)
    expect(inline.headers()['content-type']).toBe('image/png')
    expect(inline.headers()['x-content-type-options']).toBe('nosniff')
    expect(inline.headers()['content-security-policy']).toContain('sandbox')
    expect((await request.post(`/api/media/${doc.id}/duplicate`, { data: {} })).status()).toBe(400)
    const edited = await request.patch(`/api/media/${doc.id}`, {
      data: { alt: 'Updated caption', filename: 'unsupported.txt', mimeType: 'text/plain' },
    })
    expect(edited.status()).toBe(200)
    const editedDoc = (await edited.json()).doc
    expect(editedDoc.alt).toBe('Updated caption')
    expect(editedDoc.filename).toBe(filename)
    expect(editedDoc.mimeType).toBe('image/png')
  } finally {
    if (uploadedID) await request.delete(`/api/media/${uploadedID}`)
    if (memberID) await request.delete(`/api/users/${memberID}`)
    await unverified.dispose()
  }
})

test('local legacy media URLs use the same delivery policy as the API', async ({
  request,
  baseURL,
}) => {
  test.skip(process.env.MEDIA_STORAGE === 's3', 'Requires local media storage')
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/)
  const directory = path.resolve(process.cwd(), 'public/media')
  const suffix = randomUUID()
  const legacy = `legacy-media-${suffix}.md`
  const mismatch = `legacy-media-${suffix}.png`
  await fs.mkdir(directory, { recursive: true })
  try {
    await fs.writeFile(path.join(directory, legacy), '# Legacy media\n', { flag: 'wx' })
    await fs.writeFile(path.join(directory, mismatch), 'plain text', { flag: 'wx' })
    const download = await request.get(`/media/${legacy}`)
    expect(download.status()).toBe(200)
    expect(download.headers()['content-disposition']).toContain('attachment')
    expect(download.headers()['content-type']).toBe('application/octet-stream')
    expect(download.headers()['content-security-policy']).toContain('sandbox')
    expect(await download.text()).toBe('# Legacy media\n')
    expect((await request.get(`/media/${mismatch}`)).status()).toBe(404)
    expect((await request.get(`/api/media/file/${mismatch}`)).status()).toBe(404)
  } finally {
    await fs.rm(path.join(directory, legacy), { force: true })
    await fs.rm(path.join(directory, mismatch), { force: true })
  }
})

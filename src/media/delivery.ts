import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { fileTypeFromBuffer } from 'file-type'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { Plugin, UploadConfig } from 'payload'
import { getRangeRequestInfo } from 'payload/internal'

import { fetchFallbackMedia, localMediaPath } from './fallback'
import {
  applyMediaDeliveryPolicy,
  mediaDeliveryPolicy,
  mediaSecurityHeaders,
  normalizeMediaType,
} from './policy'
import { mediaS3Config, PORTAL_MEDIA_PREFIX } from './storage'

export const localMediaDir = path.resolve(process.cwd(), 'public/media')

const detectionBytes = 64 * 1024
const unavailableMedia = () => new Response(null, { status: 404, headers: mediaSecurityHeaders() })

const isConditionalMatch = (etag: string, value: string | null) =>
  value?.split(',').some((candidate) => candidate.trim() === etag || candidate.trim() === '*')

type MediaSource = {
  contentType: string | null
  fileSize: number
  etag: string
  sample: Buffer
  body: (
    range: Extract<ReturnType<typeof getRangeRequestInfo>, { type: 'partial' | 'full' }>,
  ) => Promise<ReadableStream<Uint8Array>>
  close?: () => Promise<unknown>
}

const legacyLocalTypes: Readonly<Record<string, string>> = {
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
}

async function localSource(filename: string): Promise<MediaSource | null> {
  const file = localMediaPath(localMediaDir, filename)
  if (!file) return null
  // Do not follow symlinks into other files on the host.
  const handle = await fs.open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || !stats.size) {
      await handle.close()
      return null
    }
    const prefix = Buffer.alloc(Math.min(detectionBytes, stats.size))
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0)
    const sample = prefix.subarray(0, bytesRead)
    const detectedType = (await fileTypeFromBuffer(sample).catch(() => undefined))?.mime
    const ext = path.extname(filename).toLowerCase()
    const legacyType = legacyLocalTypes[ext]
    return {
      // Local storage has no HTTP metadata. Any legacy text is always an attachment.
      contentType: legacyType ?? detectedType ?? null,
      fileSize: stats.size,
      etag: `W/"${stats.mtimeMs.toString(16)}-${stats.size.toString(16)}"`,
      sample,
      body: async (range) =>
        Readable.toWeb(
          handle.createReadStream({
            ...(range.type === 'partial' ? { start: range.rangeStart, end: range.rangeEnd } : {}),
            autoClose: true,
          }),
        ) as ReadableStream<Uint8Array>,
      close: () => handle.close(),
    }
  } catch (error) {
    await handle.close()
    throw error
  }
}

function createS3Source() {
  const storage = mediaS3Config()
  if (!storage) return null
  const s3 = new S3Client({
    endpoint: storage.endpoint,
    region: storage.region,
    credentials: storage.credentials,
    forcePathStyle: process.env.MEDIA_S3_FORCE_PATH_STYLE === 'true',
  })
  return async (
    filename: string,
    abortSignal: AbortSignal | undefined,
  ): Promise<MediaSource | null> => {
    const address = { Bucket: storage.bucket, Key: `${PORTAL_MEDIA_PREFIX}/${filename}` }
    const head = await s3.send(
      new GetObjectCommand({
        ...address,
        Range: `bytes=0-${detectionBytes - 1}`,
      }),
      { abortSignal },
    )
    const total = Number(head.ContentRange?.match(/^bytes 0-\d+\/(\d+)$/)?.[1])
    if (
      !head.Body ||
      !head.ETag ||
      head.ContentEncoding ||
      !Number.isSafeInteger(total) ||
      total < 1 ||
      !head.ContentLength ||
      head.ContentLength > detectionBytes ||
      !mediaDeliveryPolicy(filename, head.ContentType ?? null)
    ) {
      if (head.Body instanceof Readable) head.Body.destroy()
      return null
    }
    const sample = Buffer.from(await head.Body.transformToByteArray())
    const etag = head.ETag
    return {
      contentType: head.ContentType ?? null,
      fileSize: total,
      etag,
      sample,
      body: async (range) => {
        if (range.type === 'full' && sample.length === total) {
          return new ReadableStream({
            start(controller) {
              controller.enqueue(sample)
              controller.close()
            },
          })
        }
        // Serve the same object version as the sample if the key changes.
        const file = await s3.send(
          new GetObjectCommand({
            ...address,
            IfMatch: etag,
            Range:
              range.type === 'partial' ? `bytes=${range.rangeStart}-${range.rangeEnd}` : undefined,
          }),
          { abortSignal },
        )
        if (!file.Body) throw new Error('Media object has no response body.')
        return file.Body.transformToWebStream()
      },
    }
  }
}

type MediaHandler = NonNullable<UploadConfig['handlers']>[number]

function getMediaHandler(): MediaHandler {
  const s3Source = createS3Source()
  return async (req, { params }) => {
    // Payload also calls upload handlers when resolving multipart JSON file references.
    if (req.method !== 'GET' && req.method !== 'HEAD') return unavailableMedia()
    const { filename } = params
    if (!localMediaPath(localMediaDir, filename)) return unavailableMedia()

    let source: MediaSource | null = null
    try {
      source = s3Source ? await s3Source(filename, req.signal) : await localSource(filename)
    } catch (error) {
      const { code, name } = error as NodeJS.ErrnoException
      if (code === 'ENOENT' && !s3Source) {
        return fetchFallbackMedia(req, `/api/media/file/${encodeURIComponent(filename)}`)
      }
      if (code === 'ELOOP' || name === 'NoSuchKey' || name === 'NotFound') return unavailableMedia()
      return new Response(null, { status: 502, headers: mediaSecurityHeaders() })
    }

    if (!source) return unavailableMedia()
    let streaming = false
    try {
      const policy = mediaDeliveryPolicy(filename, source.contentType)
      if (
        !policy ||
        (!policy.attachment &&
          normalizeMediaType(
            (await fileTypeFromBuffer(source.sample).catch(() => undefined))?.mime,
          ) !== policy.contentType)
      ) {
        return unavailableMedia()
      }
      const range = getRangeRequestInfo({
        fileSize: source.fileSize,
        rangeHeader: req.headers.get('range'),
      })
      const headers = applyMediaDeliveryPolicy(new Headers(range.headers), filename, policy)
      headers.set('ETag', source.etag)
      if (range.type === 'invalid') return new Response(null, { status: range.status, headers })
      if (isConditionalMatch(source.etag, req.headers.get('if-none-match'))) {
        return new Response(null, { status: 304, headers })
      }
      if (req.method === 'HEAD') return new Response(null, { status: range.status, headers })
      const body = await source.body(range)
      streaming = true
      return new Response(body, { status: range.status, headers })
    } catch {
      return new Response(null, { status: 502, headers: mediaSecurityHeaders() })
    } finally {
      if (!streaming) await source.close?.()
    }
  }
}

// Run after the storage adapter plugin. Keep its writes and generated URLs, and
// use one delivery handler for both uploads and legacy files.
export const protectedMediaDelivery: Plugin = (config) => {
  const handler = getMediaHandler()
  return {
    ...config,
    collections: config.collections?.map((collection) =>
      collection.slug === 'media' && typeof collection.upload === 'object'
        ? { ...collection, upload: { ...collection.upload, handlers: [handler] } }
        : collection,
    ),
  }
}

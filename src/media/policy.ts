import path from 'node:path'

export const maximumUploadBytes = 250 * 1024 * 1024

const inlineMediaTypes: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
}

const attachmentMediaTypes: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
}

const mediaTypeAliases: Readonly<Record<string, string>> = {
  'audio/x-m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/opus': 'audio/ogg',
  'audio/x-flac': 'audio/flac',
}

export const uploadMimeTypes = [
  ...new Set([...Object.values(inlineMediaTypes), ...Object.keys(mediaTypeAliases)]),
]

export function normalizeMediaType(value: string | null | undefined): string {
  const type = value?.split(';', 1)[0]?.trim().toLowerCase() || ''
  return mediaTypeAliases[type] || type
}

export const isMediaFilename = (filename: string): boolean =>
  Boolean(filename && filename !== '.' && filename !== '..' && !/[/\\\x00-\x1f\x7f]/.test(filename))

export const inlineMediaType = (filename: string): string | undefined =>
  isMediaFilename(filename) ? inlineMediaTypes[path.extname(filename).toLowerCase()] : undefined

export function mediaDeliveryPolicy(filename: string, declaredType: string | null) {
  if (!isMediaFilename(filename)) return null
  const declared = normalizeMediaType(declaredType)
  const inline = inlineMediaType(filename)
  if (inline && inline === declared) return { contentType: inline, attachment: false }
  const attachment = attachmentMediaTypes[path.extname(filename).toLowerCase()]
  if (attachment && attachment === declared) {
    return { contentType: 'application/octet-stream', attachment: true }
  }
  return null
}

export const mediaSecurityHeaders = (headers = new Headers()): Headers => {
  headers.set('Content-Security-Policy', "sandbox; default-src 'none'")
  headers.set('X-Content-Type-Options', 'nosniff')
  return headers
}

export function applyMediaDeliveryPolicy(
  headers: Headers,
  filename: string,
  policy: NonNullable<ReturnType<typeof mediaDeliveryPolicy>>,
) {
  mediaSecurityHeaders(headers).set('Content-Type', policy.contentType)
  if (policy.attachment) {
    const escaped = encodeURIComponent(filename).replace(
      /['()*]/g,
      (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase(),
    )
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${escaped}`)
  }
  return headers
}

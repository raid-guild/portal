import { fileTypeFromBuffer } from 'file-type'
import { readFile } from 'node:fs/promises'
import { APIError, type Access, type CollectionConfig } from 'payload'
import sharp from 'sharp'

import { hasVerifiedAccount } from '@/access/roles'

import { inlineMediaType, maximumUploadBytes, normalizeMediaType } from './policy'

const maximumImageBytes = 25 * 1024 * 1024
const maximumImagePixels = 40_000_000

export const mediaWritesAllowed: Access = ({ req }) =>
  process.env.MEDIA_UPLOADS_PAUSED !== 'true' &&
  Boolean(req.user?.roles?.length) &&
  hasVerifiedAccount(req.user)

const invalidMedia = () =>
  new APIError(
    'Choose a supported image, audio, or video file whose format matches its extension.',
    400,
    undefined,
    true,
  )

export const protectMediaWrite: NonNullable<CollectionConfig['hooks']>['beforeOperation'] = [
  async ({ operation, args, req, overrideAccess }) => {
    if (operation !== 'create' && operation !== 'update' && operation !== 'delete') return
    // Check the pause for Local API calls too. Trusted local seed jobs can otherwise
    // upload with Payload's standard overrideAccess while uploads are open.
    if (
      process.env.MEDIA_UPLOADS_PAUSED === 'true' ||
      (!overrideAccess && !mediaWritesAllowed({ req }))
    ) {
      throw new APIError('Media writes are unavailable for this account.', 403, undefined, true)
    }
    if (operation === 'delete') return
    if (operation === 'create' && args.duplicateFromID) {
      throw new APIError('Upload a new copy of the file to duplicate media.', 400, undefined, true)
    }

    // These fields are populated by Payload from validated bytes. In particular
    // client-provided URLs and filenames must not trigger a server-side refetch.
    const data = (args.data ??= {}) as Record<string, unknown>
    for (const key of [
      'filename',
      'url',
      'thumbnailURL',
      'mimeType',
      'filesize',
      'width',
      'height',
      'sizes',
    ]) {
      delete data[key]
    }

    const file = req.file
    if (!file) {
      const edits = req.query?.uploadEdits
      if (
        operation === 'update' &&
        edits &&
        typeof edits === 'object' &&
        ('crop' in edits ||
          'widthInPixels' in edits ||
          'heightInPixels' in edits ||
          'focalPoint' in edits)
      ) {
        throw new APIError(
          'Upload the original file to crop or change its focal point.',
          400,
          undefined,
          true,
        )
      }
      delete data.focalX
      delete data.focalY
      return
    }
    if (file.clientUploadContext || ('truncated' in file && file.truncated)) throw invalidMedia()
    const expected = inlineMediaType(file.name)
    const image = expected?.startsWith('image/')
    const maxBytes = image ? maximumImageBytes : maximumUploadBytes
    if (
      !expected ||
      normalizeMediaType(file.mimetype) !== expected ||
      file.size < 1 ||
      file.size > maxBytes
    ) {
      throw invalidMedia()
    }

    try {
      const buffer = file.tempFilePath ? await readFile(file.tempFilePath) : file.data
      if (
        !buffer.length ||
        buffer.length > maxBytes ||
        buffer.length !== file.size ||
        normalizeMediaType((await fileTypeFromBuffer(buffer))?.mime) !== expected
      ) {
        throw invalidMedia()
      }
      if (image) {
        const metadata = await sharp(buffer, {
          animated: true,
          limitInputPixels: maximumImagePixels,
        }).metadata()
        if (
          !metadata.width ||
          !metadata.height ||
          metadata.width * metadata.height > maximumImagePixels
        ) {
          throw invalidMedia()
        }
      }
    } catch {
      throw invalidMedia()
    }
    file.mimetype = expected
  },
]

import type { CollectionConfig } from 'payload'

import {
  FixedToolbarFeature,
  InlineToolbarFeature,
  lexicalEditor,
} from '@payloadcms/richtext-lexical'
import { localMediaDir } from '../media/delivery'
import { uploadMimeTypes } from '../media/policy'
import { isS3MediaStorage, PORTAL_MEDIA_PREFIX } from '../media/storage'
import { mediaWritesAllowed, protectMediaWrite } from '../media/uploadPolicy'

export const Media: CollectionConfig = {
  slug: 'media',
  disableDuplicate: true,
  access: {
    create: mediaWritesAllowed,
    delete: mediaWritesAllowed,
    read: ({ isReadingStaticFile }) =>
      isS3MediaStorage() && isReadingStaticFile
        ? { prefix: { equals: PORTAL_MEDIA_PREFIX } }
        : true,
    update: mediaWritesAllowed,
  },
  fields: [
    {
      name: 'alt',
      type: 'text',
      //required: true,
    },
    {
      name: 'caption',
      type: 'richText',
      editor: lexicalEditor({
        features: ({ rootFeatures }) => {
          return [...rootFeatures, FixedToolbarFeature(), InlineToolbarFeature()]
        },
      }),
    },
  ],
  hooks: {
    beforeOperation: protectMediaWrite,
    beforeChange: [
      ({ data }) => {
        // The bucket is shared with other apps. Ignore a client-supplied prefix on
        // create or update so every Portal upload remains in its own namespace.
        data.prefix = PORTAL_MEDIA_PREFIX
        return data
      },
    ],
  },
  upload: {
    staticDir: localMediaDir,
    mimeTypes: uploadMimeTypes,
    pasteURL: false,
    crop: false,
    adminThumbnail: 'thumbnail',
    imageSizes: [
      {
        name: 'thumbnail',
        width: 300,
      },
      {
        name: 'square',
        width: 500,
        height: 500,
      },
      {
        name: 'small',
        width: 600,
      },
      {
        name: 'medium',
        width: 900,
      },
      {
        name: 'large',
        width: 1400,
      },
      {
        name: 'xlarge',
        width: 1920,
      },
    ],
  },
}

import type { NextRequest } from 'next/server'

import { isMediaFilename, mediaSecurityHeaders } from '@/media/policy'

export const dynamic = 'force-dynamic'

type Args = {
  params: Promise<{ path: string[] }>
}

const redirectMedia = async (_request: NextRequest, { params }: Args) => {
  const { path } = await params
  const headers = mediaSecurityHeaders()
  if (path.length !== 1 || !isMediaFilename(path[0])) {
    return new Response(null, { status: 404, headers })
  }
  headers.set('Location', `/api/media/file/${encodeURIComponent(path[0])}`)
  return new Response(null, { status: 307, headers })
}

export const GET = redirectMedia
export const HEAD = redirectMedia

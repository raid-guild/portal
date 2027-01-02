import config from '@payload-config'
import { REST_GET, REST_OPTIONS } from '@payloadcms/next/routes'

type Context = { params: Promise<{ filename: string }> }

const mediaRoute = async ({ params }: Context) => {
  const { filename } = await params
  return { params: Promise.resolve({ slug: ['media', 'file', filename] }) }
}

const getFile = REST_GET(config)
const options = REST_OPTIONS(config)

export async function GET(request: Request, context: Context) {
  return getFile(request, await mediaRoute(context))
}

export async function HEAD(request: Request, context: Context) {
  // Payload registers file access and delivery under GET.
  const response = await GET(new Request(request, { method: 'GET' }), context)
  await response.body?.cancel().catch(() => {})
  return new Response(null, { headers: response.headers, status: response.status })
}

export async function OPTIONS(request: Request, context: Context) {
  return options(request, await mediaRoute(context))
}

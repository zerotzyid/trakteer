import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const ROUTES = new Map([
  ['/api/health', () => import('../api/health.ts')],
  ['/api/pay', () => import('../api/pay.ts')],
  ['/api/webhook/trakteer', () => import('../api/webhook/trakteer.ts')],
])

export function createApp() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const load = ROUTES.get(url.pathname)
    if (!load) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ error: { code: 'not_found', message: 'Endpoint tidak ada.' } }))
      return
    }
    try {
      const module = await load()
      await module.default(req, res)
    } catch (error) {
      if (!res.headersSent) {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ error: { code: 'internal_error', message: 'Handler gagal.' } }))
      }
      console.error(error)
    }
  })
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : ''
if (import.meta.url === entry) {
  const port = Number(process.env.PORT ?? 3000)
  createApp().listen(port, '0.0.0.0', () => {
    console.log(`Trakteer gateway siap di http://localhost:${port}`)
    console.log('  POST /api/pay')
    console.log('  POST /api/webhook/trakteer')
    console.log('  GET  /api/health')
  })
}

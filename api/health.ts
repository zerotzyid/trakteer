import type { ServerResponse } from 'node:http'
import { methodNotAllowed, sendJson, type ApiRequest } from '../src/http.ts'
import { readEnv } from '../src/env.ts'

export default function handler(req: ApiRequest, res: ServerResponse): void {
  if (req.method !== 'GET') {
    methodNotAllowed(res, 'GET')
    return
  }
  sendJson(res, 200, {
    ok: true,
    page: readEnv('TRAKTEER_PAGE') ?? 'zerotzyid',
    configured: {
      sessionCookie: Boolean(readEnv('TRAKTEER_SESSION_COOKIE')),
      webhookToken: Boolean(readEnv('TRAKTEER_WEBHOOK_TOKEN')),
      orderSecret: Boolean(readEnv('ORDER_SECRET')),
      botApiKey: Boolean(readEnv('BOT_API_KEY')),
      notifyUrl: Boolean(readEnv('NOTIFY_URL')),
      telegram: Boolean(readEnv('TELEGRAM_BOT_TOKEN') && readEnv('TELEGRAM_CHAT_ID')),
    },
  })
}

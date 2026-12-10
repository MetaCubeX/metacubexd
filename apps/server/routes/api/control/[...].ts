import type { NodeListener } from 'h3'
import { defineEventHandler, fromNodeMiddleware, toNodeListener } from 'h3'
import { getAgent } from '../../../lib/supervisor'

let cachedRouter: ReturnType<typeof getAgent>['router'] | undefined
let cachedListener: NodeListener | undefined

function getControlListener(): NodeListener {
  const { router } = getAgent()
  if (router !== cachedRouter || !cachedListener) {
    cachedRouter = router
    cachedListener = toNodeListener(router)
  }
  return cachedListener
}

// The agent router is an h3 app whose internal routes are absolute
// ('/api/control/...'). Forward the original request lazily so getAgent() is
// initialized on demand rather than frozen at module import time.
export default defineEventHandler(
  fromNodeMiddleware((req, res, _next) => {
    getControlListener()(req, res)
  }),
)

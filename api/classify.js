/** POST /api/classify — suggests a fixed-asset category for each asset type. */
import { applyCors, bearerToken, readJson, sendJson, withErrors } from './_lib/http.js'
import { getStore, isConfigured } from './_lib/db.js'
import { authenticate } from './_lib/handlers.js'
import { handleClassify } from '../server/classify.js'

export default withErrors(async (req, res) => {
  if (applyCors(req, res)) return
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method-not-allowed' })
  if (!isConfigured()) return sendJson(res, 503, { error: 'database-not-configured' })

  const user = await authenticate(await getStore(), bearerToken(req))
  if (!user) return sendJson(res, 401, { error: 'unauthorized' })

  const { status, payload } = await handleClassify(user, await readJson(req))
  sendJson(res, status, payload)
})

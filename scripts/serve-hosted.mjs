/**
 * Runs the hosted API (api/) on this computer, against the Postgres database
 * named in .env. `npm run dev` proxies /api here, exactly as it does for the
 * on-site SQLite server, so only one of the two can run at a time.
 *
 * THIS IS THE LIVE DATABASE. Whatever is saved in the app is saved there.
 */
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
try {
  process.loadEnvFile(path.join(ROOT, '.env'))
} catch {
  /* the variables may come from the environment instead */
}

const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL
if (!connection) {
  console.error('POSTGRES_URL is not set in .env')
  process.exit(1)
}

// Without an sslmode the driver connects in plain text. Encrypt unless the
// connection string already says what it wants.
if (!/[?&]sslmode=/.test(connection)) {
  const join = connection.includes('?') ? '&' : '?'
  process.env.POSTGRES_URL = `${connection}${join}uselibpqcompat=true&sslmode=require`
}

// The API creates a bootstrap admin when this is set and the account is
// missing. A development machine must not add accounts to a live database.
delete process.env.ADMIN_PASSWORD
process.env.POSTGRES_POOL_MAX ||= '4'

// Imported only now: api/_lib/db.js reads the connection string on load.
const load = async (file) => (await import(`../api/${file}.js`)).default
const routes = {
  '/api/login': await load('auth'),
  '/api/auth': await load('auth'),
  '/api/classify': await load('classify'),
  '/api/health': await load('health'),
  '/api/invites': await load('invites'),
  '/api/join': await load('join'),
  '/api/register': await load('register'),
  '/api/sync': await load('sync'),
  '/api/users': await load('users'),
  '/api/vision/identify': await load('vision/identify'),
  '/api/vision/status': await load('vision/status'),
}
const photo = await load('photos/[id]')

const PORT = Number(process.env.PORT || 4000)

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost')
  const photoId = pathname.match(/^\/api\/photos\/([\w.-]+)$/)
  if (photoId) {
    req.query = { id: photoId[1] }
    return photo(req, res)
  }
  const handler = routes[pathname]
  if (handler) return handler(req, res)
  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end('{"error":"not-found"}')
})

// Loopback only: other devices on the network should use the deployed app.
server.listen(PORT, 'localhost', () => {
  console.log(`[hosted] API on http://localhost:${PORT}, using the live Postgres database`)
})

// @vitest-environment node
/** Category sorting and Claude photo reading, against stubs of both services. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { MAX_ITEMS, handleClassify } from './classify.js'
import { handleVisionIdentify, visionStatus } from './vision.js'

let stub
let received = []
let claudeReply
let openaiReply
const saved = { ...process.env }

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: JSON.parse(body) })
      const [status, payload] = req.url.includes('/messages') ? claudeReply : openaiReply
      res.writeHead(status, { 'Content-Type': 'application/json', 'x-should-retry': 'false' })
      res.end(JSON.stringify(payload))
    })
  })
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${stub.address().port}`
  process.env.ANTHROPIC_BASE_URL = base
  process.env.OPENAI_BASE_URL = `${base}/v1`
})

afterAll(async () => {
  await new Promise((resolve) => stub.close(resolve))
  process.env = saved
})

const claude = (data, extra = {}) => [200, {
  id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn',
  content: [{ type: 'text', text: JSON.stringify(data) }], usage: { input_tokens: 1, output_tokens: 1 }, ...extra,
}]
const openai = (data) => [200, { choices: [{ message: { content: JSON.stringify(data) } }] }]

beforeEach(() => {
  received = []
  process.env.ANTHROPIC_API_KEY = 'test-claude'
  process.env.OPENAI_API_KEY = 'test-openai'
  delete process.env.OPENAI_MODEL
  delete process.env.ANTHROPIC_MODEL
})

const admin = { role: 'admin' }
const body = {
  categories: [{ name: 'Furniture', hint: 'chairs' }, { name: 'ICT Equipment', hint: 'computers' }],
  items: [{ id: 'a', name: 'Student Chair', category: 'Other' }, { id: 'b', name: 'Laptop', category: 'Other' }],
}
const answer = { results: [
  { number: 1, category: 'Furniture', confidence: 0.98 },
  { number: 2, category: 'ICT Equipment', confidence: 7 },
] }

describe('sorting asset types', () => {
  it('asks the service named in the request and maps numbers back to ids', async () => {
    claudeReply = claude(answer)
    openaiReply = openai(answer)
    for (const [provider, path] of [['claude', '/v1/messages'], ['openai', '/v1/chat/completions']]) {
      received = []
      const { status, payload } = await handleClassify(admin, { ...body, provider })
      expect(status).toBe(200)
      expect(payload.provider).toBe(provider)
      expect(payload.results).toEqual([
        { id: 'a', category: 'Furniture', confidence: 0.98 },
        { id: 'b', category: 'ICT Equipment', confidence: 1 },
      ])
      expect(received).toHaveLength(1)
      expect(received[0].url).toContain(path)
    }
  })

  it('limits Claude to the given categories and never sends one service the key of the other', async () => {
    claudeReply = claude(answer)
    await handleClassify(admin, { ...body, provider: 'claude' })
    const { headers, body: sent } = received[0]
    expect(headers.authorization).toBe('Bearer test-claude')
    expect(JSON.stringify(headers)).not.toContain('test-openai')
    expect(sent.output_config.format.schema.properties.results.items.properties.category.enum).toEqual(['Furniture', 'ICT Equipment'])
  })

  it('drops an invented category or number instead of passing it on', async () => {
    openaiReply = openai({ results: [
      { number: 1, category: 'Camera Equipment', confidence: 1 },
      { number: 9, category: 'Furniture', confidence: 1 },
    ] })
    const { payload } = await handleClassify(admin, { ...body, provider: 'openai' })
    expect(payload.results).toEqual([])
  })

  it('refuses a read-only account, an oversized list and a service with no key', async () => {
    expect((await handleClassify({ role: 'viewer' }, body)).status).toBe(403)
    const items = Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({ id: String(i), name: 'Chair' }))
    expect((await handleClassify(admin, { ...body, items })).status).toBe(400)
    delete process.env.ANTHROPIC_API_KEY
    expect((await handleClassify(admin, { ...body, provider: 'claude' })).status).toBe(503)
    expect(received).toHaveLength(0)
  })

  it('reports an upstream refusal and an unfinished answer as errors', async () => {
    claudeReply = [401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } }]
    expect(await handleClassify(admin, { ...body, provider: 'claude' })).toMatchObject({
      status: 502, payload: { error: 'vision-upstream', upstreamStatus: 401 },
    })
    claudeReply = claude(answer, { stop_reason: 'max_tokens' })
    expect((await handleClassify(admin, { ...body, provider: 'claude' })).payload.error).toBe('vision-bad-response')
  })
})

describe('two photo services', () => {
  const photo = { image: 'AAAA', contentType: 'image/png', context: { categories: ['Furniture'] } }

  it('keeps OpenAI as the default and uses Claude when a device picks it', async () => {
    expect(visionStatus()).toMatchObject({ configured: true, model: 'gpt-4o', providers: ['openai', 'claude'] })
    openaiReply = openai({ itemName: 'Chair' })
    claudeReply = claude({ itemName: 'Chair', category: 'Furniture', quantity: 1, condition: 'G', confidence: 0.9 })
    await handleVisionIdentify(photo)
    expect(received[0].url).toContain('/chat/completions')

    const { payload } = await handleVisionIdentify({ ...photo, model: 'claude-opus-5-6' })
    expect(payload.result).toMatchObject({ itemName: 'Chair', category: 'Furniture' })
    expect(received[1].body.messages[0].content[0].source).toEqual({ type: 'base64', media_type: 'image/png', data: 'AAAA' })
  })

  it('uses Claude alone when only its key is set', async () => {
    delete process.env.OPENAI_API_KEY
    expect(visionStatus()).toMatchObject({ configured: true, model: 'claude-opus-5-6', providers: ['claude'] })
    claudeReply = claude({ itemName: 'Chair' })
    await handleVisionIdentify(photo)
    expect(received[0].url).toContain('/messages')
  })
})

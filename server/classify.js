/**
 * Sorts asset types into the institution's fixed-asset categories.
 *
 * The category decides the depreciation rate, so the model may only choose from
 * the list it is given: a near-miss such as "Camera Equipment" beside
 * "Audio-Visual Equipment" would leave an asset without a rate. Nothing is
 * stored here; an administrator reviews the answer in the app first.
 */
import { askClaude, claudeModel } from './claude.js'
import { roleCanWrite } from './sync-rules.js'
import { askOpenAI, defaultModel, visionStatus } from './vision.js'

export const MAX_ITEMS = 60
const MAX_CATEGORIES = 60

export const CLASSIFY_SYSTEM_PROMPT = `You classify the fixed assets of a school in Tanzania for its asset register. The category you choose sets the asset's depreciation rate.

For every numbered asset type, choose the one category that fits what the item itself is. Do not go by the room it is used in: a bench or stool in a laboratory is furniture, while a microscope is equipment. A computer is ICT equipment wherever it stands. Names may be misspelled, in Kiswahili, or carry a size or serial suffix; read through that. The current category was often left at a default, so treat it as a weak hint.

Return every number exactly once. Confidence is from 0 to 1; use a value below 0.7 when the name is ambiguous or no category fits well.

Reply with a single JSON object: {"results": [{"number": 1, "category": "...", "confidence": 0.9}]}`

const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

export async function handleClassify(user, body) {
  if (!roleCanWrite(user.role)) return { status: 403, payload: { error: 'read-only' } }
  const { providers } = visionStatus()
  const provider = body?.provider ?? providers[0]
  if (!providers.includes(provider)) return { status: 503, payload: { error: 'vision-not-configured' } }

  const categories = (Array.isArray(body?.categories) ? body.categories : [])
    .slice(0, MAX_CATEGORIES)
    .map((c) => ({ name: clean(c?.name, 80), hint: clean(c?.hint, 200) }))
    .filter((c) => c.name)
  const items = (Array.isArray(body?.items) ? body.items : [])
    .map((item) => ({
      id: String(item?.id ?? ''),
      name: clean(item?.name, 160),
      nameSw: clean(item?.nameSw, 160),
      category: clean(item?.category, 80),
    }))
    .filter((item) => item.id && item.name)
  if (categories.length === 0 || items.length === 0) return { status: 400, payload: { error: 'nothing-to-classify' } }
  if (items.length > MAX_ITEMS) return { status: 400, payload: { error: 'too-many-items' } }

  const names = [...new Set(categories.map((c) => c.name))]
  const content = `Categories:\n${categories.map((c) => `- ${c.name}${c.hint ? `: ${c.hint}` : ''}`).join('\n')}\n\nAsset types:\n${items
    .map((item, i) => `${i + 1}. ${JSON.stringify({ name: item.name, swahili: item.nameSw, current: item.category })}`)
    .join('\n')}`
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['results'],
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['number', 'category', 'confidence'],
          properties: {
            number: { type: 'integer' },
            category: { type: 'string', enum: names },
            confidence: { type: 'number' },
          },
        },
      },
    },
  }
  const answer =
    provider === 'claude'
      ? await askClaude({ model: claudeModel(), system: CLASSIFY_SYSTEM_PROMPT, content, schema })
      : await askOpenAI({ model: defaultModel(), system: CLASSIFY_SYSTEM_PROMPT, content, maxTokens: 6000 })
  if (answer.failure) return answer.failure

  const byId = new Map()
  for (const row of Array.isArray(answer.data?.results) ? answer.data.results : []) {
    const item = items[Number(row?.number) - 1]
    if (!item || !names.includes(row.category)) continue
    const confidence = Number(row.confidence)
    byId.set(item.id, {
      id: item.id,
      category: row.category,
      confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
    })
  }
  return { status: 200, payload: { provider, model: answer.model, results: [...byId.values()] } }
}

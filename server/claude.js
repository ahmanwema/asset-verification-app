/**
 * The one place this server talks to Claude. Photo recognition (vision.js) and
 * asset classification (classify.js) both go through askClaude.
 *
 *   ANTHROPIC_API_KEY     required to enable Claude
 *   ANTHROPIC_MODEL       default claude-opus-5-6
 *   ANTHROPIC_TIMEOUT_MS  whole call including retries, default 50000 — under
 *                         the 60s a Vercel function is allowed
 */
import Anthropic from '@anthropic-ai/sdk'

/** Models a device may ask for; ANTHROPIC_MODEL itself may name any other. */
export const CLAUDE_MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6']

const apiKey = () => (process.env.ANTHROPIC_API_KEY || '').trim()

export function claudeConfigured() {
  return Boolean(apiKey())
}

export function claudeModel(requested) {
  if (CLAUDE_MODELS.includes(requested)) return requested
  return (process.env.ANTHROPIC_MODEL || '').trim() || CLAUDE_MODELS[0]
}

/** The answer text. After a fallback, only what the model that finished wrote. */
function answerText(content) {
  const lastSwitch = content.map((block) => block.type).lastIndexOf('fallback')
  return content
    .slice(lastSwitch + 1)
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

/**
 * Asks for one JSON object matching `schema`.
 * Returns { data, model } or { failure: { status, payload } }, never throws for
 * an upstream problem, so callers pass the failure straight to the client.
 */
export async function askClaude({ system, content, schema, model, maxTokens = 16000 }) {
  const fail = (status, error, upstreamStatus) => ({
    failure: { status, payload: upstreamStatus ? { error, upstreamStatus } : { error } },
  })
  const client = new Anthropic({ apiKey: apiKey() })
  const request = {
    model,
    max_tokens: maxTokens,
    system,
    // Both jobs are recognition rather than reasoning.
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content }],
  }
  // If a safety classifier wrongly declines a photo, another model answers it.
  if (CLAUDE_MODELS.includes(model)) {
    request.betas = ['server-side-fallback-2026-07-01']
    request.fallbacks = 'default'
  }

  let response
  try {
    response = await client.beta.messages.create(request, {
      signal: AbortSignal.timeout(Number(process.env.ANTHROPIC_TIMEOUT_MS || 50000)),
    })
  } catch (err) {
    if (err instanceof Anthropic.APIUserAbortError || err instanceof Anthropic.APIConnectionTimeoutError) {
      return fail(504, 'vision-timeout')
    }
    if (err instanceof Anthropic.APIConnectionError) return fail(504, 'vision-unreachable')
    if (err instanceof Anthropic.APIError) {
      console.error('[claude] upstream', err.status, String(err.message).slice(0, 300))
      return fail(502, 'vision-upstream', err.status)
    }
    throw err
  }

  if (response.stop_reason !== 'end_turn') {
    console.error('[claude] stopped early:', response.stop_reason)
    return fail(502, 'vision-bad-response')
  }
  try {
    return { data: JSON.parse(answerText(response.content)), model: response.model }
  } catch {
    return fail(502, 'vision-bad-response')
  }
}

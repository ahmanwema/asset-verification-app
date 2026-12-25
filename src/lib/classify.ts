import type { AssetType } from '../types'
import { getServerUrl, getToken } from './sync'
import type { AiProvider, VisionError } from './vision'

export interface CategorySuggestion {
  id: string
  category: string
  confidence: number
}

export type ClassifyOutcome =
  | { ok: true; suggestions: Map<string, CategorySuggestion> }
  | { ok: false; error: VisionError | 'read-only' }

/** Small enough that one answer comes back well inside the server's time limit. */
const BATCH = 40
const PARALLEL = 3

type Item = Pick<AssetType, 'id' | 'name' | 'nameSw' | 'category'>

/**
 * Asks one AI service to sort asset types into the given categories. Nothing
 * is saved; the caller shows the suggestions for review.
 */
export async function classifyAssetTypes(
  items: Item[],
  categories: Array<{ name: string; hint: string }>,
  provider?: AiProvider,
): Promise<ClassifyOutcome> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { ok: false, error: 'offline' }
  const [token, base] = await Promise.all([getToken(), getServerUrl()])
  if (!token) return { ok: false, error: 'not-connected' }

  const batches: Item[][] = []
  for (let i = 0; i < items.length; i += BATCH) batches.push(items.slice(i, i + BATCH))
  const suggestions = new Map<string, CategorySuggestion>()
  let error: VisionError | 'read-only' | null = null

  async function worker() {
    for (let batch = batches.shift(); batch && !error; batch = batches.shift()) {
      try {
        const res = await fetch(`${base}/classify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            provider,
            categories,
            items: batch.map(({ id, name, nameSw, category }) => ({ id, name, nameSw, category })),
          }),
        })
        const body = (await res.json().catch(() => ({}))) as { error?: string; results?: CategorySuggestion[] }
        if (!res.ok) {
          error = (body.error as VisionError | undefined) ?? 'failed'
          return
        }
        for (const row of body.results ?? []) suggestions.set(row.id, row)
      } catch {
        error = 'vision-unreachable'
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker))
  return error ? { ok: false, error } : { ok: true, suggestions }
}

// fork-patch(figma-keys): the keys of published Figma library assets in an answer of the Figma search tool.
// An import by key needs them as they are, and they are identifiers, not credentials: without access to the
// file they open nothing. The detectors hide them, because the answer is JSON text and the name before the
// value ends in `key`.
//
// A field name alone would be too wide (`key` names anything), so a value counts only when all of this holds:
// the one tool below by its exact name, the text of the answer itself as one whole JSON document, one of
// the paths below, and the one format these keys have. Text further inside the answer can come from anyone who
// edits a file, so it is never read for keys. Everything else, a new format included, is left to the detectors.
// The caller exempts the values for this one answer only, and none that the session has hidden before.
//
// Limit: a hook knows a server only by the name in the tool name. `libraryKey` is left out on purpose: no
// import needs it, and its format is not documented.
//
// tools/fork-guard.sh pins this file by its hash: a change here is a new review, and the hash moves with it.

const SEARCH_TOOL = 'mcp__claude_ai_Figma__search_design_system'

// results[].<list>[].<field>
const KEY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  components: ['componentKey', 'componentSetKey'],
  variables: ['key', 'variableSetKey'],
  styles: ['key'],
}

const KEY_FORMAT = /^[0-9a-f]{40}$/

const items = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v) => v !== null && typeof v === 'object') : []

function keysInText(text: string): string[] {
  let answer: { results?: unknown } | null
  try {
    answer = JSON.parse(text)
  } catch {
    // Not JSON: no exemption, the detectors judge the text as it is.
    return []
  }
  const keys: string[] = []
  for (const result of items(answer?.results))
    for (const [list, fields] of Object.entries(KEY_FIELDS))
      for (const asset of items(result[list]))
        for (const field of fields) {
          const key = asset[field]
          if (typeof key === 'string' && KEY_FORMAT.test(key)) keys.push(key)
        }
  return keys
}

// The library keys in the result of a call to `tool`. `check` runs before a text is parsed and throws when
// there is no time left for it.
export function figmaLibraryKeys(tool: string, result: unknown, check: (text: string) => void): string[] {
  if (tool !== SEARCH_TOOL) return []
  const blocks = typeof result === 'string' ? [{ type: 'text', text: result }] : result
  if (!Array.isArray(blocks)) return []
  const keys = new Set<string>()
  for (const block of blocks) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue
    check(block.text)
    for (const key of keysInText(block.text)) keys.add(key)
  }
  return [...keys]
}

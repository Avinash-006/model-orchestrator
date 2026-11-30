// Naming Service: deterministic names first; the naming model only when asked.
const FILLER = new Set(['a', 'an', 'the', 'please', 'can', 'you', 'could', 'would', 'i', 'me', 'my', 'we', 'to', 'for', 'of', 'and', 'in', 'on', 'it', 'this', 'that', 'is', 'be', 'some', 'want', 'need', 'help', 'with'])

const words = (text: string) =>
  (text.split(/[.!?](?:\s|$)|\n/)[0] ?? '')
    .replace(/[`"'*_#>()[\]{}]/g, ' ')
    .split(/[^A-Za-z0-9+.-]+/)
    .filter(w => w && !FILLER.has(w.toLowerCase()))

/** A short title: the first sentence's content words, at most 6, at most 50 characters. */
export function localTitle(text: string): string {
  const title = words(text)
    .slice(0, 6)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ')
  return (title || 'Untitled session').slice(0, 50)
}

/** kebab-case, ASCII, at most `max` characters: for files, branches, artifacts. */
export function slug(text: string, max = 40): string {
  const s = words(text)
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return s.slice(0, max).replace(/-+$/, '') || 'untitled'
}

export const names = (text: string) => ({
  title: localTitle(text),
  file: slug(text, 40),
  branch: `feat/${slug(text, 32)}`,
  label: slug(text, 20),
})

/** The whole prompt the naming model sees: the first 300 characters, nothing else. */
export const namingPrompt = (text: string) =>
  `Write a 3-6 word title for this coding request. Reply with the title only.\n\n${text.slice(0, 300)}`

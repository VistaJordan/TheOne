// ClickUp's task tags on the Parts tab (migration 0236, Elise 2026-12-14).
//
// The team tags a ClickUp task with where its parts stand ("sourcing parts",
// "tech will order", "vendor ordered"…). OBI holds the same tags in one text
// field, `Tags` (Parts tab; Overview section for permissions), as the tag
// names joined by ", " in the order of PARTS_TAG_OPTIONS. Picking one in OBI
// adds it to the ClickUp task, unpicking it removes it (the sync's `tags`
// target, services/clickup.ts); a tag OBI never held is never touched there.
// Pure: the API and the browser read the same rules.

export const PARTS_TAGS_KEY = 'Tags';
export const PARTS_TAGS_LABEL = 'Tags';

/** The tags of the team's ClickUp space, as ClickUp spells them (lower case). */
export const PARTS_TAG_OPTIONS: readonly string[] = [
  'ap',
  'ap ordered',
  'client ordered',
  'corporate will order',
  'dispatcher ordered door',
  'dispatcher ordered part',
  'efs',
  'sourcing parts',
  'tech ordered',
  'tech will order',
  'vendor ordered',
  'vendor will order',
];

const keyOf = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** The stored text (or a list) read back as tag names; unknown names kept as typed. */
export function parsePartsTags(value: unknown): string[] {
  const items = Array.isArray(value) ? value.map((x) => String(x ?? '')) : String(value ?? '').split(/[,;\n]/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const k = keyOf(raw);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(PARTS_TAG_OPTIONS.find((o) => o === k) ?? raw.trim());
  }
  return out;
}

/** The names that are not ClickUp's tags. */
export function unknownPartsTags(value: unknown): string[] {
  return parsePartsTags(value).filter((t) => !PARTS_TAG_OPTIONS.includes(t));
}

/** What is stored: known tags in the list's order, ", "-joined; none = null. */
export function partsTagsValue(tags: readonly string[]): string | null {
  const picked = new Set(parsePartsTags(tags));
  const ordered = PARTS_TAG_OPTIONS.filter((o) => picked.has(o));
  return ordered.length ? ordered.join(', ') : null;
}

/** The ClickUp tag names this value puts on the task, sorted (the sync's value). */
export function clickUpTagNames(value: unknown): string[] {
  return parsePartsTags(value).filter((t) => PARTS_TAG_OPTIONS.includes(t)).sort();
}

/** What to add to and remove from the ClickUp task, from what was sent last. */
export function partsTagChanges(before: readonly string[], now: readonly string[]): { add: string[]; remove: string[] } {
  return {
    add: now.filter((t) => !before.includes(t)),
    remove: before.filter((t) => !now.includes(t)),
  };
}

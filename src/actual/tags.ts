const TAG_PATTERN = /(?<!#)#([^\s#]+)/g;

export function normalizeTagName(tag: string): string {
  const normalized = tag.trim().replace(/^#+/, '');
  if (!normalized || /[\s#]/.test(normalized)) {
    throw new Error(
      `Invalid tag "${tag}": tags cannot contain whitespace or "#" and must not be empty`,
    );
  }
  return normalized;
}

export function parseTags(notes: string | null | undefined): string[] {
  if (!notes) return [];
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const match of notes.matchAll(TAG_PATTERN)) {
    const tag = match[1];
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

export function normalizeTagList(tags: string[] | undefined): string[] {
  if (!tags?.length) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const tag = normalizeTagName(raw);
    if (!seen.has(tag)) {
      seen.add(tag);
      result.push(tag);
    }
  }
  return result;
}

export function addTagsToNotes(
  notes: string | null | undefined,
  tagsToAdd: string[],
): string {
  const existing = parseTags(notes);
  const existingSet = new Set(existing);
  const additions = normalizeTagList(tagsToAdd).filter(tag => !existingSet.has(tag));
  if (additions.length === 0) return notes ?? '';
  const base = (notes ?? '').trimEnd();
  const suffix = additions.map(tag => `#${tag}`).join(' ');
  return base ? `${base} ${suffix}` : suffix;
}

export function removeTagsFromNotes(
  notes: string | null | undefined,
  tagsToRemove: string[],
): string {
  if (!notes) return '';
  let result = notes;
  for (const tag of normalizeTagList(tagsToRemove)) {
    const escaped = escapeRegExp(tag);
    // Remove the hashtag and one preceding whitespace character if present.
    result = result.replace(
      new RegExp(`(^|\\s)#${escaped}(?=$|\\s)`, 'g'),
      (_match, prefix: string) => (prefix === ' ' ? '' : prefix),
    );
  }
  return result.replace(/\s{2,}/g, ' ').trim();
}

export function renameTagInNotes(
  notes: string | null | undefined,
  oldTag: string,
  newTag: string,
): string {
  if (!notes) return '';
  const oldName = normalizeTagName(oldTag);
  const newName = normalizeTagName(newTag);
  const escaped = escapeRegExp(oldName);
  return notes.replace(
    new RegExp(`(?<!#)#${escaped}(?=$|\\s)`, 'g'),
    `#${newName}`,
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

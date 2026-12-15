export interface ParsedBookmarkName {
  tags: string[];
  note: string;
}

const MAX_BOOKMARK_NAME_LEN = 100;
const MAX_BOOKMARK_TAGS = 8;
const MAX_TAG_LEN = 24;
const MAX_HISTORY_TAGS = 40;
const LEADING_TAG_RE = /^#([^\s#,，]{1,24})(?:\s+|$)/;

export function normalizeBookmarkTag(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^[#＃]+/, "")
    .replace(/[\s#,，]+/g, "")
    .slice(0, MAX_TAG_LEN);
  return cleaned;
}

export function parseBookmarkName(raw?: string | null): ParsedBookmarkName {
  let rest = String(raw || "").trim();
  if (!rest) return { tags: [], note: "" };

  const tags: string[] = [];
  const seen = new Set<string>();
  while (rest.startsWith("#") && tags.length < MAX_BOOKMARK_TAGS) {
    const match = LEADING_TAG_RE.exec(rest);
    if (!match) break;
    const tag = normalizeBookmarkTag(match[1]);
    if (tag) {
      const lower = tag.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        tags.push(tag);
      }
    }
    rest = rest.slice(match[0].length).trimStart();
  }

  if (rest.startsWith("· #")) {
    rest = rest.slice(2);
  }
  return { tags, note: rest.trim() };
}

export function serializeBookmarkName(tags: readonly string[], note: string): string {
  const uniqueTags: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const t = normalizeBookmarkTag(raw);
    if (!t) continue;
    const lower = t.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    uniqueTags.push(t);
    if (uniqueTags.length >= MAX_BOOKMARK_TAGS) break;
  }

  let cleanNote = note.replace(/\s+/g, " ").trim();
  if (cleanNote.startsWith("#")) {
    cleanNote = `· ${cleanNote}`;
  }

  const prefix = uniqueTags.map((t) => `#${t}`).join(" ");
  const combined =
    prefix && cleanNote ? `${prefix} ${cleanNote}` : prefix || cleanNote;
  return Array.from(combined).slice(0, MAX_BOOKMARK_NAME_LEN).join("").trim();
}

function historyStorageKey(username?: string | null): string {
  const acct = (username || "default").trim().toLowerCase() || "default";
  return `lindo.bookmark_tags.v1:${acct}`;
}

export function loadBookmarkTagHistory(username?: string | null): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(historyStorageKey(username));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const t = normalizeBookmarkTag(item);
      if (!t) continue;
      const lower = t.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(t);
      if (out.length >= MAX_HISTORY_TAGS) break;
    }
    return out;
  } catch {
    return [];
  }
}

function writeBookmarkTagHistory(username: string | null | undefined, list: string[]): string[] {
  const capped = list.slice(0, MAX_HISTORY_TAGS);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(historyStorageKey(username), JSON.stringify(capped));
    } catch {
      // ignore quota failures
    }
  }
  return capped;
}

export function recordBookmarkTags(
  username: string | null | undefined,
  tags: readonly string[]
): string[] {
  const existing = loadBookmarkTagHistory(username);
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...tags, ...existing]) {
    const t = normalizeBookmarkTag(raw);
    if (!t) continue;
    const lower = t.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    merged.push(t);
    if (merged.length >= MAX_HISTORY_TAGS) break;
  }
  return writeBookmarkTagHistory(username, merged);
}

export function ingestBookmarkNamesIntoHistory(
  username: string | null | undefined,
  names: readonly (string | null | undefined)[]
): string[] {
  const existing = loadBookmarkTagHistory(username);
  const extracted: string[] = [];
  for (const name of names) {
    if (!name) continue;
    const parsed = parseBookmarkName(name);
    for (const t of parsed.tags) extracted.push(t);
  }
  if (extracted.length === 0) return existing;
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...existing, ...extracted]) {
    const t = normalizeBookmarkTag(raw);
    if (!t) continue;
    const lower = t.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    merged.push(t);
    if (merged.length >= MAX_HISTORY_TAGS) break;
  }
  return writeBookmarkTagHistory(username, merged);
}

export function suggestBookmarkTags(params: {
  username?: string | null;
  extractedNames?: readonly (string | null | undefined)[];
  selectedTags?: readonly string[];
  query?: string;
  limit?: number;
}): string[] {
  const selectedLower = new Set(
    (params.selectedTags ?? []).map((t) => normalizeBookmarkTag(t).toLowerCase()).filter(Boolean)
  );
  const q = normalizeBookmarkTag(params.query ?? "").toLowerCase();
  const limit = Math.max(1, params.limit ?? 12);

  const candidates: string[] = [];
  const seen = new Set<string>();
  const pushTag = (raw: string) => {
    const t = normalizeBookmarkTag(raw);
    if (!t) return;
    const lower = t.toLowerCase();
    if (selectedLower.has(lower) || seen.has(lower)) return;
    if (q && !lower.includes(q)) return;
    seen.add(lower);
    candidates.push(t);
  };

  for (const t of loadBookmarkTagHistory(params.username)) {
    pushTag(t);
  }
  for (const rawName of params.extractedNames ?? []) {
    if (!rawName) continue;
    for (const t of parseBookmarkName(rawName).tags) {
      pushTag(t);
    }
  }
  return candidates.slice(0, limit);
}

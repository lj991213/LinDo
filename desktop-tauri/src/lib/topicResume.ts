// A reading position can move backwards. It is intentionally independent of the
// monotone read receipt sent to Discourse, and contains no post or account text.
const prefix = "lindo.reader.positions.v1.";
const valid = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 0x7fffffff;
let revision = 0;

export function clearTopicPositions() {
  revision++;
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) localStorage.removeItem(key);
    }
  } catch { /* Private browsing. */ }
}

export function createTopicPositions(owner: number) {
  const key = prefix + owner;
  const entries = new Map<number, number>();
  let dirty = false;
  let version = revision;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function checkReset() {
    if (version === revision) return;
    entries.clear();
    dirty = false;
    version = revision;
  }
  if (valid(owner)) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "[]");
      if (Array.isArray(saved)) for (const row of saved.slice(-120)) {
        if (Array.isArray(row) && valid(row[0]) && valid(row[1]) && row[1] > 1) entries.set(row[0], row[1]);
      }
    } catch { /* Corrupt or unavailable persistent storage is non-fatal. */ }
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    checkReset();
    if (!dirty) return;
    dirty = false;
    try { localStorage.setItem(key, JSON.stringify([...entries])); } catch { /* Keep the in-memory map. */ }
  }
  return {
    get(id: number) { checkReset(); return entries.get(id); },
    record(id: number, floor: number) {
      checkReset();
      if (!valid(owner) || !valid(id) || !valid(floor) || (entries.get(id) ?? 1) === floor) return;
      entries.delete(id);
      if (floor > 1) entries.set(id, floor);
      if (entries.size > 120) entries.delete(entries.keys().next().value!);
      dirty = true;
      timer ??= setTimeout(flush, 450);
    },
    flush,
  };
}

interface Navigation {
  floor?: number | null;
  focusFooter?: boolean;
  resumeTab?: boolean;
  inPlace?: boolean;
  onlyOp?: boolean;
  summary?: boolean;
  filterSwitch?: boolean;
  forceRefresh?: boolean;
}

export function chooseResumeFloor(options: Navigation | undefined, tab?: number, saved?: number): number | null {
  if (options?.floor != null) return options.floor;
  if (options?.focusFooter) return 1;
  if (options?.inPlace || options?.forceRefresh || options?.filterSwitch || options?.onlyOp || options?.summary) return null;
  const floor = tab ?? (options?.resumeTab ? saved : undefined);
  return floor && floor > 1 ? floor : null;
}

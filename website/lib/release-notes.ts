import type { Release } from "./changelog";

export type PublishedRelease = {
  tag_name: string;
  published_at: string | null;
  draft: boolean;
  prerelease: boolean;
  body: string | null;
};

// Match scripts/render_download_matrix.py. Only render the plain bullet list above the download badge.
function notes(body: string) {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === "### 更新内容");
  if (start < 0) return [];
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue;
    const bullet = line.trim().match(/^[-*] +(.+)/);
    if (!bullet) break;
    items.push(bullet[1]);
  }
  return items;
}

export function mergeReleaseNotes(curated: Release[], releases: PublishedRelease[]) {
  const known = new Set(curated.flatMap(r => r.version?.split(" · ") ?? []));
  const additions: Release[] = [];
  for (const release of releases) {
    if (!release || release.draft || release.prerelease || !release.published_at || typeof release.body !== "string") continue;
    const tag = /^v?(\d+\.\d+\.\d+)$/.exec(release.tag_name);
    if (!tag) continue;
    const version = `v${tag[1]}`;
    if (known.has(version)) continue;
    const published = Date.parse(release.published_at);
    if (!Number.isFinite(published)) continue;
    const date = new Date(published + 8 * 3600_000).toISOString().slice(0, 10);
    const items = notes(release.body);
    if (!items.length) continue;
    known.add(version);
    additions.push({ version, date, items });
  }
  if (!additions.length) return curated;
  return [...additions, ...curated].sort((a, b) => {
    const byDate = b.date.localeCompare(a.date);
    if (byDate || !a.version || !b.version) return byDate;
    return b.version.localeCompare(a.version, "en", { numeric: true });
  });
}

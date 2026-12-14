import type { PublishedRelease } from "./release-notes";
import { SITE } from "./site";

const RELEASE_API = "https://api.github.com/repos/lucaslus/LinDo/releases";

const PACKAGES = {
  android: /\.apk$/i,
  macArm64: /(?:arm64|aarch64)\.dmg$/i,
  macIntel: /(?:x64|x86_64|intel)\.dmg$/i,
  winSetup: /^(?!.*(?:arm64|aarch64)).*-setup\.exe$/i,
  winMsi: /^(?!.*(?:arm64|aarch64)).*\.msi$/i,
  winSetupArm64: /(?:arm64|aarch64).*-setup\.exe$/i,
  winMsiArm64: /(?:arm64|aarch64).*\.msi$/i,
  linuxDeb: /^(?!.*(?:arm64|aarch64)).*\.deb$/i,
  linuxRpm: /^(?!.*(?:arm64|aarch64)).*\.rpm$/i,
  linuxAppImage: /^(?!.*(?:arm64|aarch64)).*\.appimage$/i,
  linuxDebArm64: /(?:arm64|aarch64).*\.deb$/i,
  linuxRpmArm64: /(?:arm64|aarch64).*\.rpm$/i,
  linuxAppImageArm64: /(?:arm64|aarch64).*\.appimage$/i,
  checksums: /^SHA256SUMS\.txt$/i,
};

type GitHubAsset = {
  name: string;
  size: number;
  browser_download_url: string;
};

type GitHubRelease = {
  tag_name: string;
  html_url: string;
  assets: GitHubAsset[];
};

type Package = keyof typeof PACKAGES;
export type ReleaseAsset = { url: string; bytes: number };
export type ReleaseDownloads = {
  tag?: string;
  url: string;
  assets: Partial<Record<Package, ReleaseAsset>>;
};

export function formatMiB(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

const fallback: ReleaseDownloads = { url: SITE.releases, assets: {} };

async function fetchReleases(suffix: string) {
  try {
    const res = await fetch(RELEASE_API + suffix, {
      headers: {
        Accept: "application/vnd.github+json",
        ...(process.env.GITHUB_TOKEN && { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }),
      },
      ...(process.env.NEXT_PUBLIC_BASE_PATH !== undefined ? { cache: "force-cache" as const } : { next: { revalidate: 300 } }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
    return await res.json();
  } catch (error) {
    console.warn("Could not load GitHub Releases", suffix, error instanceof Error ? error.message : "fetch failed");
    return null;
  }
}

export async function getRecentReleases(): Promise<PublishedRelease[]> {
  const releases = await fetchReleases("?per_page=30");
  if (Array.isArray(releases) && releases.length) return releases;
  const latest = await fetchReleases("/latest");
  return latest ? [latest] : [];
}

export async function getReleaseDownloads(): Promise<ReleaseDownloads> {
  try {
    const release: GitHubRelease = await fetchReleases("/latest");
    if (!release) return fallback;
    if (!Array.isArray(release.assets)) return fallback;

    const prefix = `${SITE.repo}/releases/`;
    const available = release.assets.filter((asset) => (
      typeof asset?.name === "string" && Number.isFinite(asset.size) && asset.size > 0 &&
      typeof asset.browser_download_url === "string" && asset.browser_download_url.startsWith(`${prefix}download/`)
    ));
    const assets: ReleaseDownloads["assets"] = {};
    for (const key of Object.keys(PACKAGES) as Package[]) {
      const asset = available.find(({ name }) => PACKAGES[key].test(name));
      if (asset) assets[key] = { url: asset.browser_download_url, bytes: asset.size };
    }

    return {
      tag: typeof release.tag_name === "string" ? release.tag_name : undefined,
      url: typeof release.html_url === "string" && release.html_url.startsWith(`${prefix}tag/`) ? release.html_url : SITE.releases,
      assets,
    };
  } catch {
    return fallback;
  }
}

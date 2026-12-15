#!/usr/bin/env python3
"""Generate static website/out/update-manifest.json (stable + beta) during GitHub Pages build."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import re
import urllib.request

SHA_LINE_RE = re.compile(r"^([0-9a-fA-F]{64})\s+\*?(.+)$")


def fetch_json(url: str, token: str) -> object | None:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "Lindo-Website-Builder/1.0",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            if 200 <= resp.status < 300:
                return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None
    return None


def fetch_text(url: str, token: str) -> str:
    headers = {"User-Agent": "Lindo-Website-Builder/1.0"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            if 200 <= resp.status < 300:
                return resp.read().decode("utf-8", errors="replace")
    except Exception:
        return ""
    return ""


def parse_sums(raw: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in raw.splitlines():
        m = SHA_LINE_RE.match(line.strip())
        if m:
            fname = m.group(2).strip().rsplit("/", 1)[-1]
            out[fname] = m.group(1).lower()
    return out


def normalize_release(rel: dict, token: str) -> dict | None:
    tag = str(rel.get("tag_name") or "").strip()
    if not tag or rel.get("draft"):
        return None
    raw_assets = rel.get("assets")
    if not isinstance(raw_assets, list):
        return None
    sums_map: dict[str, str] = {}
    for a in raw_assets:
        if isinstance(a, dict) and str(a.get("name") or "").lower() == "sha256sums.txt":
            dl = str(a.get("browser_download_url") or "")
            if dl.startswith("https://github.com/"):
                sums_map = parse_sums(fetch_text(dl, token))
            break
    norm_assets: list[dict[str, object]] = []
    for a in raw_assets:
        if not isinstance(a, dict):
            continue
        name = str(a.get("name") or "").strip()
        dl = str(a.get("browser_download_url") or "").strip()
        size = int(a.get("size") or 0)
        if not name or not dl.startswith("https://github.com/"):
            continue
        digest = str(a.get("digest") or "").strip()
        if not digest.lower().startswith("sha256:") and name in sums_map:
            digest = f"sha256:{sums_map[name]}"
        entry: dict[str, object] = {
            "name": name,
            "size": size,
            "browser_download_url": dl,
        }
        if digest:
            entry["digest"] = digest
        norm_assets.append(entry)
    return {
        "tag_name": tag,
        "prerelease": bool(rel.get("prerelease")),
        "draft": False,
        "published_at": str(rel.get("published_at") or ""),
        "body": str(rel.get("body") or ""),
        "assets": norm_assets,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default="lucaslus/LinDo")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    token = os.environ.get("GITHUB_TOKEN", "").strip()
    releases = fetch_json(
        f"https://api.github.com/repos/{args.repo}/releases?per_page=20",
        token,
    )
    stable_entry: dict | None = None
    beta_entry: dict | None = None
    if isinstance(releases, list):
        for r in releases:
            if not isinstance(r, dict) or r.get("draft"):
                continue
            if not r.get("prerelease") and stable_entry is None:
                stable_entry = normalize_release(r, token)
            elif r.get("prerelease") and beta_entry is None:
                beta_entry = normalize_release(r, token)
            if stable_entry and beta_entry:
                break

    if stable_entry is None:
        latest = fetch_json(
            f"https://api.github.com/repos/{args.repo}/releases/latest",
            token,
        )
        if isinstance(latest, dict):
            stable_entry = normalize_release(latest, token)

    now_iso = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest: dict[str, object] = {
        "schemaVersion": 1,
        "updatedAt": now_iso[:10],
        "generatedAt": now_iso,
    }
    if stable_entry:
        manifest["stable"] = stable_entry
        manifest["tag_name"] = stable_entry["tag_name"]
        manifest["prerelease"] = False
        manifest["published_at"] = stable_entry["published_at"]
        manifest["body"] = stable_entry["body"]
        manifest["assets"] = stable_entry["assets"]
    if beta_entry:
        manifest["beta"] = beta_entry

    out_path = pathlib.Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()

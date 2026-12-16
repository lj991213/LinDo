#!/usr/bin/env python3
"""Render downloads for GitHub Release notes, latest.json, and README.md."""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import pathlib
import re
from typing import Iterable

START_MARKER = "<!-- LINDO_DOWNLOAD_MATRIX_START -->"
END_MARKER = "<!-- LINDO_DOWNLOAD_MATRIX_END -->"


def find_asset(names: list[str], predicate) -> str | None:
    for name in sorted(names):
        if predicate(name.lower()):
            return name
    return None


def is_arm64_name(name: str) -> bool:
    return "arm64" in name or "aarch64" in name


def resolve_asset_urls(
    repo: str,
    tag: str,
    asset_names: Iterable[str],
    strict_existing: bool = False,
) -> dict[str, str]:
    names = list(asset_names)
    dl_prefix = f"https://github.com/{repo}/releases/download/{tag}"
    fallback = "" if (strict_existing and names) else f"https://github.com/{repo}/releases/latest"

    def url_for(pred) -> str:
        hit = find_asset(names, pred)
        return f"{dl_prefix}/{hit}" if hit else fallback

    return {
        "apk_arm64": url_for(lambda n: n.endswith(".apk")),
        "win_setup": url_for(
            lambda n: (n.endswith("-setup.exe") or (n.endswith(".exe") and "windows" in n))
            and not is_arm64_name(n)
        ),
        "win_msi": url_for(lambda n: n.endswith(".msi") and not is_arm64_name(n)),
        "win_setup_arm64": url_for(
            lambda n: (n.endswith("-setup.exe") or (n.endswith(".exe") and "windows" in n))
            and is_arm64_name(n)
        ),
        "win_msi_arm64": url_for(lambda n: n.endswith(".msi") and is_arm64_name(n)),
        "mac_arm64": url_for(lambda n: n.endswith(".dmg") and is_arm64_name(n)),
        "mac_x64": url_for(lambda n: n.endswith(".dmg") and ("x64" in n or "x86_64" in n)),
        "linux_appimage": url_for(lambda n: n.endswith(".appimage") and not is_arm64_name(n)),
        "linux_deb": url_for(lambda n: n.endswith(".deb") and not is_arm64_name(n)),
        "linux_rpm": url_for(lambda n: n.endswith(".rpm") and not is_arm64_name(n)),
        "linux_appimage_arm64": url_for(lambda n: n.endswith(".appimage") and is_arm64_name(n)),
        "linux_deb_arm64": url_for(lambda n: n.endswith(".deb") and is_arm64_name(n)),
        "linux_rpm_arm64": url_for(lambda n: n.endswith(".rpm") and is_arm64_name(n)),
    }


def render_os_table(urls: dict[str, str], *, badges: bool = True) -> str:
    spec_rows = [
        (
            "Android",
            [
                ("apk_arm64", "APK · arm64", "https://img.shields.io/badge/APK-ARMv8-2ea043?logo=android&logoColor=white"),
            ],
        ),
        (
            "Windows",
            [
                ("win_setup", "安装程序 · x64", "https://img.shields.io/badge/Setup-x64-0078D4"),
                ("win_msi", "MSI · x64", "https://img.shields.io/badge/MSI-x64-4B9CD3"),
                ("win_setup_arm64", "安装程序 · arm64", "https://img.shields.io/badge/Setup-ARM64-005A9E"),
                ("win_msi_arm64", "MSI · arm64", "https://img.shields.io/badge/MSI-ARM64-3B82C4"),
            ],
        ),
        (
            "macOS",
            [
                ("mac_arm64", "Apple Silicon DMG", "https://img.shields.io/badge/DMG-Apple_Silicon-181717?logo=apple&logoColor=white"),
                ("mac_x64", "Intel DMG", "https://img.shields.io/badge/DMG-Intel_X64-0071C5?logo=apple&logoColor=white"),
            ],
        ),
        (
            "Linux",
            [
                ("linux_appimage", "AppImage · x86_64", "https://img.shields.io/badge/AppImage-x64-D94625?logo=linux&logoColor=white"),
                ("linux_deb", "DEB · x86_64", "https://img.shields.io/badge/DebPackage-x64-E95420?logo=debian&logoColor=white"),
                ("linux_rpm", "RPM · x86_64", "https://img.shields.io/badge/RpmPackage-x64-D97706?logo=redhat&logoColor=white"),
                ("linux_appimage_arm64", "AppImage · arm64", "https://img.shields.io/badge/AppImage-ARM64-B83B1D?logo=linux&logoColor=white"),
                ("linux_deb_arm64", "DEB · arm64", "https://img.shields.io/badge/DebPackage-ARM64-C7461A?logo=debian&logoColor=white"),
                ("linux_rpm_arm64", "RPM · arm64", "https://img.shields.io/badge/RpmPackage-ARM64-B45309?logo=redhat&logoColor=white"),
            ],
        ),
    ]
    lines = [
        "| OS | Download |" if badges else "| 平台 | 安装包 |",
        "| :--- | :--- |",
    ]
    for os_name, items in spec_rows:
        links = [
            f"[![{label}]({badge_img})]({urls[key]})" if badges else f"[{label}]({urls[key]})"
            for key, label, badge_img in items
            if urls.get(key)
        ]
        if links:
            separator = '<br/>' if badges else '　·　'
            lines.append(f"| **{os_name}** | {separator.join(links)} |")
    return "\n".join(lines)


def clean_bullet_lines(raw_notes: str) -> list[str]:
    out: list[str] = []
    for raw in raw_notes.splitlines():
        s = raw.strip()
        if not s:
            continue
        s = re.sub(r"^[-*•]\s+", "", s).strip()
        if s and s not in out:
            out.append(s)
    return out or ["常规体验优化与问题修复"]


def build_release_markdown(
    repo: str,
    tag: str,
    prev_tag: str,
    bullets: list[str],
    urls: dict[str, str],
) -> str:
    bullet_md = "\n".join(f"- {b}" for b in bullets)
    dl_badge = (
        f"![Downloads](https://img.shields.io/github/downloads/{repo}/{tag}/total"
        f"?logo=github&color=2ea043)"
    )
    parts = [
        "### 更新内容",
        "",
        bullet_md,
        "",
        dl_badge,
        "",
        "**按系统选择下载（Download based on your OS）：**",
        "",
        render_os_table(urls),
        "",
        "> **macOS 首次安装提示**：若首次打开提示“Apple 无法验证”，请先点 **「完成」**（切勿移到废纸篓），前往 **「系统设置 → 隐私与安全性」** 底部点击 **「仍要打开」**，或拖入应用程序后在终端执行 `xattr -cr /Applications/Lindo.app`（后续应用内更新不再弹窗）。",
    ]
    if prev_tag:
        parts.extend(
            [
                "",
                f"**完整变更记录**: [{prev_tag}...{tag}](https://github.com/{repo}/compare/{prev_tag}...{tag})",
            ]
        )
    return "\n".join(parts) + "\n"


def build_readme_block(repo: str, tag: str, urls: dict[str, str]) -> str:
    return "\n".join(
        [
            START_MARKER,
            f"当前正式版 **[{tag}](https://github.com/{repo}/releases/tag/{tag})**。校验清单 `SHA256SUMS.txt` 随版本发布。",
            "",
            render_os_table(urls, badges=False),
            END_MARKER,
        ]
    )


def extract_apk_build_code(asset_names: Iterable[str]) -> int | None:
    for name in asset_names:
        if name.lower().endswith(".apk"):
            m = re.search(r"build[-_.]?(\d+)", name, flags=re.IGNORECASE)
            if m:
                return int(m.group(1))
    return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["release", "update-readme"], required=True)
    ap.add_argument("--repo", default="lucaslus/LinDo")
    ap.add_argument("--tag", required=True)
    ap.add_argument("--prev-tag", default="")
    ap.add_argument("--assets-dir", default="")
    ap.add_argument("--asset-name", action="append", default=[])
    ap.add_argument("--raw-notes-file", default="")
    ap.add_argument("--notes-out", default="")
    ap.add_argument("--manifest-out", default="")
    ap.add_argument("--update-manifest-out", default="")
    ap.add_argument("--readme", default="README.md")
    args = ap.parse_args()

    asset_names: list[str] = list(args.asset_name)
    if args.assets_dir:
        p = pathlib.Path(args.assets_dir)
        if p.is_dir():
            asset_names.extend(f.name for f in p.iterdir() if f.is_file())

    urls = resolve_asset_urls(
        args.repo,
        args.tag,
        asset_names,
        strict_existing=(args.mode == "release"),
    )

    if args.mode == "release":
        raw_notes = (
            pathlib.Path(args.raw_notes_file).read_text(encoding="utf-8")
            if args.raw_notes_file and pathlib.Path(args.raw_notes_file).is_file()
            else ""
        )
        bullets = clean_bullet_lines(raw_notes)
        md = build_release_markdown(args.repo, args.tag, args.prev_tag, bullets, urls)
        if args.notes_out:
            pathlib.Path(args.notes_out).write_text(md, encoding="utf-8")
        else:
            print(md)

        if args.manifest_out:
            clean_ver = args.tag.lstrip("vV")
            apk_code = extract_apk_build_code(asset_names)
            android_obj: dict[str, object] = {
                "versionName": clean_ver,
                "notes": bullets[:6],
            }
            if apk_code is not None:
                android_obj["versionCode"] = apk_code
            manifest = {
                "updatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d"),
                "desktop": {
                    "version": clean_ver,
                    "notes": bullets[:6],
                },
                "android": android_obj,
            }
            pathlib.Path(args.manifest_out).write_text(
                json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

        if args.update_manifest_out and args.assets_dir:
            assets_dir_path = pathlib.Path(args.assets_dir)
            clean_ver = args.tag.lstrip("vV")
            is_pre = "-" in clean_ver
            now_iso = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            today_str = now_iso[:10]
            dl_prefix = f"https://github.com/{args.repo}/releases/download/{args.tag}"
            release_assets: list[dict[str, object]] = []
            for f in sorted(assets_dir_path.iterdir(), key=lambda x: x.name):
                if not f.is_file():
                    continue
                if f.name in ("SHA256SUMS.txt", "update-manifest.json", "latest.json"):
                    continue
                sha = hashlib.sha256(f.read_bytes()).hexdigest()
                release_assets.append(
                    {
                        "name": f.name,
                        "size": f.stat().st_size,
                        "browser_download_url": f"{dl_prefix}/{f.name}",
                        "digest": f"sha256:{sha}",
                    }
                )
            release_entry = {
                "tag_name": args.tag,
                "prerelease": is_pre,
                "draft": False,
                "published_at": now_iso,
                "body": "\n".join(f"- {b}" for b in bullets),
                "assets": release_assets,
            }
            update_manifest: dict[str, object] = {
                "schemaVersion": 1,
                "updatedAt": today_str,
                "tag_name": args.tag,
                "prerelease": is_pre,
                "published_at": now_iso,
                "body": release_entry["body"],
                "assets": release_assets,
            }
            if is_pre:
                update_manifest["beta"] = release_entry
            else:
                update_manifest["stable"] = release_entry
            pathlib.Path(args.update_manifest_out).write_text(
                json.dumps(update_manifest, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
        return

    readme_path = pathlib.Path(args.readme)
    content = readme_path.read_text(encoding="utf-8")
    new_block = build_readme_block(args.repo, args.tag, urls)
    if START_MARKER in content and END_MARKER in content:
        pattern = re.compile(
            re.escape(START_MARKER) + r".*?" + re.escape(END_MARKER),
            flags=re.DOTALL,
        )
        updated = pattern.sub(lambda _: new_block, content, count=1)
    else:
        raise SystemExit(f"Missing {START_MARKER} / {END_MARKER} in {readme_path}")

    if updated != content:
        readme_path.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    main()

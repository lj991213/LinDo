# AGENTS.md — Lindo repository rules for AI agents and swarm workers

These rules are loaded automatically in every new chat, subagent and `/swarm` worker. Follow them without being reminded.

## 1. Mandatory two-tier verification

| Tier | When | Command | Time |
| --- | --- | --- | --- |
| **Fast** | every routine edit and every `dl` preview build | `scripts/fast-verify.sh …` | ~20 s – 2 min |
| **Full** | only right before cutting a formal Beta / Release tag (`v*`) | `scripts/pre-release-check.sh` | many minutes |

Fast tier cheat sheet (pick the narrowest scope that covers your change):

- Desktop frontend only: `scripts/fast-verify.sh --desktop-ts-only` (`tsc --noEmit` + `vitest`, ~20 s; add `--with-vite-build` if you touched build config).
- Desktop frontend + Rust: `scripts/fast-verify.sh --desktop-only`.
- Compose / Android: `scripts/fast-verify.sh --compose-only --ui-tests <ChangedUiTestClass>[,<Another>]`.
- Packaging an APK: add `--apk <path-to.apk>` so the D8 register-truncation scan runs on the exact artifact you will ship.
- Everything at once (default, no flags): Desktop TS → Desktop Rust → `testDebugUnitTest` → bytecode gate (~2 min when the Android unit tests really execute; ~30 s when Gradle restores them from cache).
- Gradle caching is on: each `[junit]` line states whether the tests were `executed` or restored `FROM-CACHE`/`UP-TO-DATE`; pass `--fresh` to force a real run when you need to prove it.

**Forbidden during routine iteration** (only if the user explicitly asks): running the unfiltered 90-suite `:composeApp:desktopTest`, cold-booting an Android emulator, or running `pre-release-check.sh`. The static gate `scripts/verify_android_bytecode.py` already catches the D8/ART `VerifyError` class of bugs without a device.

Always report exact fresh counts (JUnit XML / vitest / cargo) from the commands you actually ran; never quote old numbers.

## 2. Toolchain and concurrency

- **NEVER run two `./gradlew` commands at the same time** — not in parallel tool calls and not across sibling agents. `fast-verify.sh` serialises itself with a lock; raw Gradle calls do not.
- macOS paths (the scripts auto-discover these, set them yourself for raw commands):
  - `JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"`
  - Node: latest `~/.nvm/versions/node/*/bin`; Rust: `~/.cargo/bin`.
- Version manifests move in lockstep and are checked by `pre-release-check.sh`: `desktop-tauri/package.json`, `desktop-tauri/src-tauri/tauri.conf.json`, `desktop-tauri/src-tauri/Cargo.toml`, `DESKTOP_APP_VERSION` in `desktop-tauri/src/lib/diagnostics.ts` (keep that exact literal line), `composeApp/build.gradle.kts` (`versionName` / `versionCode`) and `DEFAULT_APP_VERSION_NAME` / `DEFAULT_APP_BUILD` in `LinDoDiagnosticLogger.kt`.
- **Preview builds must not touch those manifests.** Override at build time instead:
  - Android: `./gradlew :composeApp:assembleRelease -PlindoAppIdSuffix=.preview -PlindoAppLabel="Lindo 内测" -PlindoVersionCode=<N> -PlindoVersionName=<x.y.z-preview.YYYYMMDD.HHMM>`
  - macOS: `tauri build --target <aarch64|x86_64>-apple-darwin --bundles app --config '{"version":"<x.y.z>","build":{"beforeBuildCommand":"npm run build"},"bundle":{"macOS":{"bundleVersion":"<digits.YYYYMMDD.HHMM>"}}}' -- --locked`, then ad-hoc `codesign --force --deep --sign -` and package with `scripts/build_macos_dmg.py`.
- Only one agent edits a given file at a time; split work by directory (`composeApp/`, `desktop-tauri/src/`, `desktop-tauri/src-tauri/`).
- **Branch naming:** always use conventional prefixes such as `feature/...`, `fix/...`, `release/...`, `hotfix/...`, or `perf/...`; **never** name branches `codex/...` or after an AI tool.

## 3. Git branching, PR integration & release workflow

- **`main` is the single source of truth for formal releases:** `main` must always track the latest published formal release (plus merged `website/` or documentation updates). Never leave a published formal release stranded on a side branch.
- **Branch naming:** strictly use conventional prefixes — `feature/...`, `fix/...`, `hotfix/...`, `perf/...`, `docs/...`, or `release/vX.Y.Z-beta.N` (or `release/vX.Y.Z`). **Never** name branches `codex/...` or after any AI tool.
- **Topic & hotfix branches:** create `feature/...`, `fix/...`, `perf/...`, and `hotfix/...` branches from up-to-date `main` (or from the active `release/vX.Y.Z-beta.*` branch during an ongoing beta cycle).
- **Pre-release / Beta flow (`vX.Y.Z-beta.N`, `vX.Y.Z-rc.N`):** iterate and tag pre-releases on `release/vX.Y.Z-beta.N` (branched from `main` or the prior beta tag in the same cycle) after passing `scripts/pre-release-check.sh`, keeping beta snapshots off `main` until stabilized.
- **Formal release flow (`vX.Y.Z`, no `-beta` / `-rc` suffix) — merge to `main` FIRST, then tag on `main`:**
  1. Align all lockstep version manifests to `X.Y.Z` (and Android `versionCode`) and pass `scripts/pre-release-check.sh`.
  2. **Merge into `main` first** (`git checkout main && git pull --ff-only && git merge --no-ff <release-or-fix-branch>`) and push `main` (`git push origin main`).
  3. **Cut the formal `vX.Y.Z` tag directly on `main`'s `HEAD`** (`git tag -a vX.Y.Z -m "..."`) and push the tag (`git push origin vX.Y.Z`). **Never** cut a formal `vX.Y.Z` tag on a side branch.
- **External GitHub Pull Requests:** never copy-paste contributor diffs and manually close a PR. Preserve contributor authorship and GitHub `Merged` status — either merge via GitHub (pushing conflict-resolution updates to the contributor's branch when `maintainerCanModify` is enabled, or retargeting the PR base to an active `release/...` branch) or use `git merge --no-ff <pr-head-sha>` so GitHub automatically marks the PR `Merged` when it lands on `main`.

## 4. DL preview portal (SSH host `dmit-lucaslus:/var/www/dl/`)

- **NEVER overwrite or edit `/var/www/dl/index.html`, `sw.js` or `manifest.webmanifest`.**
- Upload `Lindo-*` packages with `chmod 644`; verify size and SHA-256 locally before and remotely after upload.
- Back up `/var/www/dl/categories.json` to `/tmp/` first, then update **only** `categories[id="lindo"].featured`, atomically (write a temp file, then `os.replace`). Keep `\n` in card `meta` as real newlines.
- Run `/usr/local/sbin/dmit-dl-scan`, then verify with `curl`: portal HTTP 200 with `index.html` hash unchanged, `catalog.json` lists the new files with exact sizes and digests, and `curl -sSI` on every new download URL returns 200 with the exact `content-length`.
- Remove a broken package from the portal as soon as it is known bad.

## 5. Hard-won architecture and UI guardrails

- **Desktop (React/Tauri):** never leave a permanent `transform` or `contain: layout|paint` on idle split-pane wrappers (`.lindo-split-pane-inner`, `ComposerModal` roots). They become the containing block for `position: fixed` descendants and squash or clip modals, popovers and the selection-quote pill. Portal fixed overlays to `document.body`.
- Never put `.lindo-reader-glass` (a 38 px pill-button utility) on multi-row popovers or containers; give them their own card surface with `height: auto`.
- Floating pills that must stay on one line need `whitespace-nowrap w-max`.
- **Android / Compose:** keep each `@Composable` under ~60 KB of JVM bytecode and well below 200 DEX registers. AGP's D8 corrupts methods with ≥ 256 registers, which compiles and passes every JVM test but throws `VerifyError` on real devices (this crashed every topic open on Android 16 in build 163). `scripts/verify_android_bytecode.py` fails the build at JVM `code_length >= 62,500` and on any D8 register corruption in the APK; extract sub-composables instead of ignoring it. If it ever needs proving, `scripts/verify_android_bytecode.py --self-test`.
- Search, tag-search and other background reads must use `Discourse-Background: true`, stay 429-safe, cache, and fail silently — never trigger a foreground Cloudflare verification.
- **Never commit, push, tag, publish a GitHub Release, or upload to any server (other than the DL portal flow above) unless the user explicitly asks for it.**

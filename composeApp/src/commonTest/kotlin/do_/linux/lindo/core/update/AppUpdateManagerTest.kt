package do_.linux.lindo.core.update

import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AppUpdateManagerTest {
    @Test
    fun plain403BacksOffOnlyTheRejectedReleaseLookup() {
        val checks = ReleaseCheckBackoff()
        val latest = AppUpdateManager.GITHUB_LATEST_RELEASE_API
        val beta = AppUpdateManager.GITHUB_RELEASES_LIST_API
        val error = checks.reject(latest, 403, null, "31", "3600", 1000L)
        assertEquals(60_000L, error.waitMs)
        assertTrue(AppUpdateManager.checkFailureLabel(error, "").contains("GitHub 403"))
        checks.check(beta, 2000L)
        assertFailsWith<ReleaseCheckBackoff.Rejected> { checks.check(latest, 60999L) }
        checks.check(latest, 61000L)
    }

    @Test
    fun exhaustedQuotaAndRetryHintsStayOnTheReleaseApiOrigin() {
        val checks = ReleaseCheckBackoff()
        val latest = AppUpdateManager.GITHUB_LATEST_RELEASE_API
        val beta = AppUpdateManager.GITHUB_RELEASES_LIST_API
        val now = 1_770_000_000_000L
        val error = checks.reject(beta, 403, "0", "0", "1770000008", now)
        assertEquals(8_000L, error.waitMs)
        checks.check("https://linux.do/latest.json", now)
        assertFailsWith<ReleaseCheckBackoff.Rejected> { checks.check(latest, now + 7999) }
        checks.check(latest, now + 8000)
        assertEquals(15_000L, checks.reject(latest, 429, "15", "7", "3600", now + 8000).waitMs)
        assertFailsWith<ReleaseCheckBackoff.Rejected> { checks.check(beta, now + 22000) }
        checks.check(beta, now + 23000)
    }

    @Test
    fun parseGithubReleaseDirectlyFromStandardAssetsAndDigest() {
        val newerBuild = LinDoDiagnosticLogger.APP_BUILD + 3
        val rawRelease = """
            {
              "tag_name": "v1.0.39",
              "published_at": "2026-11-17T14:30:00Z",
              "body": "## 更新内容\n- 楼层未读标识阅读后平滑淡出\n- 纯 GitHub Release 自动升级与 SHA-256 校验",
              "assets": [
                {
                  "name": "Lindo-1.0.39-macos-arm64.zip",
                  "size": 8912345,
                  "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.0.39/Lindo-1.0.39-macos-arm64.zip"
                },
                {
                  "name": "lindo-0.2.32-build$newerBuild.apk",
                  "size": 12158684,
                  "digest": "sha256:ba47e088b68b0b6d657054197b64a1e47a25947c684bda015da2671c2999629e",
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.0.39/lindo-0.2.32-build$newerBuild.apk"
                }
              ]
            }
        """.trimIndent()

        val parsed = AppUpdateManager.parseGithubRelease(rawRelease)
        assertTrue(parsed.hasUpdate)
        assertEquals("0.2.32", parsed.latestVersionName)
        assertEquals(newerBuild, parsed.latestVersionCode)
        assertEquals(
            "https://github.com/lucaslus/LinDo/releases/download/v1.0.39/lindo-0.2.32-build$newerBuild.apk",
            parsed.apkUrl
        )
        assertEquals(
            "ba47e088b68b0b6d657054197b64a1e47a25947c684bda015da2671c2999629e",
            parsed.sha256
        )
        assertEquals(12158684L, parsed.sizeBytes)
        assertEquals(2, parsed.notes.size)
        assertEquals("2026-11-17", parsed.updatedAt)
    }

    @Test
    fun parseGithubReleaseReportsUpToDateWhenBuildMatches() {
        val currentBuild = LinDoDiagnosticLogger.APP_BUILD
        val rawRelease = """
            {
              "tag_name": "v1.0.38",
              "published_at": "2026-11-17T14:30:00Z",
              "body": "- Initial release",
              "assets": [
                {
                  "name": "lindo-0.2.32-build$currentBuild.apk",
                  "size": 12000000,
                  "digest": "sha256:abcdef",
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.0.38/lindo-0.2.32-build$currentBuild.apk"
                }
              ]
            }
        """.trimIndent()

        val parsed = AppUpdateManager.parseGithubRelease(rawRelease)
        assertFalse(parsed.hasUpdate)
        assertEquals(currentBuild, parsed.latestVersionCode)
    }

    @Test
    fun parseGithubReleaseExtractsSha256FromSha256SumsFallbackWhenAssetDigestMissing() {
        val newerBuild = LinDoDiagnosticLogger.APP_BUILD + 5
        val rawRelease = """
            {
              "tag_name": "v1.1.1",
              "published_at": "2026-11-24T12:00:00Z",
              "body": "- 统一全端版本号与更新完整性校验",
              "assets": [
                {
                  "name": "lindo-1.1.1-build$newerBuild.apk",
                  "size": 14500000,
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.1/lindo-1.1.1-build$newerBuild.apk"
                },
                {
                  "name": "SHA256SUMS.txt",
                  "size": 512,
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.1/SHA256SUMS.txt"
                }
              ]
            }
        """.trimIndent()
        val sumsRaw = """
            1111111111111111111111111111111111111111111111111111111111111111  Lindo-1.1.1-macos-arm64.zip
            FE89AB0123456789FE89AB0123456789FE89AB0123456789FE89AB0123456789  *lindo-1.1.1-build$newerBuild.apk
        """.trimIndent()

        val parsed = AppUpdateManager.parseGithubRelease(
            releaseRawJson = rawRelease,
            manifestRawJson = null,
            sha256SumsRaw = sumsRaw
        )
        assertTrue(parsed.hasUpdate)
        assertEquals("1.1.1", parsed.latestVersionName)
        assertEquals(newerBuild, parsed.latestVersionCode)
        assertEquals(
            "fe89ab0123456789fe89ab0123456789fe89ab0123456789fe89ab0123456789",
            parsed.sha256
        )
    }

    @Test
    fun extractNotesFromMarkdownStripsGithubFullChangelogAndRawMarkdownNoise() {
        val githubAutoBody = """
            ## What's Changed
            * **极简更新弹窗**：移除多余装饰与构建号 by @lucaslus in https://github.com/lucaslus/LinDo/pull/12
            - chore(release): unify v1.1.1 manifests
            **Full Changelog**: https://github.com/lucaslus/LinDo/commits/v1.1.1
        """.trimIndent()
        val notes = AppUpdateManager.extractNotesFromMarkdown(githubAutoBody)
        assertEquals(listOf("极简更新弹窗：移除多余装饰与构建号"), notes)

        val emptyChangelogOnly = "**Full Changelog**: https://github.com/lucaslus/LinDo/commits/v1.1.0"
        assertTrue(AppUpdateManager.extractNotesFromMarkdown(emptyChangelogOnly).isEmpty())
    }

    @Test
    fun cleanupObsoleteCacheEvictsOlderApkWhenNewerVersionArrivesAndMarksExactVerifiedApkReady() {
        val tempDir = java.nio.file.Files.createTempDirectory("lindo_update_gc_test").toFile()
        try {
            AppUpdateManager.cacheDirProvider = { tempDir }
            val oldApk = java.io.File(tempDir, "Lindo-v1.1.0-build100.apk")
            oldApk.writeBytes(ByteArray(120_000) { 0x41 })

            val nextBuild = LinDoDiagnosticLogger.APP_BUILD + 2
            val newApk = java.io.File(tempDir, "Lindo-v1.1.2-build$nextBuild.apk")
            val payload = ByteArray(150_000) { (it % 251).toByte() }
            newApk.writeBytes(payload)
            val sha = java.security.MessageDigest.getInstance("SHA-256")
                .digest(payload)
                .joinToString("") { "%02x".format(it) }

            val targetInfo = MobileUpdateInfo(
                hasUpdate = true,
                currentVersionName = LinDoDiagnosticLogger.APP_VERSION_NAME,
                currentVersionCode = LinDoDiagnosticLogger.APP_BUILD,
                latestVersionName = "1.1.2",
                latestVersionCode = nextBuild,
                apkUrl = "https://github.com/lucaslus/LinDo/releases/download/v1.1.2/lindo-1.1.2-build$nextBuild.apk",
                sha256 = sha,
                sizeBytes = payload.size.toLong(),
                notes = emptyList(),
                updatedAt = "2026-11-24"
            )

            AppUpdateManager.cleanupObsoleteCache(keepLatest = targetInfo)
            assertFalse(oldApk.exists(), "Older v1.1.0 APK must be evicted when v1.1.2 is latest")
            assertTrue(newApk.exists(), "Verified v1.1.2 APK must be retained")
            assertTrue(AppUpdateManager.cachedApkReady)

            // Post-upgrade: when hasUpdate=false, all cached APKs are garbage-collected
            AppUpdateManager.cleanupObsoleteCache(
                keepLatest = targetInfo.copy(hasUpdate = false, latestVersionCode = LinDoDiagnosticLogger.APP_BUILD)
            )
            assertFalse(newApk.exists(), "Post-upgrade cache must be reclaimed")
            assertFalse(AppUpdateManager.cachedApkReady)
        } finally {
            AppUpdateManager.cacheDirProvider = null
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun bindInstalledVersionOverridesRuntimeVersionAndMatchesBuildGradleDefaults() {
        val origName = LinDoDiagnosticLogger.APP_VERSION_NAME
        val origBuild = LinDoDiagnosticLogger.APP_BUILD
        try {
            LinDoDiagnosticLogger.bindInstalledVersion("1.2.3", 123)
            assertEquals("1.2.3", LinDoDiagnosticLogger.APP_VERSION_NAME)
            assertEquals(123, LinDoDiagnosticLogger.APP_BUILD)
            assertEquals("Lindo v1.2.3 · build 123", LinDoDiagnosticLogger.APP_VERSION_DISPLAY)
        } finally {
            LinDoDiagnosticLogger.bindInstalledVersion(origName, origBuild)
        }

        val candidates = listOf(
            java.io.File("build.gradle.kts"),
            java.io.File("composeApp/build.gradle.kts")
        )
        val gradleFile = candidates.firstOrNull { it.exists() }
        if (gradleFile != null) {
            val content = gradleFile.readText()
            val gradleVer = Regex("""versionName\s*=\s*"([^"]+)"""").find(content)?.groupValues?.get(1)
            val gradleCode = Regex("""versionCode\s*=\s*(\d+)""").find(content)?.groupValues?.get(1)?.toIntOrNull()
            assertEquals(gradleVer, LinDoDiagnosticLogger.DEFAULT_APP_VERSION_NAME)
            assertEquals(gradleCode, LinDoDiagnosticLogger.DEFAULT_APP_BUILD)
        }
    }

    @Test
    fun semverPrereleasePrecedenceUpgradesBetaToStableAndRejectsPrereleasePayload() {
        assertTrue(AppUpdateManager.compareSemver("1.1.58", "1.1.58-beta.1") > 0)
        assertTrue(AppUpdateManager.compareSemver("1.1.57", "1.1.58-beta.1") < 0)
        assertTrue(AppUpdateManager.compareSemver("1.1.58-beta.10", "1.1.58-beta.2") > 0)
        assertTrue(AppUpdateManager.compareSemver("1.1.58-rc.1", "1.1.58-beta.9") > 0)
        assertEquals(0, AppUpdateManager.compareSemver("1.1.58+build159", "1.1.58"))

        val stable158Release = """
            {
              "tag_name": "v1.1.58",
              "prerelease": false,
              "draft": false,
              "published_at": "2026-12-10T12:00:00Z",
              "body": "- 正式版发布",
              "assets": [
                {
                  "name": "lindo-1.1.58-build159.apk",
                  "size": 15000000,
                  "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.58/lindo-1.1.58-build159.apk"
                }
              ]
            }
        """.trimIndent()
        val betaToStable = AppUpdateManager.parseGithubRelease(
            releaseRawJson = stable158Release,
            currentVersionName = "1.1.58-beta.1",
            currentVersionCode = 158
        )
        assertTrue(betaToStable.hasUpdate, "Android 1.1.58-beta.1 (158) must detect stable v1.1.58 (159)")

        val olderStable157Release = """
            {
              "tag_name": "v1.1.57",
              "prerelease": false,
              "published_at": "2026-12-09T12:00:00Z",
              "assets": [
                {
                  "name": "lindo-1.1.57-build157.apk",
                  "size": 15000000,
                  "digest": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.57/lindo-1.1.57-build157.apk"
                }
              ]
            }
        """.trimIndent()
        val noDowngrade = AppUpdateManager.parseGithubRelease(
            releaseRawJson = olderStable157Release,
            currentVersionName = "1.1.58-beta.1",
            currentVersionCode = 158
        )
        assertFalse(noDowngrade.hasUpdate, "Android 1.1.58-beta.1 (158) must never downgrade to v1.1.57 (157)")

        val prereleasePayload = """
            {
              "tag_name": "v1.1.58-beta.1",
              "prerelease": true,
              "published_at": "2026-12-10T11:00:00Z",
              "assets": [
                {
                  "name": "lindo-1.1.58-beta.1-build158.apk",
                  "size": 15000000,
                  "digest": "sha256:3333333333333333333333333333333333333333333333333333333333333333",
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.58-beta.1/lindo-1.1.58-beta.1-build158.apk"
                }
              ]
            }
        """.trimIndent()
        val blockedPrerelease = AppUpdateManager.parseGithubRelease(
            releaseRawJson = prereleasePayload,
            currentVersionName = "1.1.57",
            currentVersionCode = 157
        )
        assertFalse(blockedPrerelease.hasUpdate, "Stable Android client must never auto-prompt a pre-release payload")

        // Same build code Beta -> Stable upgrade must still succeed via SemVer precedence
        val sameBuildStable158 = """
            {
              "tag_name": "v1.1.58",
              "prerelease": false,
              "draft": false,
              "published_at": "2026-12-10T12:00:00Z",
              "assets": [
                {
                  "name": "lindo-1.1.58-build158.apk",
                  "size": 15000000,
                  "digest": "sha256:4444444444444444444444444444444444444444444444444444444444444444",
                  "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.58/lindo-1.1.58-build158.apk"
                }
              ]
            }
        """.trimIndent()
        val sameBuildUpgrade = AppUpdateManager.parseGithubRelease(
            releaseRawJson = sameBuildStable158,
            currentVersionName = "1.1.58-beta.1",
            currentVersionCode = 158
        )
        assertTrue(sameBuildUpgrade.hasUpdate, "Beta 1.1.58-beta.1 must upgrade to Stable 1.1.58 even with matching build code")
    }

    @Test
    fun parseBetaReleasesListSelectsHighestSemverPrereleasePreventsDowngradeAndValidatesUrls() {
        val sha2 = "2".repeat(64)
        val sha10 = "a".repeat(64)
        val shaRc = "c".repeat(64)
        val releasesJson = """
            [
              {
                "tag_name": "v1.1.60-beta.99",
                "draft": true,
                "prerelease": true,
                "published_at": "2026-12-10T15:00:00Z",
                "assets": [
                  {
                    "name": "lindo-1.1.60-beta.99-build200.apk",
                    "size": 15000000,
                    "digest": "sha256:$shaRc",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.60-beta.99/lindo-1.1.60-beta.99-build200.apk"
                  }
                ]
              },
              {
                "tag_name": "v1.1.60",
                "draft": false,
                "prerelease": false,
                "published_at": "2026-12-10T14:00:00Z",
                "assets": [
                  {
                    "name": "lindo-1.1.60-build190.apk",
                    "size": 15000000,
                    "digest": "sha256:$shaRc",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.60/lindo-1.1.60-build190.apk"
                  }
                ]
              },
              {
                "tag_name": "v1.1.60-beta.1",
                "draft": false,
                "prerelease": true,
                "published_at": "2026-12-10T13:30:00Z",
                "assets": [
                  {
                    "name": "lindo-1.1.60-beta.1-build189.apk",
                    "size": 15000000,
                    "digest": "sha256:$shaRc",
                    "browser_download_url": "https://evil.example/lindo-1.1.60-beta.1-build189.apk"
                  }
                ]
              },
              {
                "tag_name": "v1.1.59-beta.2",
                "draft": false,
                "prerelease": true,
                "published_at": "2026-12-10T10:00:00Z",
                "assets": [
                  {
                    "name": "lindo-1.1.59-beta.2-build162.apk",
                    "size": 15000000,
                    "digest": "sha256:$sha2",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.59-beta.2/lindo-1.1.59-beta.2-build162.apk"
                  }
                ]
              },
              {
                "tag_name": "v1.1.59-beta.10",
                "draft": false,
                "prerelease": true,
                "published_at": "2026-12-10T11:00:00Z",
                "body": "- Beta 10 性能优化",
                "assets": [
                  {
                    "name": "lindo-1.1.59-beta.10-build170.apk",
                    "size": 15500000,
                    "digest": "sha256:$sha10",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.59-beta.10/lindo-1.1.59-beta.10-build170.apk"
                  }
                ]
              }
            ]
        """.trimIndent()

        // Numeric prerelease precedence picks beta.10 over beta.2 and ignores draft, stable, and untrusted URLs
        val fromStable = AppUpdateManager.parseBetaReleasesList(
            releasesRawJson = releasesJson,
            currentVersionName = "1.1.58",
            currentVersionCode = 158
        )
        assertTrue(fromStable.hasUpdate)
        assertTrue(fromStable.isPrerelease)
        assertEquals("1.1.59-beta.10", fromStable.latestVersionName)
        assertEquals(sha10, fromStable.sha256)
        assertEquals(listOf("Beta 10 性能优化"), fromStable.notes)

        // From beta.2 -> beta.10 is an upgrade
        val fromOlderBeta = AppUpdateManager.parseBetaReleasesList(
            releasesRawJson = releasesJson,
            currentVersionName = "1.1.59-beta.2",
            currentVersionCode = 162
        )
        assertTrue(fromOlderBeta.hasUpdate)
        assertEquals("1.1.59-beta.10", fromOlderBeta.latestVersionName)

        // Same beta version -> up to date
        val sameBeta = AppUpdateManager.parseBetaReleasesList(
            releasesRawJson = releasesJson,
            currentVersionName = "1.1.59-beta.10",
            currentVersionCode = 170
        )
        assertFalse(sameBeta.hasUpdate)

        // Stable 1.1.59 MUST NEVER downgrade to 1.1.59-beta.10 even if beta build code is higher
        val noDowngradeFromStable = AppUpdateManager.parseBetaReleasesList(
            releasesRawJson = releasesJson,
            currentVersionName = "1.1.59",
            currentVersionCode = 159
        )
        assertFalse(noDowngradeFromStable.hasUpdate, "Stable 1.1.59 must never downgrade to 1.1.59-beta.10")

        // No prerelease published -> empty cleanly
        val noPrerelease = AppUpdateManager.parseBetaReleasesList(
            releasesRawJson = """[{"tag_name":"v1.1.60","draft":false,"prerelease":false,"assets":[]}]""",
            currentVersionName = "1.1.58",
            currentVersionCode = 158
        )
        assertFalse(noPrerelease.hasUpdate)
        assertEquals("", noPrerelease.latestVersionName)

        // URL allowlist enforcement
        assertTrue(AppUpdateManager.isAllowedUpdateDownloadUrl("https://github.com/lucaslus/LinDo/releases/download/v1.1.59-beta.1/app.apk"))
        assertTrue(AppUpdateManager.isAllowedUpdateDownloadUrl("https://objects.githubusercontent.com/github-production-release-asset/app.apk"))
        assertFalse(AppUpdateManager.isAllowedUpdateDownloadUrl("http://github.com/lucaslus/LinDo/releases/download/v1.1.59-beta.1/app.apk"))
        assertFalse(AppUpdateManager.isAllowedUpdateDownloadUrl("https://evil.example/app.apk"))
    }

    @Test
    fun liveGithubReleaseEndToEndWhenEnabled() = kotlinx.coroutines.test.runTest {
        val mode = System.getenv("LINDO_LIVE_GH_RELEASE_MODE").orEmpty()
        if (mode.isEmpty()) return@runTest

        val res = AppUpdateManager.checkForUpdates(openDialogWhenAvailable = false)
        assertTrue(res.isSuccess, "checkForUpdates failed: ${res.exceptionOrNull()}")
        val info = res.getOrThrow()

        if (mode == "expect_empty") {
            assertFalse(info.hasUpdate, "Expected hasUpdate=false when GitHub has 0 releases")
            return@runTest
        }

        if (mode == "expect_update") {
            assertTrue(info.hasUpdate, "Expected hasUpdate=true from live GitHub Release")
            assertTrue(
                info.apkUrl.startsWith("https://github.com/lucaslus/LinDo/releases/download/"),
                "Unexpected apkUrl: ${info.apkUrl}"
            )
            assertEquals(64, info.sha256.length, "Expected 64-hex SHA-256 from GitHub Release")

            val tempDir = java.nio.file.Files.createTempDirectory("lindo_gh_apk_e2e").toFile()
            try {
                AppUpdateManager.cacheDirProvider = { tempDir }
                val verifiedFile = AppUpdateManager.downloadAndVerifyApkToCache(info)
                assertTrue(verifiedFile.exists() && verifiedFile.length() > 1_000_000L)
            } finally {
                AppUpdateManager.cacheDirProvider = null
                tempDir.deleteRecursively()
            }
        }
    }
}

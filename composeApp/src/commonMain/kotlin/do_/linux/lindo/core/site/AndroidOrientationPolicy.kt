package do_.linux.lindo.core.site

/**
 * Pure policy helper for Android phone portrait orientation lock (`LD-094`).
 *
 * Phones and folded outer screens (`smallestScreenWidthDp < 600`) lock to portrait when enabled,
 * while tablets and unfolded foldables (`smallestScreenWidthDp >= 600`) automatically remain exempt.
 */
object AndroidOrientationPolicy {
    const val TABLET_OR_UNFOLDED_SW_DP_THRESHOLD: Int = 600

    fun shouldLockPortrait(lockPhonePortrait: Boolean, smallestScreenWidthDp: Int): Boolean =
        lockPhonePortrait && smallestScreenWidthDp < TABLET_OR_UNFOLDED_SW_DP_THRESHOLD
}

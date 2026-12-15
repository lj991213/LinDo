use chrono::DateTime;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, watch, Notify};

pub const CF_COLD_SEED_MAX_AGE_MS: u64 = 12 * 3600 * 1000;
/// Natural seamless rotation threshold: once incumbent clearance is >= 11h old, allow fresh `.linux.do` value to take over.
pub const CF_NATURAL_ROTATION_AGE_MS: u64 = 11 * 3600 * 1000;

pub const VERIFY_MAX_FAILURES_BEFORE_COOLDOWN: u32 = 3;
pub const VERIFY_FAILURE_COOLDOWN_SECS: u64 = 30;
pub const VERIFY_INEFFECTIVE_COOLDOWN_SECS: u64 = 60;
pub const VERIFY_SILENT_BACKOFF_SECS: u64 = 45;
pub const VERIFY_RECENT_PASS_COALESCE_SECS: u64 = 5;
pub const VERIFY_USER_DISMISS_SNOOZE_SECS: u64 = 180;
pub const VERIFY_PROACTIVE_WIDGET_PROMOTE_MS: u64 = 3_500;
pub const VERIFY_TYPING_QUIET_GUARD_MS: u64 = 2_500;

// ============================================================================
// 1. CfClearanceAuthority v2 — Pure Incumbent Stickiness (No False Blacklist)
// ============================================================================

/// Authoritative session-level state machine for `cf_clearance`.
///
/// Core invariants:
/// - NEVER maintain a permanent blacklist of previously challenged values — a valid clearance can
///   momentarily hit a rate-limit burst; permanently blacklisting it causes false rejections on
///   restore/startup.
/// - Track ONLY the single live `incumbent` and the single `last_challenged` incumbent value:
///   1. `verified == true` (right after `/challenge` passes) -> adopt fresh `.linux.do` winner immediately.
///   2. Healthy sticky `incumbent` (not matching `last_challenged`, within rotation age, still in store) -> keep it.
///   3. Rotation open (`incumbent` empty, challenged, or approaching expiry) -> adopt canonical `.linux.do` value.
///   4. Transient empty browser cookie read -> preserve healthy fresh incumbent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerifyTicketOutcome {
    /// A brand-new unchallenged `cf_clearance` was minted during `/challenge`.
    Rotated,
    /// Existing `cf_clearance` was NOT previously challenged and origin reached cleanly.
    ExistingValid,
    /// Previous `cf_clearance` WAS challenged, `/challenge` hit unchallenged origin 404/200,
    /// and NO fresh `cf_clearance` was minted -> stale ticket MUST NOT be washed clean!
    StaleUnchallenged404,
    /// No `cf_clearance` exists in browser cookie store.
    Absent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CleanIpProbeResult {
    /// Navigation/document still committing (`native_loading || !site_dom_ready`) or transient eval/fetch abort (`status == 0`).
    /// Caller may wait cleanly up to the tight settle cap (NEVER reload `/challenge`).
    TransientRetry,
    /// Confirmed HTTP 2xx from `/session/csrf.json` without `cf-mitigated: challenge`.
    Clean200,
    /// Definitive HTTP challenge/error (`status > 0` and either `cf-mitigated: challenge` or non-2xx).
    DefinitiveBlocked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CleanIpSettleAction {
    WaitNoReload,
    Proceed { clean_ip_csrf_200_ok: bool },
}

pub const MAX_CLEAN_IP_SETTLE_TICKS: u32 = 16; // ~3.5s at 220ms/tick
pub const MAX_CLEAN_IP_PROBE_ATTEMPTS: u32 = 3; // initial + at most 2 transient retries

pub fn classify_clean_ip_xhr_response(status: u16, cf_mitigated: &str) -> CleanIpProbeResult {
    if status == 0 {
        CleanIpProbeResult::TransientRetry
    } else if (200..300).contains(&status) && !cf_mitigated.eq_ignore_ascii_case("challenge") {
        CleanIpProbeResult::Clean200
    } else {
        CleanIpProbeResult::DefinitiveBlocked
    }
}

/// Bounded zero-reload WKWebView settle & clean-IP probe decision:
/// - Waits (without reloading `/challenge`) while `!page_settled && settle_ticks < MAX_CLEAN_IP_SETTLE_TICKS`
///   so macOS `decidePolicyForNavigationResponse` (`origin404` pushed mid-commit) does not race
///   `WKHTTPCookieStore` cookie flush or abort `fetch('/session/csrf.json')` on `about:blank`.
/// - Retries transient `status == 0` / eval-abort errors at most `MAX_CLEAN_IP_PROBE_ATTEMPTS - 1` times
///   within the settle cap (still zero `/challenge` reloads).
/// - Exits immediately on `Clean200` (`true`), `DefinitiveBlocked` (`false`), or cap exhaustion (`false`).
pub fn decide_clean_ip_settle_action(
    page_settled: bool,
    settle_ticks: u32,
    probe_result: Option<CleanIpProbeResult>,
    probe_attempts: u32,
) -> CleanIpSettleAction {
    if !page_settled && settle_ticks < MAX_CLEAN_IP_SETTLE_TICKS {
        return CleanIpSettleAction::WaitNoReload;
    }
    match probe_result {
        Some(CleanIpProbeResult::Clean200) => CleanIpSettleAction::Proceed {
            clean_ip_csrf_200_ok: true,
        },
        Some(CleanIpProbeResult::DefinitiveBlocked) => CleanIpSettleAction::Proceed {
            clean_ip_csrf_200_ok: false,
        },
        Some(CleanIpProbeResult::TransientRetry) => {
            if probe_attempts < MAX_CLEAN_IP_PROBE_ATTEMPTS
                && settle_ticks < MAX_CLEAN_IP_SETTLE_TICKS
            {
                CleanIpSettleAction::WaitNoReload
            } else {
                CleanIpSettleAction::Proceed {
                    clean_ip_csrf_200_ok: false,
                }
            }
        }
        None => CleanIpSettleAction::Proceed {
            clean_ip_csrf_200_ok: false,
        },
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForceRefreshOutcomeDecision {
    /// Brand-new unchallenged `cf_clearance` minted -> PASS.
    PassRotated,
    /// Healthy existing `cf_clearance` reused (ONLY when `!effective_force_refresh && !had_challenged`) -> PASS.
    PassExistingValid,
    /// Cookie store empty after single purge + clean origin pass (for `force_refresh`, confirmed by `/session/csrf.json` 200 without `cf-mitigated: challenge`) -> PASS (zero-loop clean IP exit).
    PassCleanIpNoCookie,
    /// Perform at most ONE purge + navigate (strictly forbidden if `stale_purged_once` is already true).
    PurgeOnceAndNavigate,
    /// Stop cleanly without looping or reloading `/challenge`.
    FailNoLoop,
}

/// Invariant 1: `force_refresh` is strictly manual-only and non-sticky.
/// Non-Manual presentations (`Silent`, `Proactive`, `Pill`, `Blocking`) MUST ALWAYS clamp to `false`.
pub fn effective_force_refresh(requested: VerifyPresentation, force_refresh: bool) -> bool {
    requested == VerifyPresentation::Manual && force_refresh
}

/// Strip ONLY stale `cf_clearance` while strictly preserving Discourse login session cookies
/// (`_t`, `_forum_session`) as well as Cloudflare bot-management cookies (`__cf_bm`, `_cfuvid`, `cf_chl_rc_*`).
pub fn strip_cf_cookies_preserving_session(raw_cookies: &str) -> String {
    raw_cookies
        .split(';')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && !s.starts_with("cf_clearance="))
        .collect::<Vec<_>>()
        .join("; ")
}

/// Pure anti-loop decision table for `/challenge` origin-pass evaluation:
/// - Invariant 2: `PurgeOnceAndNavigate` is NEVER returned when `stale_purged_once` is already true.
/// - Invariant 3: On clean IPs where Cloudflare issues no `cf_clearance` after purge, a confirmed
///   non-challenge `/session/csrf.json` 200 OK exits cleanly as `PassCleanIpNoCookie` (zero loop).
/// - Stale unchanged `cf_clearance` after purge NEVER falsely passes (`FailNoLoop`).
pub fn evaluate_force_refresh_decision(
    ticket_outcome: VerifyTicketOutcome,
    effective_force_refresh: bool,
    had_challenged_before_verify: bool,
    stale_purged_once: bool,
    clean_ip_csrf_200_ok: bool,
    _is_silent_or_proactive: bool,
) -> ForceRefreshOutcomeDecision {
    match ticket_outcome {
        VerifyTicketOutcome::Rotated => ForceRefreshOutcomeDecision::PassRotated,
        VerifyTicketOutcome::ExistingValid => {
            if effective_force_refresh || had_challenged_before_verify {
                ForceRefreshOutcomeDecision::FailNoLoop
            } else {
                ForceRefreshOutcomeDecision::PassExistingValid
            }
        }
        VerifyTicketOutcome::StaleUnchallenged404 => {
            if !stale_purged_once {
                ForceRefreshOutcomeDecision::PurgeOnceAndNavigate
            } else {
                ForceRefreshOutcomeDecision::FailNoLoop
            }
        }
        VerifyTicketOutcome::Absent => {
            if had_challenged_before_verify && !stale_purged_once {
                ForceRefreshOutcomeDecision::PurgeOnceAndNavigate
            } else if clean_ip_csrf_200_ok {
                ForceRefreshOutcomeDecision::PassCleanIpNoCookie
            } else {
                ForceRefreshOutcomeDecision::FailNoLoop
            }
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct CfClearanceAuthority {
    pub incumbent: Option<String>,
    pub last_challenged: Option<String>,
    pub updated_at_ms: u64,
    pub total_rotations: u32,
    last_verify_rotated_value: Option<String>,
    last_verify_rotated_at_ms: u64,
}

impl CfClearanceAuthority {
    pub fn from_persisted(raw_cookies: &str, saved_updated_at_ms: u64, now_ms: u64) -> Self {
        let mut auth = Self::default();
        for seg in raw_cookies.split(';') {
            let trimmed = seg.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim() == "cf_clearance" {
                    let cf = v.trim();
                    if !cf.is_empty()
                        && saved_updated_at_ms > 0
                        && now_ms.saturating_sub(saved_updated_at_ms) <= CF_COLD_SEED_MAX_AGE_MS
                    {
                        auth.incumbent = Some(cf.to_string());
                        auth.updated_at_ms = saved_updated_at_ms;
                    }
                    break;
                }
            }
        }
        auth
    }

    pub fn is_challenged(&self, value: &str) -> bool {
        let trimmed = value.trim();
        !trimmed.is_empty() && self.last_challenged.as_deref() == Some(trimmed)
    }

    pub fn has_healthy_incumbent(&self) -> bool {
        self.incumbent
            .as_deref()
            .map(|v| !v.is_empty() && self.last_challenged.as_deref() != Some(v))
            .unwrap_or(false)
    }

    pub fn age_secs(&self, now_ms: u64) -> Option<u64> {
        if self.incumbent.is_some() && self.updated_at_ms > 0 {
            Some(now_ms.saturating_sub(self.updated_at_ms) / 1000)
        } else {
            None
        }
    }

    pub fn confirm_healthy(&mut self, value: &str, now_ms: u64) {
        let trimmed = value.trim();
        if trimmed.is_empty() || self.is_challenged(trimmed) {
            return;
        }
        if self.incumbent.as_deref() != Some(trimmed) {
            self.incumbent = Some(trimmed.to_string());
            self.updated_at_ms = now_ms;
        } else if self.updated_at_ms == 0 {
            self.updated_at_ms = now_ms;
        }
    }

    /// Records a `cf_clearance` that was genuinely rotated during an active verification session
    /// (distinguished from cold-boot cookie seeding) so reactive "去验证" taps within 30s of
    /// rotation can test `/challenge` + `/session/csrf.json` without preemptively deleting the
    /// brand-new ticket and forcing a duplicate Turnstile solve.
    pub fn note_verify_rotated(&mut self, value: &str, now_ms: u64) {
        let trimmed = value.trim();
        if trimmed.is_empty() || self.is_challenged(trimmed) {
            return;
        }
        self.last_verify_rotated_value = Some(trimmed.to_string());
        self.last_verify_rotated_at_ms = now_ms;
        self.confirm_healthy(trimmed, now_ms);
    }

    pub fn is_freshly_rotated_within(&self, value: &str, max_age_ms: u64, now_ms: u64) -> bool {
        let trimmed = value.trim();
        if trimmed.is_empty() || self.is_challenged(trimmed) {
            return false;
        }
        let Some(ref rotated) = self.last_verify_rotated_value else {
            return false;
        };
        if trimmed != rotated || self.last_verify_rotated_at_ms == 0 {
            return false;
        }
        now_ms.saturating_sub(self.last_verify_rotated_at_ms) <= max_age_ms
    }

    pub fn fresh_verify_rotated_age_secs(&self, now_ms: u64) -> Option<u64> {
        let rotated = self.last_verify_rotated_value.as_deref()?.trim();
        if rotated.is_empty() || self.last_verify_rotated_at_ms == 0 || self.is_challenged(rotated) {
            return None;
        }
        Some(now_ms.saturating_sub(self.last_verify_rotated_at_ms) / 1000)
    }

    pub fn select_rotated_verify_candidate<'a>(
        &self,
        observed_cfs: &'a [String],
        baseline_cfs: &std::collections::HashSet<String>,
        failed_cfs: &std::collections::HashSet<String>,
    ) -> Option<&'a str> {
        observed_cfs
            .iter()
            .map(|s| s.trim())
            .filter(|s| {
                !s.is_empty()
                    && !baseline_cfs.contains(*s)
                    && !failed_cfs.contains(*s)
                    && !self.is_challenged(s)
            })
            .last()
    }

    pub fn note_challenged(&mut self, carried_value: Option<&str>) {
        let target = carried_value
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| self.incumbent.clone());
        if let Some(dead) = target {
            if self.incumbent.as_deref() == Some(dead.as_str()) {
                self.incumbent = None;
            }
            if self.last_verify_rotated_value.as_deref() == Some(dead.as_str()) {
                self.last_verify_rotated_value = None;
                self.last_verify_rotated_at_ms = 0;
            }
            self.last_challenged = Some(dead);
        }
    }

    pub fn reset(&mut self) {
        self.incumbent = None;
        self.last_challenged = None;
        self.updated_at_ms = 0;
        self.last_verify_rotated_value = None;
        self.last_verify_rotated_at_ms = 0;
    }

    pub fn mark_rotation_open(&mut self) {
        self.updated_at_ms = 0;
        self.last_challenged = None;
    }

    /// Evaluates whether `/challenge` actually produced a valid clearance or merely hit an unchallenged
    /// Discourse 404 while still carrying a falsified `cf_clearance` (preventing false clearance whitewashing).
    pub fn evaluate_verify_outcome(
        &self,
        baseline_cfs: &std::collections::HashSet<String>,
        current_cfs: &[String],
        previous_was_challenged: bool,
        saw_origin_pass: bool,
    ) -> VerifyTicketOutcome {
        let clean_current: Vec<&str> = current_cfs
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if clean_current.is_empty() {
            return VerifyTicketOutcome::Absent;
        }
        let has_fresh = clean_current
            .iter()
            .any(|c| !baseline_cfs.contains(*c) && !self.is_challenged(c));
        if has_fresh {
            return VerifyTicketOutcome::Rotated;
        }
        let any_unchallenged = clean_current.iter().any(|c| !self.is_challenged(c));
        if previous_was_challenged || !any_unchallenged {
            VerifyTicketOutcome::StaleUnchallenged404
        } else if saw_origin_pass {
            VerifyTicketOutcome::ExistingValid
        } else {
            VerifyTicketOutcome::Absent
        }
    }

    /// `candidates` is `Vec<(value, host_only)>`. Canonical Cloudflare `cf_clearance` has `host_only == false` (`Domain=.linux.do`).
    pub fn select_winner(
        &mut self,
        candidates: &[(String, bool)],
        verified: bool,
        now_ms: u64,
    ) -> Option<String> {
        let valid: Vec<&(String, bool)> = candidates
            .iter()
            .filter(|(v, _)| {
                let t = v.trim();
                !t.is_empty() && !self.is_challenged(t)
            })
            .collect();

        if verified {
            // Right after user passes `/challenge` / login, prefer a newly rotated `.linux.do` ticket over the old incumbent.
            let rotated_domain = valid.iter().rev().find(|(v, host_only)| {
                !*host_only && self.incumbent.as_deref() != Some(v.as_str())
            });
            let any_domain = valid.iter().rev().find(|(_, host_only)| !*host_only);
            let chosen = rotated_domain
                .or(any_domain)
                .or_else(|| valid.last())
                .map(|(v, _)| v.clone());
            if let Some(ref win) = chosen {
                if self.incumbent.as_deref() != Some(win.as_str()) {
                    self.total_rotations = self.total_rotations.saturating_add(1);
                }
                self.incumbent = Some(win.clone());
                self.last_challenged = None;
                self.updated_at_ms = now_ms;
                return chosen;
            }
        }

        // Sticky incumbent rule: if incumbent is healthy, not approaching natural rotation age,
        // and still present in browser cookies, keep it regardless of WebKit/WebView2 enumeration order.
        if let Some(ref inc) = self.incumbent {
            let within_sticky_ttl = self.updated_at_ms == 0
                || now_ms.saturating_sub(self.updated_at_ms) < CF_NATURAL_ROTATION_AGE_MS;
            if within_sticky_ttl && !self.is_challenged(inc) {
                if valid.iter().any(|(v, _)| v == inc) {
                    if self.updated_at_ms == 0 {
                        self.updated_at_ms = now_ms;
                    }
                    return Some(inc.clone());
                }
            }
        }

        // Rotation window open: adopt canonical `.linux.do` (`host_only == false`) candidate first.
        let natural = valid
            .iter()
            .rev()
            .find(|(_, host_only)| !*host_only)
            .or_else(|| valid.last())
            .map(|(v, _)| v.clone());
        if let Some(ref win) = natural {
            if self.incumbent.as_deref() != Some(win.as_str()) {
                self.total_rotations = self.total_rotations.saturating_add(1);
            }
            self.incumbent = Some(win.clone());
            self.updated_at_ms = now_ms;
            return natural;
        }

        // Transient empty read protection: if browser returned 0 cf_clearance cookies transiently while incumbent is fresh & healthy.
        if candidates.is_empty() {
            if let Some(ref inc) = self.incumbent {
                if !self.is_challenged(inc)
                    && self.updated_at_ms > 0
                    && now_ms.saturating_sub(self.updated_at_ms) <= CF_COLD_SEED_MAX_AGE_MS
                {
                    return Some(inc.clone());
                }
            }
        }

        None
    }

    pub fn should_seed_cold_start(
        &self,
        saved_cf: &str,
        saved_updated_at_ms: u64,
        browser_has_cf: bool,
        now_ms: u64,
    ) -> bool {
        if browser_has_cf {
            return false;
        }
        let clean = saved_cf.trim();
        if clean.is_empty() || self.is_challenged(clean) {
            return false;
        }
        saved_updated_at_ms > 0
            && now_ms.saturating_sub(saved_updated_at_ms) <= CF_COLD_SEED_MAX_AGE_MS
    }
}

// ============================================================================
// 2. Single-Flight VerifyCoordinator with Monotonic Escalation & Circuit Breaker
// ============================================================================

/// Monotonic UI intrusiveness level for a Cloudflare verification round.
/// `Silent(0) < Pill(1) < Proactive(2) < Blocking(3) < Manual(4)` — concurrent callers joining the same round
/// atomically take `max(current, requested)`, never downgrading, and waking the leader immediately.
pub const VERIFY_PILL_DELAY_MS: u64 = 2_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum VerifyPresentation {
    /// Background / hidden-window prewarm: never displays any UI; aborting never counts as failure.
    Silent = 0,
    /// Non-intrusive delayed corner progress pill (shown after 2s if hidden check still running; click opens panel).
    Pill = 1,
    /// Background check while the app is visible. A pending challenge is surfaced in the main window.
    Proactive = 2,
    /// Foreground user-waiting request: starts hidden on `/challenge`; if invisible JS passes -> 0 UI;
    /// >2s -> gentle corner Pill; if Turnstile triggers `interactiveBegin` -> promotes straight to panel on the SAME page!
    Blocking = 3,
    /// User explicitly clicked 「安全验证」: bypasses all cooldowns and displays the native sheet immediately.
    Manual = 4,
}

impl VerifyPresentation {
    pub fn from_u8(v: u8) -> Self {
        match v {
            0 => Self::Silent,
            1 => Self::Pill,
            2 => Self::Proactive,
            3 => Self::Blocking,
            _ => Self::Manual,
        }
    }

    pub fn allows_pill_ui(self) -> bool {
        matches!(self, Self::Pill | Self::Blocking)
    }

    pub fn allows_panel_ui(self) -> bool {
        self >= Self::Blocking
    }

    pub fn allows_ui(self) -> bool {
        self.allows_panel_ui()
    }
}

// ============================================================================
// 1b. Adaptive Two-Stage CF 429 Challenge Classifier
// ============================================================================

#[derive(Debug, Default)]
pub struct Cf429AdaptiveClassifier {
    operation: Option<u64>,
    until: Option<Instant>,
    consecutive_hits: u32,
}

impl Cf429AdaptiveClassifier {
    const FIRST_BACKOFF: Duration = Duration::from_secs(30);
    const REPEAT_BACKOFF: Duration = Duration::from_secs(60);

    #[cfg(test)]
    pub fn backoff_until(&mut self, now: Instant) -> Instant {
        self.for_operation(now, Some(0), true)
    }

    pub fn for_operation(&mut self, now: Instant, operation: Option<u64>, manual: bool) -> Instant {
        if let Some(until) = self.until.filter(|until| *until > now) {
            return until;
        }
        let repeat = manual && operation.is_some() && operation == self.operation;
        self.operation = operation;
        if !repeat { self.consecutive_hits = 0; }
        let wait = if repeat { Self::REPEAT_BACKOFF } else { Self::FIRST_BACKOFF };
        let until = now + wait;
        self.until = Some(until);
        self.consecutive_hits = self.consecutive_hits.saturating_add(1);
        until
    }

    pub fn confirm(&mut self, operation: Option<u64>, now: Instant) -> bool {
        self.confirm_read(operation, now, false)
    }

    pub fn confirm_read(&mut self, operation: Option<u64>, now: Instant, explicit_retry: bool) -> bool {
        if self.operation.is_some() && self.operation != operation { return false; }
        if self.until.is_some_and(|until| now < until)
            && !(explicit_retry && operation.is_some() && self.operation == operation) {
            return false;
        }
        self.reset();
        true
    }

    #[cfg(test)]
    pub fn note_healthy_2xx(&mut self) {
        self.reset();
    }

    pub fn consecutive_hits(&self) -> u32 {
        self.consecutive_hits
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RotatedXhrProbeOutcome {
    ConfirmedPass,
    AdoptRotatedUnderRateLimit,
    TransientAbortRetryable,
    RejectMarkChallenged,
    RejectDoNotRepoll,
}

/// Evaluates same-origin `/session/csrf.json` XHR probe outcome for a rotated `cf_clearance` candidate
/// (100% isomorphic with Android `ManualForceRefreshPolicy::evaluateRotatedXhrProbe`):
/// - `200..=299` without challenge -> `ConfirmedPass`;
/// - `0` (navigation/network abort) -> `TransientAbortRetryable`;
/// - `429` (rate limit, even with `cf-mitigated: challenge`):
///   - first hit (`transient_retry_count < max_transient_retries`) -> `TransientAbortRetryable`;
///   - after retry when `candidate_rotated && candidate_post_challenge_navs >= 1` -> `AdoptRotatedUnderRateLimit` (NEVER blacklist!);
///   - otherwise -> `RejectDoNotRepoll` (NEVER `RejectMarkChallenged`!);
/// - `500..=599`: retry once, then `RejectDoNotRepoll` (NEVER `RejectMarkChallenged`!);
/// - `403` (or non-429/non-5xx challenge) -> `RejectMarkChallenged`.
pub fn evaluate_rotated_xhr_probe(
    status: u16,
    challenged: bool,
    candidate_rotated: bool,
    candidate_post_challenge_navs: u32,
    transient_retry_count: u32,
    max_transient_retries: u32,
) -> RotatedXhrProbeOutcome {
    if (200..300).contains(&status) && !challenged {
        RotatedXhrProbeOutcome::ConfirmedPass
    } else if status == 0 {
        RotatedXhrProbeOutcome::TransientAbortRetryable
    } else if status == 429 {
        if transient_retry_count < max_transient_retries {
            RotatedXhrProbeOutcome::TransientAbortRetryable
        } else if candidate_rotated && candidate_post_challenge_navs >= 1 {
            RotatedXhrProbeOutcome::AdoptRotatedUnderRateLimit
        } else {
            RotatedXhrProbeOutcome::RejectDoNotRepoll
        }
    } else if (500..600).contains(&status) {
        if transient_retry_count < max_transient_retries {
            RotatedXhrProbeOutcome::TransientAbortRetryable
        } else {
            RotatedXhrProbeOutcome::RejectDoNotRepoll
        }
    } else if status == 403 || challenged {
        RotatedXhrProbeOutcome::RejectMarkChallenged
    } else {
        RotatedXhrProbeOutcome::RejectDoNotRepoll
    }
}

/// Holds the post-Turnstile confirmation mask across macOS/Windows/Linux when `/challenge`
/// re-renders a secondary challenge page after Turnstile form submission (`post_challenge_navs >= 1`)
/// while the WebView cookie store flushes the rotated `cf_clearance` or `/session/csrf.json` XHR settles.
pub fn should_hold_post_challenge_confirm_mask(
    post_challenge_navs: u32,
    elapsed_since_nav_ms: u64,
    document_ready: bool,
    elapsed_since_doc_ready_ms: u64,
    has_unfailed_rotated_candidate: bool,
) -> bool {
    if post_challenge_navs < 1 {
        return false;
    }
    if elapsed_since_nav_ms >= 4_500 {
        return false;
    }
    if !document_ready {
        return true;
    }
    if elapsed_since_doc_ready_ms < 650 {
        return true;
    }
    has_unfailed_rotated_candidate
}

/// Returns `(should_continue_waiting, should_clear_expected_nonce)` for in-window navigation
/// transitions (`navigate("https://linux.do/challenge")` or `navigate("https://linux.do/")`).
/// Crucially, this MUST NOT be bypassed when `native_origin_404` is true, because on Windows
/// WebView2 and Linux WebKitGTK `status.origin404` is read from the still-mounted old `/challenge`
/// 404 DOM until the new navigation commits.
pub fn evaluate_leaving_nonce_guard(
    expected_nonce: &str,
    observed_leaving_nonce: Option<&str>,
    probe_present: bool,
    elapsed_ms: u64,
    max_hold_ms: u64,
) -> (bool, bool) {
    if expected_nonce.is_empty() || elapsed_ms >= max_hold_ms {
        return (false, true);
    }
    let cur = observed_leaving_nonce.unwrap_or("");
    if !cur.is_empty() && cur == expected_nonce {
        (true, false)
    } else if probe_present {
        (false, true)
    } else {
        (false, false)
    }
}

#[derive(Debug, Clone, Default)]
pub struct DiscourseRtBootstrapState {
    pub last_attempt_at_ms: u64,
    pub last_success_at_ms: u64,
    pub last_success_token: String,
    pub failure_streak: u32,
    pub force_fresh_plugin: bool,
    pub last_matched_plugin_url: Option<String>,
}

impl DiscourseRtBootstrapState {
    pub const SUCCESS_TTL_MS: u64 = 6 * 3600 * 1000;
    pub const FORCE_RECOVER_MIN_AGE_MS: u64 = 5 * 60 * 1000;
    pub const MIN_ATTEMPT_SPACING_MS: u64 = 3_000;
    pub const BASE_FAILURE_COOLDOWN_MS: u64 = 45_000;
    pub const MAX_FAILURE_COOLDOWN_MS: u64 = 15 * 60 * 1000;

    pub fn effective_failure_cooldown_ms(&self) -> u64 {
        if self.failure_streak == 0 {
            return 0;
        }
        let shift = (self.failure_streak - 1).min(5);
        (Self::BASE_FAILURE_COOLDOWN_MS << shift).min(Self::MAX_FAILURE_COOLDOWN_MS)
    }

    pub fn should_run(
        &mut self,
        now_ms: u64,
        is_authorized: bool,
        current_token: Option<&str>,
        has_rt_cookie: bool,
        force: bool,
    ) -> bool {
        let clean_token = current_token.map(|s| s.trim()).unwrap_or("");
        if !is_authorized || clean_token.is_empty() || clean_token == "demo_session_token" {
            return false;
        }
        let token_changed =
            !self.last_success_token.is_empty() && self.last_success_token != clean_token;
        if token_changed {
            self.last_success_at_ms = 0;
            self.failure_streak = 0;
        }
        if force {
            if !has_rt_cookie
                || token_changed
                || self.failure_streak > 0
                || self.last_success_at_ms == 0
            {
                return true;
            }
            return now_ms.saturating_sub(self.last_success_at_ms) >= Self::FORCE_RECOVER_MIN_AGE_MS;
        }
        if self.last_attempt_at_ms > 0
            && now_ms.saturating_sub(self.last_attempt_at_ms) < Self::MIN_ATTEMPT_SPACING_MS
        {
            return false;
        }
        if self.failure_streak > 0
            && self.last_attempt_at_ms > 0
            && now_ms.saturating_sub(self.last_attempt_at_ms) < self.effective_failure_cooldown_ms()
        {
            return false;
        }
        if !has_rt_cookie {
            return true;
        }
        if self.last_success_at_ms == 0 {
            self.last_success_at_ms = now_ms;
            self.last_success_token = clean_token.to_string();
            return false;
        }
        now_ms.saturating_sub(self.last_success_at_ms) >= Self::SUCCESS_TTL_MS
    }

    pub fn record_outcome(
        &mut self,
        ok: bool,
        status: Option<u16>,
        phase: Option<&str>,
        plugin_url: Option<&str>,
        current_token: Option<&str>,
        now_ms: u64,
    ) {
        self.last_attempt_at_ms = now_ms;
        if ok {
            self.failure_streak = 0;
            self.force_fresh_plugin = false;
            self.last_success_at_ms = now_ms;
            self.last_success_token = current_token.map(|s| s.trim()).unwrap_or("").to_string();
            if let Some(u) = plugin_url.map(|s| s.trim()).filter(|s| !s.is_empty()) {
                self.last_matched_plugin_url = Some(u.to_string());
            }
        } else {
            self.failure_streak = (self.failure_streak + 1).min(10);
            if status == Some(404)
                || matches!(
                    phase,
                    Some("discover" | "html_discover" | "plugin_fetch")
                )
            {
                self.force_fresh_plugin = true;
                self.last_matched_plugin_url = None;
            }
        }
    }

    pub fn reset(&mut self) {
        self.last_attempt_at_ms = 0;
        self.last_success_at_ms = 0;
        self.last_success_token.clear();
        self.failure_streak = 0;
        self.force_fresh_plugin = false;
    }
}

// ============================================================================
// 1c. P1 Primitives: CallDeadline (CF-Pauseable), CsrfFailureCooldown,
//     Logout Exemption & Idle Near-Expiry Silent Refresh Policy
// ============================================================================

pub const CF_NEAR_EXPIRY_SILENT_REFRESH_SECS: u64 = 10 * 3600 + 1800; // 10.5 hours
pub const CSRF_FAILURE_COOLDOWN_SECS: u64 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BridgeTimeoutSpec {
    pub fetch_timeout_ms: u64,
    pub csrf_timeout_ms: u64,
    pub retry_fetch_timeout_ms: u64,
    pub js_hard_cap_ms: u64,
    pub rust_ipc_timeout_secs: u64,
}

// Creating a post is user initiated and cannot be replayed on a lost response.
pub const POST_CREATION_TIMEOUTS: BridgeTimeoutSpec = BridgeTimeoutSpec {
    fetch_timeout_ms: 25_000,
    csrf_timeout_ms: 8_000,
    retry_fetch_timeout_ms: 0,
    js_hard_cap_ms: 34_000,
    rust_ipc_timeout_secs: 40,
};

/// Authoritative timeout budget matrix across JS `fetch()` / `AbortSignal`, JS outer hard-cap,
/// and Rust `native_call("evaluate", ..., timeout_secs)`.
/// Invariant: `rust_ipc_timeout_secs * 1000 >= js_hard_cap_ms + 5_000` across ALL lanes!
pub fn compute_bridge_timeouts(
    is_read: bool,
    is_background: bool,
    is_timings: bool,
) -> BridgeTimeoutSpec {
    if is_timings {
        return BridgeTimeoutSpec {
            fetch_timeout_ms: 6_000,
            csrf_timeout_ms: 5_000,
            retry_fetch_timeout_ms: 5_000,
            js_hard_cap_ms: 12_000,
            rust_ipc_timeout_secs: 18,
        };
    }
    match (is_read, is_background) {
        (true, true) => BridgeTimeoutSpec {
            fetch_timeout_ms: 9_000,
            csrf_timeout_ms: 0,
            retry_fetch_timeout_ms: 7_000,
            js_hard_cap_ms: 11_000,
            rust_ipc_timeout_secs: 17,
        },
        (false, true) => BridgeTimeoutSpec {
            fetch_timeout_ms: 10_000,
            csrf_timeout_ms: 6_000,
            retry_fetch_timeout_ms: 8_000,
            js_hard_cap_ms: 17_000,
            rust_ipc_timeout_secs: 23,
        },
        (true, false) => BridgeTimeoutSpec {
            fetch_timeout_ms: 12_000,
            csrf_timeout_ms: 0,
            retry_fetch_timeout_ms: 10_000,
            js_hard_cap_ms: 22_000,
            rust_ipc_timeout_secs: 28,
        },
        (false, false) => BridgeTimeoutSpec {
            fetch_timeout_ms: 15_000,
            csrf_timeout_ms: 8_000,
            retry_fetch_timeout_ms: 12_000,
            js_hard_cap_ms: 30_000,
            rust_ipc_timeout_secs: 36,
        },
    }
}

pub const BG_READ_WAVE_DEDUP_WINDOW: Duration = Duration::from_secs(5);
pub const BG_WRITE_ESCALATE_THRESHOLD: u32 = 2;
pub const BG_READ_WAVE_ESCALATE_THRESHOLD: u32 = 3;

/// Tracks background Cloudflare challenge hits separately for reads vs writes (aligned with Android `BackgroundChallengeTracker`):
/// - Concurrent background GETs within a 5s window count as a single `read_wave` (`>= 3` waves escalate).
/// - Background mutations (`PUT /notifications/mark-read.json`, `POST /drafts.json`)
///   increment `consecutive_write_hits` (`>= 2` hits escalate).
/// - Critically, a foreground `GET 2xx` ONLY resets `read_waves`; it MUST NOT reset `consecutive_write_hits`,
///   preventing an infinite oscillation loop when Cloudflare allows GETs while rejecting stale IP-bound `cf_clearance` on writes!
#[derive(Debug, Clone, Default)]
pub struct BackgroundChallengeTracker {
    read_waves: u32,
    last_read_wave_at: Option<Instant>,
    consecutive_write_hits: u32,
}

impl BackgroundChallengeTracker {
    /// Records a background CF challenge and returns `true` when silent/proactive verification should trigger.
    pub fn note_background_challenge(&mut self, is_write: bool, now: Instant) -> bool {
        self.note_background_challenge_with_health(is_write, true, now)
    }

    /// Context-aware variant: when no healthy `cf_clearance` incumbent exists (`has_healthy_incumbent == false`),
    /// the very 1st background write challenge (`POST /drafts.json`) escalates immediately
    /// instead of waiting for a 2nd hit.
    pub fn note_background_challenge_with_health(
        &mut self,
        is_write: bool,
        has_healthy_incumbent: bool,
        now: Instant,
    ) -> bool {
        if is_write {
            self.consecutive_write_hits = self.consecutive_write_hits.saturating_add(1);
        } else {
            let is_new_wave = self
                .last_read_wave_at
                .map(|prev| now.saturating_duration_since(prev) >= BG_READ_WAVE_DEDUP_WINDOW)
                .unwrap_or(true);
            if is_new_wave {
                self.last_read_wave_at = Some(now);
                self.read_waves = self.read_waves.saturating_add(1);
            }
        }
        let write_threshold = if has_healthy_incumbent {
            BG_WRITE_ESCALATE_THRESHOLD
        } else {
            1
        };
        let read_threshold = if has_healthy_incumbent {
            BG_READ_WAVE_ESCALATE_THRESHOLD
        } else {
            2
        };
        self.consecutive_write_hits >= write_threshold || self.read_waves >= read_threshold
    }

    pub fn note_healthy_response(&mut self, is_write: bool) {
        if is_write {
            self.consecutive_write_hits = 0;
        } else {
            self.read_waves = 0;
            self.last_read_wave_at = None;
        }
    }

    pub fn has_unresolved_write_challenges(&self) -> bool {
        self.consecutive_write_hits > 0
    }

    pub fn consecutive_write_hits(&self) -> u32 {
        self.consecutive_write_hits
    }

    pub fn read_waves(&self) -> u32 {
        self.read_waves
    }

    pub fn reset(&mut self) {
        self.read_waves = 0;
        self.last_read_wave_at = None;
        self.consecutive_write_hits = 0;
    }
}

/// End-to-end logical call deadline across queue wait, retries, and body read.
/// Supports `pause()` / `resume()` while user interacts with Cloudflare Turnstile
/// so manual verification never causes the waiting request to expire prematurely.
#[derive(Debug, Clone)]
pub struct CallDeadline {
    budget: Duration,
    started_at: Instant,
    paused_at: Option<Instant>,
    paused_total: Duration,
}

impl CallDeadline {
    pub fn new(budget: Duration, now: Instant) -> Self {
        Self {
            budget,
            started_at: now,
            paused_at: None,
            paused_total: Duration::ZERO,
        }
    }

    pub fn for_request(idempotent: bool, is_background: bool, now: Instant) -> Self {
        let secs = match (idempotent, is_background) {
            (true, true) => 20,
            (false, true) => 26,
            (true, false) => 34,
            (false, false) => 42,
        };
        Self::new(Duration::from_secs(secs), now)
    }

    pub fn pause(&mut self, now: Instant) {
        if self.paused_at.is_none() {
            self.paused_at = Some(now);
        }
    }

    pub fn resume(&mut self, now: Instant) {
        if let Some(p) = self.paused_at.take() {
            self.paused_total = self.paused_total.saturating_add(now.saturating_duration_since(p));
        }
    }

    pub fn elapsed_active(&self, now: Instant) -> Duration {
        let wall = now.saturating_duration_since(self.started_at);
        let current_pause = self
            .paused_at
            .map(|p| now.saturating_duration_since(p))
            .unwrap_or(Duration::ZERO);
        wall.saturating_sub(self.paused_total.saturating_add(current_pause))
    }

    pub fn remaining_ms(&self, now: Instant) -> u64 {
        self.budget
            .saturating_sub(self.elapsed_active(now))
            .as_millis() as u64
    }

    pub fn is_expired(&self, now: Instant) -> bool {
        self.elapsed_active(now) >= self.budget
    }
}

/// 30s cooldown on `/session/csrf.json` failures to prevent CSRF storming during 403/429 windows.
#[derive(Debug, Clone, Default)]
pub struct CsrfFailureCooldown {
    until: Option<Instant>,
}

impl CsrfFailureCooldown {
    pub fn record_failure(&mut self, now: Instant) {
        self.until = Some(now + Duration::from_secs(CSRF_FAILURE_COOLDOWN_SECS));
    }

    pub fn is_in_cooldown(&self, now: Instant) -> bool {
        self.until.map(|u| now < u).unwrap_or(false)
    }

    pub fn clear(&mut self) {
        self.until = None;
    }
}

/// Logout (`DELETE /session/...`) and ephemeral key self-revocation (`POST /user-api-key/revoke`)
/// must NEVER trigger 401/403 session self-heal loops on the current user session.
pub fn is_logout_exempt_from_session_recovery(method: &str, url: &str) -> bool {
    let lower_url = url.to_ascii_lowercase();
    (method.eq_ignore_ascii_case("DELETE") && lower_url.contains("/session/"))
        || (method.eq_ignore_ascii_case("POST") && lower_url.contains("/user-api-key/revoke"))
}

/// Zero-resident idle near-expiry silent refresh:
/// Triggers only when incumbent clearance age >= 10.5h, no foreground requests are active, and not verifying.
pub fn should_trigger_near_expiry_silent_refresh(
    incumbent_age_secs: Option<u64>,
    active_fg_requests: usize,
    is_verifying: bool,
) -> bool {
    if active_fg_requests > 0 || is_verifying {
        return false;
    }
    incumbent_age_secs
        .map(|age| age >= CF_NEAR_EXPIRY_SILENT_REFRESH_SECS)
        .unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifyOutcome {
    pub passed: bool,
    pub round: u64,
    pub ineffective_blocked: bool,
    pub cooldown_remain_ms: u64,
}

#[derive(Debug, Clone, Default)]
pub struct VerifyHealthSnapshot {
    pub active: bool,
    pub round: u64,
    pub pending_connection_round: Option<u64>,
    pub consecutive_failures: u32,
    pub ineffective_strikes: u32,
    pub cooldown_remain_ms: u64,
    pub cooldown_is_ineffective: bool,
    pub silent_backoff_remain_ms: u64,
    pub user_dismissed_remain_ms: u64,
    pub unresolved_write_challenge: bool,
    pub last_passed_age_secs: Option<u64>,
}

struct ActiveVerifyFlight {
    round: u64,
    presentation: Arc<AtomicU8>,
    escalate_notify: Arc<Notify>,
    tx: watch::Sender<Option<VerifyOutcome>>,
}

#[derive(Clone, Copy, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationTimeline {
    pub round: u64,
    pub panel_shown: bool,
    pub web_passed_at_ms: Option<u64>,
    pub panel_closed_at_ms: Option<u64>,
    pub connection_ready_at_ms: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct PendingForumConnection {
    pub timeline: VerificationTimeline,
    pub target: crate::forum_recovery::ForumReadTarget,
}

pub enum VerifyJoin {
    AwaitingConnection { round: u64 },
    Leader {
        reconnect: Option<PendingForumConnection>,
        round: u64,
        presentation: Arc<AtomicU8>,
        escalate_notify: Arc<Notify>,
    },
    Follower {
        round: u64,
        rx: watch::Receiver<Option<VerifyOutcome>>,
    },
    RecentPass {
        round: u64,
    },
    BlockedByCooldown {
        remain_ms: u64,
        ineffective: bool,
    },
}

#[derive(Default)]
pub struct VerifyCoordinator {
    pending_connection: Option<PendingForumConnection>,
    round: u64,
    active: Option<ActiveVerifyFlight>,
    consecutive_failures: u32,
    failure_counted_round: Option<u64>,
    ineffective_strikes: u32,
    unresolved_write_challenge: bool,
    cooldown_until: Option<Instant>,
    cooldown_is_ineffective: bool,
    silent_backoff_until: Option<Instant>,
    user_dismissed_until: Option<Instant>,
    user_dismissed_net_sig: String,
    last_passed_round: u64,
    last_passed_at: Option<Instant>,
}

impl VerifyCoordinator {
    pub fn is_active(&self) -> bool {
        self.active.is_some()
    }

    pub fn pending_connection(&self) -> Option<VerificationTimeline> {
        self.pending_connection.as_ref().map(|p| p.timeline)
    }

    pub fn pending_forum_read(&self) -> Option<PendingForumConnection> {
        self.pending_connection.clone()
    }

    pub fn defer_connection(&mut self, pending: PendingForumConnection) {
        if self.active.as_ref().is_some_and(|flight| flight.round == pending.timeline.round) {
            self.pending_connection = Some(pending);
            self.last_passed_at = None;
        }
    }

    pub fn finish_pending_connection(&mut self, round: u64, now: Instant) -> bool {
        if self.active.is_some() || self.pending_connection().map(|t| t.round) != Some(round) {
            return false;
        }
        self.record_pass(round, now);
        true
    }

    fn record_pass(&mut self, round: u64, now: Instant) {
        self.pending_connection = None;
        self.clear_user_dismiss();
        self.consecutive_failures = 0;
        self.failure_counted_round = None;
        self.cooldown_until = None;
        self.cooldown_is_ineffective = false;
        self.silent_backoff_until = None;
        self.last_passed_round = round;
        self.last_passed_at = Some(now);
    }

    pub fn current_round(&self) -> u64 {
        self.round
    }

    pub fn last_passed_round(&self) -> u64 {
        self.last_passed_round
    }

    pub fn note_write_challenge(&mut self) {
        self.unresolved_write_challenge = true;
    }

    pub fn has_unresolved_write_challenge(&self) -> bool {
        self.unresolved_write_challenge
    }

    pub fn record_user_dismiss(&mut self, net_sig: &str, now: Instant) -> u64 {
        let until = now + Duration::from_secs(VERIFY_USER_DISMISS_SNOOZE_SECS);
        self.user_dismissed_until = Some(until);
        self.user_dismissed_net_sig = net_sig.to_string();
        VERIFY_USER_DISMISS_SNOOZE_SECS * 1000
    }

    pub fn clear_user_dismiss(&mut self) {
        self.user_dismissed_until = None;
        self.user_dismissed_net_sig.clear();
    }

    pub fn is_user_dismiss_snoozed(&mut self, current_net_sig: &str, now: Instant) -> Option<u64> {
        let until = self.user_dismissed_until?;
        let sig_changed = !self.user_dismissed_net_sig.is_empty()
            && !current_net_sig.is_empty()
            && self.user_dismissed_net_sig != current_net_sig;
        if now >= until || sig_changed {
            self.clear_user_dismiss();
            return None;
        }
        let remain_ms = until.saturating_duration_since(now).as_millis() as u64;
        if remain_ms > 0 {
            Some(remain_ms)
        } else {
            self.clear_user_dismiss();
            None
        }
    }

    pub fn join_or_start(
        &mut self,
        requested: VerifyPresentation,
        now: Instant,
        is_post_pass_replay: bool,
    ) -> VerifyJoin {
        self.join_or_start_with_context(requested, now, is_post_pass_replay, false, "")
    }

    pub fn join_or_start_with_context(
        &mut self,
        requested: VerifyPresentation,
        now: Instant,
        is_post_pass_replay: bool,
        bypass_user_dismiss: bool,
        current_net_sig: &str,
    ) -> VerifyJoin {
        if requested == VerifyPresentation::Manual {
            self.clear_user_dismiss();
        } else if !bypass_user_dismiss {
            if let Some(remain_ms) = self.is_user_dismiss_snoozed(current_net_sig, now) {
                return VerifyJoin::BlockedByCooldown {
                    remain_ms,
                    ineffective: false,
                };
            }
        }

        // 1. If a verification round is already running, coalesce into it & escalate presentation monotonically!
        if let Some(ref flight) = self.active {
            let prev = flight.presentation.fetch_max(requested as u8, Ordering::SeqCst);
            if (requested as u8) > prev {
                flight.escalate_notify.notify_waiters();
            }
            return VerifyJoin::Follower {
                round: flight.round,
                rx: flight.tx.subscribe(),
            };
        }

        if let Some(timeline) = self.pending_connection() {
            if requested != VerifyPresentation::Manual {
                return VerifyJoin::AwaitingConnection { round: timeline.round };
            }
        }

        // Expire stale cooldowns cleanly.
        if let Some(until) = self.cooldown_until {
            if now >= until {
                self.cooldown_until = None;
                self.cooldown_is_ineffective = false;
                self.consecutive_failures = 0;
                self.failure_counted_round = None;
                self.ineffective_strikes = 0;
            }
        }
        if let Some(until) = self.silent_backoff_until {
            if now >= until {
                self.silent_backoff_until = None;
            }
        }

        // 2. Manual user click ALWAYS bypasses auto-cooldowns and recent-pass coalescing.
        if requested != VerifyPresentation::Manual {
            if let Some(until) = self.cooldown_until {
                let remain_ms = until.saturating_duration_since(now).as_millis() as u64;
                if remain_ms > 0 {
                    return VerifyJoin::BlockedByCooldown {
                        remain_ms,
                        ineffective: self.cooldown_is_ineffective,
                    };
                }
            }
            if matches!(requested, VerifyPresentation::Silent | VerifyPresentation::Proactive) {
                if let Some(until) = self.silent_backoff_until {
                    let remain_ms = until.saturating_duration_since(now).as_millis() as u64;
                    if remain_ms > 0 {
                        return VerifyJoin::BlockedByCooldown {
                            remain_ms,
                            ineffective: false,
                        };
                    }
                }
            }
            if !is_post_pass_replay {
                if let Some(passed_at) = self.last_passed_at {
                    if now.saturating_duration_since(passed_at)
                        <= Duration::from_secs(VERIFY_RECENT_PASS_COALESCE_SECS)
                    {
                        return VerifyJoin::RecentPass {
                            round: self.last_passed_round,
                        };
                    }
                }
            }
        }

        // 3. Start a new authoritative round as the single leader.
        if self.pending_connection.is_none() {
            self.round = self.round.saturating_add(1);
        }
        let round = self.round;
        let presentation = Arc::new(AtomicU8::new(requested as u8));
        let escalate_notify = Arc::new(Notify::new());
        let (tx, _rx) = watch::channel(None);

        self.active = Some(ActiveVerifyFlight {
            round,
            presentation: Arc::clone(&presentation),
            escalate_notify: Arc::clone(&escalate_notify),
            tx,
        });

        VerifyJoin::Leader {
            reconnect: self.pending_connection.clone(),
            round,
            presentation,
            escalate_notify,
        }
    }

    pub fn finish_flight(
        &mut self,
        round: u64,
        passed: bool,
        abandoned: bool,
        final_presentation: VerifyPresentation,
        now: Instant,
    ) -> VerifyOutcome {
        let flight = match self.active.as_ref() {
            Some(f) if f.round == round => self.active.take(),
            _ => return VerifyOutcome { passed: false, round, ineffective_blocked: false, cooldown_remain_ms: 0 },
        };

        if passed {
            self.record_pass(round, now);
        } else if !abandoned {
            if matches!(
                final_presentation,
                VerifyPresentation::Silent | VerifyPresentation::Proactive
            ) {
                // Silent/Proactive background probe hit interactive challenge: do NOT count as a user failure,
                // only apply a gentle silent backoff so background polls never spin `/challenge`.
                self.silent_backoff_until = Some(now + Duration::from_secs(VERIFY_SILENT_BACKOFF_SECS));
            } else {
                self.record_round_failure_locked(Some(round), now);
            }
        }

        let cooldown_remain_ms = self
            .cooldown_until
            .and_then(|u| u.checked_duration_since(now))
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let outcome = VerifyOutcome {
            passed,
            round,
            ineffective_blocked: self.cooldown_is_ineffective && cooldown_remain_ms > 0,
            cooldown_remain_ms,
        };

        if let Some(f) = flight {
            let _ = f.tx.send(Some(outcome));
        }
        outcome
    }

    /// Round-deduplicated failure accounting: N concurrent callers failing round K only count once.
    pub fn record_round_failure(&mut self, round: Option<u64>, now: Instant) -> u64 {
        self.record_round_failure_locked(round, now);
        self.cooldown_until
            .and_then(|u| u.checked_duration_since(now))
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn record_round_failure_locked(&mut self, round: Option<u64>, now: Instant) {
        if let Some(r) = round {
            if self.failure_counted_round == Some(r) {
                return;
            }
            self.failure_counted_round = Some(r);
        }
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        if self.consecutive_failures >= VERIFY_MAX_FAILURES_BEFORE_COOLDOWN {
            self.cooldown_until = Some(now + Duration::from_secs(VERIFY_FAILURE_COOLDOWN_SECS));
            self.cooldown_is_ineffective = false;
        }
    }

    /// Immediate circuit breaker helper: enters 60s ineffective-clearance cooldown immediately.
    pub fn record_ineffective_clearance(&mut self, round: u64, now: Instant) -> u64 {
        if round == self.round && round == self.last_passed_round && self.last_passed_at.is_some() {
            self.failure_counted_round = Some(round);
            self.consecutive_failures = VERIFY_MAX_FAILURES_BEFORE_COOLDOWN;
            self.ineffective_strikes += 1;
            self.cooldown_until = Some(now + Duration::from_secs(VERIFY_INEFFECTIVE_COOLDOWN_SECS));
            self.cooldown_is_ineffective = true;
            // Invalidate recent-pass coalescing so subsequent requests immediately observe the breaker.
            self.last_passed_at = None;
        }
        self.cooldown_until
            .and_then(|u| u.checked_duration_since(now))
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    /// Guards against WAF read/write asymmetry: while ANY write challenge (foreground or background)
    /// remains unresolved, an ordinary `GET 200` MUST NOT wipe `ineffective_strikes` or the 60s circuit breaker!
    pub fn note_healthy_response(&mut self, is_write: bool, has_unresolved_bg_writes: bool) {
        if !is_write && (self.unresolved_write_challenge || has_unresolved_bg_writes) {
            return;
        }
        if is_write {
            self.unresolved_write_challenge = false;
        }
        if !has_unresolved_bg_writes {
            self.reset_on_healthy_response();
        }
    }

    pub fn reset_on_healthy_response(&mut self) {
        self.consecutive_failures = 0;
        self.failure_counted_round = None;
        self.ineffective_strikes = 0;
        self.cooldown_until = None;
        self.cooldown_is_ineffective = false;
        self.silent_backoff_until = None;
    }

    pub fn reset_on_network_change(&mut self) {
        self.unresolved_write_challenge = false;
        self.reset_on_healthy_response();
    }

    pub fn reset_on_session_change(&mut self) {
        self.pending_connection = None;
        self.unresolved_write_challenge = false;
        self.clear_user_dismiss();
        self.reset_on_healthy_response();
        self.last_passed_at = None;
    }

    pub fn snapshot(&self, now: Instant) -> VerifyHealthSnapshot {
        VerifyHealthSnapshot {
            active: self.active.is_some(),
            round: self.round,
            pending_connection_round: self.pending_connection().map(|t| t.round),
            consecutive_failures: self.consecutive_failures,
            ineffective_strikes: self.ineffective_strikes,
            cooldown_remain_ms: self
                .cooldown_until
                .and_then(|u| u.checked_duration_since(now))
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            cooldown_is_ineffective: self.cooldown_is_ineffective,
            silent_backoff_remain_ms: self
                .silent_backoff_until
                .and_then(|u| u.checked_duration_since(now))
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            user_dismissed_remain_ms: self
                .user_dismissed_until
                .and_then(|u| u.checked_duration_since(now))
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            unresolved_write_challenge: self.unresolved_write_challenge,
            last_passed_age_secs: self
                .last_passed_at
                .map(|t| now.saturating_duration_since(t).as_secs()),
        }
    }
}

/// RAII safety guard guaranteeing that even if a verification leader task is cancelled/dropped mid-flight,
/// `active` is cleaned up and all waiting followers are unblocked immediately.
pub struct VerifyFlightGuard {
    coord: Arc<StdMutex<VerifyCoordinator>>,
    round: u64,
    presentation: Arc<AtomicU8>,
    finished: bool,
}

impl VerifyFlightGuard {
    pub fn new(
        coord: Arc<StdMutex<VerifyCoordinator>>,
        round: u64,
        presentation: Arc<AtomicU8>,
    ) -> Self {
        Self {
            coord,
            round,
            presentation,
            finished: false,
        }
    }

    pub fn complete(mut self, passed: bool, now: Instant) -> VerifyOutcome {
        self.finished = true;
        let final_pres = VerifyPresentation::from_u8(self.presentation.load(Ordering::SeqCst));
        match self.coord.lock() {
            Ok(mut c) => c.finish_flight(self.round, passed, false, final_pres, now),
            Err(_) => VerifyOutcome {
                passed,
                round: self.round,
                ineffective_blocked: false,
                cooldown_remain_ms: 0,
            },
        }
    }

    pub fn abandon(mut self, now: Instant) -> VerifyOutcome {
        self.finished = true;
        let final_pres = VerifyPresentation::from_u8(self.presentation.load(Ordering::SeqCst));
        match self.coord.lock() {
            Ok(mut c) => c.finish_flight(self.round, false, true, final_pres, now),
            Err(_) => VerifyOutcome {
                passed: false,
                round: self.round,
                ineffective_blocked: false,
                cooldown_remain_ms: 0,
            },
        }
    }
}

impl Drop for VerifyFlightGuard {
    fn drop(&mut self) {
        if !self.finished {
            let final_pres = VerifyPresentation::from_u8(self.presentation.load(Ordering::SeqCst));
            if let Ok(mut c) = self.coord.lock() {
                let _ = c.finish_flight(self.round, false, true, final_pres, Instant::now());
            }
        }
    }
}

// ============================================================================
// 3. PriorityGate — 3-Tier Fair Scheduler with Anti-Starvation & Drop Cancel
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum RequestPriority {
    Low = 0,    // Background polls, timings telemetry
    Normal = 1, // Foreground GET reads
    High = 2,   // Interactive user writes (POST / PUT / DELETE / Upload)
}

const AGING_BOOST_AFTER: Duration = Duration::from_secs(4);

struct PriorityWaiter {
    seq: u64,
    priority: RequestPriority,
    enqueued_at: Instant,
    tx: oneshot::Sender<PriorityPermit>,
}

struct PriorityGateState {
    inflight: usize,
    low_inflight: usize,
    max_inflight: usize,
    max_low_inflight: usize,
    waiters: Vec<PriorityWaiter>,
}

/// Strict 3-tier priority concurrency gate:
/// - `High` (interactive writes) > `Normal` (foreground GET) > `Low` (background polls), FIFO within tier.
/// - Anti-starvation aging: any task waiting >= 4s gains +1 effective priority tier.
/// - Background cap (`max_low_inflight`): background polls can never occupy all concurrency slots.
/// - O(1) async cancellation: dropped futures automatically drop their `oneshot::Receiver` and are pruned
///   without leaking permits.
pub struct PriorityGate {
    inner: Arc<StdMutex<PriorityGateState>>,
    next_seq: AtomicU64,
}

pub struct PriorityPermit {
    gate: Arc<StdMutex<PriorityGateState>>,
    is_low: bool,
}

impl PriorityGate {
    pub fn new(max_inflight: usize, max_low_inflight: usize) -> Self {
        Self {
            inner: Arc::new(StdMutex::new(PriorityGateState {
                inflight: 0,
                low_inflight: 0,
                max_inflight: max_inflight.max(1),
                max_low_inflight: max_low_inflight.max(1).min(max_inflight.max(1)),
                waiters: Vec::new(),
            })),
            next_seq: AtomicU64::new(1),
        }
    }

    pub async fn acquire(&self, priority: RequestPriority) -> PriorityPermit {
        let rx = {
            let mut st = self.inner.lock().unwrap();
            let is_low = priority == RequestPriority::Low;
            let has_slot = st.inflight < st.max_inflight
                && (!is_low || st.low_inflight < st.max_low_inflight);
            // Fast path: grant immediately if slot available and no strictly higher-priority waiter exists.
            let higher_waiting = st.waiters.iter().any(|w| !w.tx.is_closed() && w.priority > priority);
            if has_slot && !higher_waiting {
                st.inflight += 1;
                if is_low {
                    st.low_inflight += 1;
                }
                return PriorityPermit {
                    gate: Arc::clone(&self.inner),
                    is_low,
                };
            }
            let (tx, rx) = oneshot::channel();
            let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
            st.waiters.push(PriorityWaiter {
                seq,
                priority,
                enqueued_at: Instant::now(),
                tx,
            });
            rx
        };

        match rx.await {
            Ok(permit) => permit,
            // Should never happen while gate lives, fallback safely.
            Err(_) => PriorityPermit {
                gate: Arc::clone(&self.inner),
                is_low: priority == RequestPriority::Low,
            },
        }
    }

    pub fn stats(&self) -> (usize, usize) {
        let st = self.inner.lock().unwrap();
        let live_waiters = st.waiters.iter().filter(|w| !w.tx.is_closed()).count();
        (st.inflight, live_waiters)
    }
}

fn dispatch_next_waiters(gate: &Arc<StdMutex<PriorityGateState>>) {
    let mut to_send: Vec<(oneshot::Sender<PriorityPermit>, PriorityPermit)> = Vec::new();
    {
        let mut st = gate.lock().unwrap();
        let now = Instant::now();
        // Prune cancelled futures first.
        st.waiters.retain(|w| !w.tx.is_closed());

        while st.inflight < st.max_inflight && !st.waiters.is_empty() {
            let best_idx = st
                .waiters
                .iter()
                .enumerate()
                .filter(|(_, w)| {
                    w.priority != RequestPriority::Low || st.low_inflight < st.max_low_inflight
                })
                .max_by(|(_, a), (_, b)| {
                    let eff_a = (a.priority as u8)
                        .saturating_add(u8::from(now.saturating_duration_since(a.enqueued_at) >= AGING_BOOST_AFTER))
                        .min(RequestPriority::High as u8);
                    let eff_b = (b.priority as u8)
                        .saturating_add(u8::from(now.saturating_duration_since(b.enqueued_at) >= AGING_BOOST_AFTER))
                        .min(RequestPriority::High as u8);
                    eff_a.cmp(&eff_b).then_with(|| b.seq.cmp(&a.seq))
                })
                .map(|(idx, _)| idx);

            let Some(idx) = best_idx else {
                break;
            };
            let waiter = st.waiters.swap_remove(idx);
            let is_low = waiter.priority == RequestPriority::Low;
            st.inflight += 1;
            if is_low {
                st.low_inflight += 1;
            }
            to_send.push((
                waiter.tx,
                PriorityPermit {
                    gate: Arc::clone(gate),
                    is_low,
                },
            ));
        }
    }

    // Send outside mutex! If receiver dropped in the tiny race window, `Err(permit)` drops `permit`,
    // which automatically releases the slot and re-dispatches to the next waiter.
    for (tx, permit) in to_send {
        let _ = tx.send(permit);
    }
}

impl Drop for PriorityPermit {
    fn drop(&mut self) {
        {
            let mut st = self.gate.lock().unwrap();
            st.inflight = st.inflight.saturating_sub(1);
            if self.is_low {
                st.low_inflight = st.low_inflight.saturating_sub(1);
            }
        }
        dispatch_next_waiters(&self.gate);
    }
}

// ============================================================================
// 4. AdaptiveTokenBucket — AIMD Congestion-Controlled Smooth Pacer
// ============================================================================

pub struct AdaptiveTokenBucket {
    tokens: f64,
    capacity: f64,
    refill_per_sec: f64,
    min_refill_per_sec: f64,
    max_refill_per_sec: f64,
    last_refill: Instant,
}

impl AdaptiveTokenBucket {
    pub fn new(capacity: f64, nominal_rate: f64, min_rate: f64, max_rate: f64) -> Self {
        Self {
            tokens: capacity,
            capacity,
            refill_per_sec: nominal_rate.clamp(min_rate, max_rate),
            min_refill_per_sec: min_rate,
            max_refill_per_sec: max_rate,
            last_refill: Instant::now(),
        }
    }

    fn refill_to(&mut self, now: Instant) {
        let elapsed = now.saturating_duration_since(self.last_refill).as_secs_f64();
        if elapsed > 0.0 {
            self.tokens = (self.tokens + elapsed * self.refill_per_sec).min(self.capacity);
            self.last_refill = now;
        }
    }

    /// Reserves 1 request slot using virtual-time debt so concurrent bursts glide smoothly
    /// without thundering herds or holding a mutex across `.await`.
    pub fn reserve(&mut self, now: Instant, min_floor: f64) -> Duration {
        self.refill_to(now);
        let needed_level = 1.0 + min_floor;
        let wait_secs = if self.tokens >= needed_level {
            0.0
        } else {
            ((needed_level - self.tokens) / self.refill_per_sec).min(6.5)
        };
        self.tokens -= 1.0;
        Duration::from_secs_f64(wait_secs)
    }

    /// AIMD multiplicative decrease on genuine 429 rate-limit: cuts send rate cleanly and drains burst debt.
    pub fn on_rate_limit(&mut self, now: Instant) {
        self.refill_to(now);
        self.refill_per_sec = (self.refill_per_sec * 0.55).max(self.min_refill_per_sec);
        if self.tokens > 0.0 {
            self.tokens = 0.0;
        }
    }

    /// AIMD additive increase on healthy 2xx response: gently restores send rate back to nominal ceiling.
    pub fn on_success(&mut self, now: Instant) {
        self.refill_to(now);
        if self.refill_per_sec < self.max_refill_per_sec {
            self.refill_per_sec = (self.refill_per_sec + 0.12).min(self.max_refill_per_sec);
        }
    }

    pub fn current_rate(&self) -> f64 {
        self.refill_per_sec
    }
}

/// Keep the initial burst responsive. Separate delayed reservations even when
/// several old slots expire at the exact same instant.
pub struct SlidingWindowPacer {
    max_per_window: usize,
    window: Duration,
    scheduled: std::collections::VecDeque<Instant>,
    next_queued_slot: Option<Instant>,
}

impl SlidingWindowPacer {
    pub fn new(max_per_window: usize, window: Duration) -> Self {
        Self {
            max_per_window: max_per_window.max(1),
            window,
            scheduled: std::collections::VecDeque::with_capacity(max_per_window.max(1) + 2),
            next_queued_slot: None,
        }
    }

    pub fn reserve(&mut self, now: Instant) -> Duration {
        while let Some(&front) = self.scheduled.front() {
            if now.saturating_duration_since(front) >= self.window {
                self.scheduled.pop_front();
            } else {
                break;
            }
        }
        let available = if self.scheduled.len() >= self.max_per_window {
            self.scheduled.pop_front().unwrap_or(now) + self.window
        } else {
            now
        };
        let departure = now.max(available).max(self.next_queued_slot.unwrap_or(now));
        self.next_queued_slot = (departure > now).then(|| departure + Duration::from_millis(100));
        self.scheduled.push_back(departure);
        departure.saturating_duration_since(now)
    }

    pub fn reset(&mut self) {
        self.scheduled.clear();
        self.next_queued_slot = None;
    }
}

/// Gentle micro-pacer active strictly under unproxied `Native ECH` direct routing (`ech_active == true`):
/// - Lets the first 3 requests in any 6s sliding window pass at `0ms` so startup & normal browsing stay instant;
/// - Gently spaces the 4th+ rapid request within 6s by `280ms` (capped at `1400ms`), smoothing burst spikes
///   against the single pinned Cloudflare Anycast edge IP;
/// - Zero-cost no-op (`0ms`) whenever a local proxy, TUN/VPN, Fake-IP gateway, or `system_default` is active.
pub struct EchDirectMicroPacer {
    free_burst: usize,
    window: Duration,
    step_spacing: Duration,
    max_wait: Duration,
    scheduled: std::collections::VecDeque<Instant>,
}

impl Default for EchDirectMicroPacer {
    fn default() -> Self {
        Self::new(
            3,
            Duration::from_secs(6),
            Duration::from_millis(280),
            Duration::from_millis(1_400),
        )
    }
}

impl EchDirectMicroPacer {
    pub fn new(
        free_burst: usize,
        window: Duration,
        step_spacing: Duration,
        max_wait: Duration,
    ) -> Self {
        Self {
            free_burst: free_burst.max(1),
            window,
            step_spacing,
            max_wait,
            scheduled: std::collections::VecDeque::with_capacity(free_burst.max(1) + 4),
        }
    }

    pub fn reserve(&mut self, ech_active: bool, now: Instant) -> Duration {
        if !ech_active {
            return Duration::ZERO;
        }
        while let Some(&front) = self.scheduled.front() {
            if now.saturating_duration_since(front) >= self.window {
                self.scheduled.pop_front();
            } else {
                break;
            }
        }
        if self.scheduled.len() < self.free_burst {
            self.scheduled.push_back(now);
            return Duration::ZERO;
        }
        let last = self.scheduled.back().copied().unwrap_or(now);
        let departure = now.max(last + self.step_spacing).min(now + self.max_wait);
        self.scheduled.push_back(departure);
        departure.saturating_duration_since(now)
    }

    pub fn reset(&mut self) {
        self.scheduled.clear();
    }
}

// ============================================================================
// 5. Complete RFC 7231 + X-RateLimit-Reset + Discourse Retry-After Parser
// ============================================================================

/// Extracts exact wait seconds from a 429/503 response using all Linux.do / Discourse conventions:
/// 1. Standard `Retry-After` (delta seconds OR RFC 7231 HTTP-Date e.g. `Wed, 21 Oct 2026 07:28:00 GMT`)
/// 2. `X-RateLimit-Reset` / `RateLimit-Reset` (delta seconds OR Unix epoch timestamp)
/// 3. JSON body `extras.wait_seconds` or `extras.time_left`
/// 4. Discourse Chinese (`请等待 N 天/小时/分钟/秒`) & English (`Please wait N second(s)/minute(s)/hour(s)/day(s)`) text
pub fn parse_retry_after_secs(
    retry_after_header: Option<&str>,
    ratelimit_reset_header: Option<&str>,
    body: &str,
    now_epoch_secs: i64,
) -> Option<u64> {
    if let Some(raw) = retry_after_header.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(secs) = raw.parse::<u64>() {
            if secs > 0 {
                return Some(secs);
            }
        }
        // RFC 7231 IMF-fixdate (identical to RFC 2822 with GMT/UTC)
        if let Ok(dt) = DateTime::parse_from_rfc2822(raw) {
            let delta = dt.timestamp() - now_epoch_secs;
            if delta > 0 {
                return Some(delta as u64);
            }
        }
        // Fallback: some servers emit `+0000` or RFC 3339 timestamps
        if let Ok(dt) = DateTime::parse_from_rfc3339(raw) {
            let delta = dt.timestamp() - now_epoch_secs;
            if delta > 0 {
                return Some(delta as u64);
            }
        }
    }

    if let Some(raw) = ratelimit_reset_header.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(val) = raw.parse::<i64>() {
            if val > 0 {
                let delta = if val > 1_000_000_000 {
                    val - now_epoch_secs
                } else {
                    val
                };
                if delta > 0 {
                    return Some(delta as u64);
                }
            }
        }
    }

    if let Ok(json_val) = serde_json::from_str::<Value>(body) {
        if let Some(extras) = json_val.get("extras").and_then(|v| v.as_object()) {
            for key in ["wait_seconds", "time_left"] {
                if let Some(raw_v) = extras.get(key) {
                    let parsed = raw_v
                        .as_f64()
                        .or_else(|| raw_v.as_str().and_then(|s| s.trim().parse::<f64>().ok()));
                    if let Some(secs) = parsed.filter(|s| s.is_finite() && *s > 0.0) {
                        return Some(secs.min(604_800.0).ceil() as u64);
                    }
                }
            }
        }
        if let Some(err_str) = json_val.get("error").and_then(|v| v.as_str()) {
            if let Some(secs) = parse_wait_secs_from_text(err_str) {
                return Some(secs);
            }
        }
        if let Some(arr) = json_val.get("errors").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    if let Some(secs) = parse_wait_secs_from_text(s) {
                        return Some(secs);
                    }
                }
            }
        } else if let Some(s) = json_val.get("errors").and_then(|v| v.as_str()) {
            if let Some(secs) = parse_wait_secs_from_text(s) {
                return Some(secs);
            }
        }
    }

    parse_wait_secs_from_text(body)
}

fn parse_wait_secs_from_text(text: &str) -> Option<u64> {
    // Chinese pattern: "请等待 29 秒" / "请等待 2 分钟" / "请等待 1 小时" / "请等待 1 天"
    if let Some(idx) = text.find("请等待") {
        let rest = text[idx + "请等待".len()..].trim_start();
        let digits_len = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len > 0 {
            if let Ok(num) = rest[..digits_len].parse::<u64>() {
                let unit_rest = rest[digits_len..].trim_start();
                let mult = if unit_rest.starts_with("天") {
                    Some(86_400u64)
                } else if unit_rest.starts_with("小时") {
                    Some(3_600)
                } else if unit_rest.starts_with("分钟") {
                    Some(60)
                } else if unit_rest.starts_with("秒") {
                    Some(1)
                } else {
                    None
                };
                if let Some(m) = mult {
                    return num.checked_mul(m).filter(|&s| s > 0);
                }
            }
        }
    }

    // English pattern (case-insensitive): "Please wait 30 seconds" / "Please wait 2 minutes"
    let lower = text.to_ascii_lowercase();
    if let Some(idx) = lower.find("please wait") {
        let rest = lower[idx + "please wait".len()..].trim_start();
        let digits_len = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len > 0 {
            if let Ok(num) = rest[..digits_len].parse::<u64>() {
                let unit_rest = rest[digits_len..].trim_start();
                let mult = if unit_rest.starts_with("day") {
                    Some(86_400u64)
                } else if unit_rest.starts_with("hour") {
                    Some(3_600)
                } else if unit_rest.starts_with("minute") {
                    Some(60)
                } else if unit_rest.starts_with("second") {
                    Some(1)
                } else {
                    None
                };
                if let Some(m) = mult {
                    return num.checked_mul(m).filter(|&s| s > 0);
                }
            }
        }
    }

    None
}

// ============================================================================
// 6. Structural AttemptBudget & Jittered Idempotent 5xx Backoff
// ============================================================================

/// Structural anti-loop budget for a single request lifecycle.
#[derive(Debug, Clone, Copy)]
pub struct AttemptBudget {
    pub transient_used: u8,
    pub max_transient: u8,
    pub cf_used: u8,
    pub max_cf: u8,
}

impl AttemptBudget {
    pub fn for_request(idempotent: bool) -> Self {
        Self {
            transient_used: 0,
            max_transient: if idempotent { 2 } else { 0 },
            cf_used: 0,
            max_cf: 1,
        }
    }

    pub fn try_consume_transient(&mut self) -> Option<u8> {
        if self.transient_used < self.max_transient {
            let attempt_idx = self.transient_used;
            self.transient_used += 1;
            Some(attempt_idx)
        } else {
            None
        }
    }

    pub fn try_consume_cf(&mut self) -> bool {
        if self.cf_used < self.max_cf {
            self.cf_used += 1;
            true
        } else {
            false
        }
    }
}

pub fn is_transient_retryable_status(status: u16, is_challenge: bool) -> bool {
    !is_challenge && matches!(status, 502 | 503 | 504)
}

/// Computes decorrelated jittered backoff (ms) for transient 502/503/504 / network errors.
/// `jitter_unit` is in `[0.0, 1.0)`.
pub fn transient_backoff_ms(attempt_idx: u8, jitter_unit: f64) -> u64 {
    let base_ms: f64 = match attempt_idx {
        0 => 550.0,
        1 => 1350.0,
        _ => 2400.0,
    };
    let clamped = jitter_unit.clamp(0.0, 0.999);
    // ±30% jitter prevents synchronized retry storms across concurrent requests
    let factor = 0.70 + clamped * 0.60;
    (base_ms * factor).round() as u64
}

/// Detects Cloudflare `HTTP 429 [cf-mitigated: challenge]` verification loops:
/// - Tracks interactive verification passes within a 15-minute sliding window.
/// - Tracks challenge-429 hits within a 10-minute sliding window (for `chl429` diagnostics).
/// - Triggers loop guidance when >= 2 passes occurred in 15 minutes AND a foreground challenge-429 occurs
///   within 10 minutes of the latest pass.
/// - Supports per-network-signature 24-hour user dismissal.
#[derive(Debug, Default)]
pub struct ChallengeLoopDetector {
    verify_passes_ms: VecDeque<u64>,
    challenge_429_hits_ms: VecDeque<u64>,
    last_pass_at_ms: Option<u64>,
    last_loop_hit_ms: Option<u64>,
    last_sticky_rotate_at_ms: Option<u64>,
    dismissed_until_by_net: HashMap<String, u64>,
}

impl ChallengeLoopDetector {
    pub const PASS_WINDOW_MS: u64 = 15 * 60 * 1_000;
    pub const POST_PASS_CHALLENGE_WINDOW_MS: u64 = 10 * 60 * 1_000;
    pub const RECENT_429_WINDOW_MS: u64 = 10 * 60 * 1_000;
    pub const DISMISS_TTL_MS: u64 = 24 * 60 * 60 * 1_000;
    pub const SHORT_POST_PASS_ROTATE_WINDOW_MS: u64 = 90_000;
    pub const STICKY_ROTATE_COOLDOWN_MS: u64 = 60_000;

    fn prune(&mut self, now_ms: u64) {
        while let Some(&front) = self.verify_passes_ms.front() {
            if now_ms.saturating_sub(front) > Self::PASS_WINDOW_MS {
                self.verify_passes_ms.pop_front();
            } else {
                break;
            }
        }
        while let Some(&front) = self.challenge_429_hits_ms.front() {
            if now_ms.saturating_sub(front) > Self::RECENT_429_WINDOW_MS {
                self.challenge_429_hits_ms.pop_front();
            } else {
                break;
            }
        }
        self.dismissed_until_by_net.retain(|_, &mut until| until > now_ms);
        if self.verify_passes_ms.len() < 2
            || self.last_loop_hit_ms.is_some_and(|t| now_ms.saturating_sub(t) > Self::RECENT_429_WINDOW_MS)
        {
            self.last_loop_hit_ms = None;
        }
    }

    pub fn note_verify_passed(&mut self, now_ms: u64) {
        self.prune(now_ms);
        self.verify_passes_ms.push_back(now_ms);
        self.last_pass_at_ms = Some(now_ms);
    }

    pub fn note_background_challenge_429(&mut self, now_ms: u64) {
        // Background reads count for diagnostics only, including after a successful verification.
        self.prune(now_ms);
        self.challenge_429_hits_ms.push_back(now_ms);
    }

    pub fn note_challenge_429(&mut self, now_ms: u64) -> bool {
        self.prune(now_ms);
        self.challenge_429_hits_ms.push_back(now_ms);
        let recently_passed = self
            .last_pass_at_ms
            .is_some_and(|t| now_ms >= t && now_ms - t <= Self::POST_PASS_CHALLENGE_WINDOW_MS);
        if self.verify_passes_ms.len() >= 2 && recently_passed {
            self.last_loop_hit_ms = Some(now_ms);
        }
        self.last_loop_hit_ms.is_some()
    }

    pub fn is_loop_detected(&mut self, now_ms: u64) -> bool {
        self.prune(now_ms);
        self.last_loop_hit_ms.is_some()
    }

    pub fn should_show_hint(&mut self, net_sig: &str, now_ms: u64) -> bool {
        self.prune(now_ms);
        if self.last_loop_hit_ms.is_none() {
            return false;
        }
        let key = if net_sig.trim().is_empty() {
            "unknown"
        } else {
            net_sig.trim()
        };
        !self
            .dismissed_until_by_net
            .get(key)
            .is_some_and(|&until| until > now_ms)
    }

    pub fn dismiss_hint(&mut self, net_sig: &str, now_ms: u64) {
        self.prune(now_ms);
        let key = if net_sig.trim().is_empty() {
            "unknown"
        } else {
            net_sig.trim()
        };
        self.dismissed_until_by_net
            .insert(key.to_string(), now_ms.saturating_add(Self::DISMISS_TTL_MS));
    }

    pub fn recent_challenge_429_count(&mut self, now_ms: u64) -> usize {
        self.prune(now_ms);
        self.challenge_429_hits_ms.len()
    }

    pub fn last_pass_age_secs(&self, now_ms: u64) -> Option<u64> {
        self.last_pass_at_ms
            .map(|t| now_ms.saturating_sub(t) / 1_000)
    }

    pub fn should_rotate_ech_sticky_ip_on_challenge_429(
        &mut self,
        ech_active: bool,
        verifying: bool,
        now_ms: u64,
    ) -> bool {
        if !ech_active || verifying {
            return false;
        }
        self.prune(now_ms);
        if self
            .last_sticky_rotate_at_ms
            .is_some_and(|t| now_ms >= t && now_ms - t < Self::STICKY_ROTATE_COOLDOWN_MS)
        {
            return false;
        }
        let short_post_pass_repeat = self
            .last_pass_at_ms
            .is_some_and(|t| now_ms >= t && now_ms - t <= Self::SHORT_POST_PASS_ROTATE_WINDOW_MS);
        if !short_post_pass_repeat && self.last_loop_hit_ms.is_none() {
            return false;
        }
        self.last_sticky_rotate_at_ms = Some(now_ms);
        true
    }

    pub fn reset_on_network_change(&mut self) {
        self.verify_passes_ms.clear();
        self.challenge_429_hits_ms.clear();
        self.last_pass_at_ms = None;
        self.last_loop_hit_ms = None;
        self.last_sticky_rotate_at_ms = None;
    }

    pub fn reset_all(&mut self) {
        self.reset_on_network_change();
        self.dismissed_until_by_net.clear();
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cf_authority_v2_uses_pure_incumbent_stickiness_without_permanent_blacklist() {
        let now = 1_700_000_000_000u64;
        let mut auth = CfClearanceAuthority::default();
        auth.confirm_healthy("cf_a", now);
        assert!(auth.has_healthy_incumbent());

        // 1. Sticky healthy incumbent survives stray host-only variants and transient empty reads
        let candidates = vec![("cf_a".to_string(), false), ("stray".to_string(), true)];
        assert_eq!(auth.select_winner(&candidates, false, now + 5_000).as_deref(), Some("cf_a"));
        assert_eq!(auth.select_winner(&[], false, now + 10_000).as_deref(), Some("cf_a"));

        // 2. Challenge marks ONLY incumbent `cf_a` as challenged -> rotation opens to `cf_b`
        auth.note_challenged(Some("cf_a"));
        assert!(!auth.has_healthy_incumbent());
        assert!(auth.is_challenged("cf_a"));

        let post_verify = vec![("cf_a".to_string(), true), ("cf_b".to_string(), false)];
        assert_eq!(auth.select_winner(&post_verify, true, now + 20_000).as_deref(), Some("cf_b"));
        assert_eq!(auth.last_challenged, None);
        assert_eq!(auth.incumbent.as_deref(), Some("cf_b"));
        assert!(!auth.is_challenged("cf_a")); // No permanent blacklist!

        // 3. Natural rotation window (> 11h) seamlessly adopts newer `.linux.do` clearance without challenge
        let later = now + CF_NATURAL_ROTATION_AGE_MS + 60_000;
        let rotated = vec![("cf_b".to_string(), false), ("cf_c".to_string(), false)];
        assert_eq!(auth.select_winner(&rotated, false, later).as_deref(), Some("cf_c"));
    }

    #[test]
    fn web_pass_with_unavailable_forum_retries_only_the_connection_and_only_by_request() {
        use VerifyPresentation::*;
        let start = Instant::now();
        let mut coordinator = VerifyCoordinator::default();
        assert!(matches!(
            coordinator.join_or_start(Manual, start, false),
            VerifyJoin::Leader {
                round: 1,
                reconnect: None,
                ..
            }
        ));
        let timeline = VerificationTimeline {
            round: 1,
            panel_shown: true,
            web_passed_at_ms: Some(9300),
            panel_closed_at_ms: Some(9570),
            connection_ready_at_ms: None,
        };
        coordinator.defer_connection(PendingForumConnection {
            timeline,
            target: crate::forum_recovery::ForumReadTarget::latest(),
        });
        coordinator.finish_flight(1, false, true, Manual, start + Duration::from_secs(16));

        for seconds in [19, 30, 40] {
            let now = start + Duration::from_secs(seconds);
            for presentation in [Silent, Proactive, Blocking] {
                assert!(matches!(
                    coordinator.join_or_start_with_context(presentation, now, false, true, ""),
                    VerifyJoin::AwaitingConnection { round: 1 }
                ));
            }
            let VerifyJoin::Leader {
                reconnect: Some(resumed),
                round: 1,
                ..
            } = coordinator.join_or_start(Manual, now, false)
            else {
                panic!("retry should resume round 1")
            };
            assert_eq!(resumed.timeline.web_passed_at_ms, Some(9300));
            assert_eq!(resumed.timeline.panel_closed_at_ms, Some(9570));
            assert!(resumed.timeline.connection_ready_at_ms.is_none());
            assert_eq!(resumed.target.label(), "feed");
            let VerifyJoin::Follower { round: 1, rx } =
                coordinator.join_or_start(Manual, now, false)
            else {
                panic!("expected one open window")
            };
            assert!(!coordinator.finish_pending_connection(1, now));
            let passed = seconds == 40;
            let outcome = coordinator.finish_flight(1, passed, !passed, Manual, now);
            assert_eq!(outcome.passed, passed);
            assert_eq!(rx.borrow().unwrap().passed, passed);
            let health = coordinator.snapshot(now);
            assert_eq!(health.consecutive_failures, 0);
            assert_eq!(health.cooldown_remain_ms, 0);
        }
        let now = start + Duration::from_secs(41);
        assert!(coordinator.pending_connection().is_none());
        assert!(matches!(
            coordinator.join_or_start(Blocking, now, false),
            VerifyJoin::RecentPass { round: 1 }
        ));
        assert!(matches!(
            coordinator.join_or_start(Manual, now, false),
            VerifyJoin::Leader {
                round: 2,
                reconnect: None,
                ..
            }
        ));
    }

    #[test]
    fn pending_forum_connection_completes_once_or_is_discarded_on_account_change() {
        let now = Instant::now();
        let mut coordinator = VerifyCoordinator::default();
        for round in 1..=2 {
            let _ = coordinator.join_or_start(VerifyPresentation::Manual, now, false);
            coordinator.defer_connection(PendingForumConnection {
                timeline: VerificationTimeline {
                    round,
                    ..Default::default()
                },
                target: crate::forum_recovery::ForumReadTarget::latest(),
            });
            coordinator.finish_flight(round, false, true, VerifyPresentation::Manual, now);
            coordinator.note_healthy_response(false, false);
            assert_eq!(coordinator.pending_connection().unwrap().round, round);
            if round == 1 {
                assert!(!coordinator.finish_pending_connection(2, now));
                assert!(coordinator.finish_pending_connection(1, now));
                assert_eq!(coordinator.last_passed_round(), 1);
            } else {
                coordinator.reset_on_session_change();
            }
            assert!(!coordinator.finish_pending_connection(round, now));
            assert!(coordinator.pending_connection().is_none());
        }
    }

    #[test]
    fn verify_coordinator_coalesces_escalates_and_deduplicates_round_failures() {
        let t0 = Instant::now();
        let mut coord = VerifyCoordinator::default();

        // 1. Background starts Silent round #1
        let (r1, pres1, _notify1) = match coord.join_or_start(VerifyPresentation::Silent, t0, false) {
            VerifyJoin::Leader {
                round,
                presentation,
                escalate_notify,
                ..
            } => (round, presentation, escalate_notify),
            _ => panic!("expected leader"),
        };
        assert_eq!(r1, 1);
        assert_eq!(VerifyPresentation::from_u8(pres1.load(Ordering::SeqCst)), VerifyPresentation::Silent);

        // 2. Concurrent foreground request joins round #1 and monotonically escalates Silent -> Blocking!
        let mut follower_rx = match coord.join_or_start(VerifyPresentation::Blocking, t0 + Duration::from_millis(50), false) {
            VerifyJoin::Follower { round, rx } => {
                assert_eq!(round, 1);
                rx
            }
            _ => panic!("expected follower"),
        };
        assert_eq!(VerifyPresentation::from_u8(pres1.load(Ordering::SeqCst)), VerifyPresentation::Blocking);

        // 3. Round #1 cancelled/failed: BOTH leader and follower receive identical outcome, failure counted ONCE!
        let outcome = coord.finish_flight(r1, false, false, VerifyPresentation::Blocking, t0 + Duration::from_secs(2));
        assert!(!outcome.passed);
        assert_eq!(outcome.round, 1);
        assert_eq!(follower_rx.borrow_and_update().unwrap(), outcome);
        assert_eq!(coord.snapshot(t0 + Duration::from_secs(2)).consecutive_failures, 1);

        // Extra duplicate failure reports for round #1 are ignored (round deduplication!)
        coord.record_round_failure(Some(1), t0 + Duration::from_secs(2));
        coord.record_round_failure(Some(1), t0 + Duration::from_secs(2));
        assert_eq!(coord.snapshot(t0 + Duration::from_secs(2)).consecutive_failures, 1);

        // 4. Two more distinct failed rounds (#2, #3) trigger 30s auto-verify cooldown
        for expected_round in 2..=3u64 {
            let t = t0 + Duration::from_secs(expected_round * 3);
            assert!(matches!(
                coord.join_or_start(VerifyPresentation::Blocking, t, false),
                VerifyJoin::Leader { round, .. } if round == expected_round
            ));
            coord.finish_flight(expected_round, false, false, VerifyPresentation::Blocking, t + Duration::from_secs(1));
        }

        let t_cool = t0 + Duration::from_secs(12);
        assert!(matches!(
            coord.join_or_start(VerifyPresentation::Blocking, t_cool, false),
            VerifyJoin::BlockedByCooldown { remain_ms, ineffective: false } if remain_ms > 20_000
        ));

        // 5. Explicit Manual click bypasses cooldown!
        assert!(matches!(
            coord.join_or_start(VerifyPresentation::Manual, t_cool, false),
            VerifyJoin::Leader { round: 4, .. }
        ));
        coord.finish_flight(4, true, false, VerifyPresentation::Manual, t_cool + Duration::from_secs(2));
        assert_eq!(coord.snapshot(t_cool + Duration::from_secs(2)).consecutive_failures, 0);

        // 6. Recent-pass coalescing within 5s for fresh callers
        assert!(matches!(
            coord.join_or_start(VerifyPresentation::Blocking, t_cool + Duration::from_secs(4), false),
            VerifyJoin::RecentPass { round: 4 }
        ));

        // 7. Ineffective clearance circuit breaker (60s) when replay after passed round STILL hits CF
        let breaker_ms = coord.record_ineffective_clearance(4, t_cool + Duration::from_secs(4));
        assert!(breaker_ms >= 59_000);
        assert!(matches!(
            coord.join_or_start(VerifyPresentation::Blocking, t_cool + Duration::from_secs(5), false),
            VerifyJoin::BlockedByCooldown { remain_ms, ineffective: true } if remain_ms >= 58_000
        ));
    }

    #[test]
    fn silent_abort_never_counts_as_user_failure() {
        let t0 = Instant::now();
        let mut coord = VerifyCoordinator::default();
        assert!(matches!(
            coord.join_or_start(VerifyPresentation::Silent, t0, false),
            VerifyJoin::Leader { round: 1, .. }
        ));
        coord.finish_flight(1, false, false, VerifyPresentation::Silent, t0 + Duration::from_secs(2));
        let snap = coord.snapshot(t0 + Duration::from_secs(2));
        assert_eq!(snap.consecutive_failures, 0);
        assert_eq!(snap.cooldown_remain_ms, 0);
        assert!(snap.silent_backoff_remain_ms >= 44_000);
        // Foreground Blocking request is NOT blocked by silent backoff!
        assert!(matches!(
            coord.join_or_start(VerifyPresentation::Blocking, t0 + Duration::from_secs(3), false),
            VerifyJoin::Leader { round: 2, .. }
        ));
    }

    #[test]
    fn retry_after_parser_handles_rfc7231_dates_ratelimit_reset_json_and_cn_en_text() {
        let now = 1_792_567_650i64; // 2026-10-21 07:27:30 GMT

        // 1. Numeric Retry-After
        assert_eq!(parse_retry_after_secs(Some("17"), None, "", now), Some(17));

        // 2. RFC 7231 HTTP-Date Retry-After (30s in the future)
        assert_eq!(
            parse_retry_after_secs(Some("Wed, 21 Oct 2026 07:28:00 GMT"), None, "", now),
            Some(30)
        );

        // 3. X-RateLimit-Reset (Unix epoch & relative)
        assert_eq!(
            parse_retry_after_secs(None, Some("1792567695"), "", now),
            Some(45)
        );
        assert_eq!(parse_retry_after_secs(None, Some("12"), "", now), Some(12));

        // 4. Discourse JSON extras.wait_seconds & extras.time_left
        assert_eq!(
            parse_retry_after_secs(None, None, r#"{"extras":{"wait_seconds":29}}"#, now),
            Some(29)
        );
        assert_eq!(
            parse_retry_after_secs(None, None, r#"{"extras":{"time_left":"18"}}"#, now),
            Some(18)
        );

        for (value, expected) in [("8.8", 9), ("5.07", 6), ("0.01", 1), (r#""6.67""#, 7)] {
            let body = format!(r#"{{"extras":{{"wait_seconds":{value}}}}}"#);
            assert_eq!(parse_retry_after_secs(None, None, &body, now), Some(expected));
        }

        // 5. Discourse Chinese & English error text
        assert_eq!(
            parse_retry_after_secs(None, None, r#"{"errors":["操作过快，请等待 2 分钟后再试"]}"#, now),
            Some(120)
        );
        assert_eq!(
            parse_retry_after_secs(None, None, r#"{"errors":["Please wait 45 seconds before trying again."]}"#, now),
            Some(45)
        );
    }

    #[test]
    fn adaptive_token_bucket_aimd_decreases_on_429_and_recovers_on_200() {
        let t0 = Instant::now();
        let mut pacer = AdaptiveTokenBucket::new(5.0, 3.4, 1.1, 3.8);
        assert!((pacer.current_rate() - 3.4).abs() < 1e-6);

        pacer.on_rate_limit(t0);
        assert!((pacer.current_rate() - 1.87).abs() < 0.05);
        // Burst drained on 429
        assert!(pacer.reserve(t0, 0.0) > Duration::from_millis(450));

        // Repeated 2xx smoothly recovers up to max ceiling
        for i in 1..=25 {
            pacer.on_success(t0 + Duration::from_secs(i));
        }
        assert!((pacer.current_rate() - 3.8).abs() < 1e-6);
    }

    #[tokio::test]
    async fn priority_gate_orders_writes_ahead_of_reads_and_handles_drop_cancellation() {
        let gate = Arc::new(PriorityGate::new(1, 1));
        let hold = gate.acquire(RequestPriority::Normal).await;

        let order = Arc::new(StdMutex::new(Vec::new()));

        let g_low = Arc::clone(&gate);
        let o_low = Arc::clone(&order);
        let t_low = tokio::spawn(async move {
            let _p = g_low.acquire(RequestPriority::Low).await;
            o_low.lock().unwrap().push("low");
        });

        let g_norm = Arc::clone(&gate);
        let o_norm = Arc::clone(&order);
        let t_norm = tokio::spawn(async move {
            let _p = g_norm.acquire(RequestPriority::Normal).await;
            o_norm.lock().unwrap().push("normal");
        });

        let g_high = Arc::clone(&gate);
        let o_high = Arc::clone(&order);
        let t_high = tokio::spawn(async move {
            let _p = g_high.acquire(RequestPriority::High).await;
            o_high.lock().unwrap().push("high");
        });

        // Also spawn a waiter and cancel it immediately to verify zero permit leak
        let g_cancel = Arc::clone(&gate);
        let t_cancel = tokio::spawn(async move {
            let _p = g_cancel.acquire(RequestPriority::High).await;
        });
        tokio::time::sleep(Duration::from_millis(25)).await;
        t_cancel.abort();
        let _ = t_cancel.await;

        drop(hold);
        let _ = tokio::join!(t_high, t_norm, t_low);

        assert_eq!(*order.lock().unwrap(), vec!["high", "normal", "low"]);
        assert_eq!(gate.stats(), (0, 0));
    }

    #[test]
    fn attempt_budget_restricts_transient_retries_to_idempotent_methods() {
        let mut get_budget = AttemptBudget::for_request(true);
        assert_eq!(get_budget.try_consume_transient(), Some(0));
        assert_eq!(get_budget.try_consume_transient(), Some(1));
        assert_eq!(get_budget.try_consume_transient(), None);
        assert!(get_budget.try_consume_cf());
        assert!(!get_budget.try_consume_cf());

        let mut post_budget = AttemptBudget::for_request(false);
        assert_eq!(post_budget.try_consume_transient(), None);
        assert!(post_budget.try_consume_cf());
        assert!(!post_budget.try_consume_cf());

        assert!(is_transient_retryable_status(502, false));
        assert!(is_transient_retryable_status(503, false));
        assert!(!is_transient_retryable_status(503, true));
        assert!(!is_transient_retryable_status(500, false));
        assert!(transient_backoff_ms(0, 0.5) >= 500 && transient_backoff_ms(0, 0.5) <= 600);
    }

    #[test]
    fn verify_presentation_4_tier_monotonic_silent_pill_blocking_manual() {
        let t0 = Instant::now();
        let mut coord = VerifyCoordinator::default();
        assert!(VerifyPresentation::Silent < VerifyPresentation::Pill);
        assert!(VerifyPresentation::Pill < VerifyPresentation::Blocking);
        assert!(VerifyPresentation::Blocking < VerifyPresentation::Manual);
        assert!(!VerifyPresentation::Silent.allows_panel_ui());
        assert!(!VerifyPresentation::Pill.allows_panel_ui());
        assert!(VerifyPresentation::Pill.allows_pill_ui());
        assert!(VerifyPresentation::Blocking.allows_panel_ui());
        assert!(VerifyPresentation::Manual.allows_panel_ui());

        let (r1, pres1, _) = match coord.join_or_start(VerifyPresentation::Silent, t0, false) {
            VerifyJoin::Leader { round, presentation, escalate_notify, .. } => (round, presentation, escalate_notify),
            _ => panic!("expected leader"),
        };
        let _ = coord.join_or_start(VerifyPresentation::Pill, t0 + Duration::from_millis(20), false);
        assert_eq!(VerifyPresentation::from_u8(pres1.load(Ordering::SeqCst)), VerifyPresentation::Pill);
        // Joining with Silent must NEVER downgrade Pill
        let _ = coord.join_or_start(VerifyPresentation::Silent, t0 + Duration::from_millis(30), false);
        assert_eq!(VerifyPresentation::from_u8(pres1.load(Ordering::SeqCst)), VerifyPresentation::Pill);
        let _ = coord.join_or_start(VerifyPresentation::Blocking, t0 + Duration::from_millis(40), false);
        assert_eq!(VerifyPresentation::from_u8(pres1.load(Ordering::SeqCst)), VerifyPresentation::Blocking);
        coord.finish_flight(r1, true, false, VerifyPresentation::Blocking, t0 + Duration::from_secs(1));
    }

    #[test]
    fn api_challenge_429_backoff_coalesces_hits_and_resets_after_healthy_response() {
        let mut classifier = Cf429AdaptiveClassifier::default();
        let now = Instant::now();
        let first_deadline = now + Duration::from_secs(30);
        assert_eq!(classifier.backoff_until(now), first_deadline);
        assert_eq!(classifier.backoff_until(now + Duration::from_secs(29)), first_deadline);
        assert_eq!(classifier.consecutive_hits(), 1);
        assert_eq!(classifier.backoff_until(first_deadline), first_deadline + Duration::from_secs(60));
        assert_eq!(classifier.consecutive_hits(), 2);
        classifier.note_healthy_2xx();
        assert_eq!(classifier.backoff_until(first_deadline), first_deadline + Duration::from_secs(30));
    }

    #[test]
    fn p1_call_deadline_pauses_during_cf_interaction_and_enforces_budget() {
        let t0 = Instant::now();
        let mut dl = CallDeadline::new(Duration::from_secs(28), t0);
        assert!(!dl.is_expired(t0 + Duration::from_secs(10)));
        assert_eq!(dl.remaining_ms(t0 + Duration::from_secs(10)), 18_000);

        // User enters Cloudflare Turnstile checkbox for 25 seconds -> clock pauses!
        dl.pause(t0 + Duration::from_secs(10));
        assert!(!dl.is_expired(t0 + Duration::from_secs(35)));
        dl.resume(t0 + Duration::from_secs(35));

        // After resuming, the original 18s budget is still intact!
        assert_eq!(dl.remaining_ms(t0 + Duration::from_secs(35)), 18_000);
        assert!(!dl.is_expired(t0 + Duration::from_secs(50)));
        assert!(dl.is_expired(t0 + Duration::from_secs(54)));
    }

    #[test]
    fn p1_csrf_cooldown_logout_exemption_and_idle_near_expiry_refresh() {
        let t0 = Instant::now();
        let mut csrf = CsrfFailureCooldown::default();
        assert!(!csrf.is_in_cooldown(t0));
        csrf.record_failure(t0);
        assert!(csrf.is_in_cooldown(t0 + Duration::from_secs(10)));
        assert!(!csrf.is_in_cooldown(t0 + Duration::from_secs(31)));
        csrf.record_failure(t0 + Duration::from_secs(40));
        csrf.clear();
        assert!(!csrf.is_in_cooldown(t0 + Duration::from_secs(41)));

        // Logout DELETE /session/:u and temporary QR key self-revoke must be exempt from 401/403 session self-heal!
        assert!(is_logout_exempt_from_session_recovery("DELETE", "https://linux.do/session/jedilus"));
        assert!(is_logout_exempt_from_session_recovery("delete", "https://linux.do/session/alice.json"));
        assert!(is_logout_exempt_from_session_recovery("POST", "https://linux.do/user-api-key/revoke.json"));
        assert!(!is_logout_exempt_from_session_recovery("POST", "https://linux.do/user-api-key.json"));
        assert!(!is_logout_exempt_from_session_recovery("GET", "https://linux.do/session/current.json"));
        assert!(!is_logout_exempt_from_session_recovery("POST", "https://linux.do/posts.json"));

        // Zero-resident idle near-expiry silent refresh (>= 10.5h, idle fg == 0, not verifying)
        assert!(!should_trigger_near_expiry_silent_refresh(Some(36_000), 0, false));
        assert!(!should_trigger_near_expiry_silent_refresh(Some(38_500), 1, false));
        assert!(!should_trigger_near_expiry_silent_refresh(Some(38_500), 0, true));
        assert!(should_trigger_near_expiry_silent_refresh(Some(38_500), 0, false));
    }

    #[test]
    fn foreground_post_creation_has_room_for_a_slow_receipt_within_the_write_deadline() {
        let spec = POST_CREATION_TIMEOUTS;
        let now = Instant::now();
        assert!(spec.fetch_timeout_ms > compute_bridge_timeouts(false, false, false).fetch_timeout_ms);
        assert!(spec.js_hard_cap_ms >= spec.csrf_timeout_ms + spec.fetch_timeout_ms);
        assert!(spec.rust_ipc_timeout_secs * 1000 >= spec.js_hard_cap_ms + 5_000);
        assert!(CallDeadline::for_request(false, false, now).remaining_ms(now) > spec.rust_ipc_timeout_secs * 1000);
    }

    #[test]
    fn bridge_timeouts_and_call_deadlines_never_invert_across_all_lanes() {
        let now = Instant::now();
        let cases = [
            (true, true, false),   // background read
            (false, true, false),  // background write (mark-read, drafts)
            (false, true, true),   // timings telemetry
            (true, false, false),  // foreground read
            (false, false, false), // foreground write
        ];
        for (is_read, is_bg, is_timings) in cases {
            let spec = compute_bridge_timeouts(is_read, is_bg, is_timings);
            assert!(
                spec.js_hard_cap_ms >= spec.fetch_timeout_ms + spec.csrf_timeout_ms,
                "JS hard cap must cover CSRF + primary fetch for ({is_read}, {is_bg}, {is_timings}): {spec:?}"
            );
            assert!(
                spec.rust_ipc_timeout_secs * 1000 >= spec.js_hard_cap_ms + 5_000,
                "Rust IPC timeout must exceed JS hard cap by >= 5s for ({is_read}, {is_bg}, {is_timings}): {spec:?}"
            );
            let dl = CallDeadline::for_request(is_read, is_bg, now);
            assert!(
                dl.remaining_ms(now) > spec.rust_ipc_timeout_secs * 1000,
                "CallDeadline ({}) must exceed Rust IPC timeout ({}ms) for ({is_read}, {is_bg}, {is_timings})",
                dl.remaining_ms(now),
                spec.rust_ipc_timeout_secs * 1000
            );
        }
    }

    #[test]
    fn evaluate_verify_outcome_blocks_stale_unchallenged_404_whitewashing() {
        let mut auth = CfClearanceAuthority::default();
        auth.confirm_healthy("cf_stale", 1_700_000_000_000);
        auth.note_challenged(Some("cf_stale"));

        let mut baseline = std::collections::HashSet::new();
        baseline.insert("cf_stale".to_string());

        // 1. `/challenge` hits Discourse 404 without rotating `cf_stale` -> MUST be StaleUnchallenged404!
        assert_eq!(
            auth.evaluate_verify_outcome(&baseline, &["cf_stale".to_string()], true, true),
            VerifyTicketOutcome::StaleUnchallenged404
        );
        // `cf_stale` remains marked challenged (never washed clean!)
        assert!(auth.is_challenged("cf_stale"));

        // 2. `/challenge` mints fresh `cf_fresh` -> Rotated!
        assert_eq!(
            auth.evaluate_verify_outcome(
                &baseline,
                &["cf_stale".to_string(), "cf_fresh".to_string()],
                true,
                true
            ),
            VerifyTicketOutcome::Rotated
        );

        // 3. Unchallenged prewarm with healthy existing `cf_valid` -> ExistingValid!
        let mut healthy_auth = CfClearanceAuthority::default();
        healthy_auth.confirm_healthy("cf_valid", 1_700_000_000_000);
        let mut healthy_base = std::collections::HashSet::new();
        healthy_base.insert("cf_valid".to_string());
        assert_eq!(
            healthy_auth.evaluate_verify_outcome(&healthy_base, &["cf_valid".to_string()], false, true),
            VerifyTicketOutcome::ExistingValid
        );

        // 4. Empty cookie store -> Absent!
        assert_eq!(
            healthy_auth.evaluate_verify_outcome(&healthy_base, &[], false, true),
            VerifyTicketOutcome::Absent
        );
    }

    #[test]
    fn background_challenge_tracker_isolates_write_streaks_from_get_200() {
        let t0 = Instant::now();
        let mut tr = BackgroundChallengeTracker::default();

        // 1. Concurrent background GET challenges within 5s deduplicate into 1 wave
        assert!(!tr.note_background_challenge(false, t0));
        assert!(!tr.note_background_challenge(false, t0 + Duration::from_secs(2)));
        assert_eq!(tr.read_waves(), 1);
        assert!(!tr.note_background_challenge(false, t0 + Duration::from_secs(6)));
        assert_eq!(tr.read_waves(), 2);
        assert!(tr.note_background_challenge(false, t0 + Duration::from_secs(12)));
        assert_eq!(tr.read_waves(), 3);

        // Foreground GET 200 clears read waves
        tr.note_healthy_response(false);
        assert_eq!(tr.read_waves(), 0);

        // 2. Background write challenges (`POST /drafts.json`, `PUT /notifications/mark-read.json`):
        //    1st hit stays quiet; 2nd hit escalates; interleaved `GET 200` MUST NOT clear `consecutive_write_hits`!
        assert!(!tr.note_background_challenge(true, t0 + Duration::from_secs(15)));
        assert_eq!(tr.consecutive_write_hits(), 1);
        tr.note_healthy_response(false); // Foreground GET /t/123.json -> 200 OK
        assert!(tr.has_unresolved_write_challenges());
        assert_eq!(tr.consecutive_write_hits(), 1);

        // Next background write 403 immediately escalates (`consecutive_write_hits == 2`)!
        assert!(tr.note_background_challenge(true, t0 + Duration::from_secs(18)));
        assert_eq!(tr.consecutive_write_hits(), 2);

        // Only a healthy write 2xx (or explicit verification reset) clears `consecutive_write_hits`!
        tr.note_healthy_response(true);
        assert!(!tr.has_unresolved_write_challenges());
        assert_eq!(tr.consecutive_write_hits(), 0);
    }

    #[test]
    fn abandoned_flight_and_guard_drop_never_arm_backoff_or_penalize_failures() {
        let t0 = Instant::now();
        let coord = Arc::new(StdMutex::new(VerifyCoordinator::default()));

        // 1. Silent prewarm abandoned (e.g. unchallenged 404 with zero cf_clearance) -> 0 silent backoff!
        let (r1, p1) = match coord.lock().unwrap().join_or_start(VerifyPresentation::Silent, t0, false) {
            VerifyJoin::Leader { round, presentation, .. } => (round, presentation),
            _ => panic!("expected leader"),
        };
        let guard1 = VerifyFlightGuard::new(Arc::clone(&coord), r1, p1);
        let out1 = guard1.abandon(t0 + Duration::from_secs(1));
        assert!(!out1.passed);
        let snap1 = coord.lock().unwrap().snapshot(t0 + Duration::from_secs(1));
        assert!(!snap1.active);
        assert_eq!(snap1.consecutive_failures, 0);
        assert_eq!(snap1.silent_backoff_remain_ms, 0);

        // 2. Blocking leader dropped mid-flight -> followers wake up cleanly and `consecutive_failures` stays 0!
        let (r2, p2) = match coord.lock().unwrap().join_or_start(VerifyPresentation::Blocking, t0 + Duration::from_secs(2), false) {
            VerifyJoin::Leader { round, presentation, .. } => (round, presentation),
            _ => panic!("expected leader"),
        };
        let mut follower_rx = match coord.lock().unwrap().join_or_start(VerifyPresentation::Blocking, t0 + Duration::from_secs(2), false) {
            VerifyJoin::Follower { rx, .. } => rx,
            _ => panic!("expected follower"),
        };
        {
            let _guard2 = VerifyFlightGuard::new(Arc::clone(&coord), r2, p2);
            // `_guard2` dropped here without `.complete(...)`
        }
        let follower_out = follower_rx.borrow_and_update().expect("follower must receive outcome on drop");
        assert!(!follower_out.passed);
        let snap2 = coord.lock().unwrap().snapshot(t0 + Duration::from_secs(3));
        assert!(!snap2.active);
        assert_eq!(snap2.consecutive_failures, 0);
        assert_eq!(snap2.cooldown_remain_ms, 0);
    }

    #[test]
    fn rejected_replay_stops_once_and_read_success_preserves_a_blocked_write() {
        let t0 = Instant::now();
        let coord = Arc::new(StdMutex::new(VerifyCoordinator::default()));

        // Round 1 passes initial verification
        let (r1, p1) = match coord.lock().unwrap().join_or_start_with_context(
            VerifyPresentation::Blocking,
            t0,
            false,
            true,
            "net_sig_v1",
        ) {
            VerifyJoin::Leader {
                round,
                presentation,
                ..
            } => (round, presentation),
            _ => panic!("expected round 1 leader"),
        };
        let out1 = VerifyFlightGuard::new(Arc::clone(&coord), r1, p1)
            .complete(true, t0 + Duration::from_secs(1));
        assert!(out1.passed);

        {
            let mut c = coord.lock().unwrap();
            c.note_write_challenge();
            assert_eq!(c.record_ineffective_clearance(r1, t0 + Duration::from_secs(2)), 60_000);
            assert_eq!(c.record_ineffective_clearance(r1, t0 + Duration::from_secs(6)), 56_000);
            assert!(!c.finish_flight(r1, true, false, VerifyPresentation::Blocking, t0 + Duration::from_secs(7)).passed);
            c.note_healthy_response(false, false);
            let snapshot = c.snapshot(t0 + Duration::from_secs(10));
            assert_eq!(snapshot.cooldown_remain_ms, 52_000);
            assert!(snapshot.unresolved_write_challenge);
        }

        // A genuine healthy write 2xx clears the unresolved write challenge and breaker cleanly
        coord.lock().unwrap().note_healthy_response(true, false);
        let snap_healed = coord.lock().unwrap().snapshot(t0 + Duration::from_secs(11));
        assert!(!snap_healed.unresolved_write_challenge);
        assert_eq!(snap_healed.ineffective_strikes, 0);
        assert_eq!(snap_healed.cooldown_remain_ms, 0);
    }

    #[test]
    fn explicit_confirmation_during_backoff_only_resolves_the_same_read() {
        let mut c = Cf429AdaptiveClassifier::default();
        let now = Instant::now();
        c.for_operation(now, Some(1), false);
        let early = now + Duration::from_secs(1);
        assert!(!c.confirm(Some(1), early));
        assert!(!c.confirm_read(Some(2), early, true));
        assert!(c.confirm_read(Some(1), early, true));
        assert_eq!(c.consecutive_hits(), 0);
    }

    #[test]
    fn only_the_same_manually_retried_read_escalates() {
        let mut c = Cf429AdaptiveClassifier::default();
        let now = Instant::now();
        let first = c.for_operation(now, Some(1), false);
        assert!(!c.confirm(Some(2), first));
        let second = c.for_operation(first, Some(1), true);
        assert_eq!(second - first, Duration::from_secs(60));
        assert_eq!(c.for_operation(second, Some(2), true) - second, Duration::from_secs(30));
        let third = second + Duration::from_secs(30);
        assert_eq!(c.for_operation(third, Some(2), false) - third, Duration::from_secs(30));
    }

    #[test]
    fn user_dismiss_snoozes_ordinary_requests_until_network_switch_or_explicit_retry() {
        let t0 = Instant::now();
        let coord = Arc::new(StdMutex::new(VerifyCoordinator::default()));

        coord.lock().unwrap().record_user_dismiss("wifi_office", t0);
        assert!(
            coord
                .lock()
                .unwrap()
                .is_user_dismiss_snoozed("wifi_office", t0 + Duration::from_secs(30))
                .unwrap_or(0)
                >= 149_000
        );

        // Background escalation and ordinary foreground requests stay snoozed.
        assert!(matches!(
            coord.lock().unwrap().join_or_start_with_context(
                VerifyPresentation::Proactive,
                t0 + Duration::from_secs(30),
                false,
                false,
                "wifi_office",
            ),
            VerifyJoin::BlockedByCooldown {
                ineffective: false,
                ..
            }
        ));
        assert!(matches!(
            coord.lock().unwrap().join_or_start_with_context(
                VerifyPresentation::Blocking,
                t0 + Duration::from_secs(31),
                false,
                false,
                "wifi_office",
            ),
            VerifyJoin::BlockedByCooldown {
                ineffective: false,
                ..
            }
        ));

        // An explicit foreground retry may open the window again.
        let (rw, pw) = match coord.lock().unwrap().join_or_start_with_context(
            VerifyPresentation::Blocking,
            t0 + Duration::from_secs(32),
            false,
            true,
            "wifi_office",
        ) {
            VerifyJoin::Leader {
                round,
                presentation,
                ..
            } => (round, presentation),
            _ => panic!("explicit retry must bypass user-dismiss snooze"),
        };
        let _ = VerifyFlightGuard::new(Arc::clone(&coord), rw, pw)
            .abandon(t0 + Duration::from_secs(33));

        // Manual verify click (`VerifyPresentation::Manual`) also bypasses snooze anytime
        let (rm, pm) = match coord.lock().unwrap().join_or_start_with_context(
            VerifyPresentation::Manual,
            t0 + Duration::from_secs(34),
            false,
            false,
            "wifi_office",
        ) {
            VerifyJoin::Leader {
                round,
                presentation,
                ..
            } => (round, presentation),
            _ => panic!("manual verify click must bypass user-dismiss snooze"),
        };
        let _ = VerifyFlightGuard::new(Arc::clone(&coord), rm, pm)
            .abandon(t0 + Duration::from_secs(35));

        // Switching network route (`"hotspot_5g" != "wifi_office"`) automatically clears the 180s snooze!
        assert!(coord
            .lock()
            .unwrap()
            .is_user_dismiss_snoozed("hotspot_5g", t0 + Duration::from_secs(40))
            .is_none());
        let (rp, pp) = match coord.lock().unwrap().join_or_start_with_context(
            VerifyPresentation::Proactive,
            t0 + Duration::from_secs(40),
            false,
            false,
            "hotspot_5g",
        ) {
            VerifyJoin::Leader {
                round,
                presentation,
                ..
            } => (round, presentation),
            _ => panic!("proactive check must run immediately after network switch"),
        };
        let _ = VerifyFlightGuard::new(Arc::clone(&coord), rp, pp)
            .abandon(t0 + Duration::from_secs(41));
    }

    #[test]
    fn proactive_presentation_and_cold_background_write_immediate_escalation() {
        assert!(VerifyPresentation::Silent < VerifyPresentation::Pill);
        assert!(VerifyPresentation::Pill < VerifyPresentation::Proactive);
        assert!(VerifyPresentation::Proactive < VerifyPresentation::Blocking);
        assert!(VerifyPresentation::Blocking < VerifyPresentation::Manual);
        assert!(!VerifyPresentation::Proactive.allows_pill_ui());
        assert!(!VerifyPresentation::Proactive.allows_panel_ui());

        let t0 = Instant::now();
        let mut cold_tr = BackgroundChallengeTracker::default();
        // When no healthy incumbent clearance exists, 1st background write challenge escalates immediately
        assert!(cold_tr.note_background_challenge_with_health(true, false, t0));

        let mut warm_tr = BackgroundChallengeTracker::default();
        // When a healthy incumbent exists, 1st transient background write stays quiet, 2nd escalates
        assert!(!warm_tr.note_background_challenge_with_health(true, true, t0));
        assert!(warm_tr.note_background_challenge_with_health(
            true,
            true,
            t0 + Duration::from_secs(3)
        ));
    }

    #[test]
    fn force_refresh_clamps_non_manual_and_preserves_session_cookies() {
        // Invariant 1: strictly Manual-only & non-sticky
        assert!(!effective_force_refresh(VerifyPresentation::Silent, true));
        assert!(!effective_force_refresh(VerifyPresentation::Pill, true));
        assert!(!effective_force_refresh(VerifyPresentation::Proactive, true));
        assert!(!effective_force_refresh(VerifyPresentation::Blocking, true));
        assert!(!effective_force_refresh(VerifyPresentation::Manual, false));
        assert!(effective_force_refresh(VerifyPresentation::Manual, true));

        // `_t`, `_forum_session`, and Cloudflare bot-management cookies (`__cf_bm`, `_cfuvid`, `cf_chl_rc_*`)
        // MUST NEVER be touched when purging stale `cf_clearance`
        let raw = "_t=secret_login_token; cf_clearance=old_cf_123; __cf_bm=bm_abc; _cfuvid=uv_1; cf_chl_rc_m=1; _forum_session=sess_xyz";
        let stripped = strip_cf_cookies_preserving_session(raw);
        assert_eq!(
            stripped,
            "_t=secret_login_token; __cf_bm=bm_abc; _cfuvid=uv_1; cf_chl_rc_m=1; _forum_session=sess_xyz"
        );
        assert!(stripped.contains("_t=secret_login_token"));
        assert!(stripped.contains("_forum_session=sess_xyz"));
        assert!(stripped.contains("__cf_bm=bm_abc"));
        assert!(!stripped.contains("cf_clearance="));
    }

    #[test]
    fn force_refresh_enforces_single_purge_clean_ip_exit_and_rejects_stale_cookie() {
        let mut auth = CfClearanceAuthority::default();
        auth.confirm_healthy("cf_old", 1_700_000_000_000);
        let mut stale_cf = std::collections::HashSet::new();
        stale_cf.insert("cf_old".to_string());

        // 1. After single pre-navigate purge (`stale_purged_once = true`), brand-new cookie -> PassRotated
        let rotated = auth.evaluate_verify_outcome(
            &stale_cf,
            &["cf_new_fresh".to_string()],
            true, // require_fresh = had_challenged || effective_force_refresh
            true,
        );
        assert_eq!(rotated, VerifyTicketOutcome::Rotated);
        assert_eq!(
            evaluate_force_refresh_decision(rotated, true, false, true, false, false),
            ForceRefreshOutcomeDecision::PassRotated
        );

        // 2. Clean-IP zero-loop exit: cookie store empty after purge AND `/session/csrf.json` returns 200 OK -> PassCleanIpNoCookie (NEVER loops or reloads!)
        let absent = auth.evaluate_verify_outcome(&stale_cf, &[], true, true);
        assert_eq!(absent, VerifyTicketOutcome::Absent);
        assert_eq!(
            evaluate_force_refresh_decision(absent, true, false, true, true, false),
            ForceRefreshOutcomeDecision::PassCleanIpNoCookie
        );

        // 3. Clean-IP probe still challenged (`clean_ip_csrf_200_ok = false`) after purge -> FailNoLoop (zero infinite reload!)
        assert_eq!(
            evaluate_force_refresh_decision(absent, true, false, true, false, false),
            ForceRefreshOutcomeDecision::FailNoLoop
        );

        // 4. Stale unchanged `cf_old` somehow persisted after purge -> StaleUnchallenged404 + FailNoLoop (never falsely accepted, never purged a second time!)
        let stale_unchanged =
            auth.evaluate_verify_outcome(&stale_cf, &["cf_old".to_string()], true, true);
        assert_eq!(stale_unchanged, VerifyTicketOutcome::StaleUnchallenged404);
        assert_eq!(
            evaluate_force_refresh_decision(stale_unchanged, true, false, true, true, false),
            ForceRefreshOutcomeDecision::FailNoLoop
        );

        // 5. Reactive non-force verify with healthy existing cookie -> PassExistingValid
        let healthy = auth.evaluate_verify_outcome(&stale_cf, &["cf_old".to_string()], false, true);
        assert_eq!(healthy, VerifyTicketOutcome::ExistingValid);
        assert_eq!(
            evaluate_force_refresh_decision(healthy, false, false, false, false, false),
            ForceRefreshOutcomeDecision::PassExistingValid
        );
    }

    #[test]
    fn user_dismiss_during_manual_force_refresh_arms_snooze_and_blocks_auto_reopen() {
        let t0 = Instant::now();
        let coord = Arc::new(StdMutex::new(VerifyCoordinator::default()));

        // User starts manual force-refresh verify
        let (round, pres) = match coord.lock().unwrap().join_or_start_with_context(
            VerifyPresentation::Manual,
            t0,
            false,
            false,
            "net_sig_home",
        ) {
            VerifyJoin::Leader {
                round,
                presentation,
                ..
            } => (round, presentation),
            _ => panic!("manual force refresh must start as leader"),
        };
        assert!(effective_force_refresh(VerifyPresentation::Manual, true));

        // User closes `×` -> UserDismissed records 180s snooze and abandons flight cleanly
        let snooze_ms = coord
            .lock()
            .unwrap()
            .record_user_dismiss("net_sig_home", t0 + Duration::from_secs(2));
        assert_eq!(snooze_ms, VERIFY_USER_DISMISS_SNOOZE_SECS * 1000);
        let out = VerifyFlightGuard::new(Arc::clone(&coord), round, pres)
            .abandon(t0 + Duration::from_secs(2));
        assert!(!out.passed);

        // Subsequent Proactive / Blocking auto-triggers MUST NOT auto-reopen during snooze!
        let auto_join = coord.lock().unwrap().join_or_start_with_context(
            VerifyPresentation::Blocking,
            t0 + Duration::from_secs(10),
            false,
            false,
            "net_sig_home",
        );
        assert!(matches!(auto_join, VerifyJoin::BlockedByCooldown { .. }));

        // Only explicit Manual user click clears snooze and can start a new round
        let manual_again = coord.lock().unwrap().join_or_start_with_context(
            VerifyPresentation::Manual,
            t0 + Duration::from_secs(15),
            false,
            false,
            "net_sig_home",
        );
        assert!(matches!(manual_again, VerifyJoin::Leader { .. }));
    }

    #[test]
    fn clean_ip_probe_settle_handles_webkit_commit_race_transient_and_definitive_outcomes() {
        // 1. Response classifier separates transient abort (status=0) from Clean200 and DefinitiveBlocked
        assert_eq!(
            classify_clean_ip_xhr_response(0, ""),
            CleanIpProbeResult::TransientRetry
        );
        assert_eq!(
            classify_clean_ip_xhr_response(200, ""),
            CleanIpProbeResult::Clean200
        );
        assert_eq!(
            classify_clean_ip_xhr_response(200, "challenge"),
            CleanIpProbeResult::DefinitiveBlocked
        );
        assert_eq!(
            classify_clean_ip_xhr_response(403, "challenge"),
            CleanIpProbeResult::DefinitiveBlocked
        );
        assert_eq!(
            classify_clean_ip_xhr_response(403, ""),
            CleanIpProbeResult::DefinitiveBlocked
        );

        // 2. While WKWebView is still mid-commit (`!page_settled`), wait cleanly without reloading `/challenge`
        assert_eq!(
            decide_clean_ip_settle_action(false, 1, None, 0),
            CleanIpSettleAction::WaitNoReload
        );
        assert_eq!(
            decide_clean_ip_settle_action(false, MAX_CLEAN_IP_SETTLE_TICKS - 1, None, 0),
            CleanIpSettleAction::WaitNoReload
        );
        // Bounded cap: if document never settles after MAX_CLEAN_IP_SETTLE_TICKS, exit cleanly (false -> FailNoLoop)
        assert_eq!(
            decide_clean_ip_settle_action(false, MAX_CLEAN_IP_SETTLE_TICKS, None, 0),
            CleanIpSettleAction::Proceed {
                clean_ip_csrf_200_ok: false
            }
        );

        // 3. Once settled, transient nav/eval abort (`status=0`) retries within tight attempt cap without reload
        assert_eq!(
            decide_clean_ip_settle_action(true, 2, Some(CleanIpProbeResult::TransientRetry), 1),
            CleanIpSettleAction::WaitNoReload
        );
        assert_eq!(
            decide_clean_ip_settle_action(true, 3, Some(CleanIpProbeResult::TransientRetry), 2),
            CleanIpSettleAction::WaitNoReload
        );
        // At MAX_CLEAN_IP_PROBE_ATTEMPTS -> bounded exit (no infinite loop!)
        assert_eq!(
            decide_clean_ip_settle_action(
                true,
                4,
                Some(CleanIpProbeResult::TransientRetry),
                MAX_CLEAN_IP_PROBE_ATTEMPTS
            ),
            CleanIpSettleAction::Proceed {
                clean_ip_csrf_200_ok: false
            }
        );

        // 4. Clean 200 immediately proceeds as `true` -> PassCleanIpNoCookie
        assert_eq!(
            decide_clean_ip_settle_action(true, 2, Some(CleanIpProbeResult::Clean200), 1),
            CleanIpSettleAction::Proceed {
                clean_ip_csrf_200_ok: true
            }
        );

        // 5. Definitive 403/challenge immediately proceeds as `false` -> FailNoLoop (zero retries!)
        assert_eq!(
            decide_clean_ip_settle_action(true, 2, Some(CleanIpProbeResult::DefinitiveBlocked), 1),
            CleanIpSettleAction::Proceed {
                clean_ip_csrf_200_ok: false
            }
        );
    }

    #[test]
    fn simultaneous_reservations_stagger_only_the_queued_tail() {
        let now = Instant::now();
        let mut pacer = SlidingWindowPacer::new(6, Duration::from_secs(3));
        let delays: Vec<_> = (0..15).map(|_| pacer.reserve(now).as_millis()).collect();
        assert_eq!(&delays[..6], &[0; 6]);
        assert_eq!(&delays[6..9], &[3000, 3100, 3200]);
        assert!(delays[6..].windows(2).all(|w| w[1] - w[0] >= 100));
        assert!(delays.windows(7).all(|w| w[6] - w[0] >= 3000));
        pacer.reset();
        for _ in 0..6 {
            assert_eq!(pacer.reserve(now), Duration::ZERO);
        }
        assert_eq!(pacer.reserve(now), Duration::from_secs(3));
        assert_eq!(
            pacer.reserve(now + Duration::from_secs(3)),
            Duration::from_millis(100)
        );
        assert_eq!(pacer.reserve(now + Duration::from_secs(7)), Duration::ZERO);
    }

    #[test]
    fn sliding_window_pacer_enforces_6_per_3s_ceiling_with_zero_initial_lag() {
        let t0 = Instant::now();
        let mut pacer = SlidingWindowPacer::new(6, Duration::from_secs(3));
        for i in 0..6 {
            assert_eq!(
                pacer.reserve(t0 + Duration::from_millis(i * 100)),
                Duration::ZERO,
                "First 6 requests within 3s must pass with zero lag"
            );
        }
        assert_eq!(
            pacer.reserve(t0 + Duration::from_millis(600)),
            Duration::from_millis(2_400),
            "7th request at +600ms must wait until +3000ms"
        );
        assert_eq!(
            pacer.reserve(t0 + Duration::from_millis(600)),
            Duration::from_millis(2_500),
            "8th concurrent request at +600ms must stagger to +3100ms"
        );
        assert_eq!(
            pacer.reserve(t0 + Duration::from_millis(7_000)),
            Duration::ZERO
        );
    }

    #[test]
    fn post_challenge_confirm_mask_holds_across_slow_commit_and_rotated_candidate_with_hard_cap() {
        assert!(!should_hold_post_challenge_confirm_mask(0, 50, false, 0, true));
        // Slow VPN navigation not yet committed at 1.1s -> hold mask
        assert!(should_hold_post_challenge_confirm_mask(1, 1_100, false, 0, false));
        // Just committed 40ms ago after 1.1s navigation -> 650ms post-commit settle holds mask
        assert!(should_hold_post_challenge_confirm_mask(1, 1_140, true, 40, false));
        // Settled >650ms with rotated candidate awaiting XHR -> hold mask
        assert!(should_hold_post_challenge_confirm_mask(1, 1_900, true, 800, true));
        // Settled >650ms with NO candidate -> release mask so genuine re-challenge is interactive
        assert!(!should_hold_post_challenge_confirm_mask(1, 1_900, true, 800, false));
        // Hard 4.5s cap prevents permanent mask stall
        assert!(!should_hold_post_challenge_confirm_mask(1, 4_600, true, 3_500, true));
    }

    #[test]
    fn non_force_absent_ticket_requires_csrf_200_and_freshly_rotated_30s_guard_matches_mobile() {
        let mut auth = CfClearanceAuthority::default();
        // Cold-boot / select_winner must NOT mark a cookie as freshly rotated in active verify
        auth.select_winner(&[("cf_cold_seed".to_string(), false)], true, 10_000);
        assert!(
            !auth.is_freshly_rotated_within("cf_cold_seed", 30_000, 12_000),
            "Cold-boot seeding must not trigger 30s active-verify rotation guard"
        );

        auth.note_verify_rotated("cf_live_rot", 20_000);
        assert!(auth.is_freshly_rotated_within("cf_live_rot", 30_000, 22_500));
        assert!(!auth.is_freshly_rotated_within("cf_live_rot", 30_000, 55_000));

        // Challenging the ticket immediately revokes 30s rotation protection
        auth.note_challenged(Some("cf_live_rot"));
        assert!(!auth.is_freshly_rotated_within("cf_live_rot", 30_000, 23_000));

        // Passive verify (`effective_force_refresh = false`) hitting bare `/challenge` 404 (`Absent`) after pre-purge:
        // MUST fail when `/session/csrf.json` is not 200 OK (no zero-ticket false pass!)
        assert_eq!(
            evaluate_force_refresh_decision(
                VerifyTicketOutcome::Absent,
                false,
                true,
                true,
                false,
                false
            ),
            ForceRefreshOutcomeDecision::FailNoLoop
        );
        // Only passes when `/session/csrf.json` is confirmed 200 OK
        assert_eq!(
            evaluate_force_refresh_decision(
                VerifyTicketOutcome::Absent,
                false,
                true,
                true,
                true,
                false
            ),
            ForceRefreshOutcomeDecision::PassCleanIpNoCookie
        );
    }

    #[test]
    fn rt_bootstrap_policy_skips_when_cookie_present_and_enforces_exponential_backoff() {
        let mut rt = DiscourseRtBootstrapState::default();
        assert!(!rt.should_run(10_000, false, Some("tok_a"), false, false));
        // When `_rt` is already present in WebView store on cold boot, seed baseline with 0 network scrapes
        assert!(!rt.should_run(10_000, true, Some("tok_a"), true, false));
        assert!(!rt.should_run(60_000, true, Some("tok_a"), true, false));

        // Missing `_rt` triggers bootstrap
        assert!(rt.should_run(70_000, true, Some("tok_a"), false, false));
        rt.record_outcome(false, Some(403), Some("discover"), None, Some("tok_a"), 70_000);
        assert_eq!(rt.effective_failure_cooldown_ms(), 45_000);
        // Suppressed during 45s failure cooldown unless forced
        assert!(!rt.should_run(90_000, true, Some("tok_a"), false, false));
        assert!(rt.should_run(90_000, true, Some("tok_a"), false, true));
        // Success resets streak and caches digested plugin URL
        rt.record_outcome(
            true,
            Some(200),
            Some("post"),
            Some("https://linux.do/assets/plugins/fp.digested.js"),
            Some("tok_a"),
            90_500,
        );
        assert_eq!(rt.failure_streak, 0);
        assert_eq!(
            rt.last_matched_plugin_url.as_deref(),
            Some("https://linux.do/assets/plugins/fp.digested.js")
        );
    }

    #[test]
    fn leaving_nonce_guard_holds_across_old_404_dom_and_passive_manual_penetrates_ineffective_cooldown() {
        // 1. Even when old `/challenge` 404 DOM is still mounted on Windows/Linux (`origin404=true`),
        // matching `leavingNonce` holds the loop until the new navigation commits or 10s safety cap expires.
        assert_eq!(
            evaluate_leaving_nonce_guard("nav_1", Some("nav_1"), true, 220, 10_000),
            (true, false)
        );
        assert_eq!(
            evaluate_leaving_nonce_guard("nav_1", Some(""), true, 440, 10_000),
            (false, true)
        );
        assert_eq!(
            evaluate_leaving_nonce_guard("nav_1", None, false, 220, 10_000),
            (false, false)
        );
        assert_eq!(
            evaluate_leaving_nonce_guard("nav_1", Some("nav_1"), true, 10_000, 10_000),
            (false, true)
        );

        // 2. Gap 3c + 30..60s passive recovery window:
        // Suppose round 1 rotated `cf_rot_1` (not blacklisted in `CfClearanceAuthority`), then single-endpoint
        // replay entered 60s `ineffective_clearance` cooldown.
        let t0 = Instant::now();
        let mut coord = VerifyCoordinator::default();
        let join1 = coord.join_or_start(VerifyPresentation::Blocking, t0, false);
        let round1 = match join1 {
            VerifyJoin::Leader { round, .. } => round,
            _ => panic!("expected Leader"),
        };
        coord.finish_flight(round1, true, false, VerifyPresentation::Blocking, t0 + Duration::from_secs(1));
        let cool_ms = coord.record_ineffective_clearance(round1, t0 + Duration::from_secs(2));
        assert_eq!(cool_ms, 60_000);
        assert!(coord.snapshot(t0 + Duration::from_secs(35)).cooldown_is_ineffective);

        // Auto foreground Blocking verify is suppressed during 60s cooldown:
        assert!(matches!(
            coord.join_or_start(VerifyPresentation::Blocking, t0 + Duration::from_secs(35), false),
            VerifyJoin::BlockedByCooldown { ineffective: true, .. }
        ));
        // Passive manual recovery click (`SideRail` shield / pill -> `VerifyPresentation::Manual`, `force_refresh = false`)
        // penetrates the 60s cooldown immediately:
        assert!(matches!(
            coord.join_or_start(VerifyPresentation::Manual, t0 + Duration::from_secs(35), false),
            VerifyJoin::Leader { .. }
        ));

        // At t=+35s (after 30s rotation guard expired, `last_challenged == None` but `cooldown_is_ineffective == true`),
        // `had_challenged_before_verify` is true -> `ExistingValid` MUST NOT blindly pass without fresh rotation or CSRF 200!
        let mut auth = CfClearanceAuthority::default();
        auth.note_verify_rotated("cf_rot_1", 1_000);
        assert!(!auth.is_challenged("cf_rot_1"));
        assert!(!auth.is_freshly_rotated_within("cf_rot_1", 30_000, 36_000));
        let stale: std::collections::HashSet<String> = ["cf_rot_1".to_string()].into_iter().collect();
        let outcome_35s = auth.evaluate_verify_outcome(&stale, &["cf_rot_1".to_string()], true, true);
        assert_eq!(outcome_35s, VerifyTicketOutcome::StaleUnchallenged404);
        assert_eq!(
            evaluate_force_refresh_decision(outcome_35s, false, true, false, false, false),
            ForceRefreshOutcomeDecision::PurgeOnceAndNavigate
        );
    }

    #[test]
    fn v1124_rotated_xhr_probe_never_blacklists_429_or_5xx_and_adopts_post_submit_429() {
        // 1. 200 OK without challenge -> ConfirmedPass
        assert_eq!(
            evaluate_rotated_xhr_probe(200, false, true, 1, 0, 1),
            RotatedXhrProbeOutcome::ConfirmedPass
        );
        // 2. 429 with cf-mitigated: challenge on 1st attempt -> TransientAbortRetryable (1.5s backoff)
        assert_eq!(
            evaluate_rotated_xhr_probe(429, true, true, 1, 0, 1),
            RotatedXhrProbeOutcome::TransientAbortRetryable
        );
        // 3. 429 with cf-mitigated: challenge on 2nd attempt after post-Turnstile submit redirect (navs >= 1)
        //    -> AdoptRotatedUnderRateLimit (NEVER blacklist brand-new rotated cf_clearance!)
        assert_eq!(
            evaluate_rotated_xhr_probe(429, true, true, 1, 1, 1),
            RotatedXhrProbeOutcome::AdoptRotatedUnderRateLimit
        );
        // 4. 429 before Turnstile submit redirect (navs == 0) after retry -> RejectDoNotRepoll (still NOT RejectMarkChallenged!)
        assert_eq!(
            evaluate_rotated_xhr_probe(429, true, true, 0, 1, 1),
            RotatedXhrProbeOutcome::RejectDoNotRepoll
        );
        // 5. 502 / 503 transient 5xx -> retry once, then RejectDoNotRepoll (never RejectMarkChallenged!)
        assert_eq!(
            evaluate_rotated_xhr_probe(502, false, true, 1, 0, 1),
            RotatedXhrProbeOutcome::TransientAbortRetryable
        );
        assert_eq!(
            evaluate_rotated_xhr_probe(503, true, true, 1, 1, 1),
            RotatedXhrProbeOutcome::RejectDoNotRepoll
        );
        // 6. Genuine 403 -> RejectMarkChallenged immediately
        assert_eq!(
            evaluate_rotated_xhr_probe(403, true, true, 1, 0, 1),
            RotatedXhrProbeOutcome::RejectMarkChallenged
        );
        // 8. Post-challenge mask holds across 1.5s 429/5xx backoff while candidate is unfailed,
        //    and releases promptly (>650ms doc settle) once 403 rejects the candidate so 1st retry shield is never deadlocked!
        assert!(should_hold_post_challenge_confirm_mask(1, 1_800, true, 1_600, true));
        assert!(!should_hold_post_challenge_confirm_mask(1, 900, true, 750, false));
    }

    #[test]
    fn challenge_loop_background_hits_are_counted_without_starting_or_extending_guidance() {
        let mut det = ChallengeLoopDetector::default();
        det.note_verify_passed(1_000);
        det.note_verify_passed(2_000);
        det.note_background_challenge_429(3_000);
        assert_eq!(det.recent_challenge_429_count(3_000), 1);
        assert!(!det.should_show_hint("wifi", 3_000));
        assert!(det.note_challenge_429(4_000));
        det.note_background_challenge_429(600_000);
        assert!(!det.should_show_hint("wifi", 605_000));
        assert_eq!(det.recent_challenge_429_count(605_000), 1);
    }

    #[test]
    fn challenge_loop_detector_replays_proxy_timeline_and_per_network_dismiss() {
        let mut det = ChallengeLoopDetector::default();
        let t0 = 1_765_300_000_000u64;
        // Pass #1 at 23:58:54
        det.note_verify_passed(t0);
        // 44s later challenge-429 -> only 1 pass so far
        assert!(!det.note_challenge_429(t0 + 44_000));
        // Pass #2 at 00:00:03 (+69s)
        det.note_verify_passed(t0 + 69_000);
        assert!(!det.is_loop_detected(t0 + 70_000));
        // 00:08:17 (+563s) challenge-429 within 10min of pass #2 -> loop detected!
        assert!(det.note_challenge_429(t0 + 563_000));
        assert!(det.should_show_hint("netA", t0 + 564_000));
        assert_eq!(det.recent_challenge_429_count(t0 + 564_000), 2);
        assert_eq!(det.last_pass_age_secs(t0 + 564_000), Some(495));

        // Dismiss suppresses hint on netA for 24h, not on netB
        det.dismiss_hint("netA", t0 + 565_000);
        assert!(!det.should_show_hint("netA", t0 + 566_000));
        assert!(det.should_show_hint("netB", t0 + 566_000));
        // After 24h expires, hint can appear again if loop persists
        det.note_verify_passed(t0 + ChallengeLoopDetector::DISMISS_TTL_MS + 1_000_000);
        det.note_verify_passed(t0 + ChallengeLoopDetector::DISMISS_TTL_MS + 1_010_000);
        assert!(det.note_challenge_429(t0 + ChallengeLoopDetector::DISMISS_TTL_MS + 1_020_000));
        assert!(det.should_show_hint("netA", t0 + ChallengeLoopDetector::DISMISS_TTL_MS + 1_021_000));
    }

    #[test]
    fn ech_sticky_ip_rotates_with_60s_debounce_on_short_post_verify_challenge_429() {
        let mut det = ChallengeLoopDetector::default();
        let t0 = 1_765_400_000_000u64;
        // Without a recent verify pass or loop, single cold challenge-429 does not rotate
        det.note_challenge_429(t0);
        assert!(!det.should_rotate_ech_sticky_ip_on_challenge_429(true, false, t0));

        // Pass verify, then hit challenge-429 13s later -> rotate once!
        det.note_verify_passed(t0 + 10_000);
        det.note_challenge_429(t0 + 23_000);
        assert!(!det.should_rotate_ech_sticky_ip_on_challenge_429(false, false, t0 + 23_000));
        assert!(!det.should_rotate_ech_sticky_ip_on_challenge_429(true, true, t0 + 23_000));
        assert!(det.should_rotate_ech_sticky_ip_on_challenge_429(true, false, t0 + 23_000));
        // Debounced within 60s
        assert!(!det.should_rotate_ech_sticky_ip_on_challenge_429(true, false, t0 + 25_000));
        // After 60s cooldown, still within 90s post-pass window -> can rotate again
        assert!(det.should_rotate_ech_sticky_ip_on_challenge_429(true, false, t0 + 85_000));
    }

    #[test]
    fn ech_direct_micro_pacer_preserves_3_free_burst_and_bypasses_when_ech_inactive() {
        let mut pacer = EchDirectMicroPacer::default();
        let t0 = Instant::now();
        for _ in 0..6 {
            assert_eq!(pacer.reserve(false, t0), Duration::ZERO);
        }
        for _ in 0..3 {
            assert_eq!(pacer.reserve(true, t0), Duration::ZERO);
        }
        assert_eq!(pacer.reserve(true, t0), Duration::from_millis(280));
        assert_eq!(pacer.reserve(true, t0), Duration::from_millis(560));
        assert_eq!(
            pacer.reserve(true, t0 + Duration::from_millis(6_600)),
            Duration::ZERO
        );
    }
}

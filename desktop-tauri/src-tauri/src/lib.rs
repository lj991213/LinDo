pub mod bridge;
pub(crate) mod forum_recovery;
pub mod crypto_rsa;
pub mod ech_desktop;
mod network_memory;
pub mod legacy;
#[cfg(target_os = "macos")]
mod macos_update;
#[cfg(target_os = "linux")]
pub mod linux_webview_bridge;
pub mod net_policy;
pub mod platform_bridge;
#[cfg(target_os = "windows")]
pub mod win_webview_bridge;

use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine as _};
use bridge::{
    BridgeEngine, ClearLocalCachesResult, ClipboardMediaItem, ClipboardMediaResult,
    DiagRuntimeSnapshot, ForumMediaPayload, QrLoginGrantDto, SiteHttpResponse,
};
use futures_util::StreamExt;
use legacy::{
    load_or_migrate_state, normalize_discover_section_order, normalize_pinned_topics,
    normalize_theme_style, prune_read_floors_map, save_state, snapshot_active_account_state,
    LocalDraftRecord, PersistedState, PinnedTopicRecord, UserPreferences, UserProfile,
    MAX_PERSISTED_READ_FLOORS,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, RunEvent, State, Theme, WindowEvent};
use tauri_plugin_opener::OpenerExt;

#[cfg(target_os = "macos")]
extern "C" {
    fn lindo_macos_protect_main_webview(webview: *mut std::ffi::c_void);
}

pub(crate) static EXPLICIT_QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);
static DROPPED_FILE_ALLOWLIST: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();

fn dropped_allowlist() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    DROPPED_FILE_ALLOWLIST.get_or_init(|| Mutex::new(HashMap::new()))
}

fn record_os_dropped_paths(paths: &[PathBuf]) {
    let Ok(mut map) = dropped_allowlist().lock() else {
        return;
    };
    let now = Instant::now();
    map.retain(|_, exp| *exp > now);
    let exp = now + Duration::from_secs(30);
    for p in paths.iter().take(20) {
        map.insert(p.clone(), exp);
        if let Ok(canon) = std::fs::canonicalize(p) {
            map.insert(canon, exp);
        }
    }
    while map.len() > 64 {
        if let Some(oldest) = map
            .iter()
            .min_by_key(|(_, v)| **v)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        } else {
            break;
        }
    }
}

fn is_path_os_dropped(path: &Path) -> bool {
    let Ok(mut map) = dropped_allowlist().lock() else {
        return false;
    };
    let now = Instant::now();
    map.retain(|_, exp| *exp > now);
    if map.contains_key(path) {
        return true;
    }
    if let Ok(canon) = std::fs::canonicalize(path) {
        if map.contains_key(&canon) {
            return true;
        }
    }
    false
}

fn guess_mime_from_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "md" => "text/markdown",
        "json" => "application/json",
        "zip" => "application/zip",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        _ => "application/octet-stream",
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountSummary {
    profile: UserProfile,
    needs_login: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BootstrapState {
    current_user: Option<UserProfile>,
    expired_username: Option<String>,
    unread_notifications: i32,
    saved_accounts: Vec<AccountSummary>,
    preferences: UserPreferences,
    read_floors: HashMap<String, i32>,
    drafts: HashMap<String, LocalDraftRecord>,
    pinned_topics: Vec<PinnedTopicRecord>,
}

impl From<&PersistedState> for BootstrapState {
    fn from(state: &PersistedState) -> Self {
        Self {
            current_user: state.current_user.clone(),
            expired_username: state.expired_username.clone(),
            unread_notifications: state.unread_notifications,
            saved_accounts: state.saved_accounts.iter().map(|account| AccountSummary {
                profile: account.profile.clone(),
                needs_login: account.needs_login,
            }).collect(),
            preferences: state.preferences.clone(),
            read_floors: state.read_floors.clone(),
            drafts: state.drafts.clone(),
            pinned_topics: state.pinned_topics.clone(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPayload {
    pub is_authorized: bool,
    pub recent_browser_login_ms: u64,
    state: BootstrapState,
    pub platform: String,
}

#[tauri::command]
async fn bootstrap_state(engine: State<'_, Arc<BridgeEngine>>) -> Result<BootstrapPayload, String> {
    #[cfg(target_os = "macos")]
    {
        static POST_UPDATE_CLEANUP: std::sync::Once = std::sync::Once::new();
        POST_UPDATE_CLEANUP.call_once(|| {
            if std::env::var_os(macos_update::BACKUP_ENV).is_some() {
                tokio::task::spawn_blocking(|| {
                    if let Some(target) = find_running_macos_app_bundle() {
                        macos_update::cleanup_previous_bundle(&target);
                    }
                });
            }
        });
    }
    engine.spawn_warmup();
    let recent_browser_login_ms = engine.recent_browser_login_ms(std::time::Instant::now());
    let snapshot = BootstrapState::from(&*engine.state.lock().unwrap());
    let is_authorized = snapshot.current_user.is_some();
    let platform = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
    .to_string();
    Ok(BootstrapPayload {
        is_authorized,
        recent_browser_login_ms,
        state: snapshot,
        platform,
    })
}

#[tauri::command]
async fn site_request(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    url: String,
    method: String,
    form: Option<HashMap<String, String>>,
    headers: Option<HashMap<String, String>>,
    expected_session: Option<bridge::ExpectedSession>,
) -> Result<SiteHttpResponse, String> {
    engine.request_for_session(&app, &url, &method, form, headers, expected_session.as_ref()).await
}

#[tauri::command]
async fn site_upload(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    filename: String,
    mime: String,
    data_base64: String,
    expected_session: Option<bridge::ExpectedSession>,
    upload_type: Option<String>,
    upload_id: Option<String>,
) -> Result<SiteHttpResponse, String> {
    engine
        .upload(
            &app,
            &filename,
            &mime,
            &data_base64,
            expected_session.as_ref(),
            upload_type.as_deref(),
            upload_id.as_deref(),
        )
        .await
}

#[tauri::command]
async fn cancel_site_upload(
    engine: State<'_, Arc<BridgeEngine>>,
    upload_id: String,
) -> Result<(), String> {
    engine.cancel_upload(&upload_id).await;
    Ok(())
}

#[tauri::command]
async fn read_clipboard_media(
    engine: State<'_, Arc<BridgeEngine>>,
    only_file_urls: Option<bool>,
) -> Result<ClipboardMediaResult, String> {
    engine
        .read_clipboard_media(only_file_urls.unwrap_or(false))
        .await
}

#[tauri::command]
async fn read_dropped_files(
    engine: State<'_, Arc<BridgeEngine>>,
    paths: Vec<String>,
) -> Result<Vec<ClipboardMediaItem>, String> {
    const MAX_FILES: usize = 10;
    const MAX_BYTES: usize = 20 * 1024 * 1024;
    let mut out = Vec::new();
    for raw_path in paths.into_iter().take(MAX_FILES) {
        let p = PathBuf::from(&raw_path);
        if !is_path_os_dropped(&p) {
            continue;
        }
        let Ok(meta) = tokio::fs::metadata(&p).await else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() as usize > MAX_BYTES * 2 {
            continue;
        }
        let orig_name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("attachment")
            .to_string();
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if matches!(ext.as_str(), "heic" | "heif" | "tif" | "tiff" | "bmp") {
            if let Ok(Some(png_b64)) = engine.convert_local_image_to_png(&raw_path).await {
                let stem = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("image");
                out.push(ClipboardMediaItem {
                    filename: format!("{stem}.png"),
                    mime: "image/png".to_string(),
                    data_base64: png_b64,
                });
                continue;
            }
        }
        if meta.len() as usize > MAX_BYTES {
            continue;
        }
        let Ok(bytes) = tokio::fs::read(&p).await else {
            continue;
        };
        if bytes.is_empty() || bytes.len() > MAX_BYTES {
            continue;
        }
        out.push(ClipboardMediaItem {
            filename: orig_name,
            mime: guess_mime_from_ext(&ext).to_string(),
            data_base64: BASE64_STD.encode(&bytes),
        });
    }
    Ok(out)
}

#[tauri::command]
async fn site_fetch_media(
    engine: State<'_, Arc<BridgeEngine>>,
    url: String,
) -> Result<ForumMediaPayload, String> {
    engine.fetch_media(&url).await
}

#[tauri::command]
async fn site_verify(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    login: bool,
    is_dark: bool,
    manual: Option<bool>,
    force_refresh: Option<bool>,
) -> Result<bool, String> {
    engine
        .verify_or_login_with_options(
            &app,
            login,
            is_dark,
            manual.unwrap_or(true),
            force_refresh.unwrap_or(false),
        )
        .await
}

#[tauri::command]
async fn start_browser_auth(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
) -> Result<String, String> {
    engine.start_browser_one_click_auth(&app)
}

#[tauri::command]
async fn update_current_user(
    engine: State<'_, Arc<BridgeEngine>>,
    profile: UserProfile,
) -> Result<(), String> {
    engine.refresh_active_profile(profile).await
}

#[tauri::command]
async fn clear_expired_notice(engine: State<'_, Arc<BridgeEngine>>) -> Result<(), String> {
    let mut st = engine.state.lock().unwrap();
    st.expired_username = None;
    save_state(&st);
    Ok(())
}

#[tauri::command]
async fn switch_account(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    username: String,
) -> Result<bool, String> {
    engine.switch_saved_account(&app, &username).await
}

#[tauri::command]
async fn logout_account(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    remove_saved: bool,
) -> Result<(), String> {
    engine.logout(&app, remove_saved).await
}

#[tauri::command]
async fn remove_saved_account(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    username: String,
) -> Result<(), String> {
    engine.remove_saved_account(&app, &username).await
}

#[tauri::command]
async fn add_account_web_login(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    is_dark: bool,
) -> Result<bool, String> {
    engine.add_account_via_web(&app, is_dark).await
}

#[tauri::command]
async fn import_manual_credential(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    raw_input: String,
    is_dark: bool,
) -> Result<bool, String> {
    engine
        .import_manual_credential(&app, &raw_input, is_dark)
        .await
}

#[tauri::command]
async fn generate_qr_login(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
) -> Result<QrLoginGrantDto, String> {
    engine.create_qr_login(&app).await
}

#[tauri::command]
async fn open_in_app_forum_panel(
    engine: State<'_, Arc<BridgeEngine>>,
    url: String,
    is_dark: bool,
    compact: Option<bool>,
) -> Result<(), String> {
    engine
        .open_forum_web_panel(&url, is_dark, compact.unwrap_or(false))
        .await
}

#[tauri::command]
async fn save_preferences(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    mut preferences: UserPreferences,
) -> Result<(), String> {
    preferences.theme_style = normalize_theme_style(&preferences.theme_style);
    preferences.discover_section_order =
        normalize_discover_section_order(&preferences.discover_section_order);
    let appearance = preferences.appearance.clone();
    let next_ech_mode = preferences.ech_routing_mode.clone();
    let ech_changed = {
        let mut st = engine.state.lock().unwrap();
        let changed = st.preferences.ech_routing_mode != next_ech_mode;
        st.preferences = preferences;
        save_state(&st);
        changed
    };
    if ech_changed {
        engine.on_ech_mode_switched(&app).await;
    } else {
        let snap = ech_desktop::refresh_status_snapshot(&next_ech_mode);
        ech_desktop::notify_ui_ech_updated(&app, &snap);
    }
    if let Some(w) = app.get_webview_window("main") {
        let theme_opt = match appearance.as_str() {
            "dark" => Some(Theme::Dark),
            "light" => Some(Theme::Light),
            _ => None,
        };
        let _ = w.set_theme(theme_opt);
    }
    Ok(())
}

static READ_FLOOR_SAVE_DIRTY: AtomicBool = AtomicBool::new(false);
static READ_FLOOR_SAVE_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const READ_FLOOR_SAVE_DEBOUNCE: Duration = Duration::from_secs(5);

fn apply_read_floor_update(st: &mut PersistedState, topic_id: i64, floor: i32) -> bool {
    let key = topic_id.to_string();
    let prev = st.read_floors.get(&key).copied().unwrap_or(0);
    if floor <= prev {
        return false;
    }
    st.read_floors.insert(key, floor);
    prune_read_floors_map(&mut st.read_floors, MAX_PERSISTED_READ_FLOORS);
    true
}

fn schedule_debounced_read_floor_save(engine: Arc<BridgeEngine>, delay: Duration) {
    READ_FLOOR_SAVE_DIRTY.store(true, Ordering::Release);
    let gen = READ_FLOOR_SAVE_GEN.fetch_add(1, Ordering::AcqRel) + 1;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        if READ_FLOOR_SAVE_GEN.load(Ordering::Acquire) != gen {
            return;
        }
        if !READ_FLOOR_SAVE_DIRTY.swap(false, Ordering::AcqRel) {
            return;
        }
        let snapshot = { engine.state.lock().unwrap().clone() };
        let _ = tokio::task::spawn_blocking(move || {
            save_state(&snapshot);
        })
        .await;
    });
}

fn flush_dirty_read_floors_sync(app: &AppHandle) {
    if !READ_FLOOR_SAVE_DIRTY.swap(false, Ordering::AcqRel) {
        return;
    }
    if let Some(engine) = app.try_state::<Arc<BridgeEngine>>() {
        let snapshot = { engine.state.lock().unwrap().clone() };
        save_state(&snapshot);
    }
}

#[tauri::command]
async fn record_read_floor(
    engine: State<'_, Arc<BridgeEngine>>,
    topic_id: i64,
    floor: i32,
) -> Result<(), String> {
    let mutated = {
        let mut st = engine.state.lock().unwrap();
        apply_read_floor_update(&mut st, topic_id, floor)
    };
    if mutated {
        schedule_debounced_read_floor_save(Arc::clone(engine.inner()), READ_FLOOR_SAVE_DEBOUNCE);
    }
    Ok(())
}

#[tauri::command]
async fn clear_read_history(engine: State<'_, Arc<BridgeEngine>>) -> Result<(), String> {
    READ_FLOOR_SAVE_DIRTY.store(false, Ordering::Release);
    let snapshot = {
        let mut st = engine.state.lock().unwrap();
        st.read_floors.clear();
        st.clone()
    };
    let _ = tokio::task::spawn_blocking(move || {
        save_state(&snapshot);
    })
    .await;
    Ok(())
}

#[tauri::command]
async fn clear_local_caches(
    #[cfg_attr(not(target_os = "windows"), allow(unused_variables))] app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
) -> Result<ClearLocalCachesResult, String> {
    let result = engine.clear_local_caches();
    #[cfg(target_os = "windows")]
    win_webview_bridge::trim_webview_memory(&app);
    Ok(result)
}

#[tauri::command]
async fn save_local_draft(
    engine: State<'_, Arc<BridgeEngine>>,
    draft: LocalDraftRecord,
) -> Result<(), String> {
    let snapshot = {
        let mut st = engine.state.lock().unwrap();
        st.drafts.insert(draft.key.clone(), draft);
        st.clone()
    };
    let _ = tokio::task::spawn_blocking(move || save_state(&snapshot)).await;
    Ok(())
}

#[tauri::command]
async fn delete_local_draft(
    engine: State<'_, Arc<BridgeEngine>>,
    key: String,
) -> Result<(), String> {
    let snapshot = {
        let mut st = engine.state.lock().unwrap();
        if st.drafts.remove(&key).is_some() {
            Some(st.clone())
        } else {
            None
        }
    };
    if let Some(snapshot) = snapshot {
        let _ = tokio::task::spawn_blocking(move || save_state(&snapshot)).await;
    }
    Ok(())
}

#[tauri::command]
async fn save_pinned_topics(
    engine: State<'_, Arc<BridgeEngine>>,
    topics: Vec<PinnedTopicRecord>,
) -> Result<Vec<PinnedTopicRecord>, String> {
    let normalized = normalize_pinned_topics(topics);
    let snapshot = {
        let mut st = engine.state.lock().unwrap();
        st.pinned_topics = normalized.clone();
        snapshot_active_account_state(&mut st);
        st.clone()
    };
    let _ = tokio::task::spawn_blocking(move || {
        save_state(&snapshot);
    })
    .await;
    Ok(normalized)
}

fn message_badge(st: &PersistedState) -> i32 {
    let chat = st.chat_badge
        .filter(|(id, _)| st.current_user.as_ref().is_some_and(|user| user.user_id == *id))
        .map_or(0, |(_, count)| count);
    st.unread_notifications.max(0).saturating_add(chat)
}

#[tauri::command]
async fn set_unread_badge(
    engine: State<'_, Arc<BridgeEngine>>,
    count: Option<i32>,
    chat_owner: Option<String>,
    chat_count: Option<i32>,
) -> Result<(), String> {
    let badge = {
        let mut st = engine.state.lock().unwrap();
        if let (Some(owner), Some(chat)) = (chat_owner, chat_count) {
            let Some(id) = st.current_user.as_ref()
                .filter(|user| user.username.eq_ignore_ascii_case(&owner))
                .map(|user| user.user_id)
            else { return Ok(()) };
            st.chat_badge = Some((id, chat.max(0)));
        }
        if let Some(value) = count {
            if st.unread_notifications != value {
                st.unread_notifications = value;
                save_state(&st);
            }
        }
        message_badge(&st)
    };
    engine.set_dock_badge(badge).await;
    Ok(())
}

static INSTALL_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/lucaslus/LinDo/releases/latest";
const GITHUB_RELEASES_LIST_API: &str =
    "https://api.github.com/repos/lucaslus/LinDo/releases";
const GITHUB_RELEASES_PAGE: &str = "https://github.com/lucaslus/LinDo/releases";
const PAGES_STATIC_UPDATE_MANIFEST_URL: &str =
    "https://lucaslus.github.io/LinDo/update-manifest.json";
const RELEASE_ASSET_STATIC_UPDATE_MANIFEST_URL: &str =
    "https://github.com/lucaslus/LinDo/releases/latest/download/update-manifest.json";
const GITHUB_LATEST_RELEASE_REDIRECT_URL: &str =
    "https://github.com/lucaslus/LinDo/releases/latest";

static UPDATE_ETAG_CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, (String, String)>>> =
    std::sync::OnceLock::new();
static LAST_CHECKED_UPDATE_CACHE: std::sync::OnceLock<
    std::sync::Mutex<(Option<(std::time::Instant, DesktopUpdateInfo)>, Option<(std::time::Instant, DesktopUpdateInfo)>)>,
> = std::sync::OnceLock::new();

fn update_etag_cache() -> &'static std::sync::Mutex<HashMap<String, (String, String)>> {
    UPDATE_ETAG_CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn last_checked_update_cache() -> &'static std::sync::Mutex<(
    Option<(std::time::Instant, DesktopUpdateInfo)>,
    Option<(std::time::Instant, DesktopUpdateInfo)>,
)> {
    LAST_CHECKED_UPDATE_CACHE.get_or_init(|| std::sync::Mutex::new((None, None)))
}

fn remember_checked_update(channel: UpdateChannel, info: &DesktopUpdateInfo) {
    if let Ok(mut guard) = last_checked_update_cache().lock() {
        let entry = Some((std::time::Instant::now(), info.clone()));
        match channel {
            UpdateChannel::Stable => guard.0 = entry,
            UpdateChannel::Beta => guard.1 = entry,
        }
    }
}

fn take_recent_checked_update(channel: UpdateChannel, expected_version: &str) -> Option<DesktopUpdateInfo> {
    let guard = last_checked_update_cache().lock().ok()?;
    let slot = match channel {
        UpdateChannel::Stable => &guard.0,
        UpdateChannel::Beta => &guard.1,
    };
    let (at, info) = slot.as_ref()?;
    if at.elapsed() > std::time::Duration::from_secs(900) {
        return None;
    }
    if info.latest_version.trim() == expected_version.trim() && valid_sha256(info.sha256.trim()) {
        Some(info.clone())
    } else {
        None
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UpdateChannel {
    Stable,
    Beta,
}

impl UpdateChannel {
    fn from_opt(raw: Option<&str>) -> Result<Self, String> {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            None | Some("") | Some("stable") => Ok(Self::Stable),
            Some("beta") => Ok(Self::Beta),
            Some(other) => Err(format!("不支持的更新通道: {other}")),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub arch: String,
    pub zip_url: String,
    pub dmg_url: String,
    pub sha256: String,
    pub updated_at: String,
    pub notes: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UpdateProgressEvent {
    stage: String,
    downloaded_bytes: u64,
    total_bytes: u64,
    percent: u8,
    message: String,
}

/// Parses and compares two SemVer 2.0.0 version strings (ignoring leading `v`/`V` and `+build` metadata).
/// Per SemVer 2.0.0 §11, a normal release has higher precedence than any pre-release with the same
/// `(major, minor, patch)` (e.g., `1.1.58 > 1.1.58-beta.1`), and dot-separated pre-release identifiers
/// compare numeric segments as integers (`1.1.58-beta.10 > 1.1.58-beta.2`, `1.1.58-rc.1 > 1.1.58-beta.9`).
fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
    fn parse_parts(v: &str) -> ((u32, u32, u32), Option<Vec<&str>>) {
        let trimmed = v.trim().trim_start_matches(['v', 'V']);
        let without_build = trimmed.split('+').next().unwrap_or(trimmed);
        let (core, pre) = match without_build.split_once('-') {
            Some((c, p)) if !p.is_empty() => (c, Some(p.split('.').collect::<Vec<_>>())),
            Some((c, _)) => (c, None),
            None => (without_build, None),
        };
        let mut nums = core.split('.').map(|s| {
            s.chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse::<u32>()
                .unwrap_or(0)
        });
        let tuple = (
            nums.next().unwrap_or(0),
            nums.next().unwrap_or(0),
            nums.next().unwrap_or(0),
        );
        (tuple, pre)
    }

    let (core_a, pre_a) = parse_parts(a);
    let (core_b, pre_b) = parse_parts(b);
    match core_a.cmp(&core_b) {
        std::cmp::Ordering::Equal => {}
        ord => return ord,
    }
    match (pre_a, pre_b) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(ids_a), Some(ids_b)) => {
            for (ia, ib) in ids_a.iter().zip(ids_b.iter()) {
                let na = ia.parse::<u64>().ok();
                let nb = ib.parse::<u64>().ok();
                let ord = match (na, nb) {
                    (Some(x), Some(y)) => x.cmp(&y),
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => ia.cmp(ib),
                };
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            ids_a.len().cmp(&ids_b.len())
        }
    }
}

fn strip_markdown_links_and_urls(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '[' {
            if let Some(close_bracket) = chars[i + 1..].iter().position(|&c| c == ']') {
                let cb = i + 1 + close_bracket;
                if cb + 1 < chars.len() && chars[cb + 1] == '(' {
                    if let Some(close_paren) = chars[cb + 2..].iter().position(|&c| c == ')') {
                        let cp = cb + 2 + close_paren;
                        let url_part: String = chars[cb + 2..cp].iter().collect();
                        if url_part.starts_with("http://") || url_part.starts_with("https://") {
                            for &ch in &chars[i + 1..cb] {
                                out.push(ch);
                            }
                            i = cp + 1;
                            continue;
                        }
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out.split_whitespace()
        .filter(|tok| !tok.starts_with("http://") && !tok.starts_with("https://"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn extract_release_notes_from_markdown(body: &str) -> Vec<String> {
    let mut notes: Vec<String> = Vec::new();
    for raw_line in body.lines() {
        let trimmed = raw_line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("download based on your os") || trimmed.contains("按系统选择下载") {
            break;
        }
        if trimmed.is_empty()
            || trimmed.starts_with('#')
            || trimmed.starts_with('|')
            || trimmed.starts_with('<')
            || trimmed.starts_with("![")
            || trimmed.starts_with("[![")
            || trimmed.starts_with("```")
            || trimmed.starts_with("---")
            || trimmed.starts_with("***")
            || lower.contains("full changelog")
            || trimmed.contains("完整变更记录")
            || lower.contains("what's changed")
            || lower.contains("new contributors")
            || lower.contains("made their first contribution")
        {
            continue;
        }
        let mut cleaned = trimmed
            .trim_start_matches("- ")
            .trim_start_matches("* ")
            .trim_start_matches("• ")
            .trim()
            .to_string();
        if let Some(dot_idx) = cleaned.find(". ") {
            if cleaned[..dot_idx].chars().all(|c| c.is_ascii_digit()) {
                cleaned = cleaned[dot_idx + 2..].trim().to_string();
            }
        }
        if let Some(by_idx) = cleaned.to_ascii_lowercase().find(" by @") {
            if cleaned[by_idx..].contains("http://") || cleaned[by_idx..].contains("https://") {
                cleaned.truncate(by_idx);
            }
        }
        cleaned = strip_markdown_links_and_urls(&cleaned)
            .replace("**", "")
            .replace("__", "")
            .replace('`', "");
        let final_line = cleaned
            .trim()
            .trim_end_matches([':', '：', '-', '·'])
            .trim()
            .to_string();
        if final_line.is_empty()
            || final_line
                .to_ascii_lowercase()
                .starts_with("chore(release)")
        {
            continue;
        }
        if !notes.contains(&final_line) {
            notes.push(final_line);
            if notes.len() >= 6 {
                break;
            }
        }
    }
    notes
}

fn extract_sha256_from_sums(sums_raw: &str, asset_url_or_name: &str) -> Option<String> {
    let target_raw = asset_url_or_name
        .trim()
        .split('?')
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim();
    if target_raw.is_empty() {
        return None;
    }
    for raw_line in sums_raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(ws_idx) = line.find(char::is_whitespace) else {
            continue;
        };
        if ws_idx != 64 {
            continue;
        }
        let hash = &line[..64];
        if !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let file_token = line[ws_idx..]
            .trim()
            .trim_start_matches('*')
            .trim_start_matches("./")
            .rsplit('/')
            .next()
            .unwrap_or("");
        if file_token.eq_ignore_ascii_case(target_raw) {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn official_asset_url(tag: &str, name: &str, url: &str) -> bool {
    let safe_segment = |s: &str| !s.is_empty() && s != "." && s != ".." &&
        s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    safe_segment(tag) && safe_segment(name) &&
        url == format!("{GITHUB_RELEASES_PAGE}/download/{tag}/{name}")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WindowsInstallKind {
    NsisExe,
    Msi,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const WIX_UPGRADE_CODE: &str = "9a4e7c31-62b8-4d95-b7f2-8c1e3409a520";

/// Compresses a standard GUID (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`) into the 32-hex
/// Windows Installer packed GUID format used under `Installer\UpgradeCodes`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn compress_msi_guid(guid: &str) -> Option<String> {
    let clean = guid.trim().trim_start_matches('{').trim_end_matches('}');
    let parts: Vec<&str> = clean.split('-').collect();
    if parts.len() != 5
        || parts[0].len() != 8
        || parts[1].len() != 4
        || parts[2].len() != 4
        || parts[3].len() != 4
        || parts[4].len() != 12
        || !parts
            .iter()
            .all(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return None;
    }
    let mut out = String::with_capacity(32);
    for group in &parts[..3] {
        for ch in group.chars().rev() {
            out.push(ch.to_ascii_uppercase());
        }
    }
    for group in &parts[3..] {
        let bytes = group.as_bytes();
        for pair in bytes.chunks_exact(2) {
            out.push((pair[1] as char).to_ascii_uppercase());
            out.push((pair[0] as char).to_ascii_uppercase());
        }
    }
    Some(out)
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn is_program_files_path(path: &Path) -> bool {
    path.to_string_lossy().split(['\\', '/']).any(|seg| {
        seg.eq_ignore_ascii_case("Program Files")
            || seg.eq_ignore_ascii_case("Program Files (x86)")
    })
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn classify_windows_install_kind(
    exe_path: Option<&Path>,
    has_nsis_uninstaller: bool,
    has_msi_registry_match: bool,
) -> WindowsInstallKind {
    // An NSIS installation always places `uninstall.exe` next to the binary; honor that first
    // so an NSIS install running alongside a stale HKLM MSI record still updates via NSIS.
    if has_nsis_uninstaller {
        return WindowsInstallKind::NsisExe;
    }
    if has_msi_registry_match {
        return WindowsInstallKind::Msi;
    }
    if exe_path.is_some_and(is_program_files_path) {
        return WindowsInstallKind::Msi;
    }
    WindowsInstallKind::NsisExe
}

#[cfg(target_os = "windows")]
fn check_windows_msi_registry(exe_path: Option<&Path>) -> bool {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    let exe_dir_norm = exe_path
        .and_then(|p| p.parent())
        .map(|d| {
            d.to_string_lossy()
                .trim_end_matches(['\\', '/'])
                .to_ascii_lowercase()
        });

    for root_hkey in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let root = RegKey::predef(root_hkey);
        for sub in [
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        ] {
            if let Ok(uninstall_key) = root.open_subkey(sub) {
                for name in uninstall_key.enum_keys().flatten() {
                    if let Ok(entry) = uninstall_key.open_subkey(&name) {
                        let win_installer: u32 = entry.get_value("WindowsInstaller").unwrap_or(0);
                        if win_installer != 1 {
                            continue;
                        }
                        let display_name: String = entry.get_value("DisplayName").unwrap_or_default();
                        if !display_name.trim().eq_ignore_ascii_case("Lindo") {
                            continue;
                        }
                        let install_loc: String =
                            entry.get_value("InstallLocation").unwrap_or_default();
                        let clean_loc = install_loc
                            .trim()
                            .trim_end_matches(['\\', '/'])
                            .to_ascii_lowercase();
                        if clean_loc.is_empty()
                            || exe_dir_norm.as_deref() == Some(clean_loc.as_str())
                        {
                            return true;
                        }
                    }
                }
            }
        }
    }

    if let Some(packed) = compress_msi_guid(WIX_UPGRADE_CODE) {
        for hklm_path in [
            format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\UpgradeCodes\{packed}"),
            format!(r"SOFTWARE\Classes\Installer\UpgradeCodes\{packed}"),
        ] {
            if RegKey::predef(HKEY_LOCAL_MACHINE)
                .open_subkey(&hklm_path)
                .is_ok()
            {
                return true;
            }
        }
        let hkcu_path = format!(r"Software\Microsoft\Installer\UpgradeCodes\{packed}");
        if RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(&hkcu_path)
            .is_ok()
        {
            return true;
        }
    }
    false
}

fn detect_windows_install_kind() -> WindowsInstallKind {
    #[cfg(target_os = "windows")]
    {
        let exe_path = std::env::current_exe().ok();
        let has_nsis_uninstaller = exe_path
            .as_ref()
            .and_then(|p| p.parent())
            .is_some_and(|dir| dir.join("uninstall.exe").is_file());
        let has_msi_registry_match = check_windows_msi_registry(exe_path.as_deref());
        classify_windows_install_kind(
            exe_path.as_deref(),
            has_nsis_uninstaller,
            has_msi_registry_match,
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        WindowsInstallKind::NsisExe
    }
}

#[cfg(test)]
fn parse_github_release_for_desktop(
    release: &serde_json::Value,
    manifest_override: Option<&serde_json::Value>,
    current_version: &str,
    target_os: &str,
    arch: &str,
) -> DesktopUpdateInfo {
    parse_github_release_for_desktop_with_sums_and_kind(
        release,
        manifest_override,
        None,
        current_version,
        target_os,
        arch,
        WindowsInstallKind::NsisExe,
    )
}

#[cfg(test)]
fn parse_github_release_for_desktop_with_sums(
    release: &serde_json::Value,
    manifest_override: Option<&serde_json::Value>,
    sha256_sums_raw: Option<&str>,
    current_version: &str,
    target_os: &str,
    arch: &str,
) -> DesktopUpdateInfo {
    parse_github_release_for_desktop_with_sums_and_kind(
        release,
        manifest_override,
        sha256_sums_raw,
        current_version,
        target_os,
        arch,
        WindowsInstallKind::NsisExe,
    )
}

fn parse_github_release_for_desktop_with_sums_and_kind(
    release: &serde_json::Value,
    manifest_override: Option<&serde_json::Value>,
    sha256_sums_raw: Option<&str>,
    current_version: &str,
    target_os: &str,
    arch: &str,
    windows_install_kind: WindowsInstallKind,
) -> DesktopUpdateInfo {
    parse_github_release_for_desktop_channel(
        release,
        manifest_override,
        sha256_sums_raw,
        current_version,
        target_os,
        arch,
        windows_install_kind,
        false,
    )
}

fn select_latest_beta_release<'a>(releases: &'a [serde_json::Value]) -> Option<&'a serde_json::Value> {
    let mut best: Option<(&'a serde_json::Value, &str, &str)> = None;
    for rel in releases {
        let is_draft = rel.get("draft").and_then(|v| v.as_bool()).unwrap_or(false);
        let is_prerelease = rel.get("prerelease").and_then(|v| v.as_bool()).unwrap_or(false);
        if is_draft || !is_prerelease {
            continue;
        }
        let tag = rel
            .get("tag_name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        if tag.is_empty() {
            continue;
        }
        let published = rel
            .get("published_at")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let is_better = match best {
            None => true,
            Some((_, best_tag, best_pub)) => match compare_semver(tag, best_tag) {
                std::cmp::Ordering::Greater => true,
                std::cmp::Ordering::Equal => published > best_pub,
                std::cmp::Ordering::Less => false,
            },
        };
        if is_better {
            best = Some((rel, tag, published));
        }
    }
    best.map(|(rel, _, _)| rel)
}

#[allow(clippy::too_many_arguments)]
fn parse_github_release_for_desktop_channel(
    release: &serde_json::Value,
    manifest_override: Option<&serde_json::Value>,
    sha256_sums_raw: Option<&str>,
    current_version: &str,
    target_os: &str,
    arch: &str,
    windows_install_kind: WindowsInstallKind,
    allow_prerelease: bool,
) -> DesktopUpdateInfo {
    let tag_name = release
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or(current_version)
        .trim();
    let published_at = release
        .get("published_at")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let default_date = published_at.get(0..10).unwrap_or(published_at).to_string();
    let body_md = release.get("body").and_then(|v| v.as_str()).unwrap_or("");

    let latest_version = tag_name.trim_start_matches(['v', 'V']).to_string();
    let mut zip_url = String::new();
    let mut dmg_url = String::new();
    let mut sha256 = String::new();
    let mut fallback_sha256 = String::new();
    let mut updated_at = default_date;
    let mut notes = extract_release_notes_from_markdown(body_md);

    let is_windows = target_os.eq_ignore_ascii_case("windows");
    let is_linux = target_os.eq_ignore_ascii_case("linux");

    if let Some(assets) = release.get("assets").and_then(|v| v.as_array()) {
        for asset in assets {
            let name = asset
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let dl_url = asset
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let original_name = asset["name"].as_str().unwrap_or("");
            if !official_asset_url(tag_name, original_name, dl_url) {
                continue;
            }
            let digest = asset
                .get("digest")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .strip_prefix("sha256:")
                .filter(|s| valid_sha256(s))
                .unwrap_or("")
                .to_string();

            if is_windows {
                let matches_win_arch = if arch == "arm64" {
                    name.contains("arm64") || name.contains("aarch64")
                } else {
                    !name.contains("arm64") && !name.contains("aarch64")
                };
                if !matches_win_arch {
                    continue;
                }
                match windows_install_kind {
                    WindowsInstallKind::Msi => {
                        // MSI installations MUST upgrade via `.msi` (matching WiX UpgradeCode)
                        // and never auto-install NSIS `.exe` side-by-side.
                        if name.ends_with(".msi") && zip_url.is_empty() {
                            zip_url = dl_url.to_string();
                            dmg_url = dl_url.to_string();
                            if !digest.is_empty() {
                                sha256 = digest;
                            }
                        }
                    }
                    WindowsInstallKind::NsisExe => {
                        // NSIS installations MUST upgrade via `.exe` and never hand users
                        // an `.msi` installer (even in the manual-download fallback).
                        if name.ends_with(".exe") && zip_url.is_empty() {
                            zip_url = dl_url.to_string();
                            dmg_url = dl_url.to_string();
                            if !digest.is_empty() {
                                sha256 = digest;
                            }
                        }
                    }
                }
                continue;
            }

            if is_linux {
                let matches_linux_arch = if arch == "arm64" {
                    name.contains("arm64") || name.contains("aarch64")
                } else {
                    name.contains("x86_64") || name.contains("x64") || name.contains("amd64")
                };
                if !matches_linux_arch {
                    continue;
                }
                if (name.ends_with(".pkg.tar.zst") || name.ends_with(".appimage"))
                    && zip_url.is_empty()
                {
                    zip_url = dl_url.to_string();
                    if !digest.is_empty() {
                        sha256 = digest;
                    }
                } else if (name.ends_with(".deb")
                    || name.ends_with(".rpm")
                    || (name.contains("linux") && name.ends_with(".tar.gz")))
                    && dmg_url.is_empty()
                {
                    dmg_url = dl_url.to_string();
                    if !digest.is_empty() {
                        fallback_sha256 = digest;
                    }
                }
                continue;
            }

            // macOS asset matching (exclude Windows/Linux/Android assets)
            if name.contains("windows")
                || name.contains("win-")
                || name.contains("linux")
                || name.ends_with(".exe")
                || name.ends_with(".msi")
                || name.ends_with(".apk")
                || name.ends_with(".deb")
                || name.ends_with(".rpm")
                || name.ends_with(".appimage")
                || name.ends_with(".pkg.tar.zst")
            {
                continue;
            }
            let matches_arch = if arch == "x64" {
                name.contains("x64") || name.contains("x86_64") || name.contains("intel")
            } else {
                name.contains("arm64") || name.contains("aarch64")
            };
            if !matches_arch {
                continue;
            }
            if name.ends_with(".zip") && zip_url.is_empty() {
                zip_url = dl_url.to_string();
                if !digest.is_empty() {
                    sha256 = digest;
                }
            } else if name.ends_with(".dmg") && dmg_url.is_empty() {
                dmg_url = dl_url.to_string();
                if fallback_sha256.is_empty() && !digest.is_empty() {
                    fallback_sha256 = digest;
                }
            }
        }
    }

    if (is_windows || is_linux) && zip_url.is_empty() && !dmg_url.is_empty() {
        // Never cross-promote Windows package formats (`Msi` vs `NsisExe`), because
        // installing `.exe` on top of an `.msi` install (or vice versa) creates two
        // side-by-side Lindo installations. Clear mismatched `dmg_url` so manual link
        // cleanly opens the GitHub Releases page instead.
        if is_windows {
            dmg_url.clear();
            sha256.clear();
        } else {
            zip_url = dmg_url.clone();
            if sha256.is_empty() && !fallback_sha256.is_empty() {
                sha256 = fallback_sha256;
            }
        }
    } else if !(is_windows || is_linux) && zip_url.is_empty() && !fallback_sha256.is_empty() {
        sha256 = fallback_sha256;
    }

    // The optional manifest supplies display metadata only. Install inputs come from release assets.
    if let Some(desk) = manifest_override.and_then(|m| m.get("desktop")) {
        if let Some(arr) = desk.get("notes").and_then(|x| x.as_array()) {
            let parsed: Vec<String> = arr
                .iter()
                .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect();
            if !parsed.is_empty() {
                notes = parsed;
            }
        }
        if let Some(d) = manifest_override
            .and_then(|m| m.get("updatedAt"))
            .and_then(|x| x.as_str())
        {
            if !d.trim().is_empty() {
                updated_at = d.trim().to_string();
            }
        }
    }

    if sha256.is_empty() {
        if let Some(sums) = sha256_sums_raw {
            let primary_target = if !zip_url.is_empty() {
                zip_url.as_str()
            } else {
                dmg_url.as_str()
            };
            if let Some(found_sha) = extract_sha256_from_sums(sums, primary_target) {
                sha256 = found_sha;
            }
        }
    }

    let is_draft = release
        .get("draft")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let is_prerelease = release
        .get("prerelease")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let channel_ok = if allow_prerelease {
        !is_draft && is_prerelease
    } else {
        !is_draft && !is_prerelease
    };
    let has_pkg = if is_windows {
        !zip_url.is_empty()
    } else {
        !zip_url.is_empty() || !dmg_url.is_empty()
    };
    let has_update = channel_ok
        && has_pkg
        && compare_semver(&latest_version, current_version) == std::cmp::Ordering::Greater;

    if dmg_url.is_empty() {
        dmg_url = if !zip_url.is_empty() {
            zip_url.clone()
        } else {
            GITHUB_RELEASES_PAGE.to_string()
        };
    }

    let arch_tag = if is_windows {
        format!("windows-{arch}")
    } else if is_linux {
        format!("linux-{arch}")
    } else {
        arch.to_string()
    };

    DesktopUpdateInfo {
        current_version: current_version.to_string(),
        latest_version,
        has_update,
        arch: arch_tag,
        zip_url,
        dmg_url,
        sha256,
        updated_at,
        notes,
    }
}

fn apply_desktop_system_proxy(mut builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    #[cfg(target_os = "macos")]
    if !["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|key| std::env::var_os(key).is_some())
    {
        // Match WebKit per destination (including macOS per-host proxy exceptions and PAC).
        builder = builder.proxy(
            reqwest::Proxy::custom(macos_attachment_proxy).no_proxy(reqwest::NoProxy::from_env()),
        );
    }
    #[cfg(not(target_os = "macos"))]
    if !["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|key| std::env::var_os(key).is_some())
    {
        // Mirror the detected Windows/Linux system HTTP/SOCKS proxy so downloads and updates
        // never bypass Clash/v2rayN and leak `cf_clearance` over a mismatched direct exit IP.
        let env = ech_desktop::detect_net_env();
        if let Some(addr) = env.http_proxy {
            if let Ok(proxy) = reqwest::Proxy::all(format!("http://{addr}")) {
                builder = builder.proxy(proxy);
            }
        } else if let Some(ref up) = env.upstream_proxy {
            let scheme = match up.scheme {
                lindo_ech::proxy::UpstreamProxyScheme::Http => "http",
                lindo_ech::proxy::UpstreamProxyScheme::Socks5 => "socks5h",
            };
            let url = format!("{scheme}://{}:{}", up.host, up.port);
            if let Ok(proxy) = reqwest::Proxy::all(url) {
                builder = builder.proxy(proxy);
            }
        }
    }
    builder
}

fn build_update_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    let builder = reqwest::Client::builder()
        .user_agent(concat!("Lindo-Desktop/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(timeout_secs));
    apply_desktop_system_proxy(builder)
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {e}"))
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit())
}

fn require_update_sha256(value: &str) -> Result<&str, String> {
    let value = value.trim();
    valid_sha256(value).then_some(value).ok_or_else(|| "更新包缺少有效的 SHA-256 校验值，请重新检查更新".into())
}

fn is_transient_update_download_status(status: reqwest::StatusCode) -> bool {
    status == reqwest::StatusCode::REQUEST_TIMEOUT
        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
        || status.is_server_error()
}

fn hash_file_sha256(path: &std::path::Path) -> Result<(u64, String), String> {
    let mut file = std::fs::File::open(path)
        .map_err(|e| format!("无法打开已下载安装包进行校验: {e}"))?;
    let mut hasher = Sha256::new();
    let mut total: u64 = 0;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = std::io::Read::read(&mut file, &mut buf)
            .map_err(|e| format!("读取安装包校验失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    Ok((total, hex))
}

async fn stream_download_once_with_resume(
    client: &reqwest::Client,
    url: &str,
    part_path: &std::path::Path,
    on_progress: &mut impl FnMut(u64, u64),
) -> Result<u64, (String, bool)> {
    let resume_from = std::fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);
    let mut req = client.get(url).header("Cache-Control", "no-cache");
    if resume_from > 0 {
        req = req.header("Range", format!("bytes={resume_from}-"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| (format!("无法连接安装包下载源: {e}"), true))?;

    let status = resp.status();
    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && resume_from > 0 {
        return Ok(resume_from);
    }
    if status != reqwest::StatusCode::PARTIAL_CONTENT && !status.is_success() {
        return Err((
            format!("安装包下载失败 (HTTP {})", status.as_u16()),
            is_transient_update_download_status(status),
        ));
    }

    let appending = status == reqwest::StatusCode::PARTIAL_CONTENT && resume_from > 0;
    let content_len = resp.content_length().unwrap_or(0);
    let total_bytes = if appending && content_len > 0 {
        resume_from.saturating_add(content_len)
    } else {
        content_len
    };
    let mut downloaded: u64 = if appending { resume_from } else { 0 };
    on_progress(downloaded, total_bytes);

    let mut file = if appending {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(part_path)
            .map_err(|e| (format!("无法续写本地安装包缓存: {e}"), false))?
    } else {
        std::fs::File::create(part_path)
            .map_err(|e| (format!("无法创建本地安装包文件: {e}"), false))?
    };

    let mut last_emit = std::time::Instant::now();
    let mut stream = resp.bytes_stream();
    let chunk_timeout = std::time::Duration::from_secs(35);

    loop {
        let next_chunk = match tokio::time::timeout(chunk_timeout, stream.next()).await {
            Ok(Some(Ok(c))) => c,
            Ok(Some(Err(e))) => {
                let _ = std::io::Write::flush(&mut file);
                return Err((format!("下载数据包中断: {e}"), true));
            }
            Ok(None) => break,
            Err(_) => {
                let _ = std::io::Write::flush(&mut file);
                return Err(("下载数据流超时，正在尝试断点续传".to_string(), true));
            }
        };
        if let Err(e) = std::io::Write::write_all(&mut file, &next_chunk) {
            drop(file);
            let _ = std::fs::remove_file(part_path);
            return Err((format!("写入本地安装包失败: {e}"), false));
        }
        downloaded += next_chunk.len() as u64;

        if last_emit.elapsed() >= std::time::Duration::from_millis(80) {
            on_progress(downloaded, total_bytes);
            last_emit = std::time::Instant::now();
        }
    }
    if let Err(e) = std::io::Write::flush(&mut file) {
        drop(file);
        let _ = std::fs::remove_file(part_path);
        return Err((format!("刷新安装包缓存失败: {e}"), false));
    }
    drop(file);
    on_progress(downloaded, total_bytes.max(downloaded));
    Ok(downloaded)
}

async fn stream_download_and_verify_sha256(
    url: &str,
    dest_path: &std::path::Path,
    expected_sha256: &str,
    mut on_progress: impl FnMut(u64, u64),
) -> Result<(u64, String), String> {
    let expected = require_update_sha256(expected_sha256)?;
    let client = build_update_http_client(600)?;
    let part_path = dest_path.with_extension(
        dest_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!("{e}.part"))
            .unwrap_or_else(|| "part".to_string()),
    );

    const MAX_ATTEMPTS: usize = 3;
    let mut attempt = 0;
    loop {
        attempt += 1;
        match stream_download_once_with_resume(&client, url, &part_path, &mut on_progress).await {
            Ok(_) => break,
            Err((err, retryable)) if retryable && attempt < MAX_ATTEMPTS => {
                tokio::time::sleep(std::time::Duration::from_millis(700 * (attempt as u64))).await;
                let _ = err;
            }
            Err((err, _)) => return Err(err),
        }
    }

    let (downloaded, actual_hex) = hash_file_sha256(&part_path)?;
    if !actual_hex.eq_ignore_ascii_case(expected) {
        let _ = std::fs::remove_file(&part_path);
        let _ = std::fs::remove_file(dest_path);
        return Err("安装包 SHA-256 完整性校验不一致，已安全拦截安装".to_string());
    }

    if dest_path.exists() {
        let _ = std::fs::remove_file(dest_path);
    }
    std::fs::rename(&part_path, dest_path).or_else(|_| {
        std::fs::copy(&part_path, dest_path)
            .map(|_| {
                let _ = std::fs::remove_file(&part_path);
            })
            .map_err(|e| format!("无法保存已校验安装包: {e}"))
    })?;

    Ok((downloaded, actual_hex))
}

fn current_desktop_target() -> (&'static str, &'static str, String) {
    let target_os = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "macos"
    };
    let arch = if cfg!(target_arch = "x86_64") {
        "x64"
    } else {
        "arm64"
    };
    let arch_tag = if target_os == "windows" {
        format!("windows-{arch}")
    } else if target_os == "linux" {
        format!("linux-{arch}")
    } else {
        arch.to_string()
    };
    (target_os, arch, arch_tag)
}

fn empty_update_info(current_version: String, arch_tag: String) -> DesktopUpdateInfo {
    DesktopUpdateInfo {
        current_version: current_version.clone(),
        latest_version: current_version,
        has_update: false,
        arch: arch_tag,
        zip_url: String::new(),
        dmg_url: GITHUB_RELEASES_PAGE.to_string(),
        sha256: String::new(),
        updated_at: String::new(),
        notes: Vec::new(),
    }
}

async fn hydrate_and_parse_github_release(
    client: &reqwest::Client,
    release: &serde_json::Value,
    current_version: &str,
    target_os: &str,
    arch: &str,
    allow_prerelease: bool,
) -> DesktopUpdateInfo {
    // Check if an optional `latest.json` asset is attached to the GitHub Release
    let mut manifest_json: Option<serde_json::Value> = None;
    if let Some(assets) = release.get("assets").and_then(|v| v.as_array()) {
        if let Some(manifest_asset) = assets.iter().find(|a| {
            a.get("name")
                .and_then(|n| n.as_str())
                .map(|n| n.eq_ignore_ascii_case("latest.json"))
                .unwrap_or(false)
        }) {
            if let Some(dl_url) = manifest_asset
                .get("browser_download_url")
                .and_then(|u| u.as_str())
                .filter(|url| {
                    official_asset_url(
                        release["tag_name"].as_str().unwrap_or(""),
                        "latest.json",
                        url,
                    )
                })
            {
                if let Ok(m_resp) = client
                    .get(dl_url)
                    .header("Cache-Control", "no-cache")
                    .send()
                    .await
                {
                    if m_resp.status().is_success() {
                        manifest_json = m_resp.json::<serde_json::Value>().await.ok();
                    }
                }
            }
        }
    }

    let windows_install_kind = detect_windows_install_kind();
    let mut parsed = parse_github_release_for_desktop_channel(
        release,
        manifest_json.as_ref(),
        None,
        current_version,
        target_os,
        arch,
        windows_install_kind,
        allow_prerelease,
    );

    if parsed.sha256.is_empty() && (!parsed.zip_url.is_empty() || !parsed.dmg_url.is_empty()) {
        if let Some(assets) = release.get("assets").and_then(|v| v.as_array()) {
            if let Some(sums_asset) = assets.iter().find(|a| {
                a.get("name")
                    .and_then(|n| n.as_str())
                    .map(|n| n.eq_ignore_ascii_case("SHA256SUMS.txt"))
                    .unwrap_or(false)
            }) {
                if let Some(dl_url) = sums_asset
                    .get("browser_download_url")
                    .and_then(|u| u.as_str())
                    .filter(|url| {
                        official_asset_url(
                            release["tag_name"].as_str().unwrap_or(""),
                            "SHA256SUMS.txt",
                            url,
                        )
                    })
                {
                    if let Ok(s_resp) = client
                        .get(dl_url)
                        .header("Cache-Control", "no-cache")
                        .send()
                        .await
                    {
                        if s_resp.status().is_success() {
                            if let Ok(sums_raw) = s_resp.text().await {
                                parsed = parse_github_release_for_desktop_channel(
                                    release,
                                    manifest_json.as_ref(),
                                    Some(&sums_raw),
                                    current_version,
                                    target_os,
                                    arch,
                                    windows_install_kind,
                                    allow_prerelease,
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    parsed
}

fn parse_static_manifest_for_desktop_channel(
    manifest: &serde_json::Value,
    current_version: &str,
    target_os: &str,
    arch: &str,
    beta_channel: bool,
) -> Option<DesktopUpdateInfo> {
    let rel_obj = if beta_channel {
        manifest.get("beta").or_else(|| {
            (manifest.get("prerelease").and_then(|v| v.as_bool()) == Some(true)
                && manifest.get("assets").and_then(|v| v.as_array()).is_some())
            .then_some(manifest)
        })?
    } else {
        manifest.get("stable").or_else(|| {
            (manifest.get("prerelease").and_then(|v| v.as_bool()) != Some(true)
                && manifest.get("assets").and_then(|v| v.as_array()).is_some())
            .then_some(manifest)
        })?
    };
    let windows_install_kind = detect_windows_install_kind();
    let parsed = parse_github_release_for_desktop_channel(
        rel_obj,
        None,
        None,
        current_version,
        target_os,
        arch,
        windows_install_kind,
        beta_channel,
    );
    if parsed.latest_version.trim().is_empty() {
        return None;
    }
    if parsed.has_update
        && ((parsed.zip_url.is_empty() && parsed.dmg_url.is_empty())
            || !valid_sha256(parsed.sha256.trim()))
    {
        return None;
    }
    Some(parsed)
}

fn synthesize_release_value_from_sums(tag: &str, sums_raw: &str) -> Option<serde_json::Value> {
    let clean_tag = tag.trim();
    if clean_tag.is_empty()
        || !clean_tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return None;
    }
    let mut assets = Vec::new();
    for line in sums_raw.lines() {
        let trimmed = line.trim();
        if trimmed.len() < 66 {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(sha) = parts.next() else { continue };
        let Some(raw_name) = parts.next() else { continue };
        if !valid_sha256(sha) {
            continue;
        }
        let fname = raw_name
            .trim_start_matches('*')
            .rsplit('/')
            .next()
            .unwrap_or("")
            .trim();
        if fname.is_empty()
            || !fname
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            continue;
        }
        assets.push(serde_json::json!({
            "name": fname,
            "size": 0,
            "browser_download_url": format!("{GITHUB_RELEASES_PAGE}/download/{clean_tag}/{fname}"),
            "digest": format!("sha256:{}", sha.to_ascii_lowercase()),
        }));
    }
    if assets.is_empty() {
        return None;
    }
    Some(serde_json::json!({
        "tag_name": clean_tag,
        "prerelease": clean_tag.trim_start_matches('v').contains('-'),
        "draft": false,
        "assets": assets,
    }))
}

async fn try_fetch_desktop_update_via_static_or_redirect(
    client: &reqwest::Client,
    current_version: &str,
    target_os: &str,
    arch: &str,
    beta_channel: bool,
) -> Option<DesktopUpdateInfo> {
    let manifest_urls: &[&str] = if beta_channel {
        &[PAGES_STATIC_UPDATE_MANIFEST_URL]
    } else {
        &[
            PAGES_STATIC_UPDATE_MANIFEST_URL,
            RELEASE_ASSET_STATIC_UPDATE_MANIFEST_URL,
        ]
    };
    for &m_url in manifest_urls {
        if let Ok(resp) = client
            .get(m_url)
            .header("Cache-Control", "no-cache")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(parsed) = parse_static_manifest_for_desktop_channel(
                        &val,
                        current_version,
                        target_os,
                        arch,
                        beta_channel,
                    ) {
                        return Some(parsed);
                    }
                }
            }
        }
    }
    if beta_channel {
        return None;
    }
    let no_redir_builder = reqwest::Client::builder()
        .user_agent(concat!("Lindo-Desktop/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(8))
        .timeout(std::time::Duration::from_secs(8));
    let no_redir_client = apply_desktop_system_proxy(no_redir_builder).build().ok()?;
    let redir_resp = no_redir_client
        .get(GITHUB_LATEST_RELEASE_REDIRECT_URL)
        .header("Accept", "text/html")
        .send()
        .await
        .ok()?;
    if !redir_resp.status().is_redirection() {
        return None;
    }
    let loc = redir_resp
        .headers()
        .get(reqwest::header::LOCATION)?
        .to_str()
        .ok()?;
    let tag = loc
        .split_once("/releases/tag/")?
        .1
        .split(['?', '#'])
        .next()?
        .trim_matches('/');
    if tag.is_empty() {
        return None;
    }
    let clean_tag_ver = tag.trim_start_matches(['v', 'V']).trim();
    if !clean_tag_ver.is_empty()
        && compare_semver(clean_tag_ver, current_version) != std::cmp::Ordering::Greater
    {
        return Some(DesktopUpdateInfo {
            current_version: current_version.to_string(),
            latest_version: clean_tag_ver.to_string(),
            has_update: false,
            arch: format!("{target_os}-{arch}"),
            zip_url: String::new(),
            dmg_url: String::new(),
            sha256: String::new(),
            updated_at: String::new(),
            notes: Vec::new(),
        });
    }
    let sums_url = format!("{GITHUB_RELEASES_PAGE}/download/{tag}/SHA256SUMS.txt");
    let sums_resp = client
        .get(&sums_url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .ok()?;
    if !sums_resp.status().is_success() {
        return None;
    }
    let sums_raw = sums_resp.text().await.ok()?;
    let synth_release = synthesize_release_value_from_sums(tag, &sums_raw)?;
    let latest_meta = match client
        .get(format!("{GITHUB_RELEASES_PAGE}/download/{tag}/latest.json"))
        .header("Cache-Control", "no-cache")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r.json::<serde_json::Value>().await.ok(),
        _ => None,
    };
    let parsed = parse_github_release_for_desktop_channel(
        &synth_release,
        latest_meta.as_ref(),
        Some(&sums_raw),
        current_version,
        target_os,
        arch,
        detect_windows_install_kind(),
        false,
    );
    if parsed.has_update
        && ((parsed.zip_url.is_empty() && parsed.dmg_url.is_empty())
            || !valid_sha256(parsed.sha256.trim()))
    {
        return None;
    }
    Some(parsed)
}

async fn fetch_github_api_json_with_etag(
    client: &reqwest::Client,
    base_url: &str,
) -> Result<Option<String>, String> {
    let cached = update_etag_cache()
        .lock()
        .ok()
        .and_then(|g| g.get(base_url).cloned());
    let req_url = if cached.is_some() {
        base_url.to_string()
    } else {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let sep = if base_url.contains('?') { '&' } else { '?' };
        format!("{base_url}{sep}_t={ts}")
    };
    let mut req = client
        .get(&req_url)
        .header("Accept", "application/vnd.github+json");
    if let Some((ref etag, _)) = cached {
        req = req.header("If-None-Match", etag);
    } else {
        req = req.header("Cache-Control", "no-cache");
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("连接 GitHub Release 失败，请检查网络后重试: {e}"))?;
    let http_code = resp.status().as_u16();
    if http_code == 404 {
        return Ok(None);
    }
    if http_code == 304 {
        if let Some((_, body)) = cached {
            return Ok(Some(body));
        }
    }
    if !(200..300).contains(&http_code) {
        return Err(format!(
            "GitHub Release 接口响应异常 (HTTP {http_code})，请稍后再试"
        ));
    }
    let etag = resp
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let text = resp
        .text()
        .await
        .map_err(|_| "GitHub Release 数据读取失败".to_string())?;
    if let Some(tag_val) = etag {
        if let Ok(mut guard) = update_etag_cache().lock() {
            guard.insert(base_url.to_string(), (tag_val, text.clone()));
        }
    }
    Ok(Some(text))
}

#[tauri::command]
async fn check_app_update() -> Result<DesktopUpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let (target_os, arch, arch_tag) = current_desktop_target();

    let client = build_update_http_client(12)?;
    let parsed = if let Some(via_static) = try_fetch_desktop_update_via_static_or_redirect(
        &client,
        &current_version,
        target_os,
        arch,
        false,
    )
    .await
    {
        via_static
    } else {
        let Some(raw_body) = fetch_github_api_json_with_etag(&client, GITHUB_LATEST_RELEASE_API).await? else {
            return Ok(empty_update_info(current_version, arch_tag));
        };
        let release: serde_json::Value = serde_json::from_str(&raw_body)
            .map_err(|_| "GitHub Release 数据解析失败".to_string())?;
        hydrate_and_parse_github_release(
            &client,
            &release,
            &current_version,
            target_os,
            arch,
            false,
        )
        .await
    };

    remember_checked_update(UpdateChannel::Stable, &parsed);
    if !parsed.has_update {
        if let (Ok(_idle), Some(home)) = (INSTALL_LOCK.try_lock(), dirs::home_dir().or_else(dirs::cache_dir)) {
            let updates_dir = home.join(".lindo").join("updates");
            clean_stale_update_entries(&updates_dir);
            let _ = std::fs::remove_dir(&updates_dir);
        }
    }
    Ok(parsed)
}

#[tauri::command]
async fn check_beta_app_update() -> Result<DesktopUpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let (target_os, arch, arch_tag) = current_desktop_target();

    let client = build_update_http_client(12)?;
    if let Some(via_static) = try_fetch_desktop_update_via_static_or_redirect(
        &client,
        &current_version,
        target_os,
        arch,
        true,
    )
    .await
    {
        remember_checked_update(UpdateChannel::Beta, &via_static);
        return Ok(via_static);
    }

    let list_url = format!("{GITHUB_RELEASES_LIST_API}?per_page=20");
    let Some(raw_body) = fetch_github_api_json_with_etag(&client, &list_url).await? else {
        return Ok(empty_update_info(current_version, arch_tag));
    };
    let releases: Vec<serde_json::Value> = serde_json::from_str(&raw_body)
        .map_err(|_| "GitHub Release 数据解析失败".to_string())?;

    let Some(latest_beta) = select_latest_beta_release(&releases) else {
        return Ok(empty_update_info(current_version, arch_tag));
    };

    let parsed = hydrate_and_parse_github_release(
        &client,
        latest_beta,
        &current_version,
        target_os,
        arch,
        true,
    )
    .await;
    remember_checked_update(UpdateChannel::Beta, &parsed);
    Ok(parsed)
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
fn format_native_process_memory_diag(
    platform: &str,
    pid: u32,
    rss_bytes: u64,
    peak_rss_bytes: Option<u64>,
    footprint_bytes: Option<u64>,
) -> String {
    let to_mb = |b: u64| (b as f64) / (1024.0 * 1024.0);
    let mut parts = vec![format!(
        "{platform} host pid={pid} rss={:.1}MB",
        to_mb(rss_bytes)
    )];
    if let Some(peak) = peak_rss_bytes.filter(|&v| v > 0) {
        parts.push(format!("peak={:.1}MB", to_mb(peak)));
    }
    if let Some(fp) = footprint_bytes.filter(|&v| v > 0) {
        parts.push(format!("footprint={:.1}MB", to_mb(fp)));
    }
    parts.join(" ")
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse_linux_proc_status_kb(raw: &str) -> (Option<u64>, Option<u64>) {
    let mut rss = None;
    let mut hwm = None;
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            if let Some(kb) = rest.split_whitespace().next().and_then(|s| s.parse::<u64>().ok()) {
                rss = Some(kb.saturating_mul(1024));
            }
        } else if let Some(rest) = line.strip_prefix("VmHWM:") {
            if let Some(kb) = rest.split_whitespace().next().and_then(|s| s.parse::<u64>().ok()) {
                hwm = Some(kb.saturating_mul(1024));
            }
        }
    }
    (rss, hwm)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse_linux_proc_statm_rss_bytes(raw: &str, page_size_bytes: u64) -> Option<u64> {
    let rss_pages = raw.split_whitespace().nth(1)?.parse::<u64>().ok()?;
    if rss_pages == 0 || page_size_bytes == 0 {
        return None;
    }
    Some(rss_pages.saturating_mul(page_size_bytes))
}

#[cfg(target_os = "macos")]
fn collect_macos_memory_diag() -> Option<String> {
    extern "C" {
        fn lindo_macos_process_memory(
            rss_bytes: *mut u64,
            peak_rss_bytes: *mut u64,
            footprint_bytes: *mut u64,
        ) -> std::os::raw::c_int;
        fn lindo_macos_process_cpu_ms(
            user_ms: *mut u64,
            sys_ms: *mut u64,
        ) -> std::os::raw::c_int;
    }
    let mut rss = 0u64;
    let mut peak = 0u64;
    let mut footprint = 0u64;
    let rc = unsafe { lindo_macos_process_memory(&mut rss, &mut peak, &mut footprint) };
    if rc != 0 && rss == 0 {
        return None;
    }
    let mut summary = format_native_process_memory_diag(
        "macOS",
        std::process::id(),
        rss,
        (peak > 0).then_some(peak),
        (footprint > 0).then_some(footprint),
    );
    let mut user_ms = 0u64;
    let mut sys_ms = 0u64;
    if unsafe { lindo_macos_process_cpu_ms(&mut user_ms, &mut sys_ms) } == 0 {
        summary.push_str(&format!(
            " cpu={:.1}s(user={:.1}s,sys={:.1}s)",
            (user_ms.saturating_add(sys_ms)) as f64 / 1000.0,
            user_ms as f64 / 1000.0,
            sys_ms as f64 / 1000.0
        ));
    }
    Some(summary)
}

#[cfg(target_os = "linux")]
fn collect_linux_memory_diag() -> Option<String> {
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        let (rss, hwm) = parse_linux_proc_status_kb(&status);
        if let Some(rss_bytes) = rss {
            return Some(format_native_process_memory_diag(
                "Linux",
                std::process::id(),
                rss_bytes,
                hwm,
                None,
            ));
        }
    }
    let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
    let rss_bytes = parse_linux_proc_statm_rss_bytes(&statm, 4096)?;
    Some(format_native_process_memory_diag(
        "Linux",
        std::process::id(),
        rss_bytes,
        None,
        None,
    ))
}

#[tauri::command]
async fn get_diag_runtime_snapshot(
    #[cfg_attr(not(target_os = "windows"), allow(unused_variables))] app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
) -> Result<DiagRuntimeSnapshot, String> {
    let mut snapshot = engine.diag_runtime_snapshot();
    snapshot.startup_log = std::fs::read_to_string(legacy::lindo_home_dir().join("startup.log")).unwrap_or_default();
    #[cfg(target_os = "windows")]
    {
        snapshot.memory_diag = win_webview_bridge::collect_windows_memory_diag(&app).await;
    }
    #[cfg(target_os = "macos")]
    {
        snapshot.memory_diag = collect_macos_memory_diag();
    }
    #[cfg(target_os = "linux")]
    {
        snapshot.memory_diag = collect_linux_memory_diag();
    }
    Ok(snapshot)
}

#[tauri::command]
async fn clear_network_memory() -> Result<(), String> {
    ech_desktop::clear_network_memory()
}

#[tauri::command]
async fn get_ech_status(
    engine: State<'_, Arc<BridgeEngine>>,
) -> Result<ech_desktop::EchDesktopSnapshot, String> {
    let mode_pref = {
        let st = engine.state.lock().unwrap();
        st.preferences.ech_routing_mode.clone()
    };
    Ok(ech_desktop::refresh_status_snapshot(&mode_pref))
}

#[tauri::command]
async fn dismiss_challenge_loop_hint(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
) -> Result<(), String> {
    engine.dismiss_challenge_loop_hint(&app);
    Ok(())
}

fn sanitize_save_dialog_filename(raw: &str, fallback: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback);
    let cleaned: String = base
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(180).collect()
    }
}

async fn reveal_saved_file(app: &AppHandle, saved_path: &Path) {
    let _ = app.opener().reveal_item_in_dir(saved_path);
}

#[cfg(target_os = "macos")]
async fn pick_save_file_path(
    suggested_name: &str,
    initial_dir: &Path,
) -> Result<Option<PathBuf>, String> {
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_void};

    type SavePanelCb = extern "C" fn(*mut c_void, *const c_char);
    extern "C" {
        fn lindo_macos_pick_save_path(
            suggested_name: *const c_char,
            initial_dir: *const c_char,
            callback: SavePanelCb,
            ctx: *mut c_void,
        );
    }

    extern "C" fn on_panel_result(ctx: *mut c_void, path_ptr: *const c_char) {
        if ctx.is_null() {
            return;
        }
        let sender = unsafe { Box::from_raw(ctx as *mut tokio::sync::oneshot::Sender<Option<PathBuf>>) };
        let picked = if path_ptr.is_null() {
            None
        } else {
            unsafe { CStr::from_ptr(path_ptr) }
                .to_str()
                .ok()
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        };
        let _ = sender.send(picked);
    }

    let safe_name = sanitize_save_dialog_filename(suggested_name, "download");
    let c_name = CString::new(safe_name).map_err(|e| format!("文件名无效: {e}"))?;
    let c_dir = CString::new(initial_dir.to_string_lossy().as_ref())
        .map_err(|e| format!("默认目录无效: {e}"))?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<PathBuf>>();
    let ctx = Box::into_raw(Box::new(tx)) as *mut c_void;
    unsafe {
        lindo_macos_pick_save_path(c_name.as_ptr(), c_dir.as_ptr(), on_panel_result, ctx);
    }
    rx.await.map_err(|_| "保存文件窗口已关闭".to_string())
}

#[cfg(target_os = "windows")]
async fn pick_save_file_path(
    suggested_name: &str,
    initial_dir: &Path,
) -> Result<Option<PathBuf>, String> {
    let safe_name = sanitize_save_dialog_filename(suggested_name, "download");
    let dir_str = initial_dir.to_string_lossy().to_string();
    tokio::task::spawn_blocking(move || {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};

        #[repr(C)]
        struct OpenFileNameW {
            l_struct_size: u32,
            hwnd_owner: *mut std::ffi::c_void,
            h_instance: *mut std::ffi::c_void,
            lpstr_filter: *const u16,
            lpstr_custom_filter: *mut u16,
            n_max_cust_filter: u32,
            n_filter_index: u32,
            lpstr_file: *mut u16,
            n_max_file: u32,
            lpstr_file_title: *mut u16,
            n_max_file_title: u32,
            lpstr_initial_dir: *const u16,
            lpstr_title: *const u16,
            flags: u32,
            n_file_offset: u16,
            n_file_extension: u16,
            lpstr_def_ext: *const u16,
            l_cust_data: isize,
            lpfn_hook: *const std::ffi::c_void,
            lp_template_name: *const u16,
            pv_reserved: *mut std::ffi::c_void,
            dw_reserved: u32,
            flags_ex: u32,
        }

        #[link(name = "comdlg32")]
        extern "system" {
            fn GetSaveFileNameW(lpofn: *mut OpenFileNameW) -> i32;
        }

        const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
        const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
        const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;

        let mut file_buf = vec![0u16; 32_768];
        let name_wide: Vec<u16> = std::ffi::OsStr::new(&safe_name).encode_wide().collect();
        let copy_len = name_wide.len().min(file_buf.len().saturating_sub(1));
        file_buf[..copy_len].copy_from_slice(&name_wide[..copy_len]);

        let dir_wide: Vec<u16> = std::ffi::OsStr::new(&dir_str)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let title_wide: Vec<u16> = std::ffi::OsStr::new("选择保存位置")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let filter_wide: Vec<u16> = std::ffi::OsStr::new("所有文件 (*.*)\0*.*\0\0")
            .encode_wide()
            .collect();

        let mut ofn = OpenFileNameW {
            l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
            hwnd_owner: std::ptr::null_mut(),
            h_instance: std::ptr::null_mut(),
            lpstr_filter: filter_wide.as_ptr(),
            lpstr_custom_filter: std::ptr::null_mut(),
            n_max_cust_filter: 0,
            n_filter_index: 1,
            lpstr_file: file_buf.as_mut_ptr(),
            n_max_file: file_buf.len() as u32,
            lpstr_file_title: std::ptr::null_mut(),
            n_max_file_title: 0,
            lpstr_initial_dir: dir_wide.as_ptr(),
            lpstr_title: title_wide.as_ptr(),
            flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
            n_file_offset: 0,
            n_file_extension: 0,
            lpstr_def_ext: std::ptr::null(),
            l_cust_data: 0,
            lpfn_hook: std::ptr::null(),
            lp_template_name: std::ptr::null(),
            pv_reserved: std::ptr::null_mut(),
            dw_reserved: 0,
            flags_ex: 0,
        };

        let ok = unsafe { GetSaveFileNameW(&mut ofn) };
        if ok == 0 {
            return Ok(None);
        }
        let end = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
        if end == 0 {
            return Ok(None);
        }
        Ok(Some(PathBuf::from(OsString::from_wide(&file_buf[..end]))))
    })
    .await
    .map_err(|e| format!("保存文件窗口异常: {e}"))?
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
async fn pick_save_file_path(
    suggested_name: &str,
    initial_dir: &Path,
) -> Result<Option<PathBuf>, String> {
    let safe_name = sanitize_save_dialog_filename(suggested_name, "download");
    let default_target = initial_dir.join(&safe_name);
    let default_str = default_target.to_string_lossy().to_string();
    tokio::task::spawn_blocking(move || {
        for (bin, args) in [
            (
                "zenity",
                vec![
                    "--file-selection".to_string(),
                    "--save".to_string(),
                    "--confirm-overwrite".to_string(),
                    format!("--filename={default_str}"),
                ],
            ),
            (
                "kdialog",
                vec!["--getsavefilename".to_string(), default_str.clone()],
            ),
        ] {
            if let Ok(output) = std::process::Command::new(bin).args(&args).output() {
                if output.status.success() {
                    let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                    return Ok((!chosen.is_empty()).then(|| PathBuf::from(chosen)));
                }
                // User cancelled in dialog (non-zero exit while binary exists)
                return Ok(None);
            }
        }
        Err("系统未安装文件保存对话框组件 (zenity / kdialog)，无法选择保存位置".to_string())
    })
    .await
    .map_err(|e| format!("保存文件窗口异常: {e}"))?
}

async fn move_staged_file_to_destination(staged_path: &Path, destination: &Path) -> Result<(), String> {
    let staged = staged_path.to_path_buf();
    let dest = destination.to_path_buf();
    tokio::task::spawn_blocking(move || {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("无法创建目标目录: {e}"))?;
        }
        if std::fs::rename(&staged, &dest).is_err() {
            std::fs::copy(&staged, &dest).map_err(|e| format!("保存文件到目标位置失败: {e}"))?;
            let _ = std::fs::remove_file(&staged);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("保存文件任务异常: {e}"))?
}

#[tauri::command]
async fn export_diagnostic_log(
    app: AppHandle,
    file_name: String,
    content: String,
) -> Result<String, String> {
    let safe_name: String = file_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let final_name = if safe_name.ends_with(".log") || safe_name.ends_with(".txt") {
        safe_name
    } else {
        format!("{safe_name}.log")
    };
    let downloads_dir = resolve_downloads_dir()?;
    let Some(target_path) = pick_save_file_path(&final_name, &downloads_dir).await? else {
        return Err("CANCELLED".to_string());
    };
    if let Some(parent) = target_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建导出目录: {e}"))?;
    }
    std::fs::write(&target_path, content.as_bytes())
        .map_err(|e| format!("写入诊断日志失败: {e}"))?;
    reveal_saved_file(&app, &target_path).await;
    Ok(target_path.to_string_lossy().to_string())
}

#[tauri::command]
async fn save_binary_file(
    app: AppHandle,
    file_name: String,
    data_base64: String,
) -> Result<Option<String>, String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|e| format!("文件数据解析失败: {e}"))?;
    let safe_name = sanitize_save_dialog_filename(&file_name, "image.png");
    let downloads_dir = resolve_downloads_dir()?;
    let Some(target_path) = pick_save_file_path(&safe_name, &downloads_dir).await? else {
        return Ok(None);
    };
    if let Some(parent) = target_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建目标目录: {e}"))?;
    }
    std::fs::write(&target_path, &bytes).map_err(|e| format!("保存文件失败: {e}"))?;
    reveal_saved_file(&app, &target_path).await;
    Ok(Some(target_path.to_string_lossy().to_string()))
}

#[tauri::command]
fn print_main_webview(app: AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口未就绪".to_string())?;
    win.print()
        .map_err(|e| format!("无法调起系统打印面板: {e}"))
}

#[cfg(target_os = "macos")]
fn find_running_macos_app_bundle() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    for anc in exe.ancestors() {
        if anc.extension().and_then(|e| e.to_str()) == Some("app") {
            return Some(anc.to_path_buf());
        }
    }
    None
}

fn install_asset<'a>(release: &'a DesktopUpdateInfo, expected_version: &str) -> Result<(&'a str, &'a str), String> {
    if !release.has_update || release.latest_version != expected_version {
        return Err("可用版本已变化，请重新检查更新".into());
    }
    let url = if release.zip_url.is_empty() { &release.dmg_url } else { &release.zip_url };
    Ok((url, require_update_sha256(&release.sha256)?))
}

fn sanitize_update_version_token(version: &str) -> String {
    let cleaned: String = version
        .trim()
        .trim_start_matches(['v', 'V'])
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(32)
        .collect();
    let trimmed = cleaned.trim_matches(['.', '-', '_']);
    if trimmed.is_empty() {
        "latest".to_string()
    } else {
        trimmed.to_string()
    }
}

fn build_unique_update_filename(
    target_url: &str,
    expected_version: &str,
    timestamp_ms: u128,
    pid: u32,
) -> String {
    let lower_url = target_url
        .split(['?', '#'])
        .next()
        .unwrap_or(target_url)
        .to_ascii_lowercase();
    let ver = sanitize_update_version_token(expected_version);
    if lower_url.ends_with(".exe") {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}-setup.exe")
    } else if lower_url.ends_with(".msi") {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}.msi")
    } else if lower_url.ends_with(".pkg.tar.zst") {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}.pkg.tar.zst")
    } else if lower_url.ends_with(".appimage") {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}.AppImage")
    } else if lower_url.ends_with(".deb") {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}.deb")
    } else if lower_url.ends_with(".rpm") {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}.rpm")
    } else if lower_url.ends_with(".tar.gz") {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}.tar.gz")
    } else if lower_url.ends_with(".zip") {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}.zip")
    } else {
        format!("Lindo-update-{ver}-{timestamp_ms}-{pid}.dmg")
    }
}

/// Best-effort cleanup of stale update cache entries: ignores individual locked files
/// (e.g. Windows Defender / antivirus scanners or a previously opened installer handle)
/// so new updates are never blocked by stale locks.
fn clean_stale_update_entries_preserving(base_dir: &Path, preserve_prefix: Option<&str>) {
    let Ok(entries) = std::fs::read_dir(base_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        } else {
            if let Some(prefix) = preserve_prefix {
                if let Some(fname) = path.file_name().and_then(|n| n.to_str()) {
                    if fname.starts_with(prefix) && fname.ends_with(".part") {
                        continue;
                    }
                }
            }
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn clean_stale_update_entries(base_dir: &Path) {
    clean_stale_update_entries_preserving(base_dir, None);
}

#[cfg_attr(not(test), allow(dead_code))]
fn prepare_update_cache_dir(base_dir: &Path) -> Result<(), String> {
    if base_dir.is_file() {
        let _ = std::fs::remove_file(base_dir);
    } else if base_dir.is_dir() {
        clean_stale_update_entries(base_dir);
    }
    std::fs::create_dir_all(base_dir).map_err(|e| format!("无法创建更新缓存目录: {e}"))
}

fn prepare_update_cache_dir_preserving(base_dir: &Path, preserve_prefix: &str) -> Result<(), String> {
    if base_dir.is_file() {
        let _ = std::fs::remove_file(base_dir);
    } else if base_dir.is_dir() {
        clean_stale_update_entries_preserving(base_dir, Some(preserve_prefix));
    }
    std::fs::create_dir_all(base_dir).map_err(|e| format!("无法创建更新缓存目录: {e}"))
}

#[cfg(target_os = "windows")]
async fn launch_windows_installer(pkg_path: &Path, is_msi: bool) -> Result<(), String> {
    let path_owned = pkg_path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        if is_msi {
            match std::process::Command::new("msiexec")
                .arg("/i")
                .arg(&path_owned)
                .spawn()
            {
                Ok(_) => Ok(()),
                Err(msi_err) => {
                    bridge::record_native_diag_ring(
                        "WARN",
                        "SYSTEM",
                        "Updater",
                        "msiexec 启动失败，回退系统 ShellExecute",
                        Some(&msi_err.to_string()),
                    );
                    match tauri_plugin_opener::open_path(&path_owned, None::<&str>) {
                        Ok(()) => Ok(()),
                        Err(tauri_plugin_opener::Error::Io(io_err))
                            if io_err.raw_os_error() == Some(1223) =>
                        {
                            Err("已取消管理员授权，未启动 MSI 安装程序".to_string())
                        }
                        Err(shell_err) => Err(format!(
                            "启动 MSI 安装程序失败: {msi_err} (回退启动失败: {shell_err})"
                        )),
                    }
                }
            }
        } else {
            // Launch NSIS `.exe` via ShellExecuteExW (`tauri_plugin_opener::open_path`) so
            // installers requesting UAC elevation cleanly prompt Windows UAC instead of failing
            // with CreateProcessW OS Error 740 (`ERROR_ELEVATION_REQUIRED`).
            match tauri_plugin_opener::open_path(&path_owned, None::<&str>) {
                Ok(()) => Ok(()),
                Err(tauri_plugin_opener::Error::Io(io_err))
                    if io_err.raw_os_error() == Some(1223) =>
                {
                    Err("已取消管理员授权，未启动 Windows 安装程序".to_string())
                }
                Err(shell_err) => {
                    bridge::record_native_diag_ring(
                        "WARN",
                        "SYSTEM",
                        "Updater",
                        "ShellExecute 启动安装程序失败，回退直接启动",
                        Some(&shell_err.to_string()),
                    );
                    std::process::Command::new(&path_owned)
                        .spawn()
                        .map(|_| ())
                        .map_err(|spawn_err| {
                            format!(
                                "启动 Windows 安装程序失败: {shell_err} (直接启动失败: {spawn_err})"
                            )
                        })
                }
            }
        }
    })
    .await
    .map_err(|e| format!("启动 Windows 安装程序任务异常: {e}"))?
}

#[tauri::command]
async fn download_and_install_update(
    app: AppHandle,
    expected_version: String,
    channel: Option<String>,
) -> Result<String, String> {
    let parsed_channel = UpdateChannel::from_opt(channel.as_deref())?;
    let _install = INSTALL_LOCK.try_lock().map_err(|_| "更新正在进行中")?;
    let release = if let Some(cached) = take_recent_checked_update(parsed_channel, &expected_version) {
        cached
    } else {
        match parsed_channel {
            UpdateChannel::Stable => check_app_update().await?,
            UpdateChannel::Beta => check_beta_app_update().await?,
        }
    };
    let (target_url, expected_sha256) = install_asset(&release, &expected_version)?;

    let lower_url = target_url
        .split(['?', '#'])
        .next()
        .unwrap_or(target_url)
        .to_ascii_lowercase();
    let pid = std::process::id();
    let pkg_filename = build_unique_update_filename(target_url, &expected_version, 0, pid);
    let preserve_prefix = format!("Lindo-{expected_version}-");

    let base_dir = dirs::home_dir()
        .or_else(dirs::cache_dir)
        .ok_or_else(|| "无法定位本地更新缓存目录".to_string())?
        .join(".lindo")
        .join("updates");
    prepare_update_cache_dir_preserving(&base_dir, &preserve_prefix)?;

    let pkg_path = base_dir.join(&pkg_filename);
    bridge::emit_diag(
        &app,
        "INFO",
        "SYSTEM",
        "Updater",
        &format!("开始下载更新 v{expected_version}"),
        Some(&format!("channel={parsed_channel:?} file={pkg_filename}")),
    );
    record_startup(&format!(
        "update download start v{expected_version} channel={parsed_channel:?} file={pkg_filename}"
    ));

    let app_progress = app.clone();
    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
    let (downloaded_bytes, verified_sha) = match stream_download_and_verify_sha256(
        target_url,
        &pkg_path,
        expected_sha256,
        move |downloaded, total| {
            let pct = if total > 0 {
                ((downloaded.saturating_mul(94)) / total).clamp(1, 94) as u8
            } else if downloaded > 0 {
                55
            } else {
                2
            };
            let _ = app_progress.emit(
                "lindo://update-progress",
                UpdateProgressEvent {
                    stage: "downloading".to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes: total,
                    percent: pct,
                    message: "正在下载并校验新版本安装包...".to_string(),
                },
            );
        },
    )
    .await
    {
        Ok(res) => res,
        Err(err) => {
            bridge::emit_diag(
                &app,
                "ERROR",
                "SYSTEM",
                "Updater",
                &format!("更新下载或 SHA-256 校验失败 v{expected_version}"),
                Some(&err),
            );
            record_startup(&format!("update download/verify failed v{expected_version}: {err}"));
            return Err(err);
        }
    };
    let sha_prefix: String = verified_sha.chars().take(12).collect();
    bridge::emit_diag(
        &app,
        "INFO",
        "SYSTEM",
        "Updater",
        &format!("更新包下载并校验通过 v{expected_version} ({downloaded_bytes}B)"),
        Some(&format!("file={pkg_filename} sha256={sha_prefix}")),
    );
    record_startup(&format!(
        "update verified v{expected_version} bytes={downloaded_bytes} sha256={sha_prefix}"
    ));

    #[cfg(target_os = "windows")]
    {
        let _ = app.emit(
            "lindo://update-progress",
            UpdateProgressEvent {
                stage: "installing".to_string(),
                downloaded_bytes,
                total_bytes: downloaded_bytes,
                percent: 100,
                message: "完整性校验通过，正在启动安装向导...".to_string(),
            },
        );
        let is_msi = lower_url.ends_with(".msi");
        if let Err(err) = launch_windows_installer(&pkg_path, is_msi).await {
            bridge::emit_diag(
                &app,
                "ERROR",
                "SYSTEM",
                "Updater",
                "启动 Windows 安装程序失败",
                Some(&format!("msi={is_msi} err={err}")),
            );
            record_startup(&format!("windows installer launch failed msi={is_msi}: {err}"));
            return Err(err);
        }
        bridge::emit_diag(
            &app,
            "INFO",
            "SYSTEM",
            "Updater",
            "已启动 Windows 安装程序，准备退出主进程",
            Some(&format!("msi={is_msi} file={pkg_filename}")),
        );
        record_startup(&format!("windows installer launched msi={is_msi} file={pkg_filename}"));
        tokio::time::sleep(std::time::Duration::from_millis(320)).await;
        EXPLICIT_QUIT_REQUESTED.store(true, Ordering::SeqCst);
        app.exit(0);
        return Ok("launched_windows_installer".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        if !lower_url.ends_with(".zip") {
            let status = tokio::process::Command::new("/usr/bin/open").arg(&pkg_path)
                .status().await.map_err(|e| format!("无法打开安装包: {e}"))?;
            if !status.success() {
                bridge::emit_diag(&app, "ERROR", "SYSTEM", "Updater", "打开 macOS DMG 安装包失败", None);
                return Err("无法打开安装包".into());
            }
            bridge::emit_diag(&app, "INFO", "SYSTEM", "Updater", "已打开 macOS DMG 安装包", Some(&pkg_filename));
            return Ok("opened_dmg".to_string());
        }

        let _ = app.emit(
            "lindo://update-progress",
            UpdateProgressEvent {
                stage: "installing".to_string(),
                downloaded_bytes,
                total_bytes: downloaded_bytes,
                percent: 98,
                message: "正在解压并安装新版本...".to_string(),
            },
        );

        // On a disk image or a read-only installation, reveal the verified bundle for
        // manual installation instead of modifying a separate copy in /Applications.
        let target = find_running_macos_app_bundle().filter(|path| !path.starts_with("/Volumes"));
        let stage = target.as_deref().and_then(Path::parent)
            .and_then(|parent| macos_update::staging_dir(parent).ok());
        let extract_ts_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let extract_dir = stage.as_ref().map(|dir| dir.path().to_owned())
            .unwrap_or_else(|| base_dir.join(format!("extracted-{extract_ts_ms}-{pid}")));
        std::fs::create_dir_all(&extract_dir).map_err(|e| format!("无法创建解压目录: {e}"))?;
        let status = tokio::process::Command::new("/usr/bin/ditto")
            .args(["-x", "-k"]).arg(&pkg_path).arg(&extract_dir).status().await
            .map_err(|e| format!("解压安装包失败: {e}"))?;
        if !status.success() {
            bridge::emit_diag(&app, "ERROR", "SYSTEM", "Updater", "解压 macOS 更新包失败 (ditto)", None);
            return Err("解压 Lindo.app 失败".into());
        }
        let extracted = extract_dir.join("Lindo.app");
        let signature = tokio::process::Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"]).arg(&extracted).status().await
            .map_err(|e| format!("无法检查应用签名: {e}"))?;
        if !signature.success() {
            bridge::emit_diag(&app, "ERROR", "SYSTEM", "Updater", "macOS 更新包签名校验未通过 (codesign)", None);
            return Err("更新包的应用签名无效".into());
        }

        if let (Some(stage), Some(target)) = (stage, target) {
            use std::os::unix::process::CommandExt;
            let executable = std::env::current_exe().map_err(|e| e.to_string())?;
            let relative = executable.strip_prefix(&target).map_err(|e| e.to_string())?;
            if !extracted.join(relative).is_file() {
                bridge::emit_diag(&app, "ERROR", "SYSTEM", "Updater", "macOS 更新包缺少主可执行文件", None);
                return Err("更新包缺少应用程序".into());
            }
            record_startup(&format!(
                "macos update atomic swap+exec v{expected_version} target={}",
                target.display()
            ));
            bridge::emit_diag(
                &app,
                "INFO",
                "SYSTEM",
                "Updater",
                &format!("正在原子替换应用包并重启 v{expected_version}"),
                None,
            );
            let mut restart = std::process::Command::new(&executable);
            restart.env(macos_update::BACKUP_ENV, stage.path().file_name().unwrap());
            // exec keeps the running process intact on failure. On success its old
            // single-instance listener closes before the replacement initializes.
            let err = macos_update::replace_and_restart(stage, &target, || restart.exec());
            bridge::emit_diag(&app, "ERROR", "SYSTEM", "Updater", "macOS 更新替换或重启失败", Some(&err));
            record_startup(&format!("macos update swap/exec failed: {err}"));
            return Err(err);
        }

        app.opener().reveal_item_in_dir(&extracted)
            .map_err(|e| format!("无法在访达中显示更新包: {e}"))?;
        bridge::emit_diag(
            &app,
            "INFO",
            "SYSTEM",
            "Updater",
            "无法就地替换，已在访达中显示解压后的更新包",
            Some(&extracted.display().to_string()),
        );
        let _ = app.emit(
            "lindo://update-progress",
            UpdateProgressEvent {
                stage: "done".to_string(),
                downloaded_bytes,
                total_bytes: downloaded_bytes,
                percent: 100,
                message: "已下载并准备就绪".to_string(),
            },
        );
        return Ok("revealed_in_finder".to_string());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let dest_path = if let Some(dl_dir) = dirs::download_dir()
            .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        {
            let _ = std::fs::create_dir_all(&dl_dir);
            let out_name = target_url
                .split('?')
                .next()
                .unwrap_or(target_url)
                .rsplit('/')
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or(&pkg_filename);
            let out_path = dl_dir.join(out_name);
            if std::fs::copy(&pkg_path, &out_path).is_ok() {
                out_path
            } else {
                pkg_path.clone()
            }
        } else {
            pkg_path.clone()
        };
        #[cfg(unix)]
        if lower_url.ends_with(".appimage") {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(&dest_path) {
                let mut perms = meta.permissions();
                perms.set_mode(0o755);
                let _ = std::fs::set_permissions(&dest_path, perms);
            }
        }
        bridge::emit_diag(
            &app,
            "INFO",
            "SYSTEM",
            "Updater",
            "Linux 更新包已保存到本地目录",
            Some(&dest_path.display().to_string()),
        );
        let _ = app.emit(
            "lindo://update-progress",
            UpdateProgressEvent {
                stage: "done".to_string(),
                downloaded_bytes,
                total_bytes: downloaded_bytes,
                percent: 100,
                message: format!("已下载并校验完成：{}", dest_path.display()),
            },
        );
        let _ = app.opener().reveal_item_in_dir(&dest_path);
        Ok("downloaded_linux_package".to_string())
    }
}

const MAX_ATTACHMENT_REDIRECTS: usize = 5;
const MAX_WEBVIEW_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
const MAX_ATTACHMENT_DOWNLOAD_BYTES: u64 = 150 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteAttachmentDownloadResult {
    pub ok: bool,
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    pub bytes: u64,
    pub opened: bool,
}

impl SiteAttachmentDownloadResult {
    fn success(
        status: u16,
        file_name: String,
        saved_path: PathBuf,
        content_type: String,
        bytes: u64,
        opened: bool,
    ) -> Self {
        Self {
            ok: true,
            status,
            error_kind: None,
            error_message: None,
            file_name: Some(file_name),
            saved_path: Some(saved_path.to_string_lossy().to_string()),
            content_type: Some(content_type),
            bytes,
            opened,
        }
    }

    fn err(status: u16, kind: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            ok: false,
            status,
            error_kind: Some(kind.into()),
            error_message: Some(message.into()),
            file_name: None,
            saved_path: None,
            content_type: None,
            bytes: 0,
            opened: false,
        }
    }
}

fn is_linux_do_host(host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    h == "linux.do" || h == "www.linux.do"
}

fn is_ldstatic_host(host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    h == "ldstatic.com" || h.ends_with(".ldstatic.com")
}

#[cfg(test)]
fn has_download_query_flag(parsed: &url::Url) -> bool {
    parsed.query_pairs().any(|(k, v)| {
        let kl = k.to_ascii_lowercase();
        (kl == "dl" || kl == "download") && matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true")
    })
}

fn extract_lowercase_path_ext(path: &str) -> Option<String> {
    let base = path.rsplit('/').next().unwrap_or("");
    let (stem, ext) = base.rsplit_once('.')?;
    if stem.is_empty() {
        return None;
    }
    let clean = ext.trim().to_ascii_lowercase();
    if !clean.is_empty() && clean.len() <= 16 && clean.bytes().all(|b| b.is_ascii_alphanumeric()) {
        Some(clean)
    } else {
        None
    }
}

#[cfg(test)]
fn is_image_attachment_ext(ext: &str) -> bool {
    matches!(
        ext,
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "bmp"
            | "svg"
            | "ico"
            | "heic"
            | "heif"
            | "tif"
            | "tiff"
    )
}

fn is_web_page_ext(ext: &str) -> bool {
    matches!(ext, "html" | "htm" | "xhtml" | "php" | "asp" | "aspx" | "jsp")
}

/// Strict allowlist of passive, viewable document/image/media extensions that are safe to
/// auto-open in the OS default viewer after download.
/// Explicitly EXCLUDES `svg`, `html`/`htm`, all Office/macro formats, all archives
/// (`.zip`/`.7z`/`.rar`/`.tar.*`), and all executables/scripts/installers/shortcuts so a
/// malicious forum attachment can NEVER achieve 1-click code execution.
fn is_safe_auto_open_attachment_ext(ext: &str) -> bool {
    matches!(
        ext,
        "pdf"
            | "txt"
            | "md"
            | "csv"
            | "json"
            | "xml"
            | "log"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "bmp"
            | "ico"
            | "heic"
            | "heif"
            | "tif"
            | "tiff"
            | "mp3"
            | "wav"
            | "ogg"
            | "flac"
            | "m4a"
            | "mp4"
            | "mov"
            | "webm"
            | "mkv"
            | "epub"
    )
}

fn is_safe_auto_open_path(path: &Path) -> bool {
    path.file_name()
        .and_then(|s| s.to_str())
        .and_then(extract_lowercase_path_ext)
        .as_deref()
        .is_some_and(is_safe_auto_open_attachment_ext)
}

fn validate_site_attachment_url(raw_url: &str) -> Result<url::Url, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("无效的附件链接".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "附件链接格式无效".to_string())?;
    if parsed.scheme() != "https" {
        return Err("仅支持通过 HTTPS 下载社区附件".to_string());
    }
    validate_attachment_redirect_url(&parsed)?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("附件链接包含非法凭据段".to_string());
    }
    let Some(host) = parsed.host_str() else {
        return Err("附件链接缺少主机名".to_string());
    };
    let path = parsed.path();
    let lower_path = path.to_ascii_lowercase();
    if path.split('/').any(|seg| seg == "..") {
        return Err("附件路径不合法".to_string());
    }
    if extract_lowercase_path_ext(&lower_path)
        .as_deref()
        .is_some_and(is_web_page_ext)
    {
        return Err("不支持将网页路径作为附件下载".to_string());
    }

    if is_linux_do_host(host) {
        if lower_path == "/uploads/lookup-urls" || lower_path.starts_with("/uploads/lookup-urls/") {
            return Err("不支持下载接口路径".to_string());
        }
        let valid_prefix = lower_path
            .strip_prefix("/uploads/short-url/")
            .or_else(|| lower_path.strip_prefix("/uploads/default/"))
            .or_else(|| lower_path.strip_prefix("/secure-uploads/"))
            .or_else(|| lower_path.strip_prefix("/uploads/"));
        let Some(rest) = valid_prefix else {
            return Err("仅支持下载 linux.do 社区上传附件".to_string());
        };
        if rest.trim_matches('/').is_empty() {
            return Err("附件链接缺少文件名".to_string());
        }
        return Ok(parsed);
    }

    if is_ldstatic_host(host) {
        let valid_prefix = lower_path
            .strip_prefix("/original/")
            .or_else(|| lower_path.strip_prefix("/uploads/"))
            .or_else(|| lower_path.strip_prefix("/optimized/"));
        let Some(rest) = valid_prefix else {
            return Err("仅支持下载 ldstatic.com 附件资源".to_string());
        };
        if rest.trim_matches('/').is_empty() {
            return Err("附件链接缺少文件名".to_string());
        }
        return Ok(parsed);
    }

    Err("仅支持下载 linux.do / ldstatic.com 社区附件".to_string())
}

#[cfg(test)]
fn is_allowed_site_attachment_url(raw_url: &str) -> bool {
    validate_site_attachment_url(raw_url).is_ok()
}

/// Classifies whether clicking a URL should automatically download & open via the authenticated
/// site-attachment flow (NEVER hijacking normal topics, `/chat`, Connect, mini-apps, or images).
#[cfg(test)]
fn is_auto_download_site_attachment_url(raw_url: &str) -> bool {
    let Ok(parsed) = validate_site_attachment_url(raw_url) else {
        return false;
    };
    let lower_path = parsed.path().to_ascii_lowercase();
    if has_download_query_flag(&parsed) {
        return true;
    }
    match extract_lowercase_path_ext(&lower_path) {
        Some(ext) => !is_image_attachment_ext(&ext) && !is_web_page_ext(&ext),
        None => lower_path.starts_with("/uploads/short-url/"),
    }
}

fn extract_short_upload_key(parsed: &url::Url) -> Option<String> {
    if !parsed.host_str().is_some_and(is_linux_do_host) {
        return None;
    }
    let rest = parsed.path().strip_prefix("/uploads/short-url/")?;
    let key = rest.split('/').next().unwrap_or("").trim();
    if key.is_empty() {
        None
    } else {
        Some(key.to_string())
    }
}

fn is_blocked_ipv4(ip: std::net::Ipv4Addr) -> bool {
    let octets = ip.octets();
    let is_this_network = octets[0] == 0;
    let is_cgnat = octets[0] == 100 && (octets[1] & 0b1100_0000) == 64;
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || is_this_network
        || is_cgnat
}

fn validate_attachment_redirect_url(next_url: &url::Url) -> Result<(), String> {
    if next_url.scheme() != "https" || next_url.port().is_some() {
        return Err("附件仅支持标准 HTTPS 端口".to_string());
    }
    if !next_url.username().is_empty() || next_url.password().is_some() {
        return Err("已拦截包含凭据段的附件重定向".to_string());
    }
    match next_url.host() {
        Some(url::Host::Domain(domain)) => {
            let d = domain.trim_end_matches('.').to_ascii_lowercase();
            if d.is_empty()
                || d == "localhost"
                || d.ends_with(".localhost")
                || d.ends_with(".local")
                || d.ends_with(".internal")
            {
                return Err("已拦截指向本地地址的附件重定向".to_string());
            }
            Ok(())
        }
        Some(url::Host::Ipv4(ip)) => {
            if is_blocked_ipv4(ip) {
                return Err("已拦截指向内网 IP 的附件重定向".to_string());
            }
            Ok(())
        }
        Some(url::Host::Ipv6(ip)) => {
            if let Some(mapped_v4) = ip.to_ipv4_mapped() {
                if is_blocked_ipv4(mapped_v4) {
                    return Err("已拦截指向内网 IPv4 映射地址的附件重定向".to_string());
                }
            }
            let segs = ip.segments();
            if segs[..6] == [0, 0, 0, 0, 0, 0] && !ip.is_unspecified() && !ip.is_loopback() {
                let compat_v4 = std::net::Ipv4Addr::new(
                    (segs[6] >> 8) as u8,
                    (segs[6] & 0xff) as u8,
                    (segs[7] >> 8) as u8,
                    (segs[7] & 0xff) as u8,
                );
                if is_blocked_ipv4(compat_v4) {
                    return Err("已拦截指向内网 IPv6 兼容地址的附件重定向".to_string());
                }
            }
            let seg0 = segs[0];
            let is_unique_local = (seg0 & 0xfe00) == 0xfc00;
            let is_unicast_link_local = (seg0 & 0xffc0) == 0xfe80;
            if ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || is_unique_local
                || is_unicast_link_local
            {
                return Err("已拦截指向内网 IPv6 的附件重定向".to_string());
            }
            Ok(())
        }
        None => Err("附件重定向缺少目标主机".to_string()),
    }
}

fn percent_decode_utf8(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_content_disposition_filename(header: &str) -> Option<String> {
    let mut ext_star_name: Option<String> = None;
    let mut plain_name: Option<String> = None;

    for raw_part in header.split(';') {
        let part = raw_part.trim();
        let Some((key_raw, val_raw)) = part.split_once('=') else {
            continue;
        };
        let key = key_raw.trim().to_ascii_lowercase();
        let val = val_raw.trim();
        if key == "filename*" {
            let unquoted = val.trim_matches('"').trim_matches('\'');
            let encoded = if let Some((_, rest)) = unquoted.split_once("''") {
                rest
            } else {
                unquoted
            };
            let decoded = percent_decode_utf8(encoded).trim().to_string();
            if !decoded.is_empty() {
                ext_star_name = Some(decoded);
            }
        } else if key == "filename" && plain_name.is_none() {
            let unquoted = val
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| val.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
                .unwrap_or(val)
                .replace("\\\"", "\"")
                .replace("\\\\", "\\");
            let decoded = if unquoted.contains('%') {
                percent_decode_utf8(&unquoted)
            } else {
                unquoted
            };
            let trimmed = decoded.trim().to_string();
            if !trimmed.is_empty() {
                plain_name = Some(trimmed);
            }
        }
    }

    ext_star_name.or(plain_name)
}

fn extension_from_content_type(content_type: &str) -> Option<&'static str> {
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "application/pdf" => Some("pdf"),
        "application/zip" | "application/x-zip-compressed" => Some("zip"),
        "application/x-7z-compressed" => Some("7z"),
        "application/vnd.rar" | "application/x-rar-compressed" => Some("rar"),
        "application/gzip" | "application/x-gzip" => Some("gz"),
        "application/msword" => Some("doc"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => Some("docx"),
        "application/vnd.ms-excel" => Some("xls"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => Some("xlsx"),
        "application/vnd.ms-powerpoint" => Some("ppt"),
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => Some("pptx"),
        "application/epub+zip" => Some("epub"),
        "text/plain" => Some("txt"),
        "text/markdown" => Some("md"),
        "text/csv" => Some("csv"),
        "application/json" => Some("json"),
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        "audio/mpeg" => Some("mp3"),
        "video/mp4" => Some("mp4"),
        _ => None,
    }
}

fn split_filename_stem_and_ext(name: &str) -> (&str, &str) {
    let lower = name.to_ascii_lowercase();
    for compound in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst", ".pkg.tar.zst"] {
        if lower.ends_with(compound) && name.len() > compound.len() {
            let split_at = name.len() - compound.len();
            return (&name[..split_at], &name[split_at..]);
        }
    }
    if let Some(dot) = name.rfind('.') {
        let ext = &name[dot + 1..];
        if dot > 0
            && !ext.is_empty()
            && ext.len() <= 16
            && ext.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            return (&name[..dot], &name[dot..]);
        }
    }
    (name, "")
}

fn is_windows_reserved_device_name(stem: &str) -> bool {
    let base = stem
        .split('.')
        .next()
        .unwrap_or(stem)
        .trim()
        .to_ascii_uppercase();
    matches!(
        base.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn sanitize_attachment_filename(raw: &str, fallback_ext: Option<&str>) -> String {
    let last_segment = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    let cleaned: String = last_segment
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']).trim();
    let base_name = if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "attachment".to_string()
    } else {
        trimmed.to_string()
    };

    let (raw_stem, raw_ext) = split_filename_stem_and_ext(&base_name);
    let truncated_stem: String = raw_stem.trim().chars().take(120).collect();
    let mut stem = truncated_stem.trim().trim_end_matches(['.', ' ']).trim().to_string();
    if stem.is_empty() || stem == "." || stem == ".." {
        stem = "attachment".to_string();
    }
    if is_windows_reserved_device_name(&stem) {
        stem = format!("_{stem}");
    }

    let ext = if !raw_ext.is_empty() {
        raw_ext.to_string()
    } else if let Some(fb) = fallback_ext
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s.len() <= 16 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        format!(".{fb}")
    } else {
        String::new()
    };

    format!("{stem}{ext}")
}

fn derive_attachment_filename(
    content_disposition: Option<&str>,
    final_url: &url::Url,
    original_url: &url::Url,
    content_type: Option<&str>,
) -> String {
    let cd_name = content_disposition
        .and_then(parse_content_disposition_filename)
        .or_else(|| {
            final_url
                .query_pairs()
                .find(|(k, _)| k.eq_ignore_ascii_case("response-content-disposition"))
                .and_then(|(_, v)| parse_content_disposition_filename(&v))
        });

    let orig_base = original_url
        .path_segments()
        .and_then(|segs| segs.filter(|s| !s.is_empty()).next_back())
        .map(percent_decode_utf8)
        .filter(|s| !s.trim().is_empty());
    let final_base = final_url
        .path_segments()
        .and_then(|segs| segs.filter(|s| !s.is_empty()).next_back())
        .map(percent_decode_utf8)
        .filter(|s| !s.trim().is_empty());

    let fallback_ext = orig_base
        .as_deref()
        .and_then(extract_lowercase_path_ext)
        .or_else(|| final_base.as_deref().and_then(extract_lowercase_path_ext))
        .or_else(|| content_type.and_then(extension_from_content_type).map(str::to_string));

    let chosen = cd_name
        .or(orig_base)
        .or(final_base)
        .unwrap_or_else(|| "attachment".to_string());

    sanitize_attachment_filename(&chosen, fallback_ext.as_deref())
}

#[cfg(test)]
fn deduplicate_download_path(dir: &Path, filename: &str) -> PathBuf {
    let direct = dir.join(filename);
    if !direct.exists() {
        return direct;
    }
    let (stem, ext) = split_filename_stem_and_ext(filename);
    for idx in 1..=999 {
        let candidate = dir.join(format!("{stem} ({idx}){ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    dir.join(format!("{stem}-{ts}{ext}"))
}

fn create_unique_download_file(dir: &Path, filename: &str) -> Result<(PathBuf, std::fs::File), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("无法创建下载目录: {e}"))?;
    let (stem, ext) = split_filename_stem_and_ext(filename);
    for idx in 0..=999 {
        let candidate = if idx == 0 {
            dir.join(filename)
        } else {
            dir.join(format!("{stem} ({idx}){ext}"))
        };
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((candidate, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("无法创建下载文件: {e}")),
        }
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let fallback = dir.join(format!("{stem}-{ts}{ext}"));
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&fallback)
        .map_err(|e| format!("无法创建下载文件: {e}"))?;
    Ok((fallback, file))
}

fn looks_like_auth_required_html(head: &str) -> bool {
    let lower = head.to_ascii_lowercase();
    lower.contains("not_logged_in")
        || lower.contains("need to be logged in")
        || lower.contains("login-required")
        || lower.contains("action=\"/login\"")
        || lower.contains("href=\"/login\"")
        || head.contains("请先登录")
        || head.contains("不公开页面")
}

fn looks_like_not_found_html(head: &str) -> bool {
    let lower = head.to_ascii_lowercase();
    head.contains("该页面不存在")
        || head.contains("糟糕！")
        || lower.contains("page doesn't exist")
        || lower.contains("page not found")
        || lower.contains("404")
}

fn contains_active_svg_script(head_lower: &str) -> bool {
    if head_lower.contains("<script")
        || head_lower.contains("javascript:")
        || head_lower.contains("<foreignobject")
    {
        return true;
    }
    // Check inline SVG/HTML event attributes like `onload=`, `onerror=`, `onclick=`, `onbegin=`
    let bytes = head_lower.as_bytes();
    let mut i = 0;
    while i + 4 < bytes.len() {
        let preceded_by_boundary = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b'<';
        if preceded_by_boundary && bytes[i] == b'o' && bytes[i + 1] == b'n' {
            let mut j = i + 2;
            while j < bytes.len() && bytes[j].is_ascii_alphabetic() {
                j += 1;
            }
            let attr_len = j - (i + 2);
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if attr_len >= 3 && j < bytes.len() && bytes[j] == b'=' {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn starts_like_html_document(bytes: &[u8]) -> bool {
    let stripped = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let window = &stripped[..stripped.len().min(4096)];
    let lower = String::from_utf8_lossy(window).to_ascii_lowercase();
    let mut rest = lower.trim_start();

    if rest.starts_with("<!--lindo-cf-challenge-->") {
        return true;
    }

    // Skip one or more leading HTML comments (`<!-- ... -->`) so comment-prefixed HTML/error pages
    // cannot slip past sniffing.
    while rest.starts_with("<!--") {
        if let Some(end_idx) = rest.find("-->") {
            rest = rest[end_idx + 3..].trim_start();
        } else {
            return rest.contains("<!doctype html")
                || rest.contains("<html")
                || rest.contains("<script")
                || rest.contains("<head");
        }
    }

    if rest.starts_with("<!doctype html")
        || rest.starts_with("<html")
        || rest.starts_with("<head")
        || rest.starts_with("<title")
        || rest.starts_with("<meta ")
        || rest.starts_with("<script")
        || rest.starts_with("<body")
        || rest.starts_with("<iframe")
    {
        return true;
    }

    if rest.starts_with("<svg") && contains_active_svg_script(rest) {
        return true;
    }

    false
}

/// Validates an attachment HTTP response & payload prefix BEFORE writing anything to disk.
/// Strictly rejects Cloudflare challenges, login/404 HTML pages, web-page filenames from
/// `Content-Disposition`, script-bearing SVGs, and corrupt non-PDF payloads so error/active HTML
/// is NEVER saved as a `.pdf` or binary attachment.
fn inspect_attachment_payload(
    status: u16,
    content_type: &str,
    cf_mitigated: &str,
    body_prefix: &[u8],
    expected_filename: &str,
    is_logged_in: bool,
) -> Result<(), (String, String)> {
    let head_len = body_prefix.len().min(4096);
    let head_str = String::from_utf8_lossy(&body_prefix[..head_len]);
    let head_lower = head_str.to_ascii_lowercase();
    let ct_lower = content_type.to_ascii_lowercase();
    let expected_ext = extract_lowercase_path_ext(expected_filename);
    let html_mime = ct_lower.contains("text/html") || ct_lower.contains("application/xhtml");
    let html_document = starts_like_html_document(body_prefix);

    // Diagnostic attachments can quote entire challenge pages. Only inspect page markers
    // in an error response or an actual HTML document, even for files named *.txt.
    if cf_mitigated.trim().eq_ignore_ascii_case("challenge")
        || head_lower.trim_start().starts_with("error code: 1034")
        || ((html_mime || html_document || !(200..300).contains(&status))
            && BridgeEngine::looks_like_challenge(&head_str))
    {
        return Err((
            "challenge".to_string(),
            "下载附件需要先完成站点安全验证".to_string(),
        ));
    }

    if status == 401 {
        return Err((
            "auth_required".to_string(),
            "当前附件需要登录后才能下载".to_string(),
        ));
    }
    if status == 403 {
        if !is_logged_in || looks_like_auth_required_html(&head_str) {
            return Err((
                "auth_required".to_string(),
                "当前附件需要登录后才能下载".to_string(),
            ));
        }
        return Err((
            "error".to_string(),
            "当前账号暂无权限下载该附件 (HTTP 403)".to_string(),
        ));
    }
    if status == 404 {
        if !is_logged_in {
            return Err((
                "auth_required".to_string(),
                "该附件不存在或仅对已登录成员开放，请登录后重试".to_string(),
            ));
        }
        return Err((
            "not_found".to_string(),
            "附件不存在，或当前账号暂未获得访问权限 (HTTP 404)".to_string(),
        ));
    }
    if status == 429 {
        return Err((
            "error".to_string(),
            "请求过于频繁，请稍后再试 (HTTP 429)".to_string(),
        ));
    }
    if !(200..300).contains(&status) {
        return Err(("error".to_string(), format!("附件下载失败 (HTTP {status})")));
    }

    if expected_ext.as_deref().is_some_and(is_web_page_ext) {
        return Err((
            "error".to_string(),
            "检测到网页文件响应而非安全附件，已取消保存".to_string(),
        ));
    }

    if html_mime {
        if !is_logged_in || looks_like_auth_required_html(&head_str) {
            return Err((
                "auth_required".to_string(),
                "服务器返回了登录或受限页面而非附件，请确认登录状态后重试".to_string(),
            ));
        }
        if looks_like_not_found_html(&head_str) {
            return Err((
                "not_found".to_string(),
                "附件页面不存在或无法访问，已取消保存".to_string(),
            ));
        }
        return Err((
            "error".to_string(),
            "服务器返回了网页内容而非附件文件，已取消保存".to_string(),
        ));
    }

    if body_prefix.is_empty() {
        return Err(("error".to_string(), "下载的附件内容为空".to_string()));
    }

    if (expected_ext.as_deref() == Some("svg") || ct_lower.contains("image/svg"))
        && contains_active_svg_script(&head_lower)
    {
        return Err((
            "error".to_string(),
            "检测到包含脚本的 SVG 文件，已安全拦截".to_string(),
        ));
    }

    if html_document {
        if !is_logged_in || looks_like_auth_required_html(&head_str) {
            return Err((
                "auth_required".to_string(),
                "检测到登录或受限网页响应而非附件，已取消保存".to_string(),
            ));
        }
        return Err((
            "error".to_string(),
            "检测到网页错误响应而非附件文件，已取消保存".to_string(),
        ));
    }

    if expected_filename.to_ascii_lowercase().ends_with(".pdf") {
        let pdf_window = &body_prefix[..body_prefix.len().min(1024)];
        let has_pdf_magic = pdf_window.windows(5).any(|w| w == b"%PDF-");
        if !has_pdf_magic {
            if ct_lower.contains("application/json") {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&head_str) {
                    if let Some(first_err) = parsed
                        .get("errors")
                        .and_then(|e| e.as_array())
                        .and_then(|a| a.first())
                        .and_then(|s| s.as_str())
                        .filter(|s| !s.trim().is_empty())
                    {
                        return Err(("error".to_string(), first_err.trim().to_string()));
                    }
                }
            }
            return Err((
                "error".to_string(),
                "服务器返回的内容不是有效的 PDF 文件，已取消保存".to_string(),
            ));
        }
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn macos_attachment_proxy(target: &url::Url) -> Option<url::Url> {
    use std::ffi::{c_char, CStr, CString};
    extern "C" {
        fn lindo_macos_attachment_proxy(origin: *const c_char, host: *mut c_char, len: usize) -> i32;
    }
    // Only the origin is needed for manual proxy rules. Never pass signed paths.
    let origin = CString::new(target.origin().ascii_serialization()).ok()?;
    let mut host = [0 as c_char; 1024];
    let port = unsafe { lindo_macos_attachment_proxy(origin.as_ptr(), host.as_mut_ptr(), host.len()) };
    if port <= 0 {
        return None;
    }
    // The bridge returns a positive port only after writing a NUL-terminated name.
    let host = unsafe { CStr::from_ptr(host.as_ptr()) }.to_str().ok()?;
    let host = if let Ok(ip) = host.parse::<std::net::Ipv6Addr>() {
        url::Host::Ipv6(ip)
    } else {
        url::Host::parse(host).ok()?
    };
    url::Url::parse(&format!("http://{host}:{port}")).ok()
}

fn should_resolve_short_attachment(result: &SiteAttachmentDownloadResult) -> bool {
    !result.ok
        && matches!(
            (result.status, result.error_kind.as_deref()),
            (0, Some("error")) | (200..=299 | 403 | 503, Some("challenge"))
        )
}

fn build_attachment_http_client(user_agent: &str, use_ech_proxy: bool) -> Result<reqwest::Client, String> {
    let ua = if user_agent.trim().is_empty() {
        concat!("Lindo-Desktop/", env!("CARGO_PKG_VERSION"))
    } else {
        user_agent.trim()
    };
    let mut builder = reqwest::Client::builder()
        .user_agent(ua)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(180));

    if !use_ech_proxy {
        builder = apply_desktop_system_proxy(builder);
    }
    if use_ech_proxy {
        let port = lindo_ech::current_gateway_port();
        if port > 0 {
            let cert_path = legacy::lindo_home_dir().join("ech_ca_cert.pem");
            if let Ok(pem_bytes) = std::fs::read(&cert_path) {
                if let Ok(cert) = reqwest::Certificate::from_pem(&pem_bytes) {
                    if let Ok(proxy) = reqwest::Proxy::all(format!("http://127.0.0.1:{port}")) {
                        builder = builder.proxy(proxy).add_root_certificate(cert);
                    }
                }
            }
        }
    }

    builder
        .build()
        .map_err(|e| format!("初始化附件下载客户端失败: {e}"))
}

fn resolve_downloads_dir() -> Result<PathBuf, String> {
    dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| "无法定位系统下载目录".to_string())
}

fn resolve_attachment_stage_dir() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("lindo-download-stage");
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法准备临时下载目录: {e}"))?;
    Ok(dir)
}

async fn open_downloaded_attachment(app: &AppHandle, saved_path: &Path) -> bool {
    // Security & UX best practice: NEVER auto-open/execute downloaded community attachments.
    // Always reveal the saved file in the user's chosen directory in Finder/Explorer instead.
    reveal_saved_file(app, saved_path).await;
    false
}

async fn download_attachment_with_lookup<F>(
    client: &reqwest::Client,
    original: &url::Url,
    snapshot: &bridge::AttachmentSessionSnapshot,
    stage: &Path,
    lookup: impl FnOnce(String) -> F,
) -> Result<SiteAttachmentDownloadResult, String>
where
    F: std::future::Future<Output = Option<url::Url>>,
{
    let result = download_attachment_via_http(client, original, original, snapshot, stage).await?;
    // Resolve a failed first hop once. A timeout after redirection would just
    // retry the same unreachable CDN. Never repeat a lookup or show two dialogs.
    if should_resolve_short_attachment(&result) {
        if let Some(key) = extract_short_upload_key(original) {
            if let Some(target) = lookup(key).await {
                return download_attachment_via_http(client, &target, original, snapshot, stage).await;
            }
        }
    }
    Ok(result)
}

async fn download_attachment_via_http(
    active_client: &reqwest::Client,
    start_url: &url::Url,
    original_url: &url::Url,
    snapshot: &bridge::AttachmentSessionSnapshot,
    downloads_dir: &Path,
) -> Result<SiteAttachmentDownloadResult, String> {
    let mut current_url = start_url.clone();
    // A cross-origin redirect must never regain the original credentials later in the chain.
    let mut send_session = platform_bridge::is_verification_origin(original_url)
        && start_url.origin() == original_url.origin();

    let (resp, final_url) = {
        let mut hop = 0usize;
        loop {
            let mut req = active_client
                .get(current_url.clone())
                .header("Accept", "application/pdf,application/octet-stream,*/*;q=0.9")
                .header("Referer", "https://linux.do/")
                .header("Cache-Control", "no-cache");

            // Strictly scope Discourse/Cloudflare cookies to `linux.do` origin ONLY;
            // never leak `_t` / `_forum_session` to CDN or third-party redirect hops.
            if send_session && current_url.origin() == original_url.origin()
                && !snapshot.cookie_header.is_empty()
            {
                req = req.header("Cookie", &snapshot.cookie_header);
            }

            let resp = match req.send().await {
                Ok(r) => r,
                Err(e) => {
                    return Ok(SiteAttachmentDownloadResult::err(
                        0,
                        if hop == 0 { "error" } else { "redirect_failed" },
                        if e.is_timeout() {
                            "连接附件服务器超时，请检查网络或代理后重试".to_string()
                        } else {
                            format!("连接附件服务器失败: {}", e.without_url())
                        },
                    ));
                }
            };

            let status = resp.status();
            if status.is_redirection() {
                let Some(loc) = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return Ok(SiteAttachmentDownloadResult::err(
                        status.as_u16(),
                        "error",
                        "附件重定向响应缺少目标地址",
                    ));
                };
                if hop >= MAX_ATTACHMENT_REDIRECTS {
                    return Ok(SiteAttachmentDownloadResult::err(
                        status.as_u16(),
                        "error",
                        "附件重定向次数过多，已中止下载",
                    ));
                }
                let next_url = current_url
                    .join(loc)
                    .map_err(|_| "附件重定向地址格式无效".to_string())?;
                if let Err(err_msg) = validate_attachment_redirect_url(&next_url) {
                    return Ok(SiteAttachmentDownloadResult::err(
                        status.as_u16(),
                        "invalid_url",
                        err_msg,
                    ));
                }
                send_session &= next_url.origin() == original_url.origin();
                current_url = next_url;
                hop += 1;
                continue;
            }
            break (resp, current_url);
        }
    };

    let status = resp.status().as_u16();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let content_disposition = resp
        .headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let cf_mitigated = resp
        .headers()
        .get("cf-mitigated")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    if let Some(cl) = resp.content_length() {
        if cl > MAX_ATTACHMENT_DOWNLOAD_BYTES {
            return Ok(SiteAttachmentDownloadResult::err(
                413,
                "too_large",
                "附件体积超过安全上限 (150 MB)，请改用浏览器下载",
            ));
        }
    }

    let derived_name = derive_attachment_filename(
        content_disposition.as_deref(),
        &final_url,
        original_url,
        Some(&content_type),
    );

    let mut stream = resp.bytes_stream();
    let mut sniff_buf: Vec<u8> = Vec::new();
    while sniff_buf.len() < 4096 {
        match stream.next().await {
            Some(Ok(chunk)) => {
                sniff_buf.extend_from_slice(&chunk);
                if sniff_buf.len() as u64 > MAX_ATTACHMENT_DOWNLOAD_BYTES {
                    return Ok(SiteAttachmentDownloadResult::err(
                        413,
                        "too_large",
                        "附件体积超过安全上限 (150 MB)，请改用浏览器下载",
                    ));
                }
                if !(200..300).contains(&status) && sniff_buf.len() >= 1024 {
                    break;
                }
            }
            Some(Err(e)) => {
                return Ok(SiteAttachmentDownloadResult::err(
                    status,
                    "error",
                    format!("下载附件数据中断: {}", e.without_url()),
                ));
            }
            None => break,
        }
    }

    if let Err((kind, msg)) = inspect_attachment_payload(
        status,
        &content_type,
        &cf_mitigated,
        &sniff_buf,
        &derived_name,
        snapshot.is_logged_in,
    ) {
        // Only an unbroken forum-origin chain can be recovered by the forum WebView.
        // The CDN has its own access controls, including after a short URL redirects.
        if !send_session && kind == "challenge" {
            return Ok(SiteAttachmentDownloadResult::err(
                status,
                "cdn_challenge",
                "附件服务器要求单独验证，请在浏览器中打开原链接下载",
            ));
        }
        if !send_session && kind == "auth_required" {
            return Ok(SiteAttachmentDownloadResult::err(
                status,
                "error",
                "附件服务器拒绝访问，请检查附件链接或访问权限",
            ));
        }
        return Ok(SiteAttachmentDownloadResult::err(status, kind, msg));
    }

    let (saved_path, mut file) = create_unique_download_file(downloads_dir, &derived_name)?;
    let final_file_name = saved_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&derived_name)
        .to_string();

    let mut total_written: u64 = 0;
    if let Err(e) = std::io::Write::write_all(&mut file, &sniff_buf) {
        drop(file);
        let _ = std::fs::remove_file(&saved_path);
        return Err(format!("写入下载文件失败: {e}"));
    }
    total_written += sniff_buf.len() as u64;

    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                drop(file);
                let _ = std::fs::remove_file(&saved_path);
                return Ok(SiteAttachmentDownloadResult::err(
                    status,
                    "error",
                    format!("下载附件数据中断: {}", e.without_url()),
                ));
            }
        };
        total_written = total_written.saturating_add(chunk.len() as u64);
        if total_written > MAX_ATTACHMENT_DOWNLOAD_BYTES {
            drop(file);
            let _ = std::fs::remove_file(&saved_path);
            return Ok(SiteAttachmentDownloadResult::err(
                413,
                "too_large",
                "附件体积超过安全上限 (150 MB)，请改用浏览器下载",
            ));
        }
        if let Err(e) = std::io::Write::write_all(&mut file, &chunk) {
            drop(file);
            let _ = std::fs::remove_file(&saved_path);
            return Err(format!("写入下载文件失败: {e}"));
        }
    }
    if let Err(e) = std::io::Write::flush(&mut file) {
        drop(file);
        let _ = std::fs::remove_file(&saved_path);
        return Err(format!("保存下载文件失败: {e}"));
    }
    drop(file);

    Ok(SiteAttachmentDownloadResult::success(
        status,
        final_file_name,
        saved_path,
        content_type,
        total_written,
        false,
    ))
}

#[tauri::command]
async fn download_and_open_site_attachment(
    app: AppHandle,
    engine: State<'_, Arc<BridgeEngine>>,
    url: String,
    suggested_file_name: Option<String>,
) -> Result<SiteAttachmentDownloadResult, String> {
    let parsed_url = match validate_site_attachment_url(&url) {
        Ok(u) => u,
        Err(msg) => return Ok(SiteAttachmentDownloadResult::err(400, "invalid_url", msg)),
    };
    let downloads_dir = resolve_downloads_dir()?;
    let stage_dir = resolve_attachment_stage_dir()?;
    let caller_suggested_name = suggested_file_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| sanitize_save_dialog_filename(s, "attachment"));

    let snapshot = match engine.attachment_session_snapshot(&parsed_url).await {
        Ok(snap) => snap,
        Err(err) => {
            if err.contains("论坛连接尚未恢复") {
                return Ok(SiteAttachmentDownloadResult::err(403, "challenge", err));
            }
            return Ok(SiteAttachmentDownloadResult::err(0, "error", err));
        }
    };

    if snapshot.bootstrap_challenged {
        return Ok(SiteAttachmentDownloadResult::err(
            403,
            "challenge",
            "下载附件需要先完成站点安全验证",
        ));
    }

    // Stage 1: For `linux.do` origin URLs, try same-origin WebView fetch first so we leverage
    // the WebView's authentic TLS fingerprint, cookies, `cf_clearance`, and ECH gateway directly.
    if platform_bridge::is_verification_origin(&parsed_url) && snapshot.origin_ready {
        if let Ok(wv_res) = engine
            .fetch_site_attachment_via_webview(parsed_url.as_str(), MAX_WEBVIEW_ATTACHMENT_BYTES)
            .await
        {
            if !wv_res.fallback_to_http {
                let final_url = url::Url::parse(&wv_res.final_url).unwrap_or_else(|_| parsed_url.clone());
                let derived_name = if wv_res.content_disposition.trim().is_empty() {
                    caller_suggested_name.clone().unwrap_or_else(|| {
                        derive_attachment_filename(
                            None,
                            &final_url,
                            &parsed_url,
                            Some(&wv_res.content_type),
                        )
                    })
                } else {
                    derive_attachment_filename(
                        Some(wv_res.content_disposition.as_str()),
                        &final_url,
                        &parsed_url,
                        Some(&wv_res.content_type),
                    )
                };
                if let Err((kind, msg)) = inspect_attachment_payload(
                    wv_res.status,
                    &wv_res.content_type,
                    &wv_res.cf_mitigated,
                    &wv_res.bytes,
                    &derived_name,
                    snapshot.is_logged_in,
                ) {
                    bridge::record_native_diag_ring(
                        "WARN",
                        "NETWORK",
                        "Attachment",
                        &format!("WebView attachment rejected ({kind}, status={})", wv_res.status),
                        Some(&msg),
                    );
                    return Ok(SiteAttachmentDownloadResult::err(wv_res.status, kind, msg));
                }

                let Some(dest_path) = pick_save_file_path(&derived_name, &downloads_dir).await? else {
                    return Ok(SiteAttachmentDownloadResult::err(0, "cancelled", "已取消保存"));
                };
                if let Some(parent) = dest_path.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| format!("无法创建目标目录: {e}"))?;
                }
                if let Err(e) = std::fs::write(&dest_path, &wv_res.bytes) {
                    return Err(format!("写入下载文件失败: {e}"));
                }
                let final_file_name = dest_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&derived_name)
                    .to_string();
                let opened = open_downloaded_attachment(&app, &dest_path).await;
                return Ok(SiteAttachmentDownloadResult::success(
                    wv_res.status,
                    final_file_name,
                    dest_path,
                    wv_res.content_type,
                    wv_res.bytes.len() as u64,
                    opened,
                ));
            }
        }
    }

    // Stage 2: Authenticated streaming HTTP download into a private staging dir first so
    // we validate the payload & derive the real filename BEFORE showing the native Save dialog.
    let ech_active = lindo_ech::current_gateway_port() > 0;
    // macOS detaches WebKit before its gateway finishes draining.
    #[cfg(target_os = "macos")]
    let ech_active = ech_active && ech_desktop::current_snapshot().active;
    let client = build_attachment_http_client(&snapshot.user_agent, ech_active)?;

    let lookup_app = &app;
    let mut http_result =
        download_attachment_with_lookup(&client, &parsed_url, &snapshot, &stage_dir, |key| async move {
            engine.resolve_upload_short_url(lookup_app, &key).await
        })
        .await?;

    if http_result.ok {
        if let Some(staged_str) = http_result.saved_path.clone() {
            let staged_path = PathBuf::from(&staged_str);
            let suggested_owned = http_result
                .file_name
                .as_deref()
                .filter(|s| {
                    let trimmed = s.trim();
                    !trimmed.is_empty() && !trimmed.starts_with("attachment.") && trimmed != "attachment"
                })
                .map(|s| s.to_string())
                .or_else(|| caller_suggested_name.clone())
                .or_else(|| {
                    http_result
                        .file_name
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| s.to_string())
                })
                .unwrap_or_else(|| "attachment".to_string());
            let suggested = suggested_owned.as_str();
            match pick_save_file_path(suggested, &downloads_dir).await? {
                Some(dest_path) => {
                    if let Err(err) = move_staged_file_to_destination(&staged_path, &dest_path).await {
                        let _ = std::fs::remove_file(&staged_path);
                        return Err(err);
                    }
                    let final_name = dest_path
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or(suggested)
                        .to_string();
                    let opened = open_downloaded_attachment(&app, &dest_path).await;
                    http_result.file_name = Some(final_name);
                    http_result.saved_path = Some(dest_path.to_string_lossy().to_string());
                    http_result.opened = opened;
                }
                None => {
                    let _ = std::fs::remove_file(&staged_path);
                    return Ok(SiteAttachmentDownloadResult::err(0, "cancelled", "已取消保存"));
                }
            }
        }
    } else {
        bridge::record_native_diag_ring(
            "WARN",
            "NETWORK",
            "Attachment",
            &format!(
                "Attachment download failed (kind={}, status={})",
                http_result.error_kind.as_deref().unwrap_or("error"),
                http_result.status
            ),
            http_result.error_message.as_deref(),
        );
    }

    Ok(http_result)
}

fn terminate_app_cleanly(app: &AppHandle) {
    EXPLICIT_QUIT_REQUESTED.store(true, Ordering::SeqCst);
    flush_dirty_read_floors_sync(app);
    lindo_ech::stop_gateway();
    app.exit(0);
    #[cfg(target_os = "linux")]
    std::process::exit(0);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    terminate_app_cleanly(&app);
}

fn focus_main_window(app: &AppHandle) {
    bridge::set_main_window_active(true);
    #[cfg(target_os = "macos")]
    {
        let _ = app.show();
    }
    #[cfg(target_os = "windows")]
    win_webview_bridge::set_main_window_memory_low(app, false);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = w.emit("lindo://window-focus", true);
    }
}

fn record_startup(stage: &str) {
    use std::io::Write;
    let path = legacy::lindo_home_dir().join("startup.log");
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // A second launch can be forwarded to the existing window. Append so both PIDs are identifiable.
    let rotate = std::fs::metadata(&path).is_ok_and(|m| m.len() > 64 * 1024);
    let safe_stage = bridge::redact_native_diag_fragment(stage);
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).write(true)
        .truncate(rotate).append(!rotate).open(path)
    {
        let _ = writeln!(file, "{} pid={} v{} {}", chrono::Utc::now().to_rfc3339(),
            std::process::id(), env!("CARGO_PKG_VERSION"), safe_stage);
        let _ = file.flush();
    }
}

struct ReentrancyGuard(&'static std::thread::LocalKey<std::cell::Cell<bool>>);

impl ReentrancyGuard {
    fn enter(flag: &'static std::thread::LocalKey<std::cell::Cell<bool>>) -> Option<Self> {
        let entered = flag.with(|cell| {
            if cell.get() {
                false
            } else {
                cell.set(true);
                true
            }
        });
        entered.then_some(Self(flag))
    }
}

impl Drop for ReentrancyGuard {
    fn drop(&mut self) {
        self.0.with(|cell| cell.set(false));
    }
}

fn format_panic_diag_summary(
    payload: &str,
    location: Option<(&str, u32, u32)>,
    thread_name: Option<&str>,
) -> String {
    let thread = thread_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unnamed");
    let safe_msg = bridge::redact_native_diag_fragment(payload.trim());
    let mut summary = match location {
        Some((file, line, col)) => {
            let safe_file = bridge::redact_native_diag_fragment(file);
            format!("panic thread={thread} at {safe_file}:{line}:{col}: {safe_msg}")
        }
        None => format!("panic thread={thread}: {safe_msg}"),
    };
    if summary.chars().count() > 500 {
        summary = summary.chars().take(500).collect::<String>() + "…";
    }
    summary
}

fn install_panic_hook() {
    thread_local! {
        static IN_PANIC_HOOK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    static INSTALLED: std::sync::Once = std::sync::Once::new();
    INSTALLED.call_once(|| {
        let prev = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if let Some(_reentrancy) = ReentrancyGuard::enter(&IN_PANIC_HOOK) {
                let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                    *s
                } else if let Some(s) = info.payload().downcast_ref::<String>() {
                    s.as_str()
                } else {
                    "<non-string panic payload>"
                };
                let loc = info.location().map(|l| (l.file(), l.line(), l.column()));
                let current = std::thread::current();
                let summary = format_panic_diag_summary(payload, loc, current.name());
                record_startup(&format!("PANIC {summary}"));
                let _ = bridge::try_record_native_diag_ring(
                    "ERROR",
                    "SYSTEM",
                    "RustPanic",
                    &summary,
                    None,
                );
            }
            prev(info);
        }));
    });
}

fn record_rust_log_message(level: log::Level, target: &str, message: &str, persist_startup: bool) {
    if level > log::Level::Warn {
        return;
    }
    let level_str = match level {
        log::Level::Error => "ERROR",
        _ => "WARN",
    };
    let tag = target
        .rsplit("::")
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("RustLog");
    let safe_msg = bridge::redact_native_diag_fragment(message);
    let _ = bridge::try_record_native_diag_ring(level_str, "SYSTEM", tag, &safe_msg, None);
    if persist_startup
        && (level == log::Level::Error
            || target.starts_with("lindo_desktop")
            || target.starts_with("lindo_ech"))
    {
        record_startup(&format!("[{level_str}/{tag}] {safe_msg}"));
    }
}

struct NativeDiagLogger;

impl log::Log for NativeDiagLogger {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        metadata.level() <= log::Level::Warn
    }

    fn log(&self, record: &log::Record<'_>) {
        thread_local! {
            static IN_NATIVE_LOG: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
        }
        if !self.enabled(record.metadata()) {
            return;
        }
        let Some(_reentrancy) = ReentrancyGuard::enter(&IN_NATIVE_LOG) else {
            return;
        };
        let msg = format!("{}", record.args());
        record_rust_log_message(record.level(), record.target(), &msg, true);
    }

    fn flush(&self) {}
}

static NATIVE_DIAG_LOGGER: NativeDiagLogger = NativeDiagLogger;

fn install_native_logger() {
    if log::set_logger(&NATIVE_DIAG_LOGGER).is_ok() {
        log::set_max_level(log::LevelFilter::Warn);
    }
}

#[tauri::command]
fn clear_startup_log() -> Result<(), String> {
    bridge::clear_native_diag_ring();
    match std::fs::remove_file(legacy::lindo_home_dir().join("startup.log")) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

pub fn run() {
    install_native_logger();
    install_panic_hook();
    record_startup("process started");
    let initial_state = load_or_migrate_state();
    record_startup("local state loaded");
    let engine = BridgeEngine::new(initial_state);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            focus_main_window(app);
            for arg in argv {
                let lower = arg.to_ascii_lowercase();
                if lower.starts_with("discourse://auth_redirect")
                    || lower.starts_with("lindo://auth_redirect")
                    || lower.starts_with("lindo://qr-login")
                {
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(eng) = app_clone.try_state::<Arc<BridgeEngine>>() {
                            #[cfg(target_os = "linux")]
                            if let Err(err) = eng.handle_auth_redirect(&app_clone, &arg).await {
                                let _ = app_clone.emit("lindo://auth-completing", false);
                                let _ = app_clone.emit("lindo://auth-notice", err);
                            }
                            #[cfg(not(target_os = "linux"))]
                            {
                                let _ = eng.handle_auth_redirect(&app_clone, &arg).await;
                            }
                        }
                    });
                }
            }
        }))
        .manage(engine)
        .setup(|app| {
            record_startup("native window setup");
            BridgeEngine::bind_app_handle(app.handle());
            bridge::enable_high_refresh();
            if let Some(main_win) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                main_win.with_webview(|webview| unsafe {
                    lindo_macos_protect_main_webview(webview.inner());
                })?;
                #[cfg(target_os = "windows")]
                {
                    // Remove the native Win32 caption bar ("大额头") while retaining Windows 10/11
                    // native DWM shadow, rounded corners, resize borders, and Aero Snap via tao's
                    // borderless WM_NCCALCSIZE implementation.
                    let _ = main_win.set_decorations(false);
                    let _ = main_win.set_shadow(true);
                }
                let init_appearance = {
                    app.try_state::<Arc<BridgeEngine>>()
                        .map(|e| e.state.lock().unwrap().preferences.appearance.clone())
                        .unwrap_or_else(|| "dark".to_string())
                };
                let theme_opt = match init_appearance.as_str() {
                    "dark" => Some(Theme::Dark),
                    "light" => Some(Theme::Light),
                    _ => None,
                };
                let _ = main_win.set_theme(theme_opt);
            }

            // Tray menu setup
            let open_item = MenuItem::with_id(app, "open_main", "打开 Lindo", true, None::<&str>)?;
            let new_topic_item =
                MenuItem::with_id(app, "new_topic", "发布新话题", true, None::<&str>)?;
            let refresh_item =
                MenuItem::with_id(app, "refresh_feed", "刷新动态", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit_app", "退出 Lindo", true, None::<&str>)?;
            let tray_menu =
                Menu::with_items(app, &[&open_item, &new_topic_item, &refresh_item, &sep, &quit_item])?;

            #[cfg(target_os = "macos")]
            let tray_icon_img = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))
                .ok()
                .or_else(|| app.default_window_icon().cloned());
            #[cfg(not(target_os = "macos"))]
            let tray_icon_img = app.default_window_icon().cloned();

            if let Some(icon) = tray_icon_img {
                let _ = TrayIconBuilder::with_id("main_tray")
                    .icon(icon)
                    .icon_as_template(cfg!(target_os = "macos"))
                    .tooltip("Lindo — Linux.do 社区客户端")
                    .menu(&tray_menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "open_main" => focus_main_window(app),
                        "new_topic" => {
                            focus_main_window(app);
                            let _ = app.emit("lindo://tray-command", "new_topic");
                        }
                        "refresh_feed" => {
                            focus_main_window(app);
                            let _ = app.emit("lindo://tray-command", "refresh");
                        }
                        "quit_app" => {
                            #[cfg(target_os = "linux")]
                            terminate_app_cleanly(app);
                            #[cfg(not(target_os = "linux"))]
                            {
                                EXPLICIT_QUIT_REQUESTED.store(true, Ordering::SeqCst);
                                flush_dirty_read_floors_sync(app);
                                app.exit(0);
                            }
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| match event {
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                        | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        } => {
                            focus_main_window(tray.app_handle());
                        }
                        _ => {}
                    })
                    .build(app);
            }

            // Check CLI args on cold start + initialize native bundle URL registration early
            let startup_args: Vec<String> = std::env::args().collect();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Some(eng) = handle.try_state::<Arc<BridgeEngine>>() {
                    let unread = message_badge(&eng.state.lock().unwrap());
                    eng.set_dock_badge(unread).await;
                    for arg in startup_args {
                        let lower = arg.to_ascii_lowercase();
                        if lower.starts_with("discourse://")
                            || lower.starts_with("lindo://")
                        {
                            let _ = eng.handle_auth_redirect(&handle, &arg).await;
                        }
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                        record_os_dropped_paths(paths);
                    }
                    WindowEvent::Focused(focused) => {
                        bridge::set_main_window_active(*focused);
                        let _ = window.emit("lindo://window-focus", *focused);
                        #[cfg(target_os = "windows")]
                        if *focused {
                            win_webview_bridge::set_main_window_memory_low(window.app_handle(), false);
                        }
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        flush_dirty_read_floors_sync(window.app_handle());
                        if platform_bridge::CAPS.close_main_exits_app {
                            let _ = api;
                            terminate_app_cleanly(window.app_handle());
                        } else if !EXPLICIT_QUIT_REQUESTED.load(Ordering::SeqCst) {
                            // Keep app running in background (Tray / Dock) on macOS & Windows
                            api.prevent_close();
                            bridge::set_main_window_active(false);
                            let _ = window.emit("lindo://window-focus", false);
                            #[cfg(target_os = "macos")]
                            if window.is_fullscreen().unwrap_or(false) {
                                let _ = window.set_fullscreen(false);
                                let win_clone = window.clone();
                                tauri::async_runtime::spawn(async move {
                                    tokio::time::sleep(std::time::Duration::from_millis(620)).await;
                                    let _ = win_clone.hide();
                                });
                                return;
                            }
                            let _ = window.hide();
                            #[cfg(target_os = "windows")]
                            win_webview_bridge::set_main_window_memory_low(window.app_handle(), true);
                        }
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap_state,
            site_request,
            site_upload,
            cancel_site_upload,
            read_clipboard_media,
            read_dropped_files,
            site_fetch_media,
            site_verify,
            start_browser_auth,
            update_current_user,
            clear_expired_notice,
            switch_account,
            logout_account,
            remove_saved_account,
            add_account_web_login,
            import_manual_credential,
            generate_qr_login,
            open_in_app_forum_panel,
            download_and_open_site_attachment,
            save_binary_file,
            print_main_webview,
            save_preferences,
            record_read_floor,
            clear_read_history,
            clear_local_caches,
            save_local_draft,
            delete_local_draft,
            save_pinned_topics,
            set_unread_badge,
            check_app_update,
            check_beta_app_update,
            download_and_install_update,
            clear_startup_log,
            get_diag_runtime_snapshot,
            get_ech_status,
            clear_network_memory,
            dismiss_challenge_loop_hint,
            export_diagnostic_log,
            quit_app
        ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building Lindo Tauri application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() && !EXPLICIT_QUIT_REQUESTED.load(Ordering::SeqCst) {
                api.prevent_exit();
            } else {
                flush_dirty_read_floors_sync(app_handle);
            }
        }
        RunEvent::Exit => {
            flush_dirty_read_floors_sync(app_handle);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            focus_main_window(app_handle);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            focus_main_window(app_handle);
            for u in urls {
                let raw = u.to_string();
                let lower = raw.to_ascii_lowercase();
                if lower.starts_with("discourse://")
                    || lower.starts_with("lindo://")
                {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(eng) = app_clone.try_state::<Arc<BridgeEngine>>() {
                            if let Err(err) = eng.handle_auth_redirect(&app_clone, &raw).await {
                                let _ = app_clone.emit("lindo://auth-completing", false);
                                let _ = app_clone.emit("lindo://auth-notice", err);
                            }
                        }
                    });
                }
            }
        }
        _ => {
            let _ = app_handle;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dock_combines_chat_without_persisting_it_as_a_forum_notification() {
        let mut st: PersistedState = serde_json::from_value(serde_json::json!({
            "currentUser": {"userId":42,"username":"reader","displayName":"","avatarTemplate":""},
            "unreadNotifications": 3
        })).unwrap();
        st.chat_badge = Some((42, 5));
        assert_eq!(message_badge(&st), 8);
        assert_eq!(BootstrapState::from(&st).unread_notifications, 3);
        let disk = serde_json::to_value(&st).unwrap();
        assert!(disk.get("chatBadge").is_none());
        assert_eq!(message_badge(&serde_json::from_value(disk).unwrap()), 3);
        st.unread_notifications = 0;
        assert_eq!(message_badge(&st), 5);
        st.current_user.as_mut().unwrap().user_id = 43;
        assert_eq!(message_badge(&st), 0);
    }

    #[test]
    fn bootstrap_uses_display_fields_and_keeps_other_accounts_private() {
        let profile = serde_json::json!({"userId":1,"username":"test","displayName":"Test","avatarTemplate":""});
        let state: PersistedState = serde_json::from_value(serde_json::json!({
            "currentUser": profile, "clientId":"private", "rawCookies":"private",
            "readFloors":{"current":2}, "drafts":{},
            "pinnedTopics":[{"topicId":3328943,"title":"Lindo 官方主贴","pinnedAt":100}],
            "savedAccounts":[{"profile":profile,"cookies":"private","readFloors":{"other":4},"pinnedTopics":[{"topicId":99,"title":"private pin","pinnedAt":1}],"needsLogin":true}]
        })).unwrap();
        let ui = serde_json::to_value(BootstrapState::from(&state)).unwrap();
        assert_eq!(ui["readFloors"]["current"], 2);
        assert_eq!(ui["pinnedTopics"][0]["topicId"], 3328943);
        assert_eq!(ui["savedAccounts"][0], serde_json::json!({"profile":ui["currentUser"],"needsLogin":true}));
        assert!(!ui.to_string().contains("private"));
        assert!(ui.get("rawCookies").is_none());
        assert!(ui.get("clientId").is_none());
    }

    #[test]
    fn install_binds_version_platform_and_digest_to_the_same_release_asset() {
        let name = "Lindo-2.0.0-macos-arm64.zip";
        let url = format!("{GITHUB_RELEASES_PAGE}/download/v2.0.0/{name}");
        let digest = "a".repeat(64);
        let mut release = serde_json::json!({"tag_name":"v2.0.0","assets":[{
            "name":name,"browser_download_url":url,"digest":format!("sha256:{digest}")
        }]});
        let manifest = serde_json::json!({"desktop":{"version":"2.0.1","arm64ZipSha256":"b".repeat(64),
            "arm64ZipUrl":"https://example.test/package.zip"}});
        let parse = |rel: &serde_json::Value, arch| parse_github_release_for_desktop(rel, Some(&manifest), "1.1.28", "macos", arch);
        let info = parse(&release, "arm64");
        assert_eq!(install_asset(&info, "2.0.0").unwrap(), (url.as_str(), digest.as_str()));
        assert!(install_asset(&info, "2.0.1").is_err());
        assert!(install_asset(&parse(&release, "x64"), "2.0.0").is_err());
        release["assets"][0]["browser_download_url"] = serde_json::json!(url.replace("/v2.0.0/", "/v1.0.0/"));
        assert!(install_asset(&parse(&release, "arm64"), "2.0.0").is_err());
    }

    #[test]
    fn parses_standard_github_release_assets_and_digest_across_macos_and_windows() {
        let rel = serde_json::json!({
            "tag_name": "v1.0.39",
            "published_at": "2026-11-17T14:35:00Z",
            "body": "## 更新说明\n- 楼层未读黄点平滑淡出\n- 纯 GitHub Release 三端自动升级",
            "assets": [
                {
                    "name": "Lindo-1.0.39-macos-arm64.zip",
                    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.0.39/Lindo-1.0.39-macos-arm64.zip"
                },
                {
                    "name": "Lindo-1.0.39-macos-x64.zip",
                    "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.0.39/Lindo-1.0.39-macos-x64.zip"
                },
                {
                    "name": "Lindo-1.0.39-windows-x64-setup.exe",
                    "digest": "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.0.39/Lindo-1.0.39-windows-x64-setup.exe"
                },
                {
                    "name": "Lindo-1.0.39-windows-x64.msi",
                    "digest": "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.0.39/Lindo-1.0.39-windows-x64.msi"
                }
            ]
        });

        let arm = parse_github_release_for_desktop(&rel, None, "1.0.38", "macos", "arm64");
        assert!(arm.has_update);
        assert_eq!(arm.latest_version, "1.0.39");
        assert_eq!(arm.arch, "arm64");
        assert_eq!(
            arm.sha256,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        );
        assert_eq!(arm.notes.len(), 2);

        let x64 = parse_github_release_for_desktop(&rel, None, "1.0.38", "macos", "x64");
        assert!(x64.has_update);
        assert_eq!(x64.arch, "x64");
        assert!(x64.zip_url.ends_with("Lindo-1.0.39-macos-x64.zip"));
        assert_eq!(
            x64.sha256,
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        );

        let win = parse_github_release_for_desktop(&rel, None, "1.0.38", "windows", "x64");
        assert!(win.has_update);
        assert_eq!(win.arch, "windows-x64");
        assert!(win.zip_url.ends_with("Lindo-1.0.39-windows-x64-setup.exe"));
        assert!(win.dmg_url.ends_with("Lindo-1.0.39-windows-x64-setup.exe"));
        assert_eq!(
            win.sha256,
            "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
        );

        // Linux must never falsely match macOS/Windows assets when a release has no Linux package
        let linux_none = parse_github_release_for_desktop(&rel, None, "1.0.38", "linux", "x64");
        assert!(!linux_none.has_update);
        assert_eq!(linux_none.arch, "linux-x64");
        assert!(linux_none.zip_url.is_empty());

        let rel_with_linux = serde_json::json!({
            "tag_name": "v1.1.5",
            "published_at": "2026-11-25T12:00:00Z",
            "body": "- Linux Arch & AppImage 原生支持",
            "assets": [
                {
                    "name": "Lindo-1.1.5-macos-arm64.zip",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.5/Lindo-1.1.5-macos-arm64.zip"
                },
                {
                    "name": "lindo-1.1.5-1-x86_64.pkg.tar.zst",
                    "digest": "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.5/lindo-1.1.5-1-x86_64.pkg.tar.zst"
                },
                {
                    "name": "Lindo-1.1.5-linux-amd64.deb",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.5/Lindo-1.1.5-linux-amd64.deb"
                }
            ]
        });
        let linux_pkg = parse_github_release_for_desktop(&rel_with_linux, None, "1.1.4", "linux", "x64");
        assert!(linux_pkg.has_update);
        assert_eq!(linux_pkg.arch, "linux-x64");
        assert!(linux_pkg.zip_url.ends_with("lindo-1.1.5-1-x86_64.pkg.tar.zst"));
        assert!(linux_pkg.dmg_url.ends_with("Lindo-1.1.5-linux-amd64.deb"));
        assert_eq!(
            linux_pkg.sha256,
            "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        );

        let rel_ci_linux = serde_json::json!({
            "tag_name": "v1.1.5",
            "published_at": "2026-11-25T12:00:00Z",
            "body": "- Linux Ubuntu/Debian/Fedora/AppImage 多发行版打包",
            "assets": [
                {
                    "name": "Lindo-1.1.5-linux-x86_64.AppImage",
                    "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.5/Lindo-1.1.5-linux-x86_64.AppImage"
                },
                {
                    "name": "Lindo-1.1.5-linux-amd64.deb",
                    "digest": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.5/Lindo-1.1.5-linux-amd64.deb"
                },
                {
                    "name": "Lindo-1.1.5-linux-x86_64.rpm",
                    "digest": "sha256:3333333333333333333333333333333333333333333333333333333333333333",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.5/Lindo-1.1.5-linux-x86_64.rpm"
                }
            ]
        });
        let linux_ci = parse_github_release_for_desktop(&rel_ci_linux, None, "1.1.4", "linux", "x64");
        assert!(linux_ci.has_update);
        assert!(linux_ci.zip_url.ends_with("Lindo-1.1.5-linux-x86_64.AppImage"));
        assert!(linux_ci.dmg_url.ends_with("Lindo-1.1.5-linux-amd64.deb"));
        assert_eq!(
            linux_ci.sha256,
            "1111111111111111111111111111111111111111111111111111111111111111"
        );
        let mac_ignores_linux = parse_github_release_for_desktop(&rel_ci_linux, None, "1.1.4", "macos", "x64");
        assert!(!mac_ignores_linux.has_update);
    }

    #[test]
    fn falls_back_to_sha256sums_txt_without_mismatched_dmg_digest() {
        let rel = serde_json::json!({
            "tag_name": "v1.1.1",
            "published_at": "2026-11-24T12:00:00Z",
            "body": "- SHA256SUMS fallback verification",
            "assets": [
                {
                    "name": "Lindo-1.1.1-macos-arm64.zip",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.1/Lindo-1.1.1-macos-arm64.zip"
                },
                {
                    "name": "Lindo-1.1.1-macos-arm64.dmg",
                    "digest": "sha256:9999999999999999999999999999999999999999999999999999999999999999",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.1/Lindo-1.1.1-macos-arm64.dmg"
                },
                {
                    "name": "Lindo-1.1.1-windows-x64-setup.exe",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.1/Lindo-1.1.1-windows-x64-setup.exe"
                }
            ]
        });
        let sums = "\
            ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789  Lindo-1.1.1-macos-arm64.zip\n\
            1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef  *Lindo-1.1.1-windows-x64-setup.exe\n\
        ";

        // Without SHA256SUMS, zip_url must NOT inherit dmg's unrelated digest
        let arm_no_sums = parse_github_release_for_desktop(&rel, None, "1.1.0", "macos", "arm64");
        assert!(arm_no_sums.has_update);
        assert_eq!(arm_no_sums.sha256, "");

        let arm_with_sums = parse_github_release_for_desktop_with_sums(
            &rel,
            None,
            Some(sums),
            "1.1.0",
            "macos",
            "arm64",
        );
        assert_eq!(
            arm_with_sums.sha256,
            "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
        );

        let win_with_sums = parse_github_release_for_desktop_with_sums(
            &rel,
            None,
            Some(sums),
            "1.1.0",
            "windows",
            "x64",
        );
        assert_eq!(
            win_with_sums.sha256,
            "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef"
        );
    }

    #[test]
    fn sanitizes_github_full_changelog_and_markdown_syntax_from_release_notes() {
        let raw = "\
            ## What's Changed\n\
            * **极简更新弹窗**：移除多余装饰与链接 by @lucaslus in https://github.com/lucaslus/LinDo/pull/12\n\
            - chore(release): bump v1.1.1\n\
            **Full Changelog**: https://github.com/lucaslus/LinDo/commits/v1.1.1\n\
        ";
        let notes = extract_release_notes_from_markdown(raw);
        assert_eq!(notes, vec!["极简更新弹窗：移除多余装饰与链接".to_string()]);
        assert!(extract_release_notes_from_markdown(
            "**Full Changelog**: https://github.com/lucaslus/LinDo/commits/v1.1.0"
        )
        .is_empty());

        let with_os_matrix = "\
            ### 更新内容\n\n\
            - 新增 Linux 原生客户端与多发行版打包\n\
            - 补齐全端相关话题作者头像展示\n\n\
            ![Downloads](https://img.shields.io/github/downloads/lucaslus/LinDo/v1.1.5/total?logo=github)\n\n\
            **按系统选择下载（Download based on your OS）：**\n\n\
            | OS | Download |\n\
            | :--- | :--- |\n\
            | **Android** | [![APK-ARMv8](https://img.shields.io/badge/APK-ARMv8-2ea043)](https://github.com/lucaslus/LinDo/releases/download/v1.1.5/lindo-1.1.5-build105.apk) |\n\n\
            **完整变更记录**: [v1.1.4...v1.1.5](https://github.com/lucaslus/LinDo/compare/v1.1.4...v1.1.5)\n\
        ";
        assert_eq!(
            extract_release_notes_from_markdown(with_os_matrix),
            vec![
                "新增 Linux 原生客户端与多发行版打包".to_string(),
                "补齐全端相关话题作者头像展示".to_string(),
            ]
        );
    }

    #[tokio::test]
    async fn invalid_update_digest_fails_before_opening_url_or_cache() {
        let dest = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::write(&dest, b"existing package").unwrap();
        for hash in [String::new(), "x".repeat(64), "0".repeat(63)] {
            let err = stream_download_and_verify_sha256("bad-url", &dest, &hash, |_, _| {}).await.unwrap_err();
            assert!(err.contains("SHA-256"));
            assert_eq!(std::fs::read(&dest).unwrap(), b"existing package");
        }
        std::fs::remove_file(dest).unwrap();
    }

    #[test]
    fn windows_updater_matches_msi_vs_nsis_package_type_and_avoids_duplicate_install() {
        assert_eq!(
            compress_msi_guid(WIX_UPGRADE_CODE).as_deref(),
            Some("13C7E4A98B2659D47B2FC8E143905A02")
        );

        assert_eq!(
            classify_windows_install_kind(
                Some(Path::new(r"C:\Program Files\Lindo\lindo-desktop.exe")),
                false,
                false
            ),
            WindowsInstallKind::Msi
        );
        assert_eq!(
            classify_windows_install_kind(
                Some(Path::new("/Users/me/AppData/Local/Lindo/lindo-desktop.exe")),
                true,
                true
            ),
            WindowsInstallKind::NsisExe
        );
        assert_eq!(
            classify_windows_install_kind(
                Some(Path::new("/CustomDir/Lindo/lindo-desktop.exe")),
                false,
                true
            ),
            WindowsInstallKind::Msi
        );

        let rel = serde_json::json!({
            "tag_name": "v1.2.0",
            "published_at": "2026-12-06T12:00:00Z",
            "body": "- Windows MSI upgrade matching",
            "assets": [
                {
                    "name": "Lindo-1.2.0-windows-x64-setup.exe",
                    "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.2.0/Lindo-1.2.0-windows-x64-setup.exe"
                },
                {
                    "name": "Lindo-1.2.0-windows-x64.msi",
                    "digest": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.2.0/Lindo-1.2.0-windows-x64.msi"
                }
            ]
        });

        let msi_info = parse_github_release_for_desktop_with_sums_and_kind(
            &rel,
            None,
            None,
            "1.1.43",
            "windows",
            "x64",
            WindowsInstallKind::Msi,
        );
        assert!(msi_info.has_update);
        assert!(msi_info.zip_url.ends_with("Lindo-1.2.0-windows-x64.msi"));
        assert!(msi_info.dmg_url.ends_with("Lindo-1.2.0-windows-x64.msi"));
        assert_eq!(
            msi_info.sha256,
            "2222222222222222222222222222222222222222222222222222222222222222"
        );

        let nsis_info = parse_github_release_for_desktop_with_sums_and_kind(
            &rel,
            None,
            None,
            "1.1.43",
            "windows",
            "x64",
            WindowsInstallKind::NsisExe,
        );
        assert!(nsis_info.has_update);
        assert!(nsis_info.zip_url.ends_with("Lindo-1.2.0-windows-x64-setup.exe"));
        assert!(nsis_info.dmg_url.ends_with(".exe"));
        assert_eq!(nsis_info.dmg_url, nsis_info.zip_url);
        assert_eq!(
            nsis_info.sha256,
            "1111111111111111111111111111111111111111111111111111111111111111"
        );

        // If a release only provides NSIS `.exe`, an MSI install must NOT install `.exe` side-by-side.
        let exe_only_rel = serde_json::json!({
            "tag_name": "v1.2.0",
            "published_at": "2026-12-06T12:00:00Z",
            "body": "- exe only",
            "assets": [
                {
                    "name": "Lindo-1.2.0-windows-x64-setup.exe",
                    "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.2.0/Lindo-1.2.0-windows-x64-setup.exe"
                }
            ]
        });
        let msi_missing = parse_github_release_for_desktop_with_sums_and_kind(
            &exe_only_rel,
            None,
            None,
            "1.1.43",
            "windows",
            "x64",
            WindowsInstallKind::Msi,
        );
        assert!(!msi_missing.has_update);
        assert!(msi_missing.zip_url.is_empty());

        // Conversely, if a release only provides `.msi`, an NSIS install must NOT auto-install `.msi` side-by-side.
        let msi_only_rel = serde_json::json!({
            "tag_name": "v1.2.0",
            "published_at": "2026-12-06T12:00:00Z",
            "body": "- msi only",
            "assets": [
                {
                    "name": "Lindo-1.2.0-windows-x64.msi",
                    "digest": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.2.0/Lindo-1.2.0-windows-x64.msi"
                }
            ]
        });
        let nsis_missing = parse_github_release_for_desktop_with_sums_and_kind(
            &msi_only_rel,
            None,
            None,
            "1.1.43",
            "windows",
            "x64",
            WindowsInstallKind::NsisExe,
        );
        assert!(!nsis_missing.has_update);
        assert!(nsis_missing.zip_url.is_empty());
        assert_eq!(nsis_missing.dmg_url, GITHUB_RELEASES_PAGE);
    }

    #[tokio::test]
    async fn live_github_release_e2e_when_enabled() {
        let mode = std::env::var("LINDO_LIVE_GH_RELEASE_MODE").unwrap_or_default();
        if mode.is_empty() {
            return;
        }
        let info = check_app_update()
            .await
            .expect("check_app_update should succeed against GitHub API");
        println!("LIVE GH DESKTOP UPDATE INFO ({mode}): {info:?}");
        if mode == "expect_empty" {
            assert!(
                !info.has_update,
                "Expected no update when GitHub has 0 releases"
            );
            return;
        }
        if mode == "expect_update" {
            assert!(info.has_update, "Expected has_update=true from live GitHub Release");
            assert!(
                info.zip_url.starts_with("https://github.com/lucaslus/LinDo/releases/download/"),
                "Unexpected zip_url: {}",
                info.zip_url
            );
            assert_eq!(info.sha256.len(), 64, "Expected 64-hex SHA-256 from GitHub Release");

            let tmp = std::env::temp_dir().join("lindo_gh_live_e2e_test");
            let _ = std::fs::remove_dir_all(&tmp);
            std::fs::create_dir_all(&tmp).unwrap();
            let zip_path = tmp.join("pkg.zip");

            let (bytes, actual_sha) = stream_download_and_verify_sha256(
                &info.zip_url,
                &zip_path,
                &info.sha256,
                |_, _| {},
            )
            .await
            .expect("Pure-Rust streaming download + SHA-256 verification failed");
            assert!(bytes > 1024, "Downloaded zip seems unexpectedly small");
            assert_eq!(actual_sha, info.sha256.to_ascii_lowercase());

            #[cfg(target_os = "macos")]
            {
                let ext = tmp.join("extracted");
                std::fs::create_dir_all(&ext).unwrap();
                let unz = tokio::process::Command::new("/usr/bin/ditto")
                    .args(["-x", "-k", zip_path.to_str().unwrap(), ext.to_str().unwrap()])
                    .status()
                    .await
                    .unwrap();
                assert!(unz.success(), "ditto extraction of downloaded zip failed");
                assert!(
                    ext.join("Lindo.app").exists(),
                    "Extracted Lindo.app bundle must exist"
                );
            }
            let _ = std::fs::remove_dir_all(&tmp);
        }
    }

    #[test]
    fn semver_prerelease_precedence_upgrades_beta_to_stable_and_blocks_prerelease_push() {
        assert_eq!(
            compare_semver("1.1.58", "1.1.58-beta.1"),
            std::cmp::Ordering::Greater
        );
        assert_eq!(
            compare_semver("1.1.57", "1.1.58-beta.1"),
            std::cmp::Ordering::Less
        );
        assert_eq!(
            compare_semver("1.1.58-beta.10", "1.1.58-beta.2"),
            std::cmp::Ordering::Greater
        );
        assert_eq!(
            compare_semver("1.1.58-rc.1", "1.1.58-beta.9"),
            std::cmp::Ordering::Greater
        );
        assert_eq!(
            compare_semver("1.1.58+build159", "1.1.58"),
            std::cmp::Ordering::Equal
        );

        let stable_1_1_58 = serde_json::json!({
            "tag_name": "v1.1.58",
            "prerelease": false,
            "draft": false,
            "published_at": "2026-12-10T12:00:00Z",
            "body": "- 正式版发布",
            "assets": [{
                "name": "Lindo-1.1.58-macos-arm64.zip",
                "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
                "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.58/Lindo-1.1.58-macos-arm64.zip"
            }]
        });
        let upgrade_from_beta = parse_github_release_for_desktop(
            &stable_1_1_58,
            None,
            "1.1.58-beta.1",
            "macos",
            "arm64",
        );
        assert!(
            upgrade_from_beta.has_update,
            "Desktop 1.1.58-beta.1 must receive stable v1.1.58 upgrade"
        );

        let older_stable_1_1_57 = serde_json::json!({
            "tag_name": "v1.1.57",
            "prerelease": false,
            "published_at": "2026-12-09T12:00:00Z",
            "assets": [{
                "name": "Lindo-1.1.57-macos-arm64.zip",
                "digest": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
                "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.57/Lindo-1.1.57-macos-arm64.zip"
            }]
        });
        let no_downgrade = parse_github_release_for_desktop(
            &older_stable_1_1_57,
            None,
            "1.1.58-beta.1",
            "macos",
            "arm64",
        );
        assert!(
            !no_downgrade.has_update,
            "Desktop 1.1.58-beta.1 must never downgrade to v1.1.57"
        );

        let beta_prerelease = serde_json::json!({
            "tag_name": "v1.1.58-beta.1",
            "prerelease": true,
            "published_at": "2026-12-10T11:00:00Z",
            "assets": [{
                "name": "Lindo-1.1.58-beta.1-macos-arm64.zip",
                "digest": "sha256:3333333333333333333333333333333333333333333333333333333333333333",
                "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.58-beta.1/Lindo-1.1.58-beta.1-macos-arm64.zip"
            }]
        });
        let blocked_for_stable = parse_github_release_for_desktop(
            &beta_prerelease,
            None,
            "1.1.57",
            "macos",
            "arm64",
        );
        assert!(
            !blocked_for_stable.has_update,
            "Stable clients must never auto-update to a GitHub pre-release"
        );
    }

    #[test]
    fn apply_read_floor_update_is_monotonic_and_caps_map_size() {
        let mut st = PersistedState::default();
        assert!(apply_read_floor_update(&mut st, 1000, 5));
        assert!(!apply_read_floor_update(&mut st, 1000, 5));
        assert!(!apply_read_floor_update(&mut st, 1000, 3));
        assert!(apply_read_floor_update(&mut st, 1000, 9));
        assert_eq!(st.read_floors.get("1000"), Some(&9));

        for tid in 1..=(MAX_PERSISTED_READ_FLOORS as i64 + 25) {
            let _ = apply_read_floor_update(&mut st, tid, 2);
        }
        assert_eq!(st.read_floors.len(), MAX_PERSISTED_READ_FLOORS);
        assert!(!st.read_floors.contains_key("1"));
        assert!(st.read_floors.contains_key(&(MAX_PERSISTED_READ_FLOORS as i64 + 25).to_string()));
    }

    #[test]
    fn select_latest_beta_release_picks_highest_semver_prerelease_and_ignores_stable_and_drafts() {
        let releases = vec![
            serde_json::json!({
                "tag_name": "v1.1.60",
                "prerelease": false,
                "draft": false,
                "published_at": "2026-12-10T15:00:00Z",
            }),
            serde_json::json!({
                "tag_name": "v1.1.60-beta.1",
                "prerelease": true,
                "draft": true,
                "published_at": "2026-12-10T14:00:00Z",
            }),
            serde_json::json!({
                "tag_name": "v1.1.59-beta.2",
                "prerelease": true,
                "draft": false,
                "published_at": "2026-12-10T10:00:00Z",
            }),
            serde_json::json!({
                "tag_name": "v1.1.59-beta.10",
                "prerelease": true,
                "draft": false,
                "published_at": "2026-12-10T11:00:00Z",
            }),
            serde_json::json!({
                "tag_name": "v1.1.59-rc.1",
                "prerelease": true,
                "draft": false,
                "published_at": "2026-12-10T12:00:00Z",
            }),
        ];
        let picked = select_latest_beta_release(&releases).expect("must find highest prerelease");
        assert_eq!(picked["tag_name"], "v1.1.59-rc.1");

        // Numeric prerelease SemVer comparison: beta.10 > beta.2
        let numeric_only = vec![releases[2].clone(), releases[3].clone()];
        let picked_num = select_latest_beta_release(&numeric_only).expect("must pick beta.10");
        assert_eq!(picked_num["tag_name"], "v1.1.59-beta.10");

        // Only stable or draft releases -> None
        let no_beta = vec![releases[0].clone(), releases[1].clone()];
        assert!(select_latest_beta_release(&no_beta).is_none());
    }

    #[test]
    fn beta_channel_parsing_enforces_no_downgrade_sha256_binding_and_stable_isolation() {
        let beta_sha = "4444444444444444444444444444444444444444444444444444444444444444";
        let beta_release = serde_json::json!({
            "tag_name": "v1.1.59-beta.10",
            "prerelease": true,
            "draft": false,
            "published_at": "2026-12-10T11:00:00Z",
            "body": "- Beta fix A",
            "assets": [{
                "name": "Lindo-1.1.59-beta.10-macos-arm64.zip",
                "digest": format!("sha256:{beta_sha}"),
                "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.59-beta.10/Lindo-1.1.59-beta.10-macos-arm64.zip"
            }]
        });

        // 1. Beta channel upgrades Stable 1.1.58 -> Beta 1.1.59-beta.10 with exact SHA-256 binding
        let beta_from_stable = parse_github_release_for_desktop_channel(
            &beta_release,
            None,
            None,
            "1.1.58",
            "macos",
            "arm64",
            WindowsInstallKind::NsisExe,
            true,
        );
        assert!(beta_from_stable.has_update);
        assert_eq!(beta_from_stable.latest_version, "1.1.59-beta.10");
        let (url, sha) = install_asset(&beta_from_stable, "1.1.59-beta.10").unwrap();
        assert!(url.ends_with("Lindo-1.1.59-beta.10-macos-arm64.zip"));
        assert_eq!(sha, beta_sha);

        // 2. Beta channel upgrades Beta 1.1.59-beta.2 -> Beta 1.1.59-beta.10 (numeric prerelease)
        let beta_from_older_beta = parse_github_release_for_desktop_channel(
            &beta_release,
            None,
            None,
            "1.1.59-beta.2",
            "macos",
            "arm64",
            WindowsInstallKind::NsisExe,
            true,
        );
        assert!(beta_from_older_beta.has_update);

        // 3. Beta channel NEVER downgrades Stable 1.1.59 -> Beta 1.1.59-beta.10
        let no_downgrade = parse_github_release_for_desktop_channel(
            &beta_release,
            None,
            None,
            "1.1.59",
            "macos",
            "arm64",
            WindowsInstallKind::NsisExe,
            true,
        );
        assert!(!no_downgrade.has_update);
        assert!(install_asset(&no_downgrade, "1.1.59-beta.10").is_err());

        // 4. Stable channel strictly ignores Beta prereleases
        let stable_ignores_beta = parse_github_release_for_desktop_channel(
            &beta_release,
            None,
            None,
            "1.1.58",
            "macos",
            "arm64",
            WindowsInstallKind::NsisExe,
            false,
        );
        assert!(!stable_ignores_beta.has_update);

        // 5. Missing SHA-256 on Beta asset is rejected by install_asset
        let mut unsigned_beta = beta_from_stable.clone();
        unsigned_beta.sha256.clear();
        assert!(install_asset(&unsigned_beta, "1.1.59-beta.10").is_err());

        // 6. Channel parser accepts stable/beta and rejects unknown channels
        assert_eq!(UpdateChannel::from_opt(None).unwrap(), UpdateChannel::Stable);
        assert_eq!(UpdateChannel::from_opt(Some("stable")).unwrap(), UpdateChannel::Stable);
        assert_eq!(UpdateChannel::from_opt(Some("beta")).unwrap(), UpdateChannel::Beta);
        assert!(UpdateChannel::from_opt(Some("nightly")).is_err());
    }

    #[test]
    fn mixed_x64_and_arm64_windows_and_linux_assets_resolve_strictly_by_arch() {
        let rel = serde_json::json!({
            "tag_name": "v1.1.61",
            "published_at": "2026-12-12T12:00:00Z",
            "body": "- 新增 Windows 与 Linux ARM64 原生包",
            "assets": [
                {
                    "name": "Lindo-1.1.61-windows-arm64-setup.exe",
                    "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-windows-arm64-setup.exe"
                },
                {
                    "name": "Lindo-1.1.61-windows-arm64.msi",
                    "digest": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-windows-arm64.msi"
                },
                {
                    "name": "Lindo-1.1.61-windows-x64-setup.exe",
                    "digest": "sha256:3333333333333333333333333333333333333333333333333333333333333333",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-windows-x64-setup.exe"
                },
                {
                    "name": "Lindo-1.1.61-windows-x64.msi",
                    "digest": "sha256:4444444444444444444444444444444444444444444444444444444444444444",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-windows-x64.msi"
                },
                {
                    "name": "Lindo-1.1.61-linux-aarch64.AppImage",
                    "digest": "sha256:5555555555555555555555555555555555555555555555555555555555555555",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-linux-aarch64.AppImage"
                },
                {
                    "name": "Lindo-1.1.61-linux-arm64.deb",
                    "digest": "sha256:6666666666666666666666666666666666666666666666666666666666666666",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-linux-arm64.deb"
                },
                {
                    "name": "Lindo-1.1.61-linux-aarch64.rpm",
                    "digest": "sha256:7777777777777777777777777777777777777777777777777777777777777777",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-linux-aarch64.rpm"
                },
                {
                    "name": "Lindo-1.1.61-linux-x86_64.AppImage",
                    "digest": "sha256:8888888888888888888888888888888888888888888888888888888888888888",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-linux-x86_64.AppImage"
                },
                {
                    "name": "Lindo-1.1.61-linux-amd64.deb",
                    "digest": "sha256:9999999999999999999999999999999999999999999999999999999999999999",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-linux-amd64.deb"
                },
                {
                    "name": "Lindo-1.1.61-linux-x86_64.rpm",
                    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "browser_download_url": "https://github.com/lucaslus/LinDo/releases/download/v1.1.61/Lindo-1.1.61-linux-x86_64.rpm"
                }
            ]
        });

        let win_arm_nsis = parse_github_release_for_desktop_with_sums_and_kind(
            &rel,
            None,
            None,
            "1.1.60",
            "windows",
            "arm64",
            WindowsInstallKind::NsisExe,
        );
        assert!(win_arm_nsis.has_update);
        assert_eq!(win_arm_nsis.arch, "windows-arm64");
        assert!(win_arm_nsis.zip_url.ends_with("Lindo-1.1.61-windows-arm64-setup.exe"));
        assert_eq!(win_arm_nsis.sha256, "1111111111111111111111111111111111111111111111111111111111111111");

        let win_arm_msi = parse_github_release_for_desktop_with_sums_and_kind(
            &rel,
            None,
            None,
            "1.1.60",
            "windows",
            "arm64",
            WindowsInstallKind::Msi,
        );
        assert!(win_arm_msi.has_update);
        assert!(win_arm_msi.zip_url.ends_with("Lindo-1.1.61-windows-arm64.msi"));
        assert_eq!(win_arm_msi.sha256, "2222222222222222222222222222222222222222222222222222222222222222");

        let win_x64_nsis = parse_github_release_for_desktop_with_sums_and_kind(
            &rel,
            None,
            None,
            "1.1.60",
            "windows",
            "x64",
            WindowsInstallKind::NsisExe,
        );
        assert!(win_x64_nsis.has_update);
        assert!(win_x64_nsis.zip_url.ends_with("Lindo-1.1.61-windows-x64-setup.exe"));
        assert_eq!(win_x64_nsis.sha256, "3333333333333333333333333333333333333333333333333333333333333333");

        let win_x64_msi = parse_github_release_for_desktop_with_sums_and_kind(
            &rel,
            None,
            None,
            "1.1.60",
            "windows",
            "x64",
            WindowsInstallKind::Msi,
        );
        assert!(win_x64_msi.has_update);
        assert!(win_x64_msi.zip_url.ends_with("Lindo-1.1.61-windows-x64.msi"));
        assert_eq!(win_x64_msi.sha256, "4444444444444444444444444444444444444444444444444444444444444444");

        let linux_arm = parse_github_release_for_desktop(&rel, None, "1.1.60", "linux", "arm64");
        assert!(linux_arm.has_update);
        assert_eq!(linux_arm.arch, "linux-arm64");
        assert!(linux_arm.zip_url.ends_with("Lindo-1.1.61-linux-aarch64.AppImage"));
        assert!(linux_arm.dmg_url.ends_with("Lindo-1.1.61-linux-arm64.deb"));
        assert_eq!(linux_arm.sha256, "5555555555555555555555555555555555555555555555555555555555555555");

        let linux_x64 = parse_github_release_for_desktop(&rel, None, "1.1.60", "linux", "x64");
        assert!(linux_x64.has_update);
        assert_eq!(linux_x64.arch, "linux-x64");
        assert!(linux_x64.zip_url.ends_with("Lindo-1.1.61-linux-x86_64.AppImage"));
        assert!(linux_x64.dmg_url.ends_with("Lindo-1.1.61-linux-amd64.deb"));
        assert_eq!(linux_x64.sha256, "8888888888888888888888888888888888888888888888888888888888888888");
    }

    #[test]
    fn unique_update_filename_embeds_version_timestamp_pid_and_preserves_package_extension() {
        let exe_a = build_unique_update_filename(
            "https://github.com/lucaslus/LinDo/releases/download/v1.1.60/Lindo-1.1.60-windows-x64-setup.exe?token=1",
            "1.1.60",
            1735000000001,
            4200,
        );
        let exe_b = build_unique_update_filename(
            "https://github.com/lucaslus/LinDo/releases/download/v1.1.60/Lindo-1.1.60-windows-x64-setup.exe",
            "1.1.60",
            1735000000002,
            4200,
        );
        assert_eq!(exe_a, "Lindo-update-1.1.60-1735000000001-4200-setup.exe");
        assert_ne!(exe_a, exe_b);

        let msi = build_unique_update_filename(
            "https://github.com/lucaslus/LinDo/releases/download/v1.1.60-beta.2/Lindo-1.1.60-beta.2-windows-x64.msi",
            "v1.1.60-beta.2",
            1735000000123,
            9001,
        );
        assert_eq!(msi, "Lindo-update-1.1.60-beta.2-1735000000123-9001.msi");

        let zip = build_unique_update_filename(
            "https://github.com/lucaslus/LinDo/releases/download/v1.1.60/Lindo-1.1.60-macos-arm64.zip",
            "1.1.60/evil:name",
            100,
            7,
        );
        assert_eq!(zip, "Lindo-update-1.1.60_evil_name-100-7.zip");
        assert!(!zip.contains('/') && !zip.contains(':'));

        let zst = build_unique_update_filename(
            "https://github.com/lucaslus/LinDo/releases/download/v1.1.60/lindo-1.1.60-1-x86_64.pkg.tar.zst",
            "1.1.60",
            55,
            8,
        );
        assert_eq!(zst, "Lindo-update-1.1.60-55-8.pkg.tar.zst");

        let appimage = build_unique_update_filename(
            "https://github.com/lucaslus/LinDo/releases/download/v1.1.60/Lindo.AppImage",
            "",
            55,
            8,
        );
        assert_eq!(appimage, "Lindo-update-latest-55-8.AppImage");
    }

    #[test]
    fn prepare_update_cache_dir_cleans_unlocked_entries_and_tolerates_stale_locked_leftovers() {
        let root = std::env::temp_dir().join(format!("lindo_upd_cache_test_{}", uuid::Uuid::new_v4()));
        let updates_dir = root.join("updates");
        std::fs::create_dir_all(updates_dir.join("old_extracted")).unwrap();
        std::fs::write(updates_dir.join("Lindo-update-setup.exe"), b"old").unwrap();
        std::fs::write(updates_dir.join("old_extracted").join("a.txt"), b"stale").unwrap();

        // Standard cleanup removes stale files/dirs and ensures updates_dir exists.
        prepare_update_cache_dir(&updates_dir).unwrap();
        assert!(updates_dir.is_dir());
        assert!(!updates_dir.join("Lindo-update-setup.exe").exists());
        assert!(!updates_dir.join("old_extracted").exists());

        // Simulate a stale locked nested file (non-writable subdir on Unix prevents unlink)
        // and verify prepare_update_cache_dir does NOT hard-fail and still allows writing
        // a newly-named update package into updates_dir!
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let locked_sub = updates_dir.join("locked_av_dir");
            std::fs::create_dir_all(&locked_sub).unwrap();
            let locked_file = locked_sub.join("locked.exe");
            std::fs::write(&locked_file, b"held-by-av").unwrap();
            let mut ro = std::fs::metadata(&locked_sub).unwrap().permissions();
            ro.set_mode(0o555);
            std::fs::set_permissions(&locked_sub, ro).unwrap();

            // Must NOT return Err even though locked_av_dir/locked.exe cannot be deleted!
            prepare_update_cache_dir(&updates_dir).expect("stale locked entry must not fail update prep");
            let fresh_pkg = updates_dir.join(build_unique_update_filename(
                "https://github.com/lucaslus/LinDo/releases/download/v1.1.60/Lindo-setup.exe",
                "1.1.60",
                999,
                1234,
            ));
            std::fs::write(&fresh_pkg, b"new-installer").unwrap();
            assert!(fresh_pkg.is_file());

            // Restore permissions before cleaning up test directory
            let mut rw = std::fs::metadata(&locked_sub).unwrap().permissions();
            rw.set_mode(0o755);
            std::fs::set_permissions(&locked_sub, rw).unwrap();
        }

        // If a regular file sits at base_dir, prepare_update_cache_dir replaces it with a directory.
        let file_blocking = root.join("file_blocking_updates");
        std::fs::write(&file_blocking, b"not-a-dir").unwrap();
        prepare_update_cache_dir(&file_blocking).unwrap();
        assert!(file_blocking.is_dir());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn attachment_proxy_follows_macos_https_settings_and_per_host_exclusions() {
        extern "C" {
            fn lindo_macos_test_attachment_proxy() -> i32;
        }
        assert_eq!(unsafe { lindo_macos_test_attachment_proxy() }, 0);
    }

    #[test]
    fn attachment_lookup_does_not_retry_denials_rate_limits_or_interrupted_bodies() {
        for (status, kind) in [
            (0, "redirect_failed"),
            (0, "cancelled"),
            (200, "error"),
            (401, "auth_required"),
            (403, "error"),
            (404, "not_found"),
            (413, "too_large"),
            (429, "challenge"),
            (429, "error"),
            (502, "error"),
        ] {
            assert!(!should_resolve_short_attachment(
                &SiteAttachmentDownloadResult::err(status, kind, "")
            ));
        }
        assert!(should_resolve_short_attachment(
            &SiteAttachmentDownloadResult::err(403, "challenge", "")
        ));
    }

    #[tokio::test]
    async fn attachment_cdn_denial_does_not_start_forum_verification_or_save_a_page() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target = url::Url::parse(&format!("http://{}/file.txt", server.local_addr().unwrap())).unwrap();
        let original = validate_site_attachment_url("https://linux.do/uploads/short-url/log.txt").unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let snapshot = bridge::AttachmentSessionSnapshot {
            cookie_header: "_t=fixture".into(),
            user_agent: "test".into(),
            is_logged_in: true,
            bootstrap_challenged: false,
            origin_ready: true,
        };
        let dir = tempfile::tempdir().unwrap();
        for (response, kind) in [
            ("200 OK\r\nContent-Type: text/html\r\n\r\n<html><title>Just a moment...</title></html>", "cdn_challenge"),
            ("403 Forbidden\r\ncf-mitigated: challenge\r\n\r\n", "cdn_challenge"),
            ("401 Unauthorized\r\n\r\n", "error"),
        ] {
            let serve = async {
                let (mut socket, _) = server.accept().await.unwrap();
                let mut buf = Vec::new();
                while !buf.ends_with(b"\r\n\r\n") {
                    buf.push(socket.read_u8().await.unwrap());
                    assert!(buf.len() < 8192);
                }
                assert!(!String::from_utf8(buf).unwrap().contains("_t=fixture"));
                socket.write_all(format!("HTTP/1.0 {response}").as_bytes()).await.unwrap();
            };
            let download = download_attachment_via_http(&client, &target, &original, &snapshot, dir.path());
            let ((), result) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                tokio::join!(serve, download)
            }).await.unwrap();
            let result = result.unwrap();
            assert_eq!(result.error_kind.as_deref(), Some(kind));
            assert!(!should_resolve_short_attachment(&result));
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        }
    }

    #[tokio::test]
    async fn attachment_connection_error_resolves_zip_once_and_stages_without_cookies() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // Everything stays on loopback. Fail the first CONNECT before TLS (HTTP 0),
        // then serve a synthetic empty ZIP at the injected local download endpoint.
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let client = reqwest::Client::builder()
            .proxy(reqwest::Proxy::https(format!("http://{addr}")).unwrap())
            .build()
            .unwrap();
        let original =
            validate_site_attachment_url("https://linux.do/uploads/short-url/abc.zip?dl=1").unwrap();
        let snapshot = bridge::AttachmentSessionSnapshot {
            cookie_header: "_t=fixture".into(),
            user_agent: "test".into(),
            is_logged_in: true,
            bootstrap_challenged: false,
            origin_ready: true,
        };
        let dir = tempfile::tempdir().unwrap();
        let serve = async {
            for expected in ["CONNECT linux.do:443 ", "GET /file.zip "] {
                let (mut socket, _) = server.accept().await.unwrap();
                let mut buf = Vec::new();
                while !buf.ends_with(b"\r\n\r\n") {
                    buf.push(socket.read_u8().await.unwrap());
                    assert!(buf.len() < 8192);
                }
                let request = String::from_utf8(buf).unwrap();
                assert!(request.starts_with(expected));
                assert!(!request.contains("_t=fixture"));
                if expected.starts_with("CONNECT") {
                    socket
                        .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                        .await
                        .unwrap();
                } else {
                    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: 22\r\n\r\nPK\x05\x06").await.unwrap();
                    socket.write_all(&[0; 18]).await.unwrap();
                }
            }
        };
        let download =
            download_attachment_with_lookup(&client, &original, &snapshot, dir.path(), |key| async move {
                assert_eq!(key, "abc.zip");
                Some(url::Url::parse(&format!("http://{addr}/file.zip")).unwrap())
            });
        let ((), result) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(serve, download)
        })
        .await
        .unwrap();
        let result = result.unwrap();
        assert!(result.ok && !result.opened, "{result:?}");
        assert_eq!(result.bytes, 22);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(std::fs::read(result.saved_path.unwrap()).unwrap().len(), 22);
    }

    #[test]
    fn site_attachment_url_classification_and_redirect_guard_are_strict_and_accurate() {
        // Accepted attachment URLs
        for allowed in [
            "https://linux.do/uploads/short-url/abc123XYZ.pdf",
            "https://linux.do/uploads/short-url/abc123XYZ.pdf?dl=1",
            "https://linux.do/uploads/short-url/abc123XYZ",
            "https://linux.do/uploads/short-url/photo.png?dl=1",
            "https://linux.do/uploads/default/original/4X/a/b/c/spec.docx",
            "https://linux.do/secure-uploads/original/4X/a/b/c/report.pdf",
            "https://cdn3.ldstatic.com/original/4X/a/b/c/manual.pdf",
            "https://cdn.ldstatic.com/uploads/default/original/bundle.zip",
        ] {
            assert!(
                is_allowed_site_attachment_url(allowed),
                "expected allowed attachment URL: {allowed}"
            );
            assert!(
                is_auto_download_site_attachment_url(allowed),
                "expected auto-download attachment URL: {allowed}"
            );
        }

        // Bare images on uploads/ldstatic are NOT auto-downloaded (must remain image lightbox links)
        for image_url in [
            "https://linux.do/uploads/short-url/screenshot.png",
            "https://linux.do/uploads/default/original/4X/a/b/c/photo.jpeg",
            "https://cdn3.ldstatic.com/original/4X/a/b/c/cover.webp",
        ] {
            assert!(
                !is_auto_download_site_attachment_url(image_url),
                "bare image URL must never be auto-hijacked: {image_url}"
            );
        }

        // Normal forum routes, mini-apps, Connect, API endpoints, web pages, and external/malicious hosts are REJECTED
        for rejected in [
            "https://linux.do/t/topic/12345",
            "https://linux.do/t/pdf-guide/999/3",
            "https://linux.do/chat",
            "https://linux.do/chat/c/general/1",
            "https://connect.linux.do/",
            "https://credit.linux.do/redenvelope/abc123",
            "https://cdk.linux.do/receive/xyz",
            "https://linux.do/apps/mini-game",
            "https://linux.do/uploads/lookup-urls",
            "https://linux.do/uploads/short-url/page.html",
            "https://linux.do/uploads/short-url/../../etc/passwd",
            "http://linux.do/uploads/short-url/insecure.pdf",
            "https://evil.example/uploads/short-url/a.pdf",
            "https://linux.do.evil.com/uploads/short-url/a.pdf",
            "https://user:pass@linux.do/uploads/short-url/a.pdf",
            "javascript:alert(1)",
        ] {
            assert!(
                !is_allowed_site_attachment_url(rejected),
                "expected rejected attachment URL: {rejected}"
            );
            assert!(
                !is_auto_download_site_attachment_url(rejected),
                "expected non-auto-download URL: {rejected}"
            );
        }

        // Redirect target guard (including IPv4-mapped IPv6, 0.0.0.0/8, and 100.64.0.0/10 CGNAT)
        assert!(validate_attachment_redirect_url(
            &url::Url::parse("https://cdn3.ldstatic.com/original/4X/file.pdf").unwrap()
        )
        .is_ok());
        assert!(validate_attachment_redirect_url(
            &url::Url::parse("https://bucket.r2.cloudflarestorage.com/obj.pdf?sig=1").unwrap()
        )
        .is_ok());
        assert!(validate_attachment_redirect_url(
            &url::Url::parse("https://1.1.1.1/public.pdf").unwrap()
        )
        .is_ok());
        assert!(validate_attachment_redirect_url(
            &url::Url::parse("https://[2606:4700:4700::1111]/public.pdf").unwrap()
        )
        .is_ok());
        for bad_redir in [
            "https://linux.do:8443/uploads/test.pdf",
            "http://cdn3.ldstatic.com/original/file.pdf",
            "https://127.0.0.1/secret.pdf",
            "https://192.168.1.10/secret.pdf",
            "https://10.0.0.1/secret.pdf",
            "https://0.1.2.3/secret.pdf",
            "https://100.64.0.1/secret.pdf",
            "https://100.127.255.254/secret.pdf",
            "https://[::1]/secret.pdf",
            "https://[::ffff:127.0.0.1]/secret.pdf",
            "https://[::ffff:169.254.169.254]/latest/meta-data",
            "https://[::ffff:10.0.0.5]/internal.pdf",
            "https://[::ffff:100.64.1.2]/cgnat.pdf",
            "https://[::127.0.0.1]/compat.pdf",
            "https://localhost/secret.pdf",
            "https://user:pass@cdn3.ldstatic.com/file.pdf",
        ] {
            assert!(
                validate_attachment_redirect_url(&url::Url::parse(bad_redir).unwrap()).is_err(),
                "expected blocked redirect URL: {bad_redir}"
            );
        }
    }

    #[test]
    fn attachment_filename_derivation_sanitization_and_deduplication_preserve_extensions_safely() {
        // RFC 5987 UTF-8 filename* takes priority over ASCII fallback filename
        let cd_utf8 = "attachment; filename=\"fallback.pdf\"; filename*=UTF-8''%E6%9E%B6%E6%9E%84%E6%96%87%E6%A1%A3.pdf";
        assert_eq!(
            parse_content_disposition_filename(cd_utf8).as_deref(),
            Some("架构文档.pdf")
        );

        let orig = url::Url::parse("https://linux.do/uploads/short-url/abc123.pdf").unwrap();
        let final_cdn = url::Url::parse(
            "https://cdn3.ldstatic.com/original/4X/deadbeef.pdf?response-content-disposition=attachment%3B%20filename%3D%22%E4%BD%BF%E7%94%A8%E6%8C%87%E5%8D%97.pdf%22"
        ).unwrap();
        assert_eq!(
            derive_attachment_filename(Some(cd_utf8), &final_cdn, &orig, Some("application/pdf")),
            "架构文档.pdf"
        );
        assert_eq!(
            derive_attachment_filename(None, &final_cdn, &orig, Some("application/pdf")),
            "使用指南.pdf"
        );

        // Path traversal, Windows illegal characters, reserved device names, and trailing dots
        assert_eq!(sanitize_attachment_filename("../../etc\\evil:name?.pdf", None), "evil_name_.pdf");
        assert_eq!(sanitize_attachment_filename("CON.pdf", None), "_CON.pdf");
        assert_eq!(sanitize_attachment_filename("CON .foo.pdf", None), "_CON .foo.pdf");
        assert_eq!(sanitize_attachment_filename("  NUL .txt", None), "_NUL.txt");
        assert_eq!(sanitize_attachment_filename("NUL", Some("pdf")), "_NUL.pdf");
        assert_eq!(sanitize_attachment_filename("notes... ", Some("pdf")), "notes.pdf");
        assert_eq!(sanitize_attachment_filename("   ", Some("pdf")), "attachment.pdf");

        // Truncation at 120 chars must trim trailing dot/space AFTER truncation (Windows safe)
        let trunc_dot = format!("{}.very_long_non_extension_suffix_over_16_chars", "a".repeat(119));
        let sanitized_trunc_dot = sanitize_attachment_filename(&trunc_dot, None);
        assert!(!sanitized_trunc_dot.ends_with('.') && !sanitized_trunc_dot.ends_with(' '));
        assert_eq!(sanitized_trunc_dot.len(), 119);

        let trunc_space = format!("{} tail_after_space", "b".repeat(119));
        let sanitized_trunc_space = sanitize_attachment_filename(&trunc_space, None);
        assert!(!sanitized_trunc_space.ends_with(' ') && !sanitized_trunc_space.ends_with('.'));
        assert_eq!(sanitized_trunc_space.len(), 119);

        let very_long = format!("{}.pdf", "文".repeat(200));
        let sanitized_long = sanitize_attachment_filename(&very_long, None);
        assert!(sanitized_long.ends_with(".pdf"));
        assert!(sanitized_long.chars().count() <= 124);

        // Deduplication in Downloads directory
        let tmp = std::env::temp_dir().join(format!("lindo_dl_dedup_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let (p0, f0) = create_unique_download_file(&tmp, "guide.pdf").unwrap();
        drop(f0);
        assert_eq!(p0.file_name().unwrap().to_str().unwrap(), "guide.pdf");

        assert_eq!(
            deduplicate_download_path(&tmp, "guide.pdf").file_name().unwrap().to_str().unwrap(),
            "guide (1).pdf"
        );
        let (p1, f1) = create_unique_download_file(&tmp, "guide.pdf").unwrap();
        drop(f1);
        assert_eq!(p1.file_name().unwrap().to_str().unwrap(), "guide (1).pdf");

        let (t0, ft0) = create_unique_download_file(&tmp, "archive.tar.gz").unwrap();
        drop(ft0);
        assert_eq!(t0.file_name().unwrap().to_str().unwrap(), "archive.tar.gz");
        let (t1, ft1) = create_unique_download_file(&tmp, "archive.tar.gz").unwrap();
        drop(ft1);
        assert_eq!(t1.file_name().unwrap().to_str().unwrap(), "archive (1).tar.gz");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn attachment_logs_can_quote_challenge_html_without_triggering_verification() {
        let mut log = b"=== Diagnostics ===\n".to_vec();
        log.resize(3560, b' ');
        log.extend_from_slice(b"\nHTTP 403 response: <!DOCTYPE html><html><title>Just a moment...</title></html>");
        assert!(BridgeEngine::looks_like_challenge(&String::from_utf8_lossy(&log)));
        for mime in ["text/plain; charset=utf-8", "application/octet-stream", ""] {
            assert_eq!(inspect_attachment_payload(200, mime, "", &log, "report.log.txt", true), Ok(()));
        }
        for (mime, header, body) in [
            ("text/plain", "challenge", log.as_slice()),
            ("text/html", "", log.as_slice()),
            ("text/plain", "", b"\xef\xbb\xbf  <!-- edge -->\n<html><title>Just a moment...</title></html>".as_slice()),
        ] {
            let (kind, _) = inspect_attachment_payload(200, mime, header, body, "report.txt", true).unwrap_err();
            assert_eq!(kind, "challenge");
        }
    }

    #[test]
    fn attachment_payload_inspection_rejects_html_challenges_404_and_corrupt_pdfs() {
        // Valid PDF and ZIP pass
        assert!(inspect_attachment_payload(
            200,
            "application/pdf",
            "",
            b"%PDF-1.7\n1 0 obj\n<<>>\nendobj",
            "manual.pdf",
            true
        )
        .is_ok());
        assert!(inspect_attachment_payload(
            200,
            "application/zip",
            "",
            b"PK\x03\x04\x14\x00\x00\x00",
            "bundle.zip",
            true
        )
        .is_ok());

        // Cloudflare challenge header or Turnstile HTML is rejected as "challenge"
        let (kind, _) = inspect_attachment_payload(
            403,
            "text/html; charset=utf-8",
            "challenge",
            b"<!DOCTYPE html><html><title>Just a moment...</title></html>",
            "manual.pdf",
            true,
        )
        .unwrap_err();
        assert_eq!(kind, "challenge");

        let (kind_200_cf, _) = inspect_attachment_payload(
            200,
            "text/html",
            "",
            b"<html><head><title>Just a moment...</title></head><div class=\"cf-turnstile\"></div></html>",
            "manual.pdf",
            true,
        )
        .unwrap_err();
        assert_eq!(kind_200_cf, "challenge");

        // Issue #7 exact failure mode: Discourse 404 HTML ("糟糕！该页面不存在或者是一个不公开页面")
        let disc_404_html = "<!DOCTYPE html><html><body><h1>糟糕！该页面不存在或者是一个不公开页面。</h1><a href=\"/login\">登录</a></body></html>".as_bytes();
        let (kind_guest_404, _) = inspect_attachment_payload(
            404,
            "text/html; charset=utf-8",
            "",
            disc_404_html,
            "manual.pdf",
            false,
        )
        .unwrap_err();
        assert_eq!(kind_guest_404, "auth_required");

        let (kind_authed_404, _) = inspect_attachment_payload(
            404,
            "text/html; charset=utf-8",
            "",
            disc_404_html,
            "manual.pdf",
            true,
        )
        .unwrap_err();
        assert_eq!(kind_authed_404, "not_found");

        // Disguised HTML served with 200 application/octet-stream MUST NEVER be saved as .pdf!
        assert!(inspect_attachment_payload(
            200,
            "application/octet-stream",
            "",
            b"  \n<!DOCTYPE html><html><body>Error</body></html>",
            "manual.pdf",
            true,
        )
        .is_err());

        // Discourse JSON error served as 200 MUST NEVER be saved as .pdf!
        let (_, json_msg) = inspect_attachment_payload(
            200,
            "application/json",
            "",
            r#"{"errors":["找不到上传的文件"]}"#.as_bytes(),
            "manual.pdf",
            true,
        )
        .unwrap_err();
        assert!(json_msg.contains("找不到上传的文件"));

        // Empty body rejected
        assert!(inspect_attachment_payload(200, "application/pdf", "", b"", "manual.pdf", true).is_err());

        // Leading HTML comment prefix bypass MUST be rejected
        assert!(inspect_attachment_payload(
            200,
            "application/octet-stream",
            "",
            b"<!-- benign comment -->\n<!DOCTYPE html><html><body>phish</body></html>",
            "notes.txt",
            true,
        )
        .is_err());
        assert!(inspect_attachment_payload(
            200,
            "application/octet-stream",
            "",
            b"<!-- unclosed comment <script>alert(1)</script>",
            "notes.txt",
            true,
        )
        .is_err());

        // Content-Disposition web-page derived filename MUST be rejected even on 200 octet-stream
        for bad_name in ["evil.html", "evil.htm", "evil.xhtml", "shell.php"] {
            assert!(
                inspect_attachment_payload(
                    200,
                    "application/octet-stream",
                    "",
                    b"plain payload",
                    bad_name,
                    true,
                )
                .is_err(),
                "web-page derived filename must be rejected: {bad_name}"
            );
        }

        // Script-bearing SVG MUST be rejected regardless of MIME or filename
        assert!(inspect_attachment_payload(
            200,
            "image/svg+xml",
            "",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>",
            "diagram.svg",
            true,
        )
        .is_err());
        assert!(inspect_attachment_payload(
            200,
            "application/octet-stream",
            "",
            b"<svg onload=\"alert(1)\"></svg>",
            "attachment",
            true,
        )
        .is_err());

        // Legitimate plain XML still passes cleanly
        assert!(inspect_attachment_payload(
            200,
            "application/xml",
            "",
            b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><config><ok>true</ok></config>",
            "config.xml",
            true,
        )
        .is_ok());
    }

    #[test]
    fn auto_open_allowlist_permits_only_passive_viewable_files_and_blocks_executables_archives_office_and_svg() {
        for safe in [
            "manual.pdf",
            "MANUAL.PDF",
            "readme.txt",
            "notes.md",
            "data.csv",
            "config.json",
            "feed.xml",
            "app.log",
            "photo.png",
            "photo.jpg",
            "photo.jpeg",
            "anim.gif",
            "img.webp",
            "pic.bmp",
            "icon.ico",
            "shot.heic",
            "shot.heif",
            "scan.tif",
            "scan.tiff",
            "audio.mp3",
            "clip.wav",
            "track.ogg",
            "lossless.flac",
            "voice.m4a",
            "video.mp4",
            "movie.mov",
            "clip.webm",
            "film.mkv",
            "book.epub",
        ] {
            assert!(
                is_safe_auto_open_path(Path::new(safe)),
                "expected safe passive viewable extension: {safe}"
            );
        }

        for unsafe_file in [
            "setup.exe",
            "installer.msi",
            "run.bat",
            "script.cmd",
            "payload.ps1",
            "macro.vbs",
            "dropper.js",
            "dropper.jse",
            "shortcut.lnk",
            "keys.reg",
            "screen.scr",
            "app.jar",
            "install.sh",
            "launch.command",
            "bundle.app",
            "disk.dmg",
            "pkg.pkg",
            "mobile.apk",
            "pkg.deb",
            "pkg.rpm",
            "tool.AppImage",
            "archive.zip",
            "archive.7z",
            "archive.rar",
            "archive.tar.gz",
            "vector.svg",
            "page.html",
            "page.htm",
            "doc.doc",
            "doc.docx",
            "doc.docm",
            "sheet.xlsx",
            "sheet.xlsm",
            "deck.pptx",
            "deck.pptm",
            "note.rtf",
            "tutorial.pdf.exe",
            "tutorial.pdf.bat",
            "extensionless_file",
            ".pdf",
        ] {
            assert!(
                !is_safe_auto_open_path(Path::new(unsafe_file)),
                "unsafe or non-passive file must NEVER auto-open: {unsafe_file}"
            );
        }
    }

    #[test]
    fn panic_diag_summary_formats_location_thread_and_redacts_secrets_and_paths() {
        let summary = format_panic_diag_summary(
            "failed syncing Cookie: _t=super_secret_tok for alice@example.com in C:\\Users\\Alice\\AppData\\Local\\Temp",
            Some(("/Users/devuser/Work/lindo/src/lib.rs", 142, 9)),
            Some("bridge-worker"),
        );
        assert!(summary.contains("panic thread=bridge-worker"));
        assert!(summary.contains("/Users/<USER>/Work/lindo/src/lib.rs:142:9"));
        assert!(summary.contains("C:\\Users\\<USER>\\AppData\\Local\\Temp"));
        assert!(!summary.contains("super_secret_tok"));
        assert!(!summary.contains("alice@example.com"));
        assert!(!summary.contains("/Users/devuser/"));
        assert!(summary.contains("<REDACTED>"));
        assert!(summary.contains("<REDACTED_EMAIL>"));

        let no_loc = format_panic_diag_summary("unexpected unwrap", None, None);
        assert_eq!(no_loc, "panic thread=unnamed: unexpected unwrap");
    }

    #[test]
    fn native_logger_forwards_warn_and_error_into_ring_with_redaction() {
        let _guard = bridge::NATIVE_DIAG_RING_TEST_LOCK.lock().unwrap();
        bridge::clear_native_diag_ring();
        record_rust_log_message(
            log::Level::Info,
            "lindo_desktop_lib::win_webview_bridge",
            "ignored info noise",
            false,
        );
        assert!(bridge::snapshot_native_diag_ring().is_empty());

        record_rust_log_message(
            log::Level::Warn,
            "lindo_desktop_lib::win_webview_bridge",
            "[win_webview_bridge] setCookies failed for _t=secret_cookie_val at C:\\Users\\Bob\\AppData",
            false,
        );
        let snap = bridge::snapshot_native_diag_ring();
        assert_eq!(snap.len(), 1);
        assert!(snap[0].contains("[WARN] [SYSTEM/win_webview_bridge]"));
        assert!(!snap[0].contains("secret_cookie_val"));
        assert!(!snap[0].contains("C:\\Users\\Bob\\"));
        assert!(snap[0].contains("C:\\Users\\<USER>\\AppData"));
        bridge::clear_native_diag_ring();
    }

    #[test]
    fn native_memory_diag_formats_rss_and_parses_linux_proc_files() {
        let formatted = format_native_process_memory_diag(
            "Linux",
            4242,
            64 * 1024 * 1024,
            Some(96 * 1024 * 1024),
            None,
        );
        assert_eq!(formatted, "Linux host pid=4242 rss=64.0MB peak=96.0MB");

        let proc_status = "Name:\tlindo-desktop\nVmHWM:\t  102400 kB\nVmRSS:\t   51200 kB\n";
        let (rss, hwm) = parse_linux_proc_status_kb(proc_status);
        assert_eq!(rss, Some(51200 * 1024));
        assert_eq!(hwm, Some(102400 * 1024));

        assert_eq!(
            parse_linux_proc_statm_rss_bytes("12000 4096 2000 100 0 8000 0", 4096),
            Some(4096 * 4096)
        );
        assert_eq!(parse_linux_proc_statm_rss_bytes("12000 0 0", 4096), None);

        #[cfg(target_os = "macos")]
        {
            let mac_mem = collect_macos_memory_diag().expect("macOS RSS reading should succeed");
            assert!(mac_mem.starts_with("macOS host pid="), "unexpected: {mac_mem}");
            assert!(mac_mem.contains("rss="), "unexpected: {mac_mem}");
            assert!(mac_mem.contains("cpu="), "expected CPU time in diag summary: {mac_mem}");
            assert!(!mac_mem.contains("rss=0.0MB"), "expected non-zero RSS: {mac_mem}");
        }
    }

    #[test]
    fn sanitize_save_dialog_filename_strips_traversal_and_controls() {
        assert_eq!(sanitize_save_dialog_filename("report.log.txt", "download"), "report.log.txt");
        assert_eq!(sanitize_save_dialog_filename("../../etc/passwd", "download"), "passwd");
        assert_eq!(sanitize_save_dialog_filename("bad:name*?.pdf", "download"), "bad_name__.pdf");
        assert_eq!(sanitize_save_dialog_filename("   ", "download"), "download");
        assert_eq!(sanitize_save_dialog_filename("...", "download"), "download");
        assert_eq!(sanitize_save_dialog_filename(".hidden", "download"), "hidden");
        assert_eq!(
            sanitize_save_dialog_filename("【Lindo】导出帖子-3328943.md", "topic.md"),
            "【Lindo】导出帖子-3328943.md"
        );
    }

    #[test]
    fn nonblocking_ring_and_reentrancy_guard_prevent_panic_and_logger_deadlocks() {
        let _test_guard = bridge::NATIVE_DIAG_RING_TEST_LOCK.lock().unwrap();
        bridge::clear_native_diag_ring();

        // While the current thread holds NATIVE_DIAG_RING, try_record_native_diag_ring must
        // return false immediately instead of deadlocking.
        {
            let _held = bridge::lock_native_diag_ring_for_test();
            assert!(!bridge::try_record_native_diag_ring(
                "ERROR",
                "SYSTEM",
                "RustPanic",
                "panic while holding ring lock",
                None,
            ));
        }
        // Once released, non-blocking recording succeeds normally.
        assert!(bridge::try_record_native_diag_ring(
            "ERROR",
            "SYSTEM",
            "RustPanic",
            "panic after lock release",
            None,
        ));
        let snap = bridge::snapshot_native_diag_ring();
        assert_eq!(snap.len(), 1);
        assert!(snap[0].contains("panic after lock release"));
        bridge::clear_native_diag_ring();

        // ReentrancyGuard blocks nested entry and resets cleanly even across unwinds.
        thread_local! {
            static TEST_REENTER: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
        }
        let outer = ReentrancyGuard::enter(&TEST_REENTER);
        assert!(outer.is_some());
        assert!(ReentrancyGuard::enter(&TEST_REENTER).is_none());
        drop(outer);
        let unwind_res = std::panic::catch_unwind(|| {
            let _g = ReentrancyGuard::enter(&TEST_REENTER).expect("should enter before panic");
            panic!("simulated nested panic");
        });
        assert!(unwind_res.is_err());
        assert!(
            ReentrancyGuard::enter(&TEST_REENTER).is_some(),
            "RAII guard must reset flag on unwind"
        );
    }
}

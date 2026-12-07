//! Custom auto-updater backed solely by GitHub Releases (`latest.json`).
//!
//! Fetches `latest.json` from the latest GitHub Release, compares SemVer
//! against the running app, downloads the `.app.tar.gz` archive, verifies its
//! SHA-256 digest, macOS code signature, bundle ID and Team ID, swaps the `.app`
//! bundle atomically beside the running copy, and relaunches.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use fleet::sync::MutexExt;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use ts_rs::TS;

/// Default GitHub Releases manifest endpoint.
pub const DEFAULT_MANIFEST_URL: &str = "https://github.com/aarondfrancis/fleet/releases/latest/download/latest.json";

/// Optional environment override for testing against a local or forked manifest.
pub const UPDATE_URL_ENV: &str = "RUNNER_DASHBOARD_UPDATE_URL";

const EXPECTED_BUNDLE_ID: &str = "com.aarondfrancis.fleet";
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
const INITIAL_CHECK_DELAY: Duration = Duration::from_secs(15);
const CHECK_INTERVAL: Duration = Duration::from_secs(4 * 60 * 60);

/// Event emitted to all windows when a newer release is discovered.
pub const UPDATE_AVAILABLE_EVENT: &str = "update-available";
/// Event emitted during download with incremental byte progress.
pub const UPDATE_PROGRESS_EVENT: &str = "update-download-progress";

/// Raw manifest JSON published as `latest.json` on each GitHub Release.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct UpdateManifest {
    pub version: String,
    #[serde(default, alias = "pubDate")]
    pub pub_date: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    pub url: String,
    pub sha256: String,
    #[serde(default, alias = "dmgUrl")]
    pub dmg_url: Option<String>,
}

/// Update availability returned to the UI.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub available: bool,
    pub current_version: String,
    pub new_version: Option<String>,
    pub pub_date: Option<String>,
    pub release_notes: Option<String>,
    pub download_url: Option<String>,
    pub dmg_url: Option<String>,
    pub error: Option<String>,
}

/// Download progress emitted while fetching an update archive.
#[derive(Debug, Clone, Serialize, PartialEq, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    #[ts(type = "number")]
    pub downloaded: u64,
    #[ts(type = "number | null")]
    pub total: Option<u64>,
    pub percent: f64,
}

/// Shared updater state stored in Tauri app state.
#[derive(Debug)]
pub struct UpdaterState {
    latest: Mutex<Option<UpdateInfo>>,
    installing: AtomicBool,
}

impl Default for UpdaterState {
    fn default() -> Self {
        Self {
            latest: Mutex::new(None),
            installing: AtomicBool::new(false),
        }
    }
}

impl UpdaterState {
    /// Returns the most recently fetched update check result, if any.
    pub fn cached(&self) -> Option<UpdateInfo> {
        self.latest.locked().clone()
    }

    fn set_cached(&self, info: UpdateInfo) {
        *self.latest.locked() = Some(info);
    }
}

/// Starts periodic background update checks in release builds (or when
/// `RUNNER_DASHBOARD_UPDATE_URL` is explicitly set).
pub fn start_background_checks(app: AppHandle, state: std::sync::Arc<UpdaterState>) {
    let custom_url = std::env::var_os(UPDATE_URL_ENV).is_some_and(|v| !v.is_empty());
    if cfg!(debug_assertions) && !custom_url {
        return;
    }

    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(INITIAL_CHECK_DELAY).await;
        let mut interval = tokio::time::interval(CHECK_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            let info = check_now(&state).await;
            if info.available
                && let Err(e) = app.emit(UPDATE_AVAILABLE_EVENT, &info)
            {
                tracing::warn!("emitting update-available failed: {e}");
            }
        }
    });
}

fn manifest_url() -> String {
    std::env::var(UPDATE_URL_ENV)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_MANIFEST_URL.to_string())
}

fn is_allowed_url(url: &str, allow_localhost_http: bool) -> bool {
    if url.starts_with("https://") {
        return true;
    }
    allow_localhost_http && (url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost"))
}

fn validate_sha256_hex(hex: &str) -> Result<String, String> {
    let normalized = hex.trim().to_ascii_lowercase();
    if normalized.len() != 64 || !normalized.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Update manifest has an invalid SHA-256 checksum.".into());
    }
    Ok(normalized)
}

fn validate_manifest(manifest: &UpdateManifest, allow_localhost_http: bool) -> Result<(Version, String), String> {
    let version = Version::parse(manifest.version.trim())
        .map_err(|e| format!("Update manifest has an invalid version '{}': {e}", manifest.version))?;
    if !is_allowed_url(&manifest.url, allow_localhost_http) {
        return Err("Update manifest download URL must use HTTPS.".into());
    }
    if let Some(dmg_url) = manifest.dmg_url.as_deref()
        && !is_allowed_url(dmg_url, allow_localhost_http)
    {
        return Err("Update manifest DMG URL must use HTTPS.".into());
    }
    let sha256 = validate_sha256_hex(&manifest.sha256)?;
    Ok((version, sha256))
}

fn is_newer(current: &str, candidate: &Version) -> Result<bool, String> {
    let current = Version::parse(current.trim()).map_err(|e| format!("Invalid current version '{current}': {e}"))?;
    Ok(candidate > &current)
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("Fleet/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("Could not initialize HTTP client: {e}"))
}

async fn fetch_manifest() -> Result<(UpdateManifest, Version, String), String> {
    let url = manifest_url();
    let allow_localhost = std::env::var_os(UPDATE_URL_ENV).is_some_and(|v| !v.is_empty());
    if !is_allowed_url(&url, allow_localhost) {
        return Err("Update manifest URL must use HTTPS.".into());
    }

    let client = http_client()?;
    let response = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub Releases: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("GitHub Releases returned HTTP {}.", response.status().as_u16()));
    }

    let manifest: UpdateManifest = response
        .json()
        .await
        .map_err(|e| format!("Could not parse update manifest: {e}"))?;

    let (version, sha256) = validate_manifest(&manifest, allow_localhost)?;
    Ok((manifest, version, sha256))
}

/// Checks GitHub Releases for a newer version and caches the result.
pub async fn check_now(state: &UpdaterState) -> UpdateInfo {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let info = match fetch_manifest().await {
        Ok((manifest, candidate_version, _sha256)) => match is_newer(&current_version, &candidate_version) {
            Ok(true) => UpdateInfo {
                available: true,
                current_version,
                new_version: Some(candidate_version.to_string()),
                pub_date: manifest.pub_date,
                release_notes: manifest.notes,
                download_url: Some(manifest.url),
                dmg_url: manifest.dmg_url,
                error: None,
            },
            Ok(false) => UpdateInfo {
                available: false,
                current_version,
                new_version: None,
                pub_date: None,
                release_notes: None,
                download_url: None,
                dmg_url: None,
                error: None,
            },
            Err(error) => UpdateInfo {
                available: false,
                current_version,
                new_version: None,
                pub_date: None,
                release_notes: None,
                download_url: None,
                dmg_url: None,
                error: Some(error),
            },
        },
        Err(error) => UpdateInfo {
            available: false,
            current_version,
            new_version: None,
            pub_date: None,
            release_notes: None,
            download_url: None,
            dmg_url: None,
            error: Some(error),
        },
    };
    state.set_cached(info.clone());
    info
}

/// Downloads, verifies, atomically installs, and relaunches the latest release.
pub async fn download_and_install(
    app: &AppHandle,
    state: &UpdaterState,
    expected_version: Option<&str>,
) -> Result<(), String> {
    if state
        .installing
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("An update is already being installed.".into());
    }
    struct InstallGuard<'a>(&'a AtomicBool);
    impl Drop for InstallGuard<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }
    let _guard = InstallGuard(&state.installing);

    let current_app = current_app_bundle_path()?;
    let (manifest, candidate_version, expected_sha256) = fetch_manifest().await?;
    let current_version = env!("CARGO_PKG_VERSION");

    if !is_newer(current_version, &candidate_version)? {
        return Err(format!("Fleet {current_version} is already up to date."));
    }
    if let Some(requested) = expected_version
        && requested.trim() != candidate_version.to_string()
    {
        return Err(format!(
            "Version {requested} is no longer the latest release (now {candidate_version}). Check for updates again."
        ));
    }

    let work_dir = tempfile::tempdir().map_err(|e| format!("Could not create temp directory: {e}"))?;
    let archive_path = work_dir.path().join("update.app.tar.gz");

    download_and_hash(app, &manifest.url, &archive_path, &expected_sha256).await?;

    let extract_dir = work_dir.path().join("extracted");
    tokio::fs::create_dir_all(&extract_dir)
        .await
        .map_err(|e| format!("Could not prepare extraction directory: {e}"))?;

    let installed_app = tokio::task::spawn_blocking(move || {
        extract_archive(&archive_path, &extract_dir)?;
        let extracted_app = find_single_app_bundle(&extract_dir)?;
        verify_extracted_app(&extracted_app, &current_app)?;
        atomic_swap_app(&extracted_app, &current_app)?;
        Ok::<PathBuf, String>(current_app)
    })
    .await
    .map_err(|e| format!("Update installation task failed: {e}"))??;

    // Keep the temp directory cleaned up before exiting.
    drop(work_dir);

    relaunch_app(&installed_app)?;
    app.exit(0);
    Ok(())
}

async fn download_and_hash(app: &AppHandle, url: &str, dest: &Path, expected_sha256: &str) -> Result<(), String> {
    let client = http_client()?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Could not download update archive: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Update download failed with HTTP {}.",
            response.status().as_u16()
        ));
    }

    let total = response.content_length();
    if let Some(size) = total
        && size > MAX_ARCHIVE_BYTES
    {
        return Err("Update archive exceeds the maximum allowed size.".into());
    }

    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| format!("Could not create download file: {e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Error while downloading update: {e}"))?
    {
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if downloaded > MAX_ARCHIVE_BYTES {
            return Err("Update archive exceeds the maximum allowed size.".into());
        }
        hasher.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Could not write update archive: {e}"))?;

        let percent = match total {
            Some(total) if total > 0 => ((downloaded as f64 / total as f64) * 100.0).min(100.0),
            _ => 0.0,
        };
        // Best-effort UI progress notification; download continues even if no window is listening.
        let _ = app.emit(
            UPDATE_PROGRESS_EVENT,
            UpdateDownloadProgress {
                downloaded,
                total,
                percent,
            },
        );
    }

    file.flush()
        .await
        .map_err(|e| format!("Could not flush update archive: {e}"))?;

    let actual = hex_lower(&hasher.finalize());
    if actual != expected_sha256 {
        return Err("Downloaded update failed SHA-256 verification.".into());
    }
    Ok(())
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Locates the `.app` bundle containing the current executable.
fn current_app_bundle_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("Could not locate current executable: {e}"))?;
    find_app_bundle_ancestor(&exe).ok_or_else(|| "In-app updates only work from an installed Fleet.app bundle.".into())
}

fn find_app_bundle_ancestor(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .find(|p| p.extension().is_some_and(|ext| ext == "app"))
        .map(Path::to_path_buf)
}

fn extract_archive(archive: &Path, dest_dir: &Path) -> Result<(), String> {
    let output = std::process::Command::new("/usr/bin/tar")
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(dest_dir)
        .output()
        .map_err(|e| format!("Could not run tar to extract update: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Could not extract update archive: {}", stderr.trim()));
    }
    Ok(())
}

fn find_single_app_bundle(dir: &Path) -> Result<PathBuf, String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("Could not read extracted archive: {e}"))?;
    let mut apps = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("Could not inspect extracted archive: {e}"))?;
        let path = entry.path();
        if path.is_dir() && path.extension().is_some_and(|ext| ext == "app") {
            apps.push(path);
        }
    }
    match apps.as_slice() {
        [single] => Ok(single.clone()),
        [] => Err("Update archive does not contain a macOS .app bundle.".into()),
        _ => Err("Update archive contains multiple .app bundles.".into()),
    }
}

fn verify_extracted_app(extracted_app: &Path, current_app: &Path) -> Result<(), String> {
    let verify = std::process::Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(extracted_app)
        .output()
        .map_err(|e| format!("Could not run codesign verification: {e}"))?;
    if !verify.status.success() {
        let stderr = String::from_utf8_lossy(&verify.stderr);
        return Err(format!("Update failed macOS code signature check: {}", stderr.trim()));
    }

    let plist = extracted_app.join("Contents/Info.plist");
    let bundle_id = std::process::Command::new("/usr/libexec/PlistBuddy")
        .args(["-c", "Print :CFBundleIdentifier"])
        .arg(&plist)
        .output()
        .map_err(|e| format!("Could not read Info.plist from update: {e}"))?;
    if !bundle_id.status.success() {
        return Err("Update bundle is missing CFBundleIdentifier.".into());
    }
    let bundle_id = String::from_utf8_lossy(&bundle_id.stdout).trim().to_string();
    if bundle_id != EXPECTED_BUNDLE_ID {
        return Err(format!(
            "Update bundle identifier '{bundle_id}' does not match '{EXPECTED_BUNDLE_ID}'."
        ));
    }

    // If the installed app has a Developer ID TeamIdentifier, require the update
    // to be signed by the exact same Apple team.
    if let Some(current_team) = read_team_identifier(current_app) {
        let new_team = read_team_identifier(extracted_app);
        if new_team.as_deref() != Some(current_team.as_str()) {
            return Err("Update is not signed by the same Apple Developer team.".into());
        }
    }

    Ok(())
}

fn read_team_identifier(app_path: &Path) -> Option<String> {
    let output = std::process::Command::new("/usr/bin/codesign")
        .args(["-dvv"])
        .arg(app_path)
        .output()
        .ok()?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    parse_team_identifier(&stderr)
}

fn parse_team_identifier(codesign_output: &str) -> Option<String> {
    codesign_output.lines().find_map(|line| {
        let value = line.strip_prefix("TeamIdentifier=")?.trim();
        if value.is_empty() || value == "not set" {
            None
        } else {
            Some(value.to_string())
        }
    })
}

fn atomic_swap_app(extracted_app: &Path, dest: &Path) -> Result<(), String> {
    let parent = dest
        .parent()
        .ok_or_else(|| "Could not determine parent directory for installed app.".to_string())?;
    let name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Could not determine installed app bundle name.".to_string())?;

    let staged = parent.join(format!(".{name}.updating"));
    let previous = parent.join(format!(".{name}.previous"));

    if staged.exists() {
        let _ = std::fs::remove_dir_all(&staged);
    }

    let copy = std::process::Command::new("/usr/bin/ditto")
        .arg(extracted_app)
        .arg(&staged)
        .output()
        .map_err(|e| format!("Could not stage update beside {}: {e}", dest.display()))?;
    if !copy.status.success() {
        let _ = std::fs::remove_dir_all(&staged);
        return Err(format!(
            "Could not write to {} — download the DMG to update manually.",
            parent.display()
        ));
    }

    let verify_staged = std::process::Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(&staged)
        .output()
        .map_err(|e| format!("Could not verify staged update: {e}"))?;
    if !verify_staged.status.success() {
        let _ = std::fs::remove_dir_all(&staged);
        return Err("Staged update failed code signature verification.".into());
    }

    if previous.exists() {
        let _ = std::fs::remove_dir_all(&previous);
    }

    if let Err(e) = std::fs::rename(dest, &previous) {
        let _ = std::fs::remove_dir_all(&staged);
        return Err(format!("Could not replace {}: {e}", dest.display()));
    }

    if let Err(e) = std::fs::rename(&staged, dest) {
        // Roll back to the previous copy if moving the new bundle into place fails.
        let _ = std::fs::rename(&previous, dest);
        let _ = std::fs::remove_dir_all(&staged);
        return Err(format!("Could not activate updated app: {e}"));
    }

    // Best-effort cleanup of the backup copy and quarantine attribute.
    let _ = std::fs::remove_dir_all(&previous);
    let _ = std::process::Command::new("/usr/bin/xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(dest)
        .output();

    Ok(())
}

fn relaunch_app(app_path: &Path) -> Result<(), String> {
    std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg("sleep 0.5 && /usr/bin/open -n \"$1\"")
        .arg("_")
        .arg(app_path)
        .spawn()
        .map_err(|e| format!("Update installed, but could not relaunch automatically: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_good_manifest() {
        let raw = r#"{
            "version": "0.2.0",
            "pubDate": "2026-12-06T00:00:00Z",
            "notes": "Bug fixes",
            "url": "https://github.com/aarondfrancis/fleet/releases/download/v0.2.0/Fleet_0.2.0_universal.app.tar.gz",
            "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "dmgUrl": "https://github.com/aarondfrancis/fleet/releases/download/v0.2.0/Fleet_0.2.0_universal.dmg"
        }"#;
        let manifest: UpdateManifest = serde_json::from_str(raw).expect("valid json");
        let (version, sha) = validate_manifest(&manifest, false).expect("valid manifest");
        assert_eq!(version, Version::new(0, 2, 0));
        assert_eq!(sha.len(), 64);
    }

    #[test]
    fn rejects_http_url_and_bad_sha() {
        let mut manifest = UpdateManifest {
            version: "0.2.0".into(),
            pub_date: None,
            notes: None,
            url: "http://example.com/app.tar.gz".into(),
            sha256: "a".repeat(64),
            dmg_url: None,
        };
        assert!(validate_manifest(&manifest, false).is_err());

        manifest.url = "https://github.com/aarondfrancis/fleet/releases/download/v0.2.0/app.tar.gz".into();
        manifest.sha256 = "not-a-sha".into();
        assert!(validate_manifest(&manifest, false).is_err());
    }

    #[test]
    fn compares_semver_versions() {
        assert!(is_newer("0.1.0", &Version::new(0, 2, 0)).expect("semver"));
        assert!(!is_newer("0.2.0", &Version::new(0, 2, 0)).expect("semver"));
        assert!(!is_newer("0.3.0", &Version::new(0, 2, 0)).expect("semver"));
    }

    #[test]
    fn finds_app_bundle_ancestor_from_executable() {
        let exe = Path::new("/Applications/Fleet.app/Contents/MacOS/runner-dashboard");
        assert_eq!(
            find_app_bundle_ancestor(exe),
            Some(PathBuf::from("/Applications/Fleet.app"))
        );
        let dev_exe = Path::new("/Users/aaron/Code/runner-dashboard/target/debug/runner-dashboard");
        assert_eq!(find_app_bundle_ancestor(dev_exe), None);
    }

    #[test]
    fn parses_team_identifier_from_codesign_output() {
        let signed = "Executable=/Applications/Fleet.app/Contents/MacOS/runner-dashboard\nTeamIdentifier=ABC123XYZ0\n";
        assert_eq!(parse_team_identifier(signed), Some("ABC123XYZ0".into()));

        let adhoc = "Signature=adhoc\nTeamIdentifier=not set\n";
        assert_eq!(parse_team_identifier(adhoc), None);
    }
}

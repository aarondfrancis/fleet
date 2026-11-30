//! Keeps the app on GitHub's `main`. `scripts/install-app.sh` builds the app with its commit and
//! GitHub URL. The check compares that commit with `main`. The update resets the app's own source
//! copy to `main`, builds it there with that revision's installer, replaces the running bundle and
//! opens it again. The user's own checkouts are never read or changed.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use fleet::engine::desired::ChangeLock;
use serde::Serialize;
use tokio::process::Command;

/// The full commit this build came from, with `-dirty` for uncommitted changes.
/// Unset in builds that didn't come from `install-app.sh`.
const BUILD_COMMIT: Option<&str> = option_env!("RUNNER_DASHBOARD_COMMIT");
/// The HTTPS URL of the repository the build came from.
const BUILD_REPO: Option<&str> = option_env!("RUNNER_DASHBOARD_REPO");
const UPDATE_SCRIPT: &str = include_str!("app_update.sh");
const APP_BUNDLE: &str = "Runner Dashboard.app";
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum AppUpdate {
    /// Built without `install-app.sh`, so there is nothing to compare.
    Development,
    UpToDate {
        current: String,
    },
    Available {
        current: String,
        latest: String,
    },
    CheckFailed {
        current: String,
        error: String,
    },
}

/// What an installed build knows about where it came from.
struct Build {
    commit: &'static str,
    repo: &'static str,
}

fn build() -> Option<Build> {
    Some(Build {
        commit: BUILD_COMMIT?,
        repo: BUILD_REPO?,
    })
}

/// GUI apps get a minimal PATH, so the build tools' usual homes go first.
fn tool_path() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let current = std::env::var("PATH").unwrap_or_default();
    format!("/opt/homebrew/bin:/usr/local/bin:{home}/.cargo/bin:{home}/Library/pnpm:{home}/.local/bin:{current}")
}

fn git() -> Command {
    let mut command = Command::new("git");
    command
        .env("PATH", tool_path())
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    command
}

pub async fn check() -> AppUpdate {
    let Some(build) = build() else {
        return AppUpdate::Development;
    };
    let current = build.commit.to_string();
    let update = match latest_main(build.repo).await {
        Ok(latest) => compare(current, latest),
        Err(error) => AppUpdate::CheckFailed { current, error },
    };
    tracing::info!(?update, "checked for an app update");
    update
}

fn compare(current: String, latest: String) -> AppUpdate {
    if current == latest {
        AppUpdate::UpToDate { current }
    } else {
        AppUpdate::Available { current, latest }
    }
}

async fn latest_main(repo: &str) -> Result<String, String> {
    let mut command = git();
    command.args(["ls-remote", repo, "refs/heads/main"]);
    let out = tokio::time::timeout(CHECK_TIMEOUT, command.output())
        .await
        .map_err(|_| "GitHub didn't answer within 20 seconds.".to_string())?
        .map_err(|e| format!("Couldn't run git: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "Couldn't read main from {repo}: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    String::from_utf8_lossy(&out.stdout)
        .split_whitespace()
        .next()
        .map(str::to_string)
        .ok_or_else(|| format!("{repo} has no main branch."))
}

/// The folder that holds the running bundle, so the update replaces this copy and no other.
fn install_dir() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("Couldn't find the running app: {e}"))?;
    let bundle = exe
        .ancestors()
        .nth(3)
        .ok_or("The running app isn't inside an app bundle.")?;
    if bundle.file_name().and_then(|n| n.to_str()) != Some(APP_BUNDLE) {
        return Err(format!(
            "Update replaces {APP_BUNDLE}, but this copy runs from {}.",
            bundle.display()
        ));
    }
    bundle
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "The running app has no parent folder.".into())
}

/// Builds `main` and installs it over the running bundle. On success the installer quits this
/// app and opens the new one, so this returns only when the update failed before the app quit.
/// The update and every process it starts hold `lock`, so no fleet change or second update can
/// start in any copy of the app until the installer is done.
pub async fn install(lock: ChangeLock, cache_dir: PathBuf, log_dir: PathBuf) -> Result<(), String> {
    let build = build().ok_or("This build didn't come from install-app.sh, so it can't update itself.")?;
    let install_dir = install_dir()?;
    std::fs::create_dir_all(&log_dir).map_err(|e| format!("Couldn't create {}: {e}", log_dir.display()))?;
    let log_path = log_dir.join("update.log");
    let log = std::fs::File::create(&log_path).map_err(|e| format!("Couldn't create {}: {e}", log_path.display()))?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;
    let status = Command::new("/bin/sh")
        .args(["-c", UPDATE_SCRIPT])
        .env("PATH", tool_path())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("SOURCE", cache_dir.join("source"))
        .env("REPO", build.repo)
        .env("RUNNER_DASHBOARD_REPO", build.repo)
        .env("INSTALL_DIR", &install_dir)
        .env("RELAUNCH", "1")
        // The lock as stdin, so the update and its children share it. Nothing reads it.
        .stdin(
            lock.share()
                .map_err(|e| format!("Couldn't share the change lock: {e}"))?,
        )
        .stdout(log)
        .stderr(log_err)
        // Its own process group, so the installer outlives this app when it quits it.
        .process_group(0)
        .status()
        .await
        .map_err(|e| format!("Couldn't start the update: {e}"))?;
    if status.success() {
        return Ok(());
    }
    let text = std::fs::read_to_string(&log_path).unwrap_or_default();
    let mut tail: Vec<&str> = text.lines().rev().take(4).collect();
    tail.reverse();
    Err(format!(
        "The update failed. The full log is {}.\n{}",
        log_path.display(),
        tail.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: &str = "ad93dbb0d054c074089e1664f52afa9a7096eae5";

    #[test]
    fn the_same_commit_is_up_to_date() {
        assert_eq!(
            compare(MAIN.into(), MAIN.into()),
            AppUpdate::UpToDate { current: MAIN.into() }
        );
    }

    #[test]
    fn another_commit_or_local_edits_need_an_update() {
        for current in ["1169379aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", &format!("{MAIN}-dirty")] {
            assert_eq!(
                compare(current.into(), MAIN.into()),
                AppUpdate::Available {
                    current: current.into(),
                    latest: MAIN.into()
                }
            );
        }
    }
}

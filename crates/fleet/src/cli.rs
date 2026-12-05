//! Running local command-line tools (`gh`, `tailscale`) with a time limit.

use std::path::PathBuf;
use std::process::Output;
use std::time::Duration;

use tokio::process::Command;

/// Tailscale binary used by both discovery and SSH, including the macOS application bundle.
pub fn tailscale_path() -> PathBuf {
    [
        // Standalone and App Store builds both ship the CLI inside the app bundle.
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/usr/local/bin/tailscale",
        "/opt/homebrew/bin/tailscale",
    ]
    .iter()
    .map(PathBuf::from)
    .find(|p| p.is_file())
    .unwrap_or_else(|| PathBuf::from("tailscale"))
}

/// How long a local CLI may take before the app gives up on it.
pub(crate) const CLI_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, thiserror::Error)]
pub(crate) enum CliError {
    #[error("{0}")]
    Spawn(#[from] std::io::Error),
    #[error("The command didn't respond within {} seconds.", .0.as_secs())]
    TimedOut(Duration),
}

/// Background subprocesses may invoke the macOS Tailscale bundle directly or via SSH ProxyCommand.
pub(crate) fn configure_background(command: &mut Command) {
    command.env("TAILSCALE_BE_CLI", "1").kill_on_drop(true);
}

/// Run `command` to completion, killing it if it takes longer than `limit`.
pub(crate) async fn output(mut command: Command, limit: Duration) -> Result<Output, CliError> {
    configure_background(&mut command);
    tokio::time::timeout(limit, command.output())
        .await
        .map_err(|_| CliError::TimedOut(limit))?
        .map_err(CliError::Spawn)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_hung_command_is_killed_at_the_limit() {
        let mut command = Command::new("sleep");
        command.arg("30");
        let started = std::time::Instant::now();
        let error = output(command, Duration::from_millis(100)).await.unwrap_err();
        assert!(matches!(error, CliError::TimedOut(_)), "{error:?}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    async fn a_prompt_command_returns_its_output() {
        let mut command = Command::new("echo");
        command.arg("ok");
        let out = output(command, CLI_TIMEOUT).await.unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "ok");
    }

    #[tokio::test]
    async fn tailscale_uses_cli_mode_without_terminal_environment() {
        let mut command = Command::new("/bin/sh");
        command.env_clear().args([
            "-c",
            r#"
if [ "$TAILSCALE_BE_CLI" = 1 ]; then
    printf '%s\n' '{"BackendState":"Running","Peer":{}}'
else
    printf '%s\n' 'The Tailscale GUI failed to start.'
fi
"#,
        ]);
        let out = output(command, CLI_TIMEOUT).await.unwrap();
        let status = crate::tailscale::parse_status(&String::from_utf8_lossy(&out.stdout)).unwrap();
        assert!(out.status.success());
        assert_eq!(status, crate::model::TailnetSnapshot::default());
    }
}

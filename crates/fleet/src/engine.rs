//! Engine: owns config, secrets and observations; runs polls; applies user actions.
//!
//! Polls retain the last good observation alongside any collection error. GitHub
//! credential resolution shares an async read guard with other polls, released before HTTP.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use chrono::Utc;

use crate::derive::derive_without_issues;
use crate::github::{GithubClient, GithubError};
use crate::model::*;
use crate::sync::{MutexExt, RwLockExt};
use crate::{demo, tailscale};

#[derive(Debug, thiserror::Error)]
pub enum EngineError {
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Github(#[from] GithubError),
    #[error("Couldn't save: {0}")]
    Storage(String),
}

// Shared with blocking account commits so cancellation of the caller cannot interrupt
// a credential change between the Keychain, settings file and client publication.
struct EngineState {
    org_accounts: Arc<tokio::sync::RwLock<()>>,
    config_path: PathBuf,
    config: RwLock<AppConfig>,
    config_saved: tokio::sync::broadcast::Sender<()>,
    obs: RwLock<Observations>,
    secrets: Arc<dyn SecretStore>,
    github: Mutex<HashMap<String, Arc<GithubClient>>>,
}

pub struct Engine {
    state: Arc<EngineState>,
    tailscale_status:
        Box<dyn Fn() -> futures::future::BoxFuture<'static, Result<TailnetSnapshot, String>> + Send + Sync>,
    desired: Mutex<desired::DesiredStore>,
    desired_changed: tokio::sync::watch::Sender<u64>,
    desired_io: desired::DesiredIo,
    machine_source: Arc<dyn crate::machine::MachineSource>,
    machine_poll: tokio::sync::Mutex<()>,
    desired_refresh_gate: tokio::sync::Mutex<()>,
    doctor_gate: tokio::sync::Mutex<()>,
    monitoring: Mutex<crate::monitoring::MonitorStore>,
}

impl std::fmt::Debug for Engine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Engine")
            .field("config_path", &self.state.config_path)
            .finish_non_exhaustive()
    }
}

#[path = "engine_desired.rs"]
pub mod desired;

#[path = "engine_machines.rs"]
mod machines;
#[path = "engine_monitoring.rs"]
mod monitoring;
#[path = "engine_orgs.rs"]
mod orgs;
#[path = "engine_secrets.rs"]
mod secrets;
pub use secrets::{MemorySecrets, SecretStore};

impl Engine {
    pub fn load(config_path: impl Into<PathBuf>, secrets: Arc<dyn SecretStore>) -> Result<Self, EngineError> {
        let config_path = config_path.into();
        let config = match std::fs::read_to_string(&config_path) {
            Ok(text) => serde_json::from_str(&text)
                .map_err(|e| EngineError::Storage(format!("{}: {e}", config_path.display())))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => AppConfig::default(),
            Err(e) => return Err(EngineError::Storage(e.to_string())),
        };
        let monitoring = crate::monitoring::MonitorStore::load(config_path.with_file_name("monitoring.json"));
        Ok(Self {
            state: Arc::new(EngineState {
                org_accounts: Arc::default(),
                config_path,
                config: RwLock::new(config),
                config_saved: tokio::sync::broadcast::channel(16).0,
                obs: RwLock::new(Observations::default()),
                secrets,
                github: Mutex::new(HashMap::new()),
            }),
            tailscale_status: Box::new(|| Box::pin(tailscale::status())),
            desired: Mutex::new(desired::DesiredStore::default()),
            desired_changed: tokio::sync::watch::channel(0).0,
            desired_io: desired::DesiredIo::default(),
            machine_source: Arc::new(crate::machine::remote_client()),
            machine_poll: tokio::sync::Mutex::new(()),
            desired_refresh_gate: tokio::sync::Mutex::new(()),
            doctor_gate: tokio::sync::Mutex::new(()),
            monitoring: Mutex::new(monitoring),
        })
    }

    /// Replace the Tailscale source (tests).
    pub fn with_tailscale_source<F, Fut>(mut self, f: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Result<TailnetSnapshot, String>> + Send + 'static,
    {
        self.tailscale_status = Box::new(move || Box::pin(f()));
        self
    }

    /// Notified whenever machine data or desired-state data changes.
    pub fn desired_changes(&self) -> tokio::sync::watch::Receiver<u64> {
        self.desired_changed.subscribe()
    }

    /// Tells `desired_changes` subscribers the fleet view changed.
    pub(crate) fn view_changed(&self) {
        self.desired_changed.send_modify(|v| *v = v.wrapping_add(1));
    }

    /// Subscribe to completed settings saves. A lagged consumer can re-read the current config.
    pub fn config_saves(&self) -> tokio::sync::broadcast::Receiver<()> {
        self.state.config_saved.subscribe()
    }

    pub fn config(&self) -> AppConfig {
        self.state.config.read_locked().clone()
    }

    pub fn view(&self) -> FleetView {
        let mut view = self.observed_view();
        if view.source == DataSource::Live {
            let (at, notifications) = (view.generated_at, view.monitoring.desktop_notifications);
            self.monitoring.locked().attach(&mut view, at, notifications);
            crate::issues::attach(&mut view);
        }
        view
    }

    /// Live observations before journal attachment, or the self-contained demo snapshot.
    fn observed_view(&self) -> FleetView {
        let now = Utc::now();
        let config = self.config();
        if config.demo_mode {
            return demo::view(now);
        }
        let plan = self.plan_inputs();
        let mut view = derive_without_issues(&config, &self.state.obs.read_locked(), &plan, now, DataSource::Live);
        view.monitoring.desktop_notifications = config.desktop_notifications;
        view
    }

    pub async fn poll_tailscale(&self) {
        let result = (self.tailscale_status)().await;
        let mut obs = self.state.obs.write_locked();
        match result {
            Ok(snap) => {
                obs.tailscale = Some(Timed::new(Utc::now(), snap));
                obs.tailscale_error = None;
            }
            Err(e) => {
                tracing::warn!("tailscale status failed: {e}");
                obs.tailscale_error = Some(Timed::new(Utc::now(), e));
            }
        }
    }

    /// Whether a Tailscale status has been read since launch.
    pub fn tailnet_available(&self) -> bool {
        self.state.obs.read_locked().tailscale.is_some()
    }

    pub fn ignore_peer(&self, node_id: &str) -> Result<(), EngineError> {
        let name = self
            .state
            .obs
            .read_locked()
            .tailscale
            .as_ref()
            .and_then(|t| t.value.peers.iter().find(|p| p.node_id == node_id))
            .map(|p| p.hostname.clone())
            .unwrap_or_else(|| node_id.to_string());
        self.state.update_config(|c| {
            if !c.ignored_peers.iter().any(|i| i.tailscale_node_id == node_id) {
                c.ignored_peers.push(IgnoredPeer {
                    tailscale_node_id: node_id.to_string(),
                    name,
                    ignored_at: Utc::now(),
                });
            }
        })
    }

    pub fn unignore_peer(&self, node_id: &str) -> Result<(), EngineError> {
        self.state
            .update_config(|c| c.ignored_peers.retain(|i| i.tailscale_node_id != node_id))
    }

    pub fn set_local_api(&self, on: bool) -> Result<(), EngineError> {
        self.state.update_config(|c| c.local_api = on)
    }

    pub fn set_demo_mode(&self, on: bool) -> Result<(), EngineError> {
        self.state.update_config(|c| c.demo_mode = on)
    }
}

impl EngineState {
    fn update_config(&self, f: impl FnOnce(&mut AppConfig)) -> Result<(), EngineError> {
        let mut config = self.config.write_locked();
        let mut next = config.clone();
        f(&mut next);
        save_json(&self.config_path, &next)?;
        *config = next;
        // CLI and test engines may have no settings listeners.
        let _ = self.config_saved.send(());
        Ok(())
    }
}

fn save_json(path: &Path, value: &impl serde::Serialize) -> Result<(), EngineError> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| EngineError::Storage(e.to_string()))?;
    crate::atomic_write::atomic_write(path, &bytes).map_err(|e| EngineError::Storage(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::broadcast::error::TryRecvError;

    #[test]
    fn settings_saves_notify_after_commit_and_failed_writes_leave_the_previous_config() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let engine = Engine::load(&path, Arc::new(MemorySecrets::default())).unwrap();
        let mut saves = engine.config_saves();
        engine.set_demo_mode(true).unwrap();
        assert_eq!(saves.try_recv(), Ok(()));
        let persisted: AppConfig = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(persisted, engine.config());
        assert!(persisted.demo_mode);

        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(engine.set_demo_mode(false).is_err());
        assert_eq!(saves.try_recv(), Err(TryRecvError::Empty));
        assert_eq!(engine.config(), persisted);
    }
}

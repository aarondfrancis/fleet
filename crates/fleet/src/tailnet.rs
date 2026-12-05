//! Tailnet observations and peer identity shared by discovery, inventory matching and machine collection.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// A machine's key for a tailnet peer outside the inventory: `ts:<node id>`.
pub(crate) fn tailnet_machine_key(node_id: &str) -> String {
    format!("ts:{node_id}")
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TailnetSnapshot {
    pub self_node_id: Option<String>,
    pub local_online: Option<bool>,
    pub tailnet_name: Option<String>,
    pub peers: Vec<TailnetPeer>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TailnetPeer {
    pub node_id: String,
    pub hostname: String,
    /// MagicDNS name without the trailing dot.
    pub dns_name: Option<String>,
    /// As reported by Tailscale: `macOS`, `linux`, `windows`, `iOS`, ...
    pub os: String,
    pub ips: Vec<String>,
    pub online: bool,
    pub last_seen: Option<DateTime<Utc>>,
    pub tags: Vec<String>,
    /// SSH host keys the node publishes to the tailnet (Tailscale SSH). Used to
    /// identify peers with Tailscale SSH enabled.
    pub ssh_host_keys: Vec<String>,
    /// When the machine's key lapses and it must sign in again. Absent when key
    /// expiry is disabled for it.
    pub key_expiry: Option<DateTime<Utc>>,
}

impl TailnetPeer {
    /// Desktop/server OSes that can host GitHub runners.
    pub fn can_host_runners(&self) -> bool {
        matches!(
            self.os.to_ascii_lowercase().as_str(),
            "macos" | "linux" | "windows" | "freebsd" | "openbsd"
        )
    }

    pub fn address(&self) -> String {
        self.dns_name
            .clone()
            .or_else(|| self.ips.first().cloned())
            .unwrap_or_else(|| self.hostname.clone())
    }
}

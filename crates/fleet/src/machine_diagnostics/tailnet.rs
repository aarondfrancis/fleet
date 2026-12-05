//! Checks that keep a machine's Tailscale setup in line with the rest of the fleet.

use chrono::Duration;

use super::DiagnosticGroup::Network;
use super::DiagnosticStatus::{Info, Pass, Unknown, Warn};
use super::{Checks, Surroundings};
use crate::machine::OsFamily;

/// A key this close to lapsing needs attention whatever the machine does.
const KEY_EXPIRY_WARNING: Duration = Duration::days(30);

/// `(major, minor, patch)`.
pub(crate) type TailscaleVersion = (u64, u64, u64);

/// The release in a version such as `1.90.4-t1a2b3c4d5-g6f7e8d9c0`.
pub(crate) fn tailscale_version(text: &str) -> Option<TailscaleVersion> {
    crate::runner_version::parse(text.split('-').next()?)
}

/// Whether this installation can update itself.
enum SelfUpdate {
    Supported,
    AppStore,
    PackageManager,
    Unknown,
}

impl Checks<'_> {
    pub(super) fn tailscale_version(&mut self, newest: Option<TailscaleVersion>) {
        let version = self.get("tailscale_version");
        let (status, detail) = match (version, version.and_then(tailscale_version).zip(newest)) {
            (None, _) => (Unknown, "The local Tailscale daemon did not report a version.".into()),
            (Some(_), None) => (Info, "Version reported by the local Tailscale daemon.".into()),
            (Some(_), Some((have, newest))) => {
                let newest_text = format!("{}.{}.{}", newest.0, newest.1, newest.2);
                if (have.0, have.1) < (newest.0, newest.1) {
                    (
                        Warn,
                        format!(
                            "Behind {newest_text}, the newest version on an inspected machine. Upgrade it so every machine runs the same release."
                        ),
                    )
                } else if have < newest {
                    (
                        Pass,
                        format!("A patch release behind {newest_text}, the newest version on an inspected machine."),
                    )
                } else {
                    (Pass, "The newest version on an inspected machine.".into())
                }
            }
        };
        self.add(
            "tailscale-version",
            Network,
            "Tailscale version",
            status,
            version.unwrap_or("Unknown"),
            detail,
        );
    }

    /// `runs_runners`: the machine is an inventory host, so it has to stay reachable unattended.
    pub(super) fn tailnet(&mut self, runs_runners: bool, surroundings: &Surroundings<'_>) {
        self.key_expiry(runs_runners, surroundings);
        self.subnet_routes();
        self.auto_update();
    }

    fn key_expiry(&mut self, runs_runners: bool, surroundings: &Surroundings<'_>) {
        let (status, value, detail) = match surroundings.peer.map(|p| p.key_expiry) {
            None => (
                Unknown,
                "Unknown".to_string(),
                "This machine isn't matched to a tailnet machine, so its key expiry can't be read.",
            ),
            Some(None) => (
                Pass,
                "Disabled".to_string(),
                "The machine's key doesn't expire, so it stays on the tailnet without anyone signing in again.",
            ),
            Some(Some(at)) if at <= surroundings.now => (
                Warn,
                "Expired".to_string(),
                "The machine's key has expired. Sign it in to Tailscale again, then disable key expiry for it in the admin console.",
            ),
            Some(Some(at)) if at - surroundings.now <= KEY_EXPIRY_WARNING => (
                Warn,
                format!("Expires in {} days", (at - surroundings.now).num_days()),
                "The machine leaves the tailnet when its key expires. Sign it in again, or disable key expiry for it in the admin console.",
            ),
            Some(Some(at)) if runs_runners => (
                Warn,
                format!("Expires {}", at.format("%Y-%m-%d")),
                "A runner machine leaves the tailnet when its key expires, until someone signs it in again. Disable key expiry for it in the admin console.",
            ),
            Some(Some(at)) => (
                Info,
                format!("Expires {}", at.format("%Y-%m-%d")),
                "The machine has to sign in to Tailscale again by then.",
            ),
        };
        self.add(
            "tailscale-key-expiry",
            Network,
            "Tailscale key expiry",
            status,
            &value,
            detail.into(),
        );
    }

    fn subnet_routes(&mut self) {
        let accepts = self.get("tailscale_accept_routes");
        let lan = self.get("lan_route_interface");
        let through_tailscale = lan.is_some_and(|interface| match self.report.os {
            OsFamily::Windows => interface.eq_ignore_ascii_case("Tailscale"),
            OsFamily::Linux => interface.starts_with("tailscale"),
            // Every tunnel on macOS is a utun, so only blame Tailscale when it accepts routes.
            OsFamily::Macos => interface.starts_with("utun") && accepts == Some("true"),
            OsFamily::Other => false,
        });
        let (status, value, detail) = match (through_tailscale, accepts) {
            (true, _) => (
                Warn,
                "Local network goes through Tailscale",
                format!(
                    "The route to this machine's own gateway leaves through {}: an accepted subnet route covers its local network, so traffic to its neighbours detours through the subnet router. Turn it off with `tailscale set --accept-routes=false`.",
                    lan.unwrap_or("Tailscale")
                ),
            ),
            (false, Some("false")) => (
                Pass,
                "Not accepted",
                "This machine ignores the subnet routes other machines advertise.".into(),
            ),
            (false, Some("true")) if lan.is_some() => (
                Info,
                "Accepted",
                "This machine uses the subnet routes other machines advertise. Its own local network is still reached directly.".into(),
            ),
            (false, Some("true")) => (
                Info,
                "Accepted",
                "This machine uses the subnet routes other machines advertise. Whether one covers its own local network could not be read.".into(),
            ),
            (false, _) => (
                Unknown,
                "Unknown",
                "The local RouteAll preference could not be read.".into(),
            ),
        };
        self.add("tailscale-routes", Network, "Subnet routes", status, value, detail);
    }

    fn auto_update(&mut self) {
        let support = match (self.report.os, self.get("tailscale_install")) {
            (OsFamily::Windows, _) | (OsFamily::Macos, Some("mac-standalone")) => SelfUpdate::Supported,
            (OsFamily::Macos, Some("mac-app-store")) => SelfUpdate::AppStore,
            (OsFamily::Macos, Some("cli-daemon" | "cli")) => SelfUpdate::PackageManager,
            (OsFamily::Linux, _) => {
                let like = self.get("os_like").unwrap_or_default();
                let is = |names: &[&str]| like.split_whitespace().any(|id| names.contains(&id));
                if is(&["debian", "ubuntu", "fedora", "rhel", "centos", "alpine"]) {
                    SelfUpdate::Supported
                } else if is(&["arch", "nixos"]) {
                    SelfUpdate::PackageManager
                } else {
                    SelfUpdate::Unknown
                }
            }
            (OsFamily::Macos | OsFamily::Other, _) => SelfUpdate::Unknown,
        };
        let (status, value, detail) = match (support, self.get("tailscale_auto_update")) {
            (SelfUpdate::AppStore, _) => (
                Info,
                "Managed by the App Store",
                "The Mac App Store updates this installation; Tailscale's own setting doesn't apply.",
            ),
            (SelfUpdate::PackageManager, _) => (
                Info,
                "Not supported",
                "This installation can't update itself. Upgrade it with the package manager that installed it.",
            ),
            (SelfUpdate::Supported | SelfUpdate::Unknown, Some("true")) => {
                (Pass, "On", "Tailscale installs its own updates on this machine.")
            }
            (SelfUpdate::Supported, Some("false" | "null")) => (
                Warn,
                "Off",
                "This machine stays on its current Tailscale version until someone upgrades it. Turn updates on with `tailscale set --auto-update`.",
            ),
            (SelfUpdate::Unknown, Some("false" | "null")) => (
                Info,
                "Off",
                "Tailscale doesn't install its own updates here. Whether this installation can is not known.",
            ),
            (SelfUpdate::Supported | SelfUpdate::Unknown, _) => {
                (Unknown, "Unknown", "The local AutoUpdate preference could not be read.")
            }
        };
        self.add(
            "tailscale-auto-update",
            Network,
            "Tailscale auto-update",
            status,
            value,
            detail.into(),
        );
    }
}

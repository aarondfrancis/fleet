//! Demo dataset. Built as raw config + observations and passed through the
//! same `derive` as live data, so demo mode exercises the real pipeline.
//! Everything here is fictional (`acme-demo`, `*.demo.ts.net`); the view
//! is marked `DataSource::Demo` and the UI labels it as demo data.

use crate::desired::model::LocalRunner;
use crate::machine::{DiskStats, MachineReport, MachineTarget, OsFamily};
use chrono::{DateTime, Duration, Utc};

use crate::model::*;

const ORG: &str = "acme-demo";

/// Build the desktop and browser demo from the same observations and desired state.
pub fn view(now: DateTime<Utc>) -> FleetView {
    let (config, observations) = dataset(now);
    crate::derive::derive(
        &config,
        &observations,
        &crate::demo_desired::plan_inputs(now),
        now,
        DataSource::Demo,
    )
}

pub fn dataset(now: DateTime<Utc>) -> (AppConfig, Observations) {
    let ago = |s: i64| now - Duration::seconds(s);
    let added = now - Duration::days(12);

    let config = AppConfig {
        desktop_notifications: false,
        orgs: vec![OrgConfig {
            login: ORG.into(),
            api_base: default_api_base(),
            repo_scope: RepoScope::Recent { max_repos: 20 },
            added_at: added,
            auth: OrgAuth::GhCli,
        }],
        ignored_peers: vec![IgnoredPeer {
            tailscale_node_id: "nNas".into(),
            name: "home-nas".into(),
            ignored_at: now - Duration::days(3),
        }],
        demo_mode: true,
        local_api: true,
        inventory_path: None,
        machine_preferences: Default::default(),
    };

    let mut mini_peer = peer("nMini", "mac-mini-02", "macOS", true, None);
    mini_peer.key_expiry = Some(now + Duration::days(12) + Duration::hours(1));

    let peers = vec![
        peer("nStudio", "studio", "macOS", true, None),
        mini_peer,
        peer("nLinux", "build-linux-01", "linux", true, None),
        peer("nWin", "win-builder", "windows", false, Some(ago(3 * 3600))),
        peer("nNew", "mac-mini-03", "macOS", true, None),
        peer("nMini4", "mac-mini-04", "macOS", true, None),
        peer("nNuc", "ubuntu-nuc", "linux", true, None),
        peer("nWinGui", "win-gui-box", "windows", true, None),
        peer("nSpare", "spare-ubuntu", "linux", true, None),
        peer("nLaptop", "dev-laptop", "macOS", true, None),
        peer("nNas", "home-nas", "linux", true, None),
        peer("nPhone", "iphone", "iOS", true, None),
    ];

    let gh_runners = vec![
        gh(
            101,
            "studio-1",
            true,
            &[
                "self-hosted",
                "macOS",
                "ARM64",
                "fleet",
                "macos-build",
                "xcode",
                "macos-e2e",
            ],
        ),
        gh(
            102,
            "studio-2",
            false,
            &["self-hosted", "macOS", "ARM64", "fleet", "macos-build", "xcode"],
        ),
        gh(
            201,
            "mini-02",
            true,
            &["self-hosted", "macOS", "ARM64", "fleet", "old-label"],
        ),
        gh(
            301,
            "linux-01-a",
            false,
            &["self-hosted", "Linux", "X64", "fleet", "linux-build", "ubuntu"],
        ),
        gh(302, "linux-01-b", false, &["self-hosted", "Linux", "X64", "fleet"]),
        offline(GhRunner {
            version: Some("2.328.0".into()),
            ..gh(
                401,
                "win-builder",
                false,
                &[
                    "self-hosted",
                    "Windows",
                    "X64",
                    "fleet",
                    "windows-build",
                    "windows-release",
                ],
            )
        }),
        gh(501, "cloud-gpu-1", false, &["self-hosted", "Linux", "X64", "gpu"]),
        gh(
            601,
            "mini-04-a",
            false,
            &["self-hosted", "macOS", "ARM64", "fleet", "old-macos"],
        ),
        gh(
            602,
            "ubuntu-nuc-1",
            true,
            &["self-hosted", "Linux", "X64", "fleet", "linux-build", "ubuntu"],
        ),
        gh(
            603,
            "ubuntu-nuc-2",
            false,
            &["self-hosted", "Linux", "X64", "fleet", "linux-build", "ubuntu"],
        ),
        gh(
            701,
            "win-gui-1",
            true,
            &["self-hosted", "Windows", "X64", "fleet", "windows-build", "windows-gui"],
        ),
    ];

    let jobs = vec![
        job(
            9001,
            101,
            "build (macOS)",
            "Release",
            "acme-demo/desktop",
            "in_progress",
            &["self-hosted", "macOS", "macos-e2e"],
            Some(ago(17 * 60 + 12)),
            ago(18 * 60),
        ),
        job(
            9002,
            201,
            "test-unit",
            "CI",
            "acme-demo/web",
            "in_progress",
            &["self-hosted", "macOS"],
            Some(ago(3 * 60 + 5)),
            ago(4 * 60),
        ),
        job(
            9006,
            602,
            "test-rust",
            "CI",
            "acme-demo/core",
            "in_progress",
            &["self-hosted", "Linux", "ubuntu"],
            Some(ago(6 * 60 + 40)),
            ago(7 * 60),
        ),
        job(
            9007,
            701,
            "e2e (Windows)",
            "Release",
            "acme-demo/desktop",
            "in_progress",
            &["self-hosted", "Windows", "windows-gui"],
            Some(ago(9 * 60 + 18)),
            ago(10 * 60),
        ),
        job(
            9003,
            0,
            "ui-tests",
            "CI",
            "acme-demo/desktop",
            "queued",
            &["self-hosted", "macOS", "macos-e2e"],
            None,
            ago(2 * 60 + 30),
        ),
        job(
            9008,
            0,
            "package-windows",
            "Release",
            "acme-demo/desktop",
            "queued",
            &["self-hosted", "Windows", "windows-release"],
            None,
            ago(14 * 60),
        ),
        job(
            9004,
            0,
            "train-small",
            "Nightly",
            "acme-demo/ml",
            "queued",
            &["self-hosted", "gpu", "a100"],
            None,
            ago(26 * 60),
        ),
        job(
            9005,
            0,
            "lint",
            "CI",
            "acme-demo/web",
            "queued",
            &["ubuntu-latest"],
            None,
            ago(20),
        ),
    ];

    let mut obs = Observations {
        tailscale: Some(Timed::new(
            ago(4),
            TailnetSnapshot {
                self_node_id: Some("nThisMac".into()),
                local_online: Some(true),
                tailnet_name: Some("demo.ts.net".into()),
                peers,
            },
        )),
        runner_releases: Some(Timed::new(
            ago(1800),
            [("2.329.0", 12), ("2.328.0", 45)]
                .map(|(version, days)| crate::runner_version::RunnerRelease {
                    version: version.into(),
                    published_at: now - Duration::days(days),
                })
                .to_vec(),
        )),
        ..Default::default()
    };
    obs.github.insert(
        ORG.into(),
        OrgObservation {
            runners: Some(Timed::new(ago(9), gh_runners)),
            jobs: Some(Timed::new(
                ago(21),
                JobScan {
                    repos_scanned: vec![
                        "desktop".into(),
                        "core".into(),
                        "web".into(),
                        "ml".into(),
                        "infra".into(),
                    ],
                    truncated: false,
                    jobs,
                },
            )),
            error: None,
            jobs_error: None,
            rate_limit: Some(RateLimit {
                limit: 5000,
                remaining: 4712,
                resets_at: Some(now + Duration::minutes(38)),
            }),
            missing_token: false,
        },
    );

    let inventory = crate::demo_desired::inventory();
    let snapshot = crate::demo_desired::snapshot();
    for (id, os, cpu, memory, disk, age, error) in [
        ("studio", OsFamily::Macos, 38.5, (64, 21), (994, 312), 6, None),
        ("mac-mini-02", OsFamily::Macos, 71.0, (16, 3), (245, 14), 4, None),
        ("mac-mini-04", OsFamily::Macos, 14.0, (32, 22), (494, 286), 8, None),
        ("ubuntu-nuc", OsFamily::Linux, 46.0, (64, 38), (950, 610), 5, None),
        ("win-gui-box", OsFamily::Windows, 52.0, (32, 16), (512, 240), 7, None),
        (
            "build-linux-01",
            OsFamily::Linux,
            12.0,
            (128, 96),
            (1800, 1250),
            360,
            Some("SSH connection timed out."),
        ),
        (
            "win-builder",
            OsFamily::Windows,
            4.0,
            (32, 22),
            (512, 140),
            10800,
            Some("Host unreachable."),
        ),
    ] {
        let host = inventory.find_host(id).expect("demo host exists");
        let mut runners = std::collections::BTreeMap::new();
        for r in &host.runners {
            if let Some(local) = snapshot.local.get(&r.name) {
                runners.insert(r.name.clone(), local.clone());
            } else if id == "win-builder" {
                runners.insert(
                    r.name.clone(),
                    LocalRunner::new(&r.name, &host.runner_path(r), true, "running", Some("2.328.0")),
                );
            }
            if let Some(old) = &r.replaces
                && let Some(local) = snapshot.local.get(&old.name)
            {
                runners.insert(old.name.clone(), local.clone());
            }
        }
        let mut machine_report = report(os, cpu, memory, disk, runners);
        if id == "mac-mini-02" {
            machine_report.diagnostics.insert("ac_sleep".into(), "15".into());
            machine_report
                .diagnostics
                .insert("tailscale_version".into(), "1.88.4".into());
        }
        if id == "win-gui-box" {
            machine_report.os_version = Some("Windows 11 Pro".into());
        }
        obs.machines.insert(
            inventory_machine_key(id),
            MachineObservation {
                target: MachineTarget::Inventory(host.clone()),
                report: Some(Timed::new(ago(age), machine_report)),
                last_error: error.map(|message| Timed::new(ago(5), message.into())),
            },
        );
    }
    obs.machines.insert(
        inventory_machine_key("mac-mini-03"),
        MachineObservation {
            target: MachineTarget::Inventory(inventory.find_host("mac-mini-03").expect("demo host").clone()),
            report: None,
            last_error: Some(Timed::new(
                ago(5),
                "SSH permission denied. Check the host's SSH login and tailnet access.".into(),
            )),
        },
    );
    (config, obs)
}

fn peer(id: &str, host: &str, os: &str, online: bool, last_seen: Option<DateTime<Utc>>) -> TailnetPeer {
    TailnetPeer {
        node_id: id.into(),
        hostname: host.into(),
        dns_name: Some(format!("{host}.demo.ts.net")),
        os: os.into(),
        ips: vec!["100.64.0.0".into()],
        online,
        last_seen,
        tags: vec![],
        ssh_host_keys: if os == "linux" {
            vec!["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoHostKeyForPreviewOnly".into()]
        } else {
            vec![]
        },
        key_expiry: None,
    }
}

fn gh(id: u64, name: &str, busy: bool, labels: &[&str]) -> GhRunner {
    GhRunner {
        id,
        name: name.into(),
        os: if labels.contains(&"macOS") {
            "macOS".into()
        } else if labels.contains(&"Windows") {
            "Windows".into()
        } else {
            "Linux".into()
        },
        status: "online".into(),
        busy,
        labels: labels.iter().map(ToString::to_string).collect(),
        ephemeral: Some(false),
        version: Some("2.329.0".into()),
        runner_group_id: Some(1),
    }
}

fn offline(mut r: GhRunner) -> GhRunner {
    r.status = "offline".into();
    r
}

#[expect(
    clippy::too_many_arguments,
    reason = "demo fixture builder; a struct would only rename the arguments"
)]
fn job(
    id: u64,
    runner: u64,
    name: &str,
    workflow: &str,
    repo: &str,
    status: &str,
    labels: &[&str],
    started: Option<DateTime<Utc>>,
    created: DateTime<Utc>,
) -> GhJob {
    GhJob {
        id,
        run_id: id * 10,
        repo: repo.into(),
        name: name.into(),
        workflow_name: Some(workflow.into()),
        status: status.into(),
        labels: labels.iter().map(ToString::to_string).collect(),
        runner_id: (runner != 0).then_some(runner),
        runner_name: None,
        created_at: Some(created),
        started_at: started,
        html_url: Some(format!("https://github.com/{repo}/actions/runs/{}/job/{id}", id * 10)),
        head_branch: Some("main".into()),
    }
}

fn report(
    os: OsFamily,
    cpu: f32,
    mem_gb: (u64, u64),
    disk_gb: (u64, u64),
    runners: std::collections::BTreeMap<String, LocalRunner>,
) -> MachineReport {
    const GB: u64 = 1_000_000_000;
    MachineReport {
        os,
        os_version: Some(match os {
            OsFamily::Macos => "macOS 15.6".into(),
            OsFamily::Linux => "Ubuntu 24.04".into(),
            OsFamily::Windows => "Windows Server 2022".into(),
            OsFamily::Other => "Unknown".into(),
        }),
        uptime_secs: Some(9 * 86400 + 4 * 3600),
        boot_id: Some("demo-boot-session".into()),
        cpu_percent: Some(cpu),
        logical_cores: Some(12),
        load_average: Some([f64::from(cpu) / 10.0, f64::from(cpu) / 12.0, f64::from(cpu) / 14.0]),
        memory_total_bytes: Some(mem_gb.0 * GB),
        memory_available_bytes: Some(mem_gb.1 * GB),
        disks: vec![DiskStats {
            mount_point: if os == OsFamily::Windows {
                "C:\\".into()
            } else {
                "/".into()
            },
            total_bytes: disk_gb.0 * GB,
            available_bytes: disk_gb.1 * GB,
        }],
        runners,
        warnings: vec![],
        diagnostics: [
            ("identity", "ci"),
            ("architecture", if os == OsFamily::Macos { "arm64" } else { "x64" }),
            (
                "tailscale_cli",
                if os == OsFamily::Windows {
                    "C:\\Program Files\\Tailscale\\tailscale.exe"
                } else {
                    "/usr/local/bin/tailscale"
                },
            ),
            (
                "tailscale_install",
                if os == OsFamily::Windows {
                    "windows"
                } else {
                    "cli-daemon"
                },
            ),
            ("tailscale_version", "1.90.0"),
            ("tailscale_backend", "Running"),
            ("tailscale_ssh", if os == OsFamily::Windows { "false" } else { "true" }),
            ("tailscale_unattended", "true"),
            ("tailscale_accept_routes", "false"),
            ("tailscale_auto_update", "true"),
            ("os_like", "ubuntu debian"),
            (
                "lan_route_interface",
                if os == OsFamily::Windows { "Ethernet" } else { "en0" },
            ),
            ("time_service", "Running"),
            ("time_startup", "Auto"),
            ("time_leap", "0"),
            ("time_source", "time.windows.com,0x9"),
            ("time_synced", "yes"),
            ("time_offset", "0.0042s"),
            (
                "tailscale_startup",
                if os == OsFamily::Windows { "Auto" } else { "enabled" },
            ),
            ("ac_sleep", "0"),
            ("ac_displaysleep", "10"),
            ("ac_autorestart", "1"),
            ("ac_womp", "1"),
            ("console_user", "ci"),
            ("target_sleep", "masked"),
            ("idle_action", "ignore"),
            ("ac_hibernate", "0"),
            ("ac_lid", "0"),
            ("ac_standby_network", "2"),
        ]
        .into_iter()
        .map(|(k, v)| (k.into(), v.into()))
        .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_fixture_matches_the_desktop_demo() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/fixtures/demo-fleet.json")).unwrap();
        let at = serde_json::from_value(fixture["generatedAt"].clone()).unwrap();
        assert_eq!(
            serde_json::to_value(view(at)).unwrap(),
            fixture,
            "Regenerate src/fixtures/demo-fleet.json with the demo_json example."
        );
    }
}

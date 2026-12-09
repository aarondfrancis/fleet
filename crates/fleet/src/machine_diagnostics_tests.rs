use super::*;
use crate::desired::model::SshTransport;
use crate::machine::{DiscoveredMachine, MachineTarget, parse_inspection};
use chrono::Duration;

/// A machine whose reported OS is accepted as is.
fn any_os() -> MachineTarget {
    MachineTarget::Discovered(DiscoveredMachine {
        id: "ts:test".into(),
        address: "test".into(),
        os: OsFamily::Other,
        ssh_transport: SshTransport::Openssh,
    })
}

fn report(os: &str, facts: &[(&str, &str)]) -> MachineReport {
    let mut report = parse_inspection(&any_os(), &format!("RFM\tos\t{os}\nRFM_END\nRFM_RUNNERS\n")).unwrap();
    report.diagnostics = facts.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    report
}

fn now() -> DateTime<Utc> {
    "2026-06-01T00:00:00Z".parse().unwrap()
}

/// A machine checked by itself: no tailnet entry and no other machine to compare with.
fn evaluate(report: &MachineReport, host: Option<&Host>) -> Vec<MachineDiagnostic> {
    super::evaluate(
        report,
        host,
        &Surroundings {
            peer: None,
            newest_tailscale: None,
            now: now(),
        },
    )
}

fn found(checks: &[MachineDiagnostic], id: &str) -> (DiagnosticStatus, String) {
    let check = check(checks, id);
    (check.status, check.value.clone())
}

fn check<'a>(checks: &'a [MachineDiagnostic], id: &str) -> &'a MachineDiagnostic {
    checks.iter().find(|c| c.id == id).unwrap()
}

#[test]
fn sleep_ssh_and_startup_distinguish_unknown_disabled_and_unsupported() {
    let mac = evaluate(
        &report(
            "macos",
            &[
                ("tailscale_install", "mac-app-store"),
                ("tailscale_ssh", "false"),
                ("ac_sleep", "0"),
            ],
        ),
        None,
    );
    assert_eq!(
        (
            check(&mac, "tailscale-ssh").status,
            check(&mac, "tailscale-ssh").value.as_str()
        ),
        (DiagnosticStatus::Info, "Not supported")
    );
    assert_eq!(check(&mac, "power-sleep").status, DiagnosticStatus::Pass);
    let unknown = evaluate(&report("macos", &[("ac_sleep", "oops")]), None);
    for id in ["tailscale-install", "tailscale-ssh", "power-sleep"] {
        assert_eq!(check(&unknown, id).status, DiagnosticStatus::Unknown);
    }
    let windows = evaluate(
        &report(
            "windows",
            &[
                ("tailscale_unattended", "false"),
                ("ac_sleep", "900"),
                ("ac_displaysleep", "60"),
            ],
        ),
        None,
    );
    assert_eq!(check(&windows, "tailscale-ssh").value, "Not supported");
    assert_eq!(check(&windows, "tailscale-unattended").status, DiagnosticStatus::Warn);
    assert_eq!(check(&windows, "power-sleep").status, DiagnosticStatus::Warn);
    assert_eq!(check(&windows, "power-displaysleep").status, DiagnosticStatus::Info);
}

#[test]
fn unmasked_linux_targets_do_not_claim_the_machine_will_sleep() {
    let linux = evaluate(
        &report("linux", &[("target_sleep", "static"), ("idle_action", "ignore")]),
        None,
    );
    assert_eq!(check(&linux, "power-sleep").status, DiagnosticStatus::Unknown);
    assert_eq!(check(&linux, "power-idle").status, DiagnosticStatus::Pass);
    let masked = evaluate(
        &report("linux", &[("target_sleep", "masked"), ("idle_action", "suspend")]),
        None,
    );
    assert_eq!(check(&masked, "power-sleep").status, DiagnosticStatus::Pass);
    assert_eq!(check(&masked, "power-idle").status, DiagnosticStatus::Info);
}

#[test]
fn runner_checks_use_actual_services_and_exclude_decommissioned_runners() {
    let inventory = crate::demo_desired::inventory();
    let mut host = inventory.find_host("mac-mini-02").unwrap().clone();
    let mut report = report("macos", &[]);
    report.runners.insert(
        host.runners[0].name.clone(),
        crate::desired::model::LocalRunner::new(&host.runners[0].name, "/runners/a", true, "inactive", Some("2.329.0")),
    );
    let checks = evaluate(&report, Some(&host));
    assert_eq!(
        check(&checks, &format!("runner:{}", host.runners[0].name)).status,
        DiagnosticStatus::Warn
    );
    host.runners[0].decommission = true;
    assert!(
        evaluate(&report, Some(&host))
            .iter()
            .all(|c| c.group != DiagnosticGroup::Runners)
    );
    assert!(
        evaluate(&report, None)
            .iter()
            .all(|c| c.group != DiagnosticGroup::Runners)
    );
}

#[test]
fn incomplete_diagnostics_do_not_replace_unknown_with_partial_success() {
    for (end, expected) in [("", false), ("RFM\tdiag:complete\t1\n", true)] {
        let report = parse_inspection(
            &any_os(),
            &format!("RFM\tos\tlinux\nRFM_END\nRFM\tdiag:tailscale_ssh\ttrue\n{end}RFM_RUNNERS\n"),
        )
        .unwrap();
        assert_eq!(report.diagnostics.contains_key("tailscale_ssh"), expected);
    }
}

#[cfg(unix)]
#[test]
fn posix_collection_reads_fake_macos_and_linux_without_emitting_private_preferences() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let fake = r#"#!/bin/sh
case "${0##*/}" in
  uname) if [ "$1" = -s ]; then printf '%s\n' "$TEST_OS"; else echo arm64; fi ;;
  id) echo builder ;;
  pgrep) exit 0 ;;
  stat) echo builder ;;
  pmset) printf 'Battery Power:\n sleep 5\nAC Power:\n sleep 0\n displaysleep 10\n autorestart 1\n womp 0\n' ;;
  systemctl) case "$2" in tailscaled.service) echo enabled ;; *) echo masked ;; esac ;;
  systemd-analyze) printf '[Login]\nIdleAction=ignore\n# override\nIdleAction=suspend\n' ;;
  tailscale) if [ "$1" = debug ]; then
    printf '{\n  "RouteAll": true,\n  "RunSSH": true,\n  "AutoUpdate": {\n    "Check": true,\n    "Apply": null\n  },\n  "Persist": {"PrivateNodeKey": "DO_NOT_EXPORT"}\n}\n'
  else
    printf '{\n  "Version": "1.90.0",\n  "BackendState": "Running"\n}\n'
  fi ;;
  sntp) echo '+0.052063 +/- 0.029745 time.apple.com 203.0.113.1' ;;
  route) printf '   route to: %s\n    gateway: 192.0.2.1\n  interface: en0\n' "$3" ;;
  ip) if [ "$3" = show ]; then
    echo 'default via 192.0.2.1 dev eth0 proto dhcp src 192.0.2.10 metric 600'
  else
    echo '192.0.2.1 dev tailscale0 table 52 src 100.64.0.9 uid 1000'
  fi ;;
  timedatectl) if [ "$1" = show ]; then
    echo yes
  else
    printf '       Server: 203.0.113.1 (ntp.example)\n       Offset: -5.880ms\n        Delay: 40.244ms\n'
  fi ;;
  chronyc) if [ -n "$TEST_CHRONY" ]; then
    printf 'Reference ID    : CB007101 (203.0.113.1)\nSystem time     : 0.000753125 seconds fast of NTP time\n'
  fi ;;
esac
"#;
    for name in [
        "uname",
        "id",
        "pgrep",
        "stat",
        "pmset",
        "systemctl",
        "systemd-analyze",
        "tailscale",
        "sntp",
        "route",
        "ip",
        "timedatectl",
        "chronyc",
    ] {
        let path = dir.path().join(name);
        std::fs::write(&path, fake).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    for (os, chrony) in [("Darwin", ""), ("Linux", ""), ("Linux", "1")] {
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(include_str!("../scripts/machine-diagnostics.sh"))
            .env("PATH", format!("{}:/usr/bin:/bin", dir.path().display()))
            .env("TEST_OS", os)
            .env("TEST_CHRONY", chrony)
            .output()
            .unwrap();
        assert!(output.status.success());
        let output = String::from_utf8(output.stdout).unwrap();
        assert!(!output.contains("DO_NOT_EXPORT"));
        let report = parse_inspection(&any_os(), &format!("RFM\tos\tother\nRFM_END\n{output}RFM_RUNNERS\n")).unwrap();
        assert_eq!(report.diagnostics["tailscale_ssh"], "true");
        assert_eq!(report.diagnostics["tailscale_version"], "1.90.0");
        assert_eq!(report.diagnostics["identity"], "builder");
        assert_eq!(report.diagnostics["tailscale_accept_routes"], "true");
        assert_eq!(report.diagnostics["tailscale_auto_update"], "null");
        if os == "Darwin" {
            assert_eq!(report.diagnostics["ac_sleep"], "0");
            assert_eq!(report.diagnostics["battery_sleep"], "5");
            assert_eq!(report.diagnostics["lan_route_interface"], "en0");
            assert_eq!(report.diagnostics["time_offset"], "+0.052063s");
        } else {
            assert_eq!(report.diagnostics["target_sleep"], "masked");
            assert_eq!(report.diagnostics["idle_action"], "suspend");
            assert_eq!(report.diagnostics["lan_route_interface"], "tailscale0");
            assert_eq!(report.diagnostics["time_synced"], "yes");
            let offset = if chrony.is_empty() { "-5.880ms" } else { "0.000753125s" };
            assert_eq!(report.diagnostics["time_offset"], offset);
        }
    }
}

#[cfg(unix)]
#[test]
fn a_stalled_diagnostic_does_not_hold_up_the_health_report() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    // `id` is the first diagnostic. Its child keeps running after the diagnostics are cut off.
    let id = dir.path().join("id");
    std::fs::write(&id, "#!/bin/sh\nsleep 10\n").unwrap();
    std::fs::set_permissions(&id, std::fs::Permissions::from_mode(0o755)).unwrap();
    let started = std::time::Instant::now();
    let output = std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg(crate::machine::inspection_script_with_diagnostics_timeout(&any_os(), 1))
        .env(
            "PATH",
            format!("{}:/usr/sbin:/usr/bin:/sbin:/bin", dir.path().display()),
        )
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(
        started.elapsed() < std::time::Duration::from_secs(6),
        "took {:?}",
        started.elapsed()
    );
    let report = parse_inspection(&any_os(), &String::from_utf8(output.stdout).unwrap()).unwrap();
    assert!(report.diagnostics.is_empty());
}

#[test]
fn tailscale_version_warns_from_a_minor_release_behind_the_fleet() {
    for (version, newest, expected) in [
        (
            "1.104.2-t0a1b2c3d4-g5e6f7a8b9",
            Some((1, 106, 1)),
            DiagnosticStatus::Warn,
        ),
        ("1.104.2", Some((1, 104, 7)), DiagnosticStatus::Pass),
        ("1.104.7", Some((1, 104, 7)), DiagnosticStatus::Pass),
        ("1.104.7", None, DiagnosticStatus::Info),
        ("unstable", Some((1, 104, 7)), DiagnosticStatus::Info),
    ] {
        let checks = super::evaluate(
            &report("linux", &[("tailscale_version", version)]),
            None,
            &Surroundings {
                peer: None,
                newest_tailscale: newest,
                now: now(),
            },
        );
        assert_eq!(
            found(&checks, "tailscale-version"),
            (expected, version.to_string()),
            "{version} against {newest:?}"
        );
    }
    assert_eq!(tailscale_version("1.104.2-t0a1b2c3d4-g5e6f7a8b9"), Some((1, 104, 2)));
}

#[test]
fn key_expiry_matters_sooner_on_a_machine_that_runs_runners() {
    let host = crate::demo_desired::inventory()
        .find_host("mac-mini-02")
        .unwrap()
        .clone();
    let peer = |key_expiry| TailnetPeer {
        node_id: "nTest".into(),
        hostname: "test".into(),
        dns_name: None,
        os: "linux".into(),
        ips: vec![],
        online: true,
        last_seen: None,
        tags: vec![],
        ssh_host_keys: vec![],
        key_expiry,
    };
    let key_expiry = |key_expiry, host| {
        let peer = peer(key_expiry);
        let checks = super::evaluate(
            &report("linux", &[]),
            host,
            &Surroundings {
                peer: Some(&peer),
                newest_tailscale: None,
                now: now(),
            },
        );
        found(&checks, "tailscale-key-expiry")
    };
    assert_eq!(
        key_expiry(None, Some(&host)),
        (DiagnosticStatus::Pass, "Disabled".into())
    );
    assert_eq!(
        key_expiry(Some(now() - Duration::hours(1)), None),
        (DiagnosticStatus::Warn, "Expired".into())
    );
    assert_eq!(
        key_expiry(Some(now() + Duration::days(12) + Duration::hours(1)), None),
        (DiagnosticStatus::Warn, "Expires in 12 days".into())
    );
    let later = Some(now() + Duration::days(170));
    assert_eq!(
        key_expiry(later, Some(&host)),
        (DiagnosticStatus::Warn, "Expires 2026-11-18".into())
    );
    assert_eq!(
        key_expiry(later, None),
        (DiagnosticStatus::Info, "Expires 2026-11-18".into())
    );
    assert_eq!(
        found(&evaluate(&report("linux", &[]), None), "tailscale-key-expiry"),
        (DiagnosticStatus::Unknown, "Unknown".into())
    );
}

#[test]
fn an_accepted_route_over_the_local_network_is_a_warning() {
    let routes = |os, facts: &[(&str, &str)]| found(&evaluate(&report(os, facts), None), "tailscale-routes");
    let through = (
        DiagnosticStatus::Warn,
        "Local network goes through Tailscale".to_string(),
    );
    assert_eq!(
        routes(
            "windows",
            &[
                ("tailscale_accept_routes", "true"),
                ("lan_route_interface", "Tailscale")
            ]
        ),
        through
    );
    assert_eq!(
        routes(
            "linux",
            &[
                ("tailscale_accept_routes", "true"),
                ("lan_route_interface", "tailscale0")
            ]
        ),
        through
    );
    assert_eq!(
        routes(
            "macos",
            &[("tailscale_accept_routes", "true"), ("lan_route_interface", "utun4")]
        ),
        through
    );
    // Another VPN's tunnel on a Mac that accepts no routes.
    assert_eq!(
        routes(
            "macos",
            &[("tailscale_accept_routes", "false"), ("lan_route_interface", "utun4")]
        ),
        (DiagnosticStatus::Pass, "Not accepted".into())
    );
    assert_eq!(
        routes(
            "windows",
            &[("tailscale_accept_routes", "true"), ("lan_route_interface", "Wi-Fi")]
        ),
        (DiagnosticStatus::Info, "Accepted".into())
    );
    assert_eq!(routes("linux", &[]), (DiagnosticStatus::Unknown, "Unknown".into()));
}

#[test]
fn auto_update_is_expected_only_where_the_installation_can_update_itself() {
    let auto_update = |os, facts: &[(&str, &str)]| found(&evaluate(&report(os, facts), None), "tailscale-auto-update");
    let off = (DiagnosticStatus::Warn, "Off".to_string());
    assert_eq!(auto_update("windows", &[("tailscale_auto_update", "false")]), off);
    assert_eq!(
        auto_update(
            "linux",
            &[("os_like", "ubuntu debian"), ("tailscale_auto_update", "null")]
        ),
        off
    );
    assert_eq!(
        auto_update(
            "linux",
            &[("os_like", "ubuntu debian"), ("tailscale_auto_update", "true")]
        ),
        (DiagnosticStatus::Pass, "On".into())
    );
    let unsupported = (DiagnosticStatus::Info, "Not supported".to_string());
    assert_eq!(
        auto_update(
            "linux",
            &[("os_like", "endeavouros arch"), ("tailscale_auto_update", "false")]
        ),
        unsupported
    );
    assert_eq!(
        auto_update(
            "macos",
            &[("tailscale_install", "cli-daemon"), ("tailscale_auto_update", "null")]
        ),
        unsupported
    );
    assert_eq!(
        auto_update("macos", &[("tailscale_install", "mac-app-store")]),
        (DiagnosticStatus::Info, "Managed by the App Store".into())
    );
    assert_eq!(
        auto_update("linux", &[("os_like", "void"), ("tailscale_auto_update", "false")]),
        (DiagnosticStatus::Info, "Off".into())
    );
    assert_eq!(
        auto_update("windows", &[]),
        (DiagnosticStatus::Unknown, "Unknown".into())
    );
}

#[test]
fn clock_warns_when_it_is_wrong_or_nothing_keeps_it_right() {
    let clock = |os, facts: &[(&str, &str)]| found(&evaluate(&report(os, facts), None), "clock");
    assert_eq!(
        clock("windows", &[("time_service", "Stopped"), ("time_startup", "Manual")]),
        (DiagnosticStatus::Warn, "Time service stopped".into())
    );
    let running = [
        ("time_service", "Running"),
        ("time_startup", "Auto"),
        ("time_leap", "0"),
    ];
    let windows = |more: &[(&str, &str)]| clock("windows", &[&running[..], more].concat());
    assert_eq!(
        windows(&[("time_source", "time.example,0x9"), ("time_offset", "-0.0013218s")]),
        (DiagnosticStatus::Pass, "Synchronised".into())
    );
    assert_eq!(
        windows(&[("time_source", "time.example,0x9"), ("time_offset", "32.4s")]),
        (DiagnosticStatus::Warn, "Off by 32.4 s".into())
    );
    assert_eq!(
        windows(&[("time_source", "Local CMOS Clock")]),
        (DiagnosticStatus::Warn, "Not synchronised".into())
    );
    assert_eq!(windows(&[]), (DiagnosticStatus::Info, "Time service running".into()));
    assert_eq!(
        clock("linux", &[("time_synced", "yes"), ("time_offset", "-5.880ms")]),
        (DiagnosticStatus::Pass, "Synchronised".into())
    );
    assert_eq!(
        clock("linux", &[("time_synced", "no"), ("time_offset", "+1min 4.5s")]),
        (DiagnosticStatus::Warn, "Not synchronised".into())
    );
    assert_eq!(
        clock("linux", &[("time_synced", "yes"), ("time_offset", "+1min 4.5s")]),
        (DiagnosticStatus::Warn, "Off by 64.5 s".into())
    );
    assert_eq!(
        clock("macos", &[("time_offset", "+0.052063s")]),
        (DiagnosticStatus::Pass, "Accurate".into())
    );
    assert_eq!(
        clock("macos", &[("time_offset", "-1.5s")]),
        (DiagnosticStatus::Warn, "Off by 1.5 s".into())
    );
    assert_eq!(clock("macos", &[]), (DiagnosticStatus::Unknown, "Unknown".into()));
    let on_demand = evaluate(
        &report(
            "windows",
            &[
                ("time_service", "Running"),
                ("time_startup", "Manual"),
                ("time_source", "time.example,0x9"),
            ],
        ),
        None,
    );
    assert!(check(&on_demand, "clock").detail.contains("starts on demand"));
}

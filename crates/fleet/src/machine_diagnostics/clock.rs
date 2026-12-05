//! Whether a machine's clock is right and something keeps it that way.

use super::DiagnosticGroup::System;
use super::DiagnosticStatus::{Info, Pass, Unknown, Warn};
use super::{Checks, DiagnosticStatus};
use crate::machine::OsFamily;

/// Past this, signed requests and build timestamps start to fail.
const TOLERANCE_SECS: f64 = 1.0;

/// The size in seconds of an offset such as `-5.880ms`, `0.0013s` or `1min 4.5s`.
fn offset_secs(text: &str) -> Option<f64> {
    let mut total = 0.0;
    for part in text.trim().trim_start_matches(['+', '-']).split_whitespace() {
        let unit_at = part.find(|c: char| !c.is_ascii_digit() && c != '.')?;
        let (number, unit) = part.split_at(unit_at);
        let scale = match unit {
            "us" | "µs" | "μs" => 1e-6,
            "ms" => 1e-3,
            "s" => 1.0,
            "min" => 60.0,
            "h" => 3600.0,
            _ => return None,
        };
        total += number.parse::<f64>().ok()? * scale;
    }
    Some(total)
}

fn span(secs: f64) -> String {
    if secs < 0.001 {
        "under 1 ms".into()
    } else if secs < 1.0 {
        format!("{:.0} ms", secs * 1000.0)
    } else if secs < 120.0 {
        format!("{secs:.1} s")
    } else {
        format!("{:.0} min", secs / 60.0)
    }
}

impl Checks<'_> {
    pub(super) fn clock(&mut self) {
        let offset = self.get("time_offset").and_then(offset_secs);
        let wrong = offset.filter(|secs| *secs > TOLERANCE_SECS);
        let measured = offset.map_or_else(String::new, |secs| format!(" It is {} off.", span(secs)));
        let (status, value, detail) = match self.report.os {
            OsFamily::Windows => self.windows_clock(wrong, &measured),
            OsFamily::Linux => match (self.get("time_synced"), wrong) {
                (Some("no"), _) => (
                    Warn,
                    "Not synchronised".to_string(),
                    format!("The system clock isn't synchronised with a time server.{measured}"),
                ),
                (_, Some(secs)) => (
                    Warn,
                    format!("Off by {}", span(secs)),
                    "The time service reports the clock this far from its server.".into(),
                ),
                (Some("yes"), None) => (
                    Pass,
                    "Synchronised".to_string(),
                    format!("The system clock is synchronised with a time server.{measured}"),
                ),
                (_, None) => (
                    Unknown,
                    "Unknown".to_string(),
                    "The time service's state could not be read.".into(),
                ),
            },
            OsFamily::Macos => match (offset, wrong) {
                (_, Some(secs)) => (
                    Warn,
                    format!("Off by {}", span(secs)),
                    "Measured against time.apple.com. Turn on \"Set time and date automatically\" in System Settings."
                        .into(),
                ),
                (Some(secs), None) => (
                    Pass,
                    "Accurate".to_string(),
                    format!("Within {} of time.apple.com.", span(secs)),
                ),
                (None, None) => (
                    Unknown,
                    "Unknown".to_string(),
                    "time.apple.com did not answer from this machine, so the clock could not be measured.".into(),
                ),
            },
            OsFamily::Other => return,
        };
        self.add("clock", System, "Clock", status, &value, detail);
    }

    fn windows_clock(&self, wrong: Option<f64>, measured: &str) -> (DiagnosticStatus, String, String) {
        let startup = self.get("time_startup").unwrap_or("unknown");
        let Some(service) = self.get("time_service") else {
            return (
                Unknown,
                "Unknown".into(),
                "The Windows Time service's state could not be read.".into(),
            );
        };
        if service != "Running" {
            return (
                Warn,
                "Time service stopped".into(),
                format!(
                    "Windows Time is {} (startup: {startup}), so nothing corrects the clock. Start it and set it to start automatically.",
                    service.to_lowercase()
                ),
            );
        }
        let source = self.get("time_source");
        let free_running = self.get("time_leap") == Some("3")
            || source.is_some_and(|s| s.contains("Local CMOS Clock") || s.contains("Free-running System Clock"));
        if free_running {
            return (
                Warn,
                "Not synchronised".into(),
                format!(
                    "Windows Time is running but follows no time server (source: {}).",
                    source.unwrap_or("none")
                ),
            );
        }
        if let Some(secs) = wrong {
            return (
                Warn,
                format!("Off by {}", span(secs)),
                format!(
                    "Windows Time reports the clock this far from {}.",
                    source.unwrap_or("its server")
                ),
            );
        }
        let Some(source) = source else {
            return (
                Info,
                "Time service running".into(),
                "Windows Time is running. Its synchronisation state could not be read.".into(),
            );
        };
        let on_demand = if startup == "Auto" {
            String::new()
        } else {
            format!(" It starts on demand (startup: {startup}), so it can stop again; set it to start automatically.")
        };
        (
            Pass,
            "Synchronised".into(),
            format!("Windows Time follows {source}.{measured}{on_demand}"),
        )
    }
}

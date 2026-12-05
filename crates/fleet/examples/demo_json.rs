//! Prints the demo `FleetView` as JSON at a fixed time. Used as the frontend
//! test fixture and the browser-preview dataset:
//!
//!     cargo run -q -p fleet --example demo_json > src/fixtures/demo-fleet.json

#![expect(clippy::unwrap_used, reason = "fixture generator: any failure should stop it loudly")]

use chrono::{TimeZone, Utc};

fn main() {
    let now = Utc.with_ymd_and_hms(2026, 10, 3, 12, 0, 0).unwrap();
    let view = fleet::demo::view(now);
    println!("{}", serde_json::to_string_pretty(&view).unwrap());
}

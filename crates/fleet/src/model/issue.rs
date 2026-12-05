//! Attention findings carried by the fleet view and public API.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The observation responsible for a finding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum FleetIssueCategory {
    Alert,
    Diagnostic,
    Inventory,
    Connection,
    Runner,
    Queue,
    Github,
    Tailnet,
    Storage,
    Operation,
}

/// What resolves a finding in Settings, for findings that aren't about one machine or runner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum FleetIssueFix {
    /// Add the inventory's organization for live runner status and jobs.
    AddOrganization,
    /// Repair an added organization's GitHub sign-in.
    OrganizationSignIn,
}

/// A stable, actionable finding; stale and muted conditions remain unresolved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct FleetIssue {
    pub id: String,
    pub category: FleetIssueCategory,
    pub title: String,
    pub detail: String,
    pub machine_id: Option<String>,
    pub runner_key: Option<String>,
    pub stale: bool,
    pub muted: bool,
    pub fix: Option<FleetIssueFix>,
}

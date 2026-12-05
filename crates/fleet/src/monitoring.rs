//! Local event history and edge-triggered alerts. Remote machines are never changed.

pub use crate::model::monitoring::{
    FleetAlertKind, FleetEventKind, FleetMachineAlert, FleetMachineEvent, FleetMachineMonitoring, FleetMonitoring,
};

pub(crate) mod demo;
mod state;
mod store;
pub(crate) use store::{EVENT_PAGE_SIZE, EVENT_RETENTION, MAX_EVENTS, MonitorStore};

#[cfg(test)]
mod tests;

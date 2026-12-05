//! Content fingerprints shared by desktop updates and HTTP responses.

use std::hash::{Hash, Hasher};

use serde_json::Value;

use crate::model::FleetView;

/// Content fingerprint of a fleet view, ignoring `generatedAt`, so equal content gets an equal revision.
///
/// # Errors
///
/// When the view can't be serialized.
pub fn view_revision(view: &FleetView) -> Result<String, serde_json::Error> {
    let mut content = serde_json::to_value(view)?;
    if let Some(object) = content.as_object_mut() {
        object.remove("generatedAt");
    }
    Ok(fingerprint(&content))
}

pub(crate) fn fingerprint(value: &Value) -> String {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    value.to_string().hash(&mut hash);
    format!("{:016x}", hash.finish())
}

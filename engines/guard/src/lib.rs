use std::{fmt, sync::OnceLock};

use napi::{Error, Result, Status};
use napi_derive::napi;
use serde_core::de::{self, Deserialize, Deserializer, MapAccess, Visitor};
use serde_json::{Map, Value};

const MAX_PAYLOAD_BYTES: usize = 1024;
const MEMBER_JOINED_SCHEMA: &str =
    include_str!("../../../contracts/events/member-joined.v1.schema.json");

static VALIDATOR: OnceLock<Option<jsonschema::Validator>> = OnceLock::new();

// The event schema is flat. Reject repeated top-level keys before schema validation;
// serde_json::Value alone would silently retain the last value.
struct UniqueEvent(Value);

impl<'de> Deserialize<'de> for UniqueEvent {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct EventVisitor;

        impl<'de> Visitor<'de> for EventVisitor {
            type Value = UniqueEvent;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an event object with unique keys")
            }

            fn visit_map<A: MapAccess<'de>>(
                self,
                mut access: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let mut fields = Map::new();
                while let Some((key, value)) = access.next_entry::<String, Value>()? {
                    if fields.insert(key, value).is_some() {
                        return Err(de::Error::custom("duplicate event key"));
                    }
                }
                Ok(UniqueEvent(Value::Object(fields)))
            }
        }

        deserializer.deserialize_map(EventVisitor)
    }
}

#[napi]
pub fn validate_member_joined(payload: String) -> Result<String> {
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(Error::new(Status::InvalidArg, "PAYLOAD_TOO_LARGE"));
    }
    let UniqueEvent(event) = serde_json::from_str(&payload).map_err(|error| {
        let code = if error.is_data() {
            "INVALID_EVENT"
        } else {
            "INVALID_JSON"
        };
        Error::new(Status::InvalidArg, code)
    })?;

    let validator = VALIDATOR
        .get_or_init(|| {
            let schema = serde_json::from_str(MEMBER_JOINED_SCHEMA).ok()?;
            jsonschema::options()
                .should_validate_formats(true)
                .build(&schema)
                .ok()
        })
        .as_ref()
        .ok_or_else(|| Error::new(Status::GenericFailure, "CONTRACT_UNAVAILABLE"))?;

    if !validator.is_valid(&event) {
        return Err(Error::new(Status::InvalidArg, "INVALID_EVENT"));
    }
    Ok(event.to_string())
}

#[napi]
pub fn propose_raid_review(before: f64, after: f64, threshold: f64) -> Result<bool> {
    let count_valid =
        |value: f64| value.is_finite() && value.fract() == 0.0 && (0.0..=10000.0).contains(&value);
    if !count_valid(before)
        || !count_valid(after)
        || !count_valid(threshold)
        || threshold < 2.0
        || after < before
        || after - before > 1.0
    {
        return Err(Error::new(Status::InvalidArg, "INVALID_RAID_EVIDENCE"));
    }
    // A threshold crossing is evidence for review only, never a sanction.
    Ok(before < threshold && after >= threshold)
}

#[napi]
pub fn classify_raid_review(observed: f64, threshold: f64, window_seconds: f64) -> Result<String> {
    if !observed.is_finite()
        || observed.fract() != 0.0
        || !(2.0..=10000.0).contains(&observed)
        || observed != threshold
        || !window_seconds.is_finite()
        || window_seconds.fract() != 0.0
        || !(1.0..=3600.0).contains(&window_seconds)
    {
        return Err(Error::new(Status::InvalidArg, "INVALID_RAID_EVIDENCE"));
    }
    // Triage heuristic, not a probability of malicious activity or a sanction.
    let severity = if observed >= 10.0 && observed >= window_seconds {
        "elevated"
    } else {
        "moderate"
    };
    Ok(severity.to_owned())
}

fn parse_mask(value: &str) -> Option<u64> {
    if value.is_empty()
        || value.len() > 20
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    value.parse().ok()
}

#[napi]
pub fn matches_role_grant(
    grant: String,
    before: String,
    after: String,
    delta_ms: f64,
) -> Result<bool> {
    let invalid = || Error::new(Status::InvalidArg, "INVALID_PERMISSION_EVIDENCE");
    let grant = parse_mask(&grant).ok_or_else(invalid)?;
    let before = parse_mask(&before).ok_or_else(invalid)?;
    let after = parse_mask(&after).ok_or_else(invalid)?;
    if before == after || !delta_ms.is_finite() || delta_ms.fract() != 0.0 {
        return Err(invalid());
    }
    // Change receipt minus grant receipt. Equal timestamps establish no order.
    Ok(delta_ms.abs() <= 60_000.0
        && ((delta_ms <= 0.0 && grant == after) || (delta_ms >= 0.0 && grant == before)))
}

#[napi]
pub fn classify_role_permission_change(before: String, after: String) -> Result<String> {
    let invalid = || Error::new(Status::InvalidArg, "INVALID_PERMISSION_EVIDENCE");
    let before = parse_mask(&before).ok_or_else(invalid)?;
    let after = parse_mask(&after).ok_or_else(invalid)?;
    if before == after {
        return Err(invalid());
    }
    // Discord permission bits: a newly granted Administrator bit takes priority.
    // The remaining selected bits concern member, channel, guild, role and webhook management.
    const ADMINISTRATOR: u64 = 1 << 3;
    const SENSITIVE: u64 =
        (1 << 1) | (1 << 2) | (1 << 4) | (1 << 5) | (1 << 13) | (1 << 28) | (1 << 29) | (1 << 40);
    let added = after & !before;
    let severity = if added & ADMINISTRATOR != 0 {
        "critical"
    } else if added & SENSITIVE != 0 {
        "elevated"
    } else {
        "other"
    };
    Ok(severity.to_owned())
}

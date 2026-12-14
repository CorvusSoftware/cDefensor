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

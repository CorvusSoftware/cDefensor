use std::sync::OnceLock;

use napi::{Error, Result, Status};
use napi_derive::napi;
use serde_json::Value;

const MAX_PAYLOAD_BYTES: usize = 1024;
const MEMBER_JOINED_SCHEMA: &str =
    include_str!("../../../contracts/events/member-joined.v1.schema.json");

static VALIDATOR: OnceLock<Option<jsonschema::Validator>> = OnceLock::new();

#[napi]
pub fn validate_member_joined(payload: String) -> Result<String> {
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(Error::new(Status::InvalidArg, "PAYLOAD_TOO_LARGE"));
    }
    let event: Value = serde_json::from_str(&payload)
        .map_err(|_| Error::new(Status::InvalidArg, "INVALID_JSON"))?;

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

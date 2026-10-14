use serde::{Deserialize, Deserializer, Serialize};
use std::io::{self, Write};

pub const MAX_INPUT: usize = 4 * 1024 * 1024;
pub const MAX_OPTIONS: usize = 2048;
pub const MAX_RESULT: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Space {
    Model,
    Layout,
}

fn present_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    String::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BridgeOptions {
    schema: u32,
    space: Space,
    #[serde(rename = "layoutName", default, deserialize_with = "present_string")]
    layout_name: Option<String>,
}

pub fn validate_options(bytes: &[u8]) -> Result<BridgeOptions, ()> {
    let first = bytes.iter().copied().find(|byte| !matches!(byte, b' ' | b'\t' | b'\r' | b'\n'));
    if first != Some(b'{') {
        return Err(());
    }
    let options: BridgeOptions = serde_json::from_slice(bytes).map_err(|_| ())?;
    if options.schema != 1 {
        return Err(());
    }
    match (&options.space, &options.layout_name) {
        (Space::Model, None) => Ok(options),
        (Space::Layout, Some(name)) if !name.is_empty() && name.chars().count() <= 128 => Ok(options),
        _ => Err(()),
    }
}

pub struct CappedWriter {
    bytes: Vec<u8>,
    maximum: usize,
}

impl CappedWriter {
    pub fn new(maximum: usize) -> Self {
        Self { bytes: Vec::new(), maximum }
    }
    pub fn finish(self) -> Vec<u8> { self.bytes }
}

impl Write for CappedWriter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > self.maximum.saturating_sub(self.bytes.len()) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "DWG result exceeds its byte limit"));
        }
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> { Ok(()) }
}

#[derive(Serialize)]
struct DrawingError {
    code: &'static str,
    message: &'static str,
}

#[derive(Serialize)]
struct ErrorEnvelope {
    schema: u32,
    ok: bool,
    error: DrawingError,
}

pub fn unsupported_version() -> Result<Vec<u8>, ()> {
    // No version has verified complete integrity coverage; drawing bytes cannot be promoted.
    let envelope = ErrorEnvelope {
        schema: 1,
        ok: false,
        error: DrawingError {
            code: "unsupported-version",
            message: "Strict integrity coverage is not established for this DWG version.",
        },
    };
    let mut writer = CappedWriter::new(MAX_RESULT);
    serde_json::to_writer(&mut writer, &envelope).map_err(|_| ())?;
    Ok(writer.finish())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_writer_checks_before_append() {
        let mut writer = CappedWriter::new(3);
        assert_eq!(writer.write(b"abc").unwrap(), 3);
        assert!(writer.write(b"d").is_err());
        assert_eq!(writer.finish(), b"abc");
    }

    #[test]
    fn typed_options_reject_duplicates_and_positional_structs() {
        for bytes in [
            b"{\"schema\":1,\"space\":\"model\"}".as_slice(),
            b"{\"schema\":1,\"space\":\"layout\",\"layoutName\":\"Sheet 1\"}".as_slice(),
        ] { assert!(validate_options(bytes).is_ok()); }
        for bytes in [
            b"[1,\"model\"]".as_slice(),
            b"{\"schema\":1,\"schema\":1,\"space\":\"model\"}".as_slice(),
            b"{\"schema\":1,\"space\":\"model\",\"space\":\"model\"}".as_slice(),
            b"{\"schema\":1,\"space\":\"layout\",\"layoutName\":null,\"layoutName\":\"x\"}".as_slice(),
            b"{\"schema\":1,\"space\":\"layout\",\"layoutName\":\"x\",\"layout\\u004eame\":\"x\"}".as_slice(),
            b"{\"schema\":1,\"space\":\"model\",\"layoutName\":null}".as_slice(),
            b"{\"schema\":1,\"space\":\"model\",\"extra\":1}".as_slice(),
            b"{\"schema\":1.0,\"space\":\"model\"}".as_slice(),
            b"{\"schema\":1,\"space\":\"layout\"}".as_slice(),
            b"{\"schema\":1,\"space\":\"model\"}{}".as_slice(),
        ] { assert!(validate_options(bytes).is_err()); }
    }
}

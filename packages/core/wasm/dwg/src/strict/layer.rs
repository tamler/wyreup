use super::budget::{checked_count, OBJECTS};
use super::entity::reference;
use super::integrity::check_ac1015_regions;
use super::inventory::ascii_text;
use super::{Result, StrictError};
use ezdwg_core::bit::{BitReader, Endian};

/// Raw R2000 LAYER fields. The external-reference slot is retained even when
/// null; null slots are never skipped to guess a later handle's meaning.
#[derive(Debug)]
pub struct RawLayer {
    pub handle: u64,
    pub name: String,
    pub xref_reference: bool,
    pub xref_resolved: u16,
    pub xref_dependent: bool,
    pub flags: u16,
    pub color_index: u16,
    pub control: u64,
    pub reactors: Vec<u64>,
    pub xdictionary: u64,
    pub external_reference: u64,
    pub plotstyle: u64,
    pub ltype: u64,
}

fn read<T>(value: ezdwg_core::core::result::Result<T>) -> Result<T> {
    value.map_err(|_| StrictError::Malformed)
}

fn parse(body: &[u8], expected: u64, text_budget: &mut usize) -> Result<RawLayer> {
    let mut reader = BitReader::new(body);
    reader.set_pre_r2004_layout(true);
    if read(reader.read_bs())? != 0x33 {
        return Err(StrictError::UnsupportedEntity);
    }
    let data_end = u64::from(read(reader.read_rl(Endian::Little))?);
    if data_end > reader.total_bits() || data_end < reader.tell_bits() {
        return Err(StrictError::Malformed);
    }
    let handle = read(reader.read_h())?;
    if handle.code != 0 || handle.value != expected {
        return Err(StrictError::Malformed);
    }
    if read(reader.read_bs())? != 0 {
        return Err(StrictError::UnsupportedFeature);
    }
    let count = read(reader.read_bl())? as usize;
    if count > OBJECTS {
        return Err(StrictError::Budget);
    }
    let name = ascii_text(&mut reader, text_budget)?;
    let xref_reference = read(reader.read_b())? != 0;
    let xref_resolved = read(reader.read_bs())?;
    let xref_dependent = read(reader.read_b())? != 0;
    let flags = read(reader.read_bs())?;
    let color_index = read(reader.read_bs())?;
    if reader.tell_bits() != data_end || name.is_empty() {
        return Err(StrictError::Malformed);
    }
    let control = reference(&mut reader, expected)?;
    checked_count(count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
    let mut reactors = Vec::with_capacity(count);
    for _ in 0..count {
        reactors.push(reference(&mut reader, expected)?);
    }
    let xdictionary = reference(&mut reader, expected)?;
    let external_reference = reference(&mut reader, expected)?;
    let plotstyle = reference(&mut reader, expected)?;
    let ltype = reference(&mut reader, expected)?;
    if control == 0 || ltype == 0 || reader.total_bits() - reader.tell_bits() >= 8 {
        return Err(StrictError::Malformed);
    }
    while reader.tell_bits() < reader.total_bits() {
        read(reader.read_b())?;
    }
    Ok(RawLayer {
        handle: expected, name, xref_reference, xref_resolved, xref_dependent,
        flags, color_index, control, reactors, xdictionary, external_reference,
        plotstyle, ltype,
    })
}

/// Checksum-region inspection only. Handle targets and per-viewport visibility
/// must be resolved separately before a drawing can be accepted.
pub fn inspect_ac1015_layer(bytes: &[u8], handle: u64) -> Result<RawLayer> {
    let checked = check_ac1015_regions(bytes)?;
    let object = checked.objects.iter().find(|object| object.handle == handle).ok_or(StrictError::Malformed)?;
    parse(&bytes[object.body.clone()], handle, &mut 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGINAL: &[u8] = include_bytes!("../../tests/fixtures/wyreup-original-AC1015.dwg");

    #[test]
    fn original_raw_layer_locks_real_name_flags_and_every_handle_slot() {
        let layer = inspect_ac1015_layer(ORIGINAL, 60).unwrap();
        assert_eq!(layer.handle, 60);
        assert_eq!(layer.name, "0");
        assert_eq!(layer.flags, 1008);
        assert_eq!(layer.color_index, 7);
        assert_eq!(layer.control, 2);
        assert_eq!(layer.xdictionary, 0);
        assert_eq!(layer.external_reference, 0);
        assert_eq!(layer.plotstyle, 0);
        assert_eq!(layer.ltype, 59);
        assert!(layer.reactors.is_empty());
        assert!(!layer.xref_reference);
        assert!(!layer.xref_dependent);
        assert_eq!(layer.xref_resolved, 0);
        assert!(matches!(inspect_ac1015_layer(ORIGINAL, 72), Err(StrictError::UnsupportedEntity)));
    }
}

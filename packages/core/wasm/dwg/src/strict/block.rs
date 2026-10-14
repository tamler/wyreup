use super::budget::{checked_count, OBJECTS, RECORD_BYTES};
use super::entity::reference;
use super::integrity::check_ac1015_regions;
use super::inventory::ascii_text;
use super::{Result, StrictError};
use ezdwg_core::bit::{BitReader, Endian};

/// Raw R2000 BLOCK_HEADER metadata. Referenced records are not resolved here;
/// this inspection cannot establish that a block is ordinary or safe to emit.
#[derive(Debug)]
pub struct RawBlock {
    pub handle: u64,
    pub name: String,
    pub xref_reference: bool,
    pub xref_index_plus_one: u16,
    pub xref_dependent: bool,
    pub anonymous: bool,
    pub has_attributes: bool,
    pub is_xref: bool,
    pub xref_overlay: bool,
    pub unloaded: bool,
    pub base: [f64; 3],
    pub xref_path: String,
    pub description: String,
    pub preview_bytes: usize,
    pub control: u64,
    pub reactors: Vec<u64>,
    pub xdictionary: u64,
    pub null_pointer: u64,
    pub begin: u64,
    pub first: Option<u64>,
    pub last: Option<u64>,
    pub end: u64,
    pub inserts: Vec<u64>,
    pub layout: u64,
}

#[derive(Debug)]
pub struct RawBlockControl {
    pub handle: u64,
    pub parent: u64,
    pub reactors: Vec<u64>,
    pub xdictionary: u64,
    pub entries: Vec<u64>,
    pub model_block: u64,
    pub paper_block: u64,
}

fn read<T>(value: ezdwg_core::core::result::Result<T>) -> Result<T> {
    value.map_err(|_| StrictError::Malformed)
}

fn insertion_count(reader: &mut BitReader<'_>, data_end: u64) -> Result<usize> {
    let mut count = 0;
    loop {
        if data_end.checked_sub(reader.tell_bits()).ok_or(StrictError::Malformed)? < 8 {
            return Err(StrictError::Malformed);
        }
        if read(reader.read_rc())? == 0 {
            return Ok(count);
        }
        if count == OBJECTS {
            return Err(StrictError::Budget);
        }
        count += 1;
    }
}

fn preview(reader: &mut BitReader<'_>, data_end: u64) -> Result<usize> {
    let length = read(reader.read_bl())? as usize;
    let available = data_end.checked_sub(reader.tell_bits()).ok_or(StrictError::Malformed)? / 8;
    checked_count(length, 1, available as usize, RECORD_BYTES)?;
    // Preview bytes are not copied or decoded. Whole-record CRC has already
    // covered them, and the raw count remains available to the loss policy.
    for _ in 0..length {
        read(reader.read_rc())?;
    }
    Ok(length)
}

pub(super) fn parse(body: &[u8], expected: u64, text_budget: &mut usize) -> Result<RawBlock> {
    let mut reader = BitReader::new(body);
    reader.set_pre_r2004_layout(true);
    if read(reader.read_bs())? != 0x31 {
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
    let reactor_count = read(reader.read_bl())? as usize;
    if reactor_count > OBJECTS {
        return Err(StrictError::Budget);
    }
    let name = ascii_text(&mut reader, text_budget)?;
    let xref_reference = read(reader.read_b())? != 0;
    let xref_index_plus_one = read(reader.read_bs())?;
    let xref_dependent = read(reader.read_b())? != 0;
    let anonymous = read(reader.read_b())? != 0;
    let has_attributes = read(reader.read_b())? != 0;
    let is_xref = read(reader.read_b())? != 0;
    let xref_overlay = read(reader.read_b())? != 0;
    let unloaded = read(reader.read_b())? != 0;
    let point = read(reader.read_3bd())?;
    let base = [point.0, point.1, point.2];
    if base.iter().any(|number| !number.is_finite() || number.abs() > 1e9) {
        return Err(StrictError::Malformed);
    }
    let xref_path = ascii_text(&mut reader, text_budget)?;
    let insert_count = insertion_count(&mut reader, data_end)?;
    let description = ascii_text(&mut reader, text_budget)?;
    let preview_bytes = preview(&mut reader, data_end)?;
    if name.is_empty() || reader.tell_bits() != data_end {
        return Err(StrictError::Malformed);
    }
    let control = reference(&mut reader, expected)?;
    checked_count(reactor_count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
    let mut reactors = Vec::with_capacity(reactor_count);
    for _ in 0..reactor_count {
        reactors.push(reference(&mut reader, expected)?);
    }
    let xdictionary = reference(&mut reader, expected)?;
    let null_pointer = reference(&mut reader, expected)?;
    let begin = reference(&mut reader, expected)?;
    let (first, last) = if !is_xref && !xref_overlay {
        (Some(reference(&mut reader, expected)?), Some(reference(&mut reader, expected)?))
    } else {
        (None, None)
    };
    let end = reference(&mut reader, expected)?;
    checked_count(insert_count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
    let mut inserts = Vec::with_capacity(insert_count);
    for _ in 0..insert_count {
        inserts.push(reference(&mut reader, expected)?);
    }
    let layout = reference(&mut reader, expected)?;
    if control == 0 || begin == 0 || end == 0 || null_pointer != 0 || reader.total_bits() - reader.tell_bits() >= 8 {
        return Err(StrictError::Malformed);
    }
    while reader.tell_bits() < reader.total_bits() {
        read(reader.read_b())?;
    }
    Ok(RawBlock {
        handle: expected, name, xref_reference, xref_index_plus_one, xref_dependent,
        anonymous, has_attributes, is_xref, xref_overlay, unloaded, base,
        xref_path, description, preview_bytes, control, reactors, xdictionary,
        null_pointer, begin, first, last, end, inserts, layout,
    })
}

fn parse_control(body: &[u8], expected: u64) -> Result<RawBlockControl> {
    let mut reader = BitReader::new(body);
    reader.set_pre_r2004_layout(true);
    if read(reader.read_bs())? != 0x30 { return Err(StrictError::UnsupportedEntity); }
    let data_end = u64::from(read(reader.read_rl(Endian::Little))?);
    if data_end > reader.total_bits() || data_end < reader.tell_bits() {
        return Err(StrictError::Malformed);
    }
    let handle = read(reader.read_h())?;
    if handle.code != 0 || handle.value != expected { return Err(StrictError::Malformed); }
    if read(reader.read_bs())? != 0 { return Err(StrictError::UnsupportedFeature); }
    let reactors_count = read(reader.read_bl())? as usize;
    let entries_count = read(reader.read_bl())? as usize;
    if reactors_count > OBJECTS || entries_count > OBJECTS { return Err(StrictError::Budget); }
    if reader.tell_bits() != data_end { return Err(StrictError::Malformed); }
    let parent = reference(&mut reader, expected)?;
    checked_count(reactors_count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
    let mut reactors = Vec::with_capacity(reactors_count);
    for _ in 0..reactors_count { reactors.push(reference(&mut reader, expected)?); }
    let xdictionary = reference(&mut reader, expected)?;
    checked_count(entries_count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
    let mut entries = Vec::with_capacity(entries_count);
    let mut unique = std::collections::BTreeSet::new();
    for _ in 0..entries_count {
        let entry = reference(&mut reader, expected)?;
        if entry == 0 || !unique.insert(entry) { return Err(StrictError::Malformed); }
        entries.push(entry);
    }
    let model_block = reference(&mut reader, expected)?;
    let paper_block = reference(&mut reader, expected)?;
    if model_block == 0 || paper_block == 0 || model_block == paper_block || parent != 0
        || unique.contains(&model_block) || unique.contains(&paper_block)
        || reader.total_bits() - reader.tell_bits() >= 8 {
        return Err(StrictError::Malformed);
    }
    while reader.tell_bits() < reader.total_bits() { read(reader.read_b())?; }
    Ok(RawBlockControl { handle: expected, parent, reactors, xdictionary, entries, model_block, paper_block })
}

pub fn inspect_ac1015_block_control(bytes: &[u8], handle: u64) -> Result<RawBlockControl> {
    let checked = check_ac1015_regions(bytes)?;
    let object = checked.objects.iter().find(|object| object.handle == handle).ok_or(StrictError::Malformed)?;
    parse_control(&bytes[object.body.clone()], handle)
}

/// Checksum-region inspection only. Exact ownership, block/end record types,
/// linked-list coherence and loss classification remain separate required gates.
pub fn inspect_ac1015_block(bytes: &[u8], handle: u64) -> Result<RawBlock> {
    let checked = check_ac1015_regions(bytes)?;
    let object = checked.objects.iter().find(|object| object.handle == handle).ok_or(StrictError::Malformed)?;
    parse(&bytes[object.body.clone()], handle, &mut 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ezdwg_core::bit::BitWriter;

    const ORIGINAL: &[u8] = include_bytes!("../../tests/fixtures/wyreup-original-AC1015.dwg");

    #[test]
    fn original_block_retains_nonzero_base_and_entity_references() {
        let block = inspect_ac1015_block(ORIGINAL, 0x4b).unwrap();
        assert_eq!(block.base, [2.0, 3.0, 0.0]);
        assert_eq!(block.first, Some(0x4e));
        assert_eq!(block.last, Some(0x4e));
        assert_eq!(block.inserts, vec![0x4f]);
        assert_eq!(block.layout, 0);
        assert!(!block.anonymous);
        assert!(!block.is_xref);
        assert!(!block.xref_overlay);
        assert!(!block.has_attributes);
        assert_eq!(block.preview_bytes, 0);
        assert!(block.xref_path.is_empty());
        assert!(matches!(inspect_ac1015_block(ORIGINAL, 0x48), Err(StrictError::UnsupportedEntity)));
    }

    #[test]
    fn original_control_and_markers_match_exact_header_identities() {
        use super::super::entity::{inspect_ac1015_geometry, Geometry};
        use super::super::inventory::inspect_ac1015_space_header;
        let header = inspect_ac1015_space_header(ORIGINAL).unwrap();
        assert_eq!(header.model_block, 0x40);
        assert_eq!(header.paper_block, 0x44);
        let control = inspect_ac1015_block_control(ORIGINAL, header.block_control).unwrap();
        assert_eq!(control.model_block, header.model_block);
        assert_eq!(control.paper_block, header.paper_block);
        assert!(control.entries.contains(&0x4b));
        for handle in control.entries.iter().copied().chain([control.model_block, control.paper_block]) {
            let block = inspect_ac1015_block(ORIGINAL, handle).unwrap();
            assert_eq!(block.control, control.handle);
            let begin = inspect_ac1015_geometry(ORIGINAL, block.begin).unwrap();
            let end = inspect_ac1015_geometry(ORIGINAL, block.end).unwrap();
            assert!(matches!(begin.geometry, Geometry::BlockBegin(_)));
            assert!(matches!(end.geometry, Geometry::BlockEnd));
        }
    }

    #[test]
    fn counts_require_real_data_bits_and_caps_before_handle_allocation() {
        assert_eq!(insertion_count(&mut BitReader::new(&[1]), 8), Err(StrictError::Malformed));
        assert_eq!(insertion_count(&mut BitReader::new(&[1]), 0), Err(StrictError::Malformed));
        let bytes = vec![1; OBJECTS + 1];
        assert_eq!(insertion_count(&mut BitReader::new(&bytes), (bytes.len() * 8) as u64), Err(StrictError::Budget));
        let mut writer = BitWriter::new();
        writer.write_bl(u32::MAX).unwrap();
        let bytes = writer.into_bytes();
        assert_eq!(preview(&mut BitReader::new(&bytes), (bytes.len() * 8) as u64), Err(StrictError::Budget));
        let mut writer = BitWriter::new();
        writer.write_bl(10).unwrap();
        let bytes = writer.into_bytes();
        assert_eq!(preview(&mut BitReader::new(&bytes), (bytes.len() * 8) as u64), Err(StrictError::Malformed));
    }
}

use super::budget::{checked_count, OBJECTS};
use super::integrity::{check_ac1015_regions, Ac1015CheckedRegions};
use super::{Result, StrictError};
use ezdwg_core::bit::{BitReader, Endian};
use std::collections::BTreeSet;

#[derive(Debug)]
pub struct RawClass {
    pub number: u16,
    pub proxy_flags: u16,
    pub application: String,
    pub cpp_name: String,
    pub dxf_name: String,
    pub zombie: bool,
    pub item_class: u16,
}

#[derive(Debug)]
pub struct RawObjectHeader {
    pub handle: u64,
    pub type_code: u16,
    pub data_end_bit: u32,
}

/// Header inventory only. It does not declare any entity supported, assign an
/// owner, classify visibility, or satisfy whole-file integrity coverage.
#[derive(Debug)]
pub struct Ac1015RawInventory {
    pub checked: Ac1015CheckedRegions,
    pub classes: Vec<RawClass>,
    pub objects: Vec<RawObjectHeader>,
}

#[derive(Debug)]
pub struct RawSpaceHeader {
    pub tile_mode: bool,
    pub block_control: u64,
    pub layer_control: u64,
    pub style_control: u64,
    pub ltype_control: u64,
    pub named_objects: u64,
    pub layouts_dictionary: u64,
    pub flags: u32,
    pub insunits: u16,
    pub cepsntype: u16,
    pub cpsnid: Option<u64>,
    pub fingerprint_guid: String,
    pub version_guid: String,
    pub paper_block: u64,
    pub model_block: u64,
    pub bylayer_ltype: u64,
    pub byblock_ltype: u64,
    pub continuous_ltype: u64,
}

/// Ownership diagnostic, not an accepted drawing or loss ledger. Every input
/// record is represented; unresolved records are explicit blockers rather than
/// silently classified as harmless metadata.
#[derive(Debug)]
pub struct RawOwnership {
    pub spaces: RawSpaceHeader,
    pub blocks: Vec<super::block::RawBlock>,
    pub entities: Vec<(u64, super::entity::RawGeometry)>,
    pub unresolved_records: Vec<RawObjectHeader>,
}

#[derive(Debug)]
pub struct RawTableCommon {
    pub handle: u64,
    pub name: String,
    pub xref_reference: bool,
    pub xref_index_plus_one: u16,
    pub xref_dependent: bool,
    pub control: u64,
    pub reactors: Vec<u64>,
    pub xdictionary: u64,
    pub external_reference: u64,
}

#[derive(Debug)]
pub struct RawStyle {
    pub common: RawTableCommon,
    /// Ordered source bits. ODA's labels conflict with independent readers;
    /// no shape/vertical semantic acceptance follows from these raw values.
    pub shape_vertical_bits: [bool; 2],
    pub fixed_height: f64,
    pub width_factor: f64,
    pub oblique: f64,
    pub generation: u8,
    pub last_height: f64,
    pub font: String,
    pub big_font: String,
}

#[derive(Debug)]
pub struct RawLtypeDash {
    pub length: f64,
    pub shape_code: u16,
    pub offset: [f64; 2],
    pub scale: f64,
    pub rotation: f64,
    pub flags: u16,
    pub style: u64,
}

#[derive(Debug)]
pub struct RawLtype {
    pub common: RawTableCommon,
    pub description: String,
    pub pattern_length: f64,
    pub alignment: u8,
    pub dashes: Vec<RawLtypeDash>,
    pub strings_area: [u8; 256],
}

/// Table metadata only; unparsed records and EED/style interpretation remain
/// blockers. This diagnostic cannot make a drawing eligible or emit geometry.
#[derive(Debug)]
pub struct RawTableMetadata {
    pub styles: Vec<RawStyle>,
    pub ltypes: Vec<RawLtype>,
}

fn decode<T>(value: ezdwg_core::core::result::Result<T>) -> Result<T> {
    value.map_err(|_| StrictError::Malformed)
}

fn finite(value: f64) -> Result<f64> {
    if !value.is_finite() || value.abs() > 1e9 { return Err(StrictError::Malformed); }
    Ok(value)
}

fn table_start(reader: &mut BitReader<'_>, expected: u64, kind: u16, text_budget: &mut usize) -> Result<(RawTableCommon, u64, usize)> {
    if decode(reader.read_bs())? != kind { return Err(StrictError::Malformed); }
    let data_end = u64::from(decode(reader.read_rl(Endian::Little))?);
    if data_end > reader.total_bits() || data_end < reader.tell_bits() { return Err(StrictError::Malformed); }
    let handle = decode(reader.read_h())?;
    if handle.code != 0 || handle.value != expected { return Err(StrictError::Malformed); }
    if decode(reader.read_bs())? != 0 { return Err(StrictError::UnsupportedFeature); }
    let reactors = decode(reader.read_bl())? as usize;
    if reactors > OBJECTS { return Err(StrictError::Budget); }
    let name = ascii_text(reader, text_budget)?;
    let xref_reference = decode(reader.read_b())? != 0;
    let xref_index_plus_one = decode(reader.read_bs())?;
    let xref_dependent = decode(reader.read_b())? != 0;
    Ok((RawTableCommon {
        handle: expected, name, xref_reference, xref_index_plus_one, xref_dependent,
        control: 0, reactors: Vec::new(), xdictionary: 0, external_reference: 0,
    }, data_end, reactors))
}

fn table_handles(reader: &mut BitReader<'_>, common: &mut RawTableCommon, data_end: u64, reactors: usize) -> Result<()> {
    if reader.tell_bits() != data_end { return Err(StrictError::Malformed); }
    common.control = super::entity::reference(reader, common.handle)?;
    checked_count(reactors, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
    common.reactors = Vec::with_capacity(reactors);
    for _ in 0..reactors { common.reactors.push(super::entity::reference(reader, common.handle)?); }
    common.xdictionary = super::entity::reference(reader, common.handle)?;
    common.external_reference = super::entity::reference(reader, common.handle)?;
    if common.control == 0 { return Err(StrictError::Malformed); }
    Ok(())
}

fn table_tail(reader: &mut BitReader<'_>) -> Result<()> {
    if reader.total_bits() - reader.tell_bits() >= 8 { return Err(StrictError::Malformed); }
    while reader.tell_bits() < reader.total_bits() { decode(reader.read_b())?; }
    Ok(())
}

fn style_record(body: &[u8], expected: u64, text_budget: &mut usize) -> Result<RawStyle> {
    let mut reader = BitReader::new(body);
    reader.set_pre_r2004_layout(true);
    let (mut common, data_end, reactors) = table_start(&mut reader, expected, 0x35, text_budget)?;
    let shape_vertical_bits = [decode(reader.read_b())? != 0, decode(reader.read_b())? != 0];
    let fixed_height = finite(decode(reader.read_bd())?)?;
    let width_factor = finite(decode(reader.read_bd())?)?;
    let oblique = finite(decode(reader.read_bd())?)?;
    let generation = decode(reader.read_rc())?;
    let last_height = finite(decode(reader.read_bd())?)?;
    let font = ascii_text(&mut reader, text_budget)?;
    let big_font = ascii_text(&mut reader, text_budget)?;
    table_handles(&mut reader, &mut common, data_end, reactors)?;
    table_tail(&mut reader)?;
    Ok(RawStyle { common, shape_vertical_bits, fixed_height, width_factor, oblique, generation, last_height, font, big_font })
}

fn dash_budget(reader: &BitReader<'_>, data_end: u64, count: usize) -> Result<()> {
    let remaining = data_end.checked_sub(reader.tell_bits()).ok_or(StrictError::Malformed)?;
    // Each R2000 dash needs at least138 bits; the fixed strings area needs2048.
    let dash_bits = remaining.checked_sub(2048).ok_or(StrictError::Malformed)?;
    checked_count(count, 138, dash_bits as usize, 255)?;
    Ok(())
}

fn ltype_record(body: &[u8], expected: u64, text_budget: &mut usize) -> Result<RawLtype> {
    let mut reader = BitReader::new(body);
    reader.set_pre_r2004_layout(true);
    let (mut common, data_end, reactors) = table_start(&mut reader, expected, 0x39, text_budget)?;
    let description = ascii_text(&mut reader, text_budget)?;
    let pattern_length = finite(decode(reader.read_bd())?)?;
    let alignment = decode(reader.read_rc())?;
    let count = usize::from(decode(reader.read_rc())?);
    dash_budget(&reader, data_end, count)?;
    let mut dashes = Vec::with_capacity(count);
    for _ in 0..count {
        dashes.push(RawLtypeDash {
            length: finite(decode(reader.read_bd())?)?,
            shape_code: decode(reader.read_bs())?,
            offset: [finite(decode(reader.read_rd(Endian::Little))?)?, finite(decode(reader.read_rd(Endian::Little))?)?],
            scale: finite(decode(reader.read_bd())?)?,
            rotation: finite(decode(reader.read_bd())?)?,
            flags: decode(reader.read_bs())?, style: 0,
        });
    }
    let mut strings_area = [0u8; 256];
    for byte in &mut strings_area { *byte = decode(reader.read_rc())?; }
    table_handles(&mut reader, &mut common, data_end, reactors)?;
    checked_count(count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, 255)?;
    for dash in &mut dashes { dash.style = super::entity::reference(&mut reader, expected)?; }
    table_tail(&mut reader)?;
    Ok(RawLtype { common, description, pattern_length, alignment, dashes, strings_area })
}

pub fn inspect_ac1015_tables(bytes: &[u8]) -> Result<RawTableMetadata> {
    let inventory = inventory_ac1015(bytes)?;
    let mut text_budget = inventory.classes.iter().try_fold(0usize, |sum, class| {
        sum.checked_add(class.application.len() + class.cpp_name.len() + class.dxf_name.len()).ok_or(StrictError::Budget)
    })?;
    let mut styles = Vec::new();
    let mut ltypes = Vec::new();
    for object in inventory.objects {
        if ![0x35, 0x39].contains(&object.type_code) { continue; }
        let record = inventory.checked.objects.iter().find(|record| record.handle == object.handle).ok_or(StrictError::Malformed)?;
        if object.type_code == 0x35 {
            styles.push(style_record(&bytes[record.body.clone()], object.handle, &mut text_budget)?);
        } else {
            ltypes.push(ltype_record(&bytes[record.body.clone()], object.handle, &mut text_budget)?);
        }
    }
    Ok(RawTableMetadata { styles, ltypes })
}

#[derive(Clone, Copy)]
enum Field { Bit, Short, Long, Double, RawDouble, Handle, Text }

fn absolute_handle(reader: &mut BitReader<'_>) -> Result<u64> {
    let handle = decode(reader.read_h())?;
    if handle.code > 5 { return Err(StrictError::Malformed); }
    Ok(handle.value)
}

fn skip_fields(reader: &mut BitReader<'_>, field: Field, count: usize, text_budget: &mut usize) -> Result<()> {
    for _ in 0..count {
        match field {
            Field::Bit => { decode(reader.read_b())?; },
            Field::Short => { decode(reader.read_bs())?; },
            Field::Long => { decode(reader.read_bl())?; },
            Field::Double => { decode(reader.read_bd())?; },
            Field::RawDouble => { decode(reader.read_rd(Endian::Little))?; },
            Field::Handle => { absolute_handle(reader)?; },
            Field::Text => { ascii_text(reader, text_budget)?; },
        }
    }
    Ok(())
}

/// R2000 fixed header-variable order through space/style identities. This is
/// not complete header semantic validation. There is no sentinel search,
/// signature anchoring, alternate prologue or guessed reference fallback.
/// Field order: ODA specification section9; pinned ezdwg header.rs corroborates
/// the prefix through INSUNITS but does not expose the following space handles.
pub fn inspect_ac1015_space_header(bytes: &[u8]) -> Result<RawSpaceHeader> {
    use Field::*;
    let checked = check_ac1015_regions(bytes)?;
    let mut reader = BitReader::new(&bytes[checked.header_payload]);
    let mut text_budget = 0;
    for (kind, count) in [(Double,4),(Text,4),(Long,2),(Handle,1),(Bit,15)] {
        skip_fields(&mut reader, kind, count, &mut text_budget)?;
    }
    let tile_mode = decode(reader.read_b())? != 0;
    for (kind, count) in [(Bit,4),(Short,27),(Double,21),(Text,1),(Long,8),(Short,1),(Handle,6),(Double,1)] {
        skip_fields(&mut reader, kind, count, &mut text_budget)?;
    }
    // Paper INSBASE/extents/limits/elevation/UCS and model equivalent. The
    // references are consumed at their exact positions, not scanned by value.
    for _ in 0..2 {
        for (kind, count) in [(Double,9),(RawDouble,4),(Double,10),(Handle,2),(Short,1),(Handle,1),(Double,18)] {
            skip_fields(&mut reader, kind, count, &mut text_budget)?;
        }
    }
    for (kind, count) in [(Text,2),(Double,9),(Bit,6),(Short,3),(Double,9),(Bit,1),(Short,1),(Bit,4),(Short,14),(Bit,2),(Short,4),(Bit,1),(Short,1),(Handle,5),(Short,2)] {
        skip_fields(&mut reader, kind, count, &mut text_budget)?;
    }
    let block_control = absolute_handle(&mut reader)?;
    let layer_control = absolute_handle(&mut reader)?;
    let style_control = absolute_handle(&mut reader)?;
    let ltype_control = absolute_handle(&mut reader)?;
    skip_fields(&mut reader, Handle, 6, &mut text_budget)?;
    skip_fields(&mut reader, Handle, 2, &mut text_budget)?;
    let named_objects = absolute_handle(&mut reader)?;
    skip_fields(&mut reader, Short, 2, &mut text_budget)?;
    skip_fields(&mut reader, Text, 2, &mut text_budget)?;
    let layouts_dictionary = absolute_handle(&mut reader)?;
    skip_fields(&mut reader, Handle, 2, &mut text_budget)?;
    let flags = decode(reader.read_bl())?;
    let insunits = decode(reader.read_bs())?;
    let cepsntype = decode(reader.read_bs())?;
    let cpsnid = if cepsntype == 3 { Some(absolute_handle(&mut reader)?) } else { None };
    let fingerprint_guid = ascii_text(&mut reader, &mut text_budget)?;
    let version_guid = ascii_text(&mut reader, &mut text_budget)?;
    let paper_block = absolute_handle(&mut reader)?;
    let model_block = absolute_handle(&mut reader)?;
    let bylayer_ltype = absolute_handle(&mut reader)?;
    let byblock_ltype = absolute_handle(&mut reader)?;
    let continuous_ltype = absolute_handle(&mut reader)?;
    if paper_block == 0 || model_block == 0 || paper_block == model_block {
        return Err(StrictError::Malformed);
    }
    Ok(RawSpaceHeader {
        tile_mode, block_control, layer_control, style_control, ltype_control,
        named_objects, layouts_dictionary, flags, insunits, cepsntype, cpsnid,
        fingerprint_guid, version_guid, paper_block, model_block, bylayer_ltype,
        byblock_ltype, continuous_ltype,
    })
}

pub(super) fn ascii_text(reader: &mut BitReader<'_>, text_budget: &mut usize) -> Result<String> {
    let length = usize::from(decode(reader.read_bs())?);
    let remaining = (reader.total_bits() - reader.tell_bits()) / 8;
    checked_count(length, 1, remaining as usize, 4096)?;
    let next = text_budget.checked_add(length).ok_or(StrictError::Budget)?;
    if next > 64 * 1024 {
        return Err(StrictError::Budget);
    }
    *text_budget = next;
    let mut text = String::with_capacity(length);
    for index in 0..length {
        let byte = decode(reader.read_rc())?;
        if byte == 0 && index + 1 == length {
            continue;
        }
        if !(0x20..=0x7e).contains(&byte) {
            return Err(StrictError::Malformed);
        }
        text.push(char::from(byte));
    }
    Ok(text)
}

fn classes(payload: &[u8]) -> Result<Vec<RawClass>> {
    let mut reader = BitReader::new(payload);
    let mut classes = Vec::new();
    let mut ids = BTreeSet::new();
    let mut text_budget = 0;
    while reader.total_bits() - reader.tell_bits() >= 8 {
        if classes.len() >= OBJECTS {
            return Err(StrictError::Budget);
        }
        let number = decode(reader.read_bs())?;
        let proxy_flags = decode(reader.read_bs())?;
        let application = ascii_text(&mut reader, &mut text_budget)?;
        let cpp_name = ascii_text(&mut reader, &mut text_budget)?;
        let dxf_name = ascii_text(&mut reader, &mut text_budget)?;
        let zombie = decode(reader.read_b())? != 0;
        let item_class = decode(reader.read_bs())?;
        if number < 500 || !ids.insert(number) || dxf_name.is_empty() || ![0x1f2, 0x1f3].contains(&item_class) {
            return Err(StrictError::Malformed);
        }
        classes.push(RawClass { number, proxy_flags, application, cpp_name, dxf_name, zombie, item_class });
    }
    while reader.tell_bits() < reader.total_bits() {
        decode(reader.read_b())?;
    }
    Ok(classes)
}

pub fn inventory_ac1015(bytes: &[u8]) -> Result<Ac1015RawInventory> {
    let checked = check_ac1015_regions(bytes)?;
    let classes = classes(&bytes[checked.classes_payload.clone()])?;
    let mut objects = Vec::with_capacity(checked.objects.len());
    for record in &checked.objects {
        let mut reader = BitReader::new(&bytes[record.body.clone()]);
        reader.set_pre_r2004_layout(true);
        let type_code = decode(reader.read_bs())?;
        if type_code == 0 || (type_code >= 500 && !classes.iter().any(|class| class.number == type_code)) {
            return Err(StrictError::Malformed);
        }
        let data_end_bit = decode(reader.read_rl(Endian::Little))?;
        if u64::from(data_end_bit) > reader.total_bits() || u64::from(data_end_bit) < reader.tell_bits() {
            return Err(StrictError::Malformed);
        }
        let handle = decode(reader.read_h())?;
        if handle.code != 0 || handle.value != record.handle || reader.tell_bits() > u64::from(data_end_bit) {
            return Err(StrictError::Malformed);
        }
        objects.push(RawObjectHeader { handle: handle.value, type_code, data_end_bit });
    }
    Ok(Ac1015RawInventory { checked, classes, objects })
}

pub fn inspect_ac1015_ownership(bytes: &[u8]) -> Result<RawOwnership> {
    let inventory = inventory_ac1015(bytes)?;
    let spaces = inspect_ac1015_space_header(bytes)?;
    let mut blocks = Vec::new();
    let mut entities = Vec::new();
    let mut unresolved_records = Vec::new();
    let mut text_budget = inventory.classes.iter().try_fold(0usize, |sum, class| {
        sum.checked_add(class.application.len() + class.cpp_name.len() + class.dxf_name.len()).ok_or(StrictError::Budget)
    })?;
    for object in inventory.objects {
        let record = inventory.checked.objects.iter().find(|record| record.handle == object.handle).ok_or(StrictError::Malformed)?;
        if object.type_code == 0x31 {
            blocks.push(super::block::parse(&bytes[record.body.clone()], object.handle, &mut text_budget)?);
        } else if [1, 4, 5, 7, 0x11, 0x13, 0x22].contains(&object.type_code) {
            entities.push(super::entity::parse(&bytes[record.body.clone()], object.handle, &mut text_budget)?);
        } else {
            let dynamic_entity = inventory.classes.iter().any(|class| class.number == object.type_code && class.item_class == 0x1f2);
            if ((1..0x30).contains(&object.type_code) && object.type_code != 0x2a) || dynamic_entity {
                return Err(StrictError::UnsupportedEntity);
            }
            unresolved_records.push(object);
        }
    }
    for handle in [spaces.model_block, spaces.paper_block] {
        if !blocks.iter().any(|block| block.handle == handle) { return Err(StrictError::Malformed); }
    }
    let mut owned = Vec::with_capacity(entities.len());
    for entity in entities {
        let owner = match entity.common.entity_mode {
            2 => spaces.model_block,
            1 => spaces.paper_block,
            0 => entity.common.owner.ok_or(StrictError::Malformed)?,
            _ => return Err(StrictError::Malformed),
        };
        if !blocks.iter().any(|block| block.handle == owner) {
            return Err(StrictError::Malformed);
        }
        owned.push((owner, entity));
    }
    for block in &blocks {
        for (handle, beginning) in [(block.begin, true), (block.end, false)] {
            let (owner, marker) = owned.iter().find(|(_, entity)| entity.common.handle == handle).ok_or(StrictError::Malformed)?;
            if *owner != block.handle || if beginning { !matches!(marker.geometry, super::entity::Geometry::BlockBegin(_)) } else { !matches!(marker.geometry, super::entity::Geometry::BlockEnd) } {
                return Err(StrictError::Malformed);
            }
        }
    }
    for (_, entity) in &owned {
        if let super::entity::Geometry::Insert(insert) = &entity.geometry {
            if !blocks.iter().any(|block| block.handle == insert.block) { return Err(StrictError::Malformed); }
        }
        if !unresolved_records.iter().any(|record| record.handle == entity.common.layer && record.type_code == 0x33) {
            return Err(StrictError::Malformed);
        }
    }
    Ok(RawOwnership { spaces, blocks, entities: owned, unresolved_records })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ezdwg_core::bit::BitWriter;

    const ORIGINAL: &[u8] = include_bytes!("../../tests/fixtures/wyreup-original-AC1015.dwg");

    #[test]
    fn original_inventory_has_all_82_handles_and_exact_geometry_types() {
        let inventory = inventory_ac1015(ORIGINAL).unwrap();
        assert_eq!(inventory.objects.len(), 82);
        assert_eq!(inventory.classes.len(), 6);
        assert_eq!(inventory.classes.iter().map(|class| (class.number, class.dxf_name.as_str())).collect::<Vec<_>>(),
            vec![(500, "SCALE"), (501, "MLEADERSTYLE"), (502, "TABLESTYLE"), (503, "DICTIONARYVAR"), (504, "MATERIAL"), (505, "LAYOUT")]);
        for (handle, expected) in [(0x48, 0x13), (0x49, 0x11), (0x4a, 1), (0x4f, 7)] {
            assert_eq!(inventory.objects.iter().find(|object| object.handle == handle).unwrap().type_code, expected);
        }
        assert!(inventory.objects.iter().all(|object| object.handle != 0));
    }

    #[test]
    fn original_header_retains_units_and_exact_space_handle_targets() {
        let header = inspect_ac1015_space_header(ORIGINAL).unwrap();
        assert_eq!(header.insunits, 4);
        assert_ne!(header.model_block, header.paper_block);
        let inventory = inventory_ac1015(ORIGINAL).unwrap();
        for handle in [header.model_block, header.paper_block] {
            assert_eq!(inventory.objects.iter().find(|object| object.handle == handle).unwrap().type_code, 0x31);
        }
        for (handle, kind) in [(header.block_control, 0x30), (header.layer_control, 0x32), (header.style_control, 0x34), (header.ltype_control, 0x38)] {
            assert_eq!(inventory.objects.iter().find(|object| object.handle == handle).unwrap().type_code, kind);
        }
    }

    #[test]
    fn original_raw_ownership_has_no_name_fallback_or_unrepresented_handle() {
        let ownership = inspect_ac1015_ownership(ORIGINAL).unwrap();
        let entities = &ownership.entities;
        for handle in [0x48, 0x49, 0x4a, 0x4f] {
            assert_eq!(entities.iter().find(|(_, entity)| entity.common.handle == handle).unwrap().0, 0x40);
        }
        assert_eq!(entities.iter().find(|(_, entity)| entity.common.handle == 0x4e).unwrap().0, 0x4b);
        for handle in [0x47, 0x50, 0x51] {
            assert_eq!(entities.iter().find(|(_, entity)| entity.common.handle == handle).unwrap().0, 0x44);
        }
        assert_eq!(ownership.blocks.len() + entities.len() + ownership.unresolved_records.len(), 82);
        assert!(!ownership.unresolved_records.is_empty());
    }

    #[test]
    fn original_style_and_ltype_fields_match_literal_paired_records() {
        let tables = inspect_ac1015_tables(ORIGINAL).unwrap();
        assert_eq!(tables.styles.len(), 1);
        let style = &tables.styles[0];
        assert_eq!((style.common.handle, style.common.control, style.common.name.as_str()), (0x2d, 4, "Standard"));
        assert_eq!(style.shape_vertical_bits, [false, false]);
        assert_eq!((style.fixed_height, style.width_factor, style.oblique, style.generation, style.last_height), (0.0, 1.0, 0.0, 0, 0.0));
        assert_eq!((style.font.as_str(), style.big_font.as_str()), ("", ""));
        assert_eq!(style.common.external_reference, 4);
        assert_eq!(tables.ltypes.len(), 3);
        for (handle, name) in [(0x2b, "ByLayer"), (0x3a, "ByBlock"), (0x3b, "Continuous")] {
            let ltype = tables.ltypes.iter().find(|ltype| ltype.common.handle == handle).unwrap();
            assert_eq!(ltype.common.name, name);
            assert_eq!(ltype.common.control, 5);
            assert_eq!(ltype.pattern_length, 0.0);
            assert_eq!(ltype.alignment, b'A');
            assert!(ltype.dashes.is_empty());
            assert_eq!(ltype.strings_area, [0u8; 256]);
            assert_eq!(ltype.common.external_reference, 0);
        }
    }

    #[test]
    fn ltype_count_checks_real_bits_and_fixed_text_before_vector_allocation() {
        let bytes = [0u8; 512];
        let reader = BitReader::new(&bytes);
        assert_eq!(dash_budget(&reader, 2047, 0), Err(StrictError::Malformed));
        assert_eq!(dash_budget(&reader, 2048 + 137, 1), Err(StrictError::Malformed));
        assert_eq!(dash_budget(&reader, 2048 + 138, 1), Ok(()));
        assert_eq!(dash_budget(&reader, 2048, 256), Err(StrictError::Budget));
        assert_eq!(finite(f64::NAN), Err(StrictError::Malformed));
        assert_eq!(finite(f64::INFINITY), Err(StrictError::Malformed));
    }

    #[test]
    fn class_strings_check_counts_and_real_remaining_bits_before_allocation() {
        for count in [4097u16, u16::MAX] {
            let mut writer = BitWriter::new();
            writer.write_bs(count).unwrap();
            let bytes = writer.into_bytes();
            let mut reader = BitReader::new(&bytes);
            assert_eq!(ascii_text(&mut reader, &mut 0), Err(StrictError::Budget));
        }
        let mut writer = BitWriter::new();
        writer.write_bs(100).unwrap();
        let bytes = writer.into_bytes();
        assert_eq!(ascii_text(&mut BitReader::new(&bytes), &mut 0), Err(StrictError::Malformed));
        let mut writer = BitWriter::new();
        writer.write_bs(2).unwrap();
        writer.write_rc(b'A').unwrap();
        writer.write_rc(b'B').unwrap();
        let bytes = writer.into_bytes();
        assert_eq!(ascii_text(&mut BitReader::new(&bytes), &mut (64 * 1024 - 1)), Err(StrictError::Budget));
        assert_eq!(ascii_text(&mut BitReader::new(&bytes), &mut (64 * 1024 - 2)), Ok("AB".to_string()));
    }
}

use super::budget::{self, checked_count, checked_range, SectionBudget};
use super::{Result, StrictError};
use std::collections::BTreeSet;
use std::ops::Range;

const DIRECTORY_SENTINEL: [u8; 16] = [
    0x95, 0xa0, 0x4e, 0x28, 0x99, 0x82, 0x1a, 0xe5, 0x5e, 0x41, 0xe0, 0x5f, 0x9d, 0x3a, 0x4d, 0x00,
];
const HEADER_SENTINEL: [u8; 16] = [
    0xcf, 0x7b, 0x1f, 0x23, 0xfd, 0xde, 0x38, 0xa9, 0x5f, 0x7c, 0x68, 0xb8, 0x4e, 0x6d, 0x33, 0x5f,
];
const CLASSES_SENTINEL: [u8; 16] = [
    0x8d, 0xa1, 0xc4, 0xb8, 0xc4, 0xa9, 0xf8, 0xc5, 0xc0, 0xdc, 0xf4, 0x5f, 0xe7, 0xcf, 0xb6, 0x8a,
];

/// Original reflected CRC-16 implementation, polynomial 0xa001.
/// ODA DWG specification 5.4.1 sections 2.14.1, 3.2.6, 9, 10, 20 and 23.
pub fn crc16(bytes: &[u8], seed: u16) -> u16 {
    let mut value = seed;
    for byte in bytes {
        value ^= u16::from(*byte);
        for _ in 0..8 {
            value = if value & 1 == 1 {
                (value >> 1) ^ 0xa001
            } else {
                value >> 1
            };
        }
    }
    value
}

fn u16_le(bytes: &[u8], offset: usize) -> Result<u16> {
    let range = checked_range(offset, 2, bytes.len())?;
    Ok(u16::from_le_bytes([bytes[range.start], bytes[range.start + 1]]))
}

fn u16_be(bytes: &[u8], offset: usize) -> Result<u16> {
    let range = checked_range(offset, 2, bytes.len())?;
    Ok(u16::from_be_bytes([bytes[range.start], bytes[range.start + 1]]))
}

fn u32_le(bytes: &[u8], offset: usize) -> Result<u32> {
    let range = checked_range(offset, 4, bytes.len())?;
    Ok(u32::from_le_bytes([
        bytes[range.start], bytes[range.start + 1], bytes[range.start + 2], bytes[range.start + 3],
    ]))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Section {
    pub id: u8,
    pub range: Range<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedObject {
    pub handle: u64,
    pub range: Range<usize>,
    pub body: Range<usize>,
    pub crc: u16,
}

/// Checks only the explicitly represented regions. This is not whole-file
/// validation, type/ownership decoding, or version eligibility.
#[derive(Debug)]
pub struct Ac1015CheckedRegions {
    pub directory_crc: u16,
    pub sections: Vec<Section>,
    pub header_payload: Range<usize>,
    pub classes_payload: Range<usize>,
    pub map_pages: usize,
    pub objects: Vec<CheckedObject>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ByteRegionKind {
    LocatorDirectory,
    CheckedSection(u8),
    CheckedObject(u64),
    UnresolvedSection(u8),
    Unmapped,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ByteRegion {
    pub range: Range<usize>,
    pub kind: ByteRegionKind,
}

/// Full byte accounting with explicit unresolved regions. Checked CRC regions
/// are not whole-file eligibility: absent-check applicability remains separate.
pub fn account_ac1015_bytes(bytes: &[u8]) -> Result<Vec<ByteRegion>> {
    let checked = check_ac1015_regions(bytes)?;
    let count = checked.sections.len() + checked.objects.len() + 1;
    checked_count(count, 1, budget::OBJECTS + 7, budget::OBJECTS + 7)?;
    let mut known = Vec::with_capacity(count);
    known.push(ByteRegion {
        range: 0..(0x19 + checked.sections.len() * 9 + 18),
        kind: ByteRegionKind::LocatorDirectory,
    });
    for section in checked.sections {
        known.push(ByteRegion {
            range: section.range,
            kind: if section.id <= 2 { ByteRegionKind::CheckedSection(section.id) }
                else { ByteRegionKind::UnresolvedSection(section.id) },
        });
    }
    for object in checked.objects {
        known.push(ByteRegion { range: object.range, kind: ByteRegionKind::CheckedObject(object.handle) });
    }
    known.sort_by_key(|region| region.range.start);
    let mut output = Vec::with_capacity(count * 2 + 1);
    let mut cursor = 0;
    for region in known {
        if region.range.start < cursor || region.range.start >= region.range.end || region.range.end > bytes.len() {
            return Err(StrictError::Malformed);
        }
        if cursor < region.range.start {
            output.push(ByteRegion { range: cursor..region.range.start, kind: ByteRegionKind::Unmapped });
        }
        cursor = region.range.end;
        output.push(region);
    }
    if cursor < bytes.len() {
        output.push(ByteRegion { range: cursor..bytes.len(), kind: ByteRegionKind::Unmapped });
    }
    Ok(output)
}

fn directory(bytes: &[u8]) -> Result<(u16, usize, Vec<Section>)> {
    let count = u32_le(bytes, 0x15)? as usize;
    let magic = match count {
        3 => 0xa598,
        4 => 0x8101,
        5 => 0x3cc4,
        6 => 0x8461,
        _ => return Err(StrictError::Malformed),
    };
    let table_bytes = checked_count(count, 9, bytes.len().saturating_sub(0x19), 6)?;
    let crc_offset = 0x19 + table_bytes;
    let envelope = checked_range(crc_offset, 18, bytes.len())?;
    let stored = u16_le(bytes, crc_offset)?;
    if crc16(&bytes[..crc_offset], 0) ^ magic != stored {
        return Err(StrictError::Integrity);
    }
    if bytes[crc_offset + 2..envelope.end] != DIRECTORY_SENTINEL {
        return Err(StrictError::Malformed);
    }
    let mut sections = Vec::<Section>::with_capacity(count);
    let mut budget = SectionBudget::default();
    for index in 0..count {
        let cursor = 0x19 + index * 9;
        let id = bytes[cursor];
        if id > 5 || sections.iter().any(|section| section.id == id) {
            return Err(StrictError::Malformed);
        }
        let start = u32_le(bytes, cursor + 1)? as usize;
        let length = u32_le(bytes, cursor + 5)? as usize;
        budget.charge(length)?;
        let range = checked_range(start, length, bytes.len())?;
        if length == 0 || start < envelope.end || sections.iter().any(|section| overlaps(&range, &section.range)) {
            return Err(StrictError::Malformed);
        }
        sections.push(Section { id, range });
    }
    for id in 0..3 {
        if !sections.iter().any(|section| section.id == id) {
            return Err(StrictError::Malformed);
        }
    }
    Ok((stored, envelope.end, sections))
}

fn overlaps(left: &Range<usize>, right: &Range<usize>) -> bool {
    left.start < right.end && right.start < left.end
}

fn data_envelope(bytes: &[u8], section: &Section, sentinel: &[u8; 16]) -> Result<Range<usize>> {
    let data = &bytes[section.range.clone()];
    if data.len() < 38 || data[..16] != *sentinel {
        return Err(StrictError::Malformed);
    }
    let length = u32_le(data, 16)? as usize;
    let payload = checked_range(20, length, data.len())?;
    let tail = checked_range(payload.end, 18, data.len())?;
    if tail.end != data.len() || data[tail.start + 2..].iter().zip(sentinel).any(|(byte, expected)| *byte != !expected) {
        return Err(StrictError::Malformed);
    }
    if u16_le(data, tail.start)? != crc16(&data[16..payload.end], 0xc0c1) {
        return Err(StrictError::Integrity);
    }
    Ok(section.range.start + payload.start..section.range.start + payload.end)
}

fn modular(bytes: &[u8], cursor: &mut usize, signed: bool) -> Result<i64> {
    let limit = if signed { 4 } else { 5 };
    let mut value = 0i64;
    for index in 0..limit {
        let byte = *bytes.get(*cursor).ok_or(StrictError::Malformed)?;
        *cursor += 1;
        if byte & 0x80 == 0 {
            let mask = if signed { 0x3f } else { 0x7f };
            value |= i64::from(byte & mask) << (index * 7);
            return Ok(if signed && byte & 0x40 != 0 { -value } else { value });
        }
        value |= i64::from(byte & 0x7f) << (index * 7);
    }
    Err(StrictError::Malformed)
}

fn checked_object(bytes: &[u8], offset: usize, handle: u64) -> Result<CheckedObject> {
    let first = u16_le(bytes, offset)?;
    let mut body_start = offset + 2;
    let length = if first & 0x8000 == 0 {
        usize::from(first)
    } else {
        let second = u16_le(bytes, body_start)?;
        if second & 0x8000 != 0 {
            return Err(StrictError::Malformed);
        }
        body_start += 2;
        usize::from(first & 0x7fff) | (usize::from(second) << 15)
    };
    if length > budget::RECORD_BYTES {
        return Err(StrictError::Budget);
    }
    if length == 0 {
        return Err(StrictError::Malformed);
    }
    let body = checked_range(body_start, length, bytes.len())?;
    let tail = checked_range(body.end, 2, bytes.len())?;
    let crc = u16_le(bytes, body.end)?;
    if crc != crc16(&bytes[offset..body.end], 0xc0c1) {
        return Err(StrictError::Integrity);
    }
    Ok(CheckedObject { handle, range: offset..tail.end, body, crc })
}

fn object_map(bytes: &[u8], section: &Section, directory_end: usize, sections: &[Section]) -> Result<(usize, Vec<CheckedObject>)> {
    let data = &bytes[section.range.clone()];
    let mut cursor = 0;
    let mut pages = 0;
    let mut objects = Vec::new();
    let mut handles = BTreeSet::new();
    let mut offsets = BTreeSet::new();
    loop {
        if pages >= budget::PAGES {
            return Err(StrictError::Budget);
        }
        let size = usize::from(u16_be(data, cursor)?);
        if !(2..=2032).contains(&size) {
            return Err(StrictError::Malformed);
        }
        let page = checked_range(cursor, size, data.len())?;
        let tail = checked_range(page.end, 2, data.len())?;
        if u16_be(data, page.end)? != crc16(&data[page.clone()], 0xc0c1) {
            return Err(StrictError::Integrity);
        }
        pages += 1;
        cursor = tail.end;
        if size == 2 {
            if cursor != data.len() {
                return Err(StrictError::Malformed);
            }
            break;
        }
        let payload = &data[page.start + 2..page.end];
        let mut record_cursor = 0;
        let mut handle = 0i64;
        let mut offset = 0i64;
        while record_cursor < payload.len() {
            if objects.len() >= budget::OBJECTS {
                return Err(StrictError::Budget);
            }
            let delta = modular(payload, &mut record_cursor, false)?;
            if delta == 0 {
                return Err(StrictError::Malformed);
            }
            handle = handle.checked_add(delta).ok_or(StrictError::Malformed)?;
            offset = offset.checked_add(modular(payload, &mut record_cursor, true)?).ok_or(StrictError::Malformed)?;
            if handle <= 0 || offset < directory_end as i64 || offset > u32::MAX as i64 {
                return Err(StrictError::Malformed);
            }
            if !handles.insert(handle) || !offsets.insert(offset) {
                return Err(StrictError::Malformed);
            }
            let object = checked_object(bytes, offset as usize, handle as u64)?;
            if sections.iter().any(|candidate| overlaps(&object.range, &candidate.range)) {
                return Err(StrictError::Malformed);
            }
            objects.push(object);
        }
    }
    let mut ordered: Vec<_> = objects.iter().map(|object| object.range.clone()).collect();
    ordered.sort_unstable_by_key(|range| range.start);
    if ordered.windows(2).any(|pair| overlaps(&pair[0], &pair[1])) {
        return Err(StrictError::Malformed);
    }
    Ok((pages, objects))
}

pub fn check_ac1015_regions(bytes: &[u8]) -> Result<Ac1015CheckedRegions> {
    if bytes.len() > budget::INPUT_BYTES {
        return Err(StrictError::Budget);
    }
    if bytes.get(..6) != Some(b"AC1015") {
        return Err(StrictError::UnsupportedVersion);
    }
    let (directory_crc, directory_end, sections) = directory(bytes)?;
    let section = |id| sections.iter().find(|section| section.id == id).ok_or(StrictError::Malformed);
    let header_payload = data_envelope(bytes, section(0)?, &HEADER_SENTINEL)?;
    let classes_payload = data_envelope(bytes, section(1)?, &CLASSES_SENTINEL)?;
    let (map_pages, objects) = object_map(bytes, section(2)?, directory_end, &sections)?;
    Ok(Ac1015CheckedRegions { directory_crc, sections, header_payload, classes_payload, map_pages, objects })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGINAL: &[u8] = include_bytes!("../../tests/fixtures/wyreup-original-AC1015.dwg");

    #[test]
    fn full_byte_ledger_has_exact_coverage_and_keeps_unchecked_bytes_explicit() {
        let ledger = account_ac1015_bytes(ORIGINAL).unwrap();
        let mut cursor = 0;
        let mut object_count = 0;
        let mut unresolved_sections = Vec::new();
        for region in &ledger {
            assert_eq!(region.range.start, cursor);
            assert!(region.range.end > region.range.start);
            cursor = region.range.end;
            match region.kind {
                ByteRegionKind::CheckedObject(_) => object_count += 1,
                ByteRegionKind::UnresolvedSection(id) => unresolved_sections.push(id),
                _ => {},
            }
        }
        assert_eq!(cursor, ORIGINAL.len());
        assert_eq!(object_count, 82);
        unresolved_sections.sort();
        assert_eq!(unresolved_sections, vec![3, 4, 5]);
        let unmapped = ledger.iter().find(|region| region.kind == ByteRegionKind::Unmapped).unwrap();
        let mut changed = ORIGINAL.to_vec();
        changed[unmapped.range.start] ^= 1;
        // This alteration is deliberately NOT detected by selected CRC checks.
        // The same explicit unresolved byte span prevents an eligibility claim.
        assert_eq!(account_ac1015_bytes(&changed).unwrap(), ledger);
    }
    const R2004: &[u8] = include_bytes!("../../tests/fixtures/wyreup-original-AC1018.dwg");

    fn repair_directory(bytes: &mut [u8]) {
        let count = u32_le(bytes, 0x15).unwrap() as usize;
        let offset = 0x19 + count * 9;
        let magic = match count { 3 => 0xa598, 4 => 0x8101, 5 => 0x3cc4, 6 => 0x8461, _ => panic!("test count") };
        let crc = crc16(&bytes[..offset], 0) ^ magic;
        bytes[offset..offset + 2].copy_from_slice(&crc.to_le_bytes());
    }

    #[test]
    fn crc16_independent_known_answers() {
        assert_eq!(crc16(b"123456789", 0), 0xbb3d);
        assert_eq!(crc16(b"123456789", 0xffff), 0x4b37);
        assert_eq!(crc16(&ORIGINAL[..79], 0), 49_595);
        assert_eq!(crc16(&ORIGINAL[..79], 0) ^ 0x8461, 17_882);
        assert_eq!(crc16(&ORIGINAL[273..700], 0xc0c1), 44_915);
        assert_eq!(crc16(&ORIGINAL[734..1032], 0xc0c1), 23_237);
        assert_eq!(crc16(&ORIGINAL[5798..6008], 0xc0c1), 10_861);
        assert_eq!(crc16(&ORIGINAL[6010..6012], 0xc0c1), 464);
        assert_eq!(crc16(&ORIGINAL[1050..1069], 0xc0c1), 21_435);
    }

    #[test]
    fn original_fixture_locks_ranges_counts_and_values() {
        let checked = check_ac1015_regions(ORIGINAL).unwrap();
        assert_eq!(checked.directory_crc, 17_882);
        assert_eq!(checked.sections.len(), 6);
        assert_eq!(checked.header_payload, 277..700);
        assert_eq!(checked.classes_payload, 738..1032);
        assert_eq!(checked.map_pages, 2);
        assert_eq!(checked.objects.len(), 82);
        assert_eq!(checked.objects[0], CheckedObject { handle: 1, range: 1050..1071, body: 1052..1069, crc: 21_435 });
        assert_eq!(checked.objects.iter().find(|object| object.handle == 0x48).unwrap(), &CheckedObject {
            handle: 0x48, range: 2619..2665, body: 2621..2663, crc: 12_430,
        });
    }

    #[test]
    fn every_present_check_class_rejects_checksum_and_data_mutations() {
        let checked = check_ac1015_regions(ORIGINAL).unwrap();
        for range in [6..81, 257..718, 718..1050, 5798..6014] {
            for offset in range {
                let mut changed = ORIGINAL.to_vec();
                changed[offset] ^= 1;
                assert!(check_ac1015_regions(&changed).is_err(), "mutation at {offset}");
            }
        }
        for object in &checked.objects {
            for offset in object.range.clone() {
                let mut changed = ORIGINAL.to_vec();
                changed[offset] ^= 1;
                assert!(check_ac1015_regions(&changed).is_err(), "object mutation at {offset}");
            }
        }
    }

    #[test]
    fn directory_rejects_repaired_duplicate_overlap_missing_and_out_of_bounds() {
        for (offset, replacement) in [
            (34, vec![0]),
            (35, 257u32.to_le_bytes().to_vec()),
            (26, u32::MAX.to_le_bytes().to_vec()),
            (30, u32::MAX.to_le_bytes().to_vec()),
            (25, vec![6]),
        ] {
            let mut changed = ORIGINAL.to_vec();
            changed[offset..offset + replacement.len()].copy_from_slice(&replacement);
            repair_directory(&mut changed);
            assert!(check_ac1015_regions(&changed).is_err());
        }
        for count in [0u32, 1, 2, 7, u32::MAX] {
            let mut changed = ORIGINAL.to_vec();
            changed[0x15..0x19].copy_from_slice(&count.to_le_bytes());
            assert_eq!(check_ac1015_regions(&changed).unwrap_err(), StrictError::Malformed);
        }
    }

    fn map_page(payload: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
        bytes.extend_from_slice(payload);
        let crc = crc16(&bytes, 0xc0c1);
        bytes.extend_from_slice(&crc.to_be_bytes());
        bytes
    }

    #[test]
    fn map_requires_exact_crc_checked_terminal_and_no_tail() {
        let original = &ORIGINAL[5798..6014];
        for prefix in [0, 1, 2, 3, 210, 211, 212, 213, 214, 215] {
            let mut bytes = ORIGINAL.to_vec();
            let section = Section { id: 2, range: 5798..5798 + prefix };
            assert!(object_map(&bytes, &section, 97, &[]).is_err());
            bytes.push(0);
        }
        let mut bytes = ORIGINAL.to_vec();
        bytes.push(0);
        assert!(object_map(&bytes, &Section { id: 2, range: 5798..6015 }, 97, &[]).is_err());
        assert_eq!(u16_be(original, 212).unwrap(), 2);
        assert_eq!(u16_be(original, 214).unwrap(), 464);
    }

    #[test]
    fn modular_values_cannot_cross_page_boundary_or_remain_unterminated() {
        for (bytes, signed) in [
            (&[0x80u8][..], false), (&[0x80; 5][..], false),
            (&[0x80; 4][..], true), (&[][..], true),
        ] {
            let mut cursor = 0;
            assert_eq!(modular(bytes, &mut cursor, signed), Err(StrictError::Malformed));
        }
        for (bytes, signed, expected) in [
            (&[0x40u8][..], false, 64), (&[0x41][..], true, -1),
            (&[0x81, 0x40][..], true, -1), (&[0x81, 1][..], false, 129),
        ] {
            let mut cursor = 0;
            assert_eq!(modular(bytes, &mut cursor, signed).unwrap(), expected);
            assert_eq!(cursor, bytes.len());
        }
    }

    #[test]
    fn maps_reject_duplicate_handles_offsets_and_missing_pairs_before_inventory() {
        let offset = [0x9a, 0x08];
        for pages in [
            vec![vec![1, offset[0], offset[1]], vec![1, offset[0], offset[1]]],
            vec![vec![1, offset[0], offset[1], 1, 0]],
            vec![vec![0, offset[0], offset[1]]],
            vec![vec![1]],
            vec![vec![1, 0x80, 0x80, 0x80, 0x80]],
        ] {
            let mut bytes = ORIGINAL.to_vec();
            let start = bytes.len();
            for payload in pages {
                bytes.extend_from_slice(&map_page(&payload));
            }
            bytes.extend_from_slice(&map_page(&[]));
            let section = Section { id: 2, range: start..bytes.len() };
            assert_eq!(object_map(&bytes, &section, 97, &[]).unwrap_err(), StrictError::Malformed);
        }
    }

    #[test]
    fn record_size_budget_and_available_bytes_are_checked_before_any_copy() {
        for bytes in [vec![], vec![0], vec![0, 0], vec![1, 0], vec![0, 0x80, 0, 0x80]] {
            assert_eq!(checked_object(&bytes, 0, 1), Err(StrictError::Malformed));
        }
        let length = budget::RECORD_BYTES + 1;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&((length as u16 & 0x7fff) | 0x8000).to_le_bytes());
        bytes.extend_from_slice(&((length >> 15) as u16).to_le_bytes());
        assert_eq!(checked_object(&bytes, 0, 1), Err(StrictError::Budget));
        let max = budget::RECORD_BYTES;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&((max as u16 & 0x7fff) | 0x8000).to_le_bytes());
        bytes.extend_from_slice(&((max >> 15) as u16).to_le_bytes());
        bytes.resize(4 + max, 0);
        let crc = crc16(&bytes, 0xc0c1);
        bytes.extend_from_slice(&crc.to_le_bytes());
        assert_eq!(checked_object(&bytes, 0, 1).unwrap().body.len(), max);
        bytes[4] ^= 1;
        assert_eq!(checked_object(&bytes, 0, 1), Err(StrictError::Integrity));
    }

    #[test]
    fn size_and_signature_failures_do_not_promote_other_versions() {
        assert_eq!(check_ac1015_regions(R2004).unwrap_err(), StrictError::UnsupportedVersion);
        assert_eq!(check_ac1015_regions(b"AC1021").unwrap_err(), StrictError::UnsupportedVersion);
        assert_eq!(check_ac1015_regions(b"AC1015").unwrap_err(), StrictError::Malformed);
        assert_eq!(check_ac1015_regions(&vec![0; budget::INPUT_BYTES + 1]).unwrap_err(), StrictError::Budget);
        for length in [0, 5, 25, 80, 96, 700, 6013] {
            assert!(check_ac1015_regions(&ORIGINAL[..length]).is_err());
        }
    }

    #[test]
    fn count_range_and_aggregate_budget_check_before_reservation() {
        assert_eq!(checked_count(20_000, 1, 20_000, budget::OBJECTS), Ok(20_000));
        assert_eq!(checked_count(20_001, 1, 20_001, budget::OBJECTS), Err(StrictError::Budget));
        assert_eq!(checked_count(2, usize::MAX, usize::MAX, 2), Err(StrictError::Malformed));
        assert_eq!(checked_count(2, 4, 7, 2), Err(StrictError::Malformed));
        assert_eq!(checked_range(usize::MAX, 1, usize::MAX), Err(StrictError::Malformed));
        let mut budget = SectionBudget::default();
        assert_eq!(budget.charge(budget::SECTION_BYTES), Ok(()));
        assert_eq!(budget.charge(budget::SECTION_BYTES), Ok(()));
        assert_eq!(budget.charge(1), Err(StrictError::Budget));
        assert_eq!(budget.charge(budget::SECTION_BYTES + 1), Err(StrictError::Budget));
    }
}

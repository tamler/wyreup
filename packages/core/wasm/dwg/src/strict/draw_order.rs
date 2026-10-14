use super::budget::OBJECTS;
use super::entity::{Common, Geometry};
use super::inventory::RawOwnership;
use super::{Result, StrictError};
use std::collections::{BTreeMap, BTreeSet};

/// The serialized R2000 ownership chain, not a rendering order or an accepted
/// loss classification. Unresolved records in RawOwnership remain blockers.
#[derive(Debug, PartialEq, Eq)]
pub struct RawBlockLinks {
    pub block: u64,
    pub handles: Vec<u64>,
}

fn links(common: &Common) -> Result<(u64, u64)> {
    match (common.previous, common.next) {
        (Some(previous), Some(next)) => Ok((previous, next)),
        (None, None) => Ok((
            common.handle.checked_sub(1).ok_or(StrictError::Malformed)?,
            common.handle.checked_add(1).ok_or(StrictError::Malformed)?,
        )),
        _ => Err(StrictError::Malformed),
    }
}

/// Validate both endpoints, reciprocal links, exact owner and full membership.
/// ODA v5.4.1 sections20.4.1/2 specify implicit +/-1 only when Nolinks is1.
/// BLOCK/ENDBLK markers are validated separately by the raw ownership reader.
pub fn inspect_ac1015_links(ownership: &RawOwnership) -> Result<Vec<RawBlockLinks>> {
    if ownership.entities.len() > OBJECTS || ownership.blocks.len() > OBJECTS {
        return Err(StrictError::Budget);
    }
    let mut entities = BTreeMap::new();
    for (owner, entity) in &ownership.entities {
        if matches!(entity.geometry, Geometry::BlockBegin(_) | Geometry::BlockEnd) {
            continue;
        }
        if entity.common.handle == 0 || entities.insert(entity.common.handle, (*owner, entity)).is_some() {
            return Err(StrictError::Malformed);
        }
    }
    let mut consumed = BTreeSet::new();
    let mut blocks = BTreeSet::new();
    let mut output = Vec::with_capacity(ownership.blocks.len());
    for block in &ownership.blocks {
        if block.handle == 0 || !blocks.insert(block.handle) {
            return Err(StrictError::Malformed);
        }
        let (first, last) = match (block.first, block.last) {
            (Some(first), Some(last)) => (first, last),
            _ => return Err(StrictError::UnsupportedFeature),
        };
        if (first == 0) != (last == 0) {
            return Err(StrictError::Malformed);
        }
        let mut handles = Vec::new();
        let mut previous = 0;
        let mut current = first;
        while current != 0 {
            if handles.len() == OBJECTS {
                return Err(StrictError::Budget);
            }
            if !consumed.insert(current) {
                return Err(StrictError::Malformed);
            }
            let (owner, entity) = entities.get(&current).ok_or(StrictError::Malformed)?;
            if *owner != block.handle {
                return Err(StrictError::Malformed);
            }
            let (actual_previous, next) = links(&entity.common)?;
            if actual_previous != previous || (current == last) != (next == 0) {
                return Err(StrictError::Malformed);
            }
            handles.push(current);
            previous = current;
            current = next;
        }
        if previous != last {
            return Err(StrictError::Malformed);
        }
        output.push(RawBlockLinks { block: block.handle, handles });
    }
    if consumed.len() != entities.len() {
        return Err(StrictError::Malformed);
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::strict::inventory::inspect_ac1015_ownership;

    const ORIGINAL: &[u8] = include_bytes!("../../tests/fixtures/wyreup-original-AC1015.dwg");

    #[test]
    fn original_ownership_chains_include_every_nonmarker_entity_once() {
        let ownership = inspect_ac1015_ownership(ORIGINAL).unwrap();
        let chains = inspect_ac1015_links(&ownership).unwrap();
        for (block, handles) in [
            (0x40, vec![0x48, 0x49, 0x4a, 0x4f]),
            (0x44, vec![0x47, 0x50, 0x51]),
            (0x4b, vec![0x4e]),
        ] {
            assert_eq!(chains.iter().find(|chain| chain.block == block).unwrap().handles, handles);
        }
        assert!(!ownership.unresolved_records.is_empty());
    }

    #[test]
    fn broken_reciprocal_cycle_owner_endpoint_and_unrepresented_members_fail() {
        for variant in 0..6 {
            let mut ownership = inspect_ac1015_ownership(ORIGINAL).unwrap();
            match variant {
                0 => ownership.entities.iter_mut().find(|(_, e)| e.common.handle == 0x49).unwrap().1.common.previous = Some(0),
                1 => ownership.entities.iter_mut().find(|(_, e)| e.common.handle == 0x4f).unwrap().1.common.next = Some(0x48),
                2 => ownership.entities.iter_mut().find(|(_, e)| e.common.handle == 0x49).unwrap().0 = 0x4b,
                3 => ownership.blocks.iter_mut().find(|b| b.handle == 0x40).unwrap().last = Some(0x4a),
                4 => ownership.blocks.iter_mut().find(|b| b.handle == 0x40).unwrap().first = Some(0),
                _ => {
                    let block = ownership.blocks.iter_mut().find(|b| b.handle == 0x40).unwrap();
                    block.first = Some(0);
                    block.last = Some(0);
                },
            }
            assert_eq!(inspect_ac1015_links(&ownership), Err(StrictError::Malformed));
        }
    }

    #[test]
    fn implicit_neighbors_are_checked_without_saturation_or_partial_default() {
        let mut ownership = inspect_ac1015_ownership(ORIGINAL).unwrap();
        let common = &mut ownership.entities.iter_mut().find(|(_, e)| e.common.handle == 0x49).unwrap().1.common;
        assert_eq!(links(common).unwrap(), (0x48, 0x4a));
        common.handle = 0;
        common.previous = None;
        common.next = None;
        assert_eq!(links(common), Err(StrictError::Malformed));
        common.handle = u64::MAX;
        assert_eq!(links(common), Err(StrictError::Malformed));
        common.handle = 1;
        common.next = Some(0);
        assert_eq!(links(common), Err(StrictError::Malformed));
    }
}

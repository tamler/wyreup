use super::budget::{checked_count, OBJECTS};
use super::integrity::check_ac1015_regions;
use super::inventory::ascii_text;
use super::{Result, StrictError};
use ezdwg_core::bit::{BitReader, Endian};

/// Raw R2000 common fields, including fields discarded by upstream geometry
/// structs. Parsing these fields does not resolve ownership or visibility.
#[derive(Debug)]
pub struct Common {
    pub handle: u64,
    pub entity_mode: u8,
    pub graphic_present: bool,
    pub graphic_bytes: u32,
    pub color_index: Option<u16>,
    pub color_flags: u16,
    pub true_color: Option<u32>,
    pub transparency: Option<u32>,
    pub ltype_scale: f64,
    pub ltype_flags: u8,
    pub plotstyle_flags: u8,
    pub invisibility: u16,
    pub lineweight: u8,
    pub owner: Option<u64>,
    pub reactors: Vec<u64>,
    pub xdictionary: u64,
    pub previous: Option<u64>,
    pub next: Option<u64>,
    pub layer: u64,
    pub ltype: Option<u64>,
    pub plotstyle: Option<u64>,
}

#[derive(Debug)]
pub enum Geometry {
    Line { start: [f64; 3], end: [f64; 3] },
    Arc { center: [f64; 3], radius: f64, start: f64, end: f64 },
    Text(RawText),
    Insert(RawInsert),
    Viewport(Box<RawViewport>),
    BlockBegin(String),
    BlockEnd,
}

/// Camera metadata only. DXF id/activation are not invented from dimensions,
/// ordering or status flags; their binary provenance remains unresolved.
#[derive(Debug)]
pub struct RawViewport {
    pub center: [f64; 3],
    pub width: f64,
    pub height: f64,
    pub target: [f64; 3],
    pub direction: [f64; 3],
    pub twist: f64,
    pub view_height: f64,
    pub lens: f64,
    pub front_clip: f64,
    pub back_clip: f64,
    pub snap_angle: f64,
    pub view_center_dcs: [f64; 2],
    pub snap_base: [f64; 2],
    pub snap_spacing: [f64; 2],
    pub grid_spacing: [f64; 2],
    pub circle_zoom: u16,
    pub frozen_count: usize,
    pub status_flags: u32,
    pub style_sheet: String,
    pub render_mode: u8,
    pub ucs_at_origin: bool,
    pub ucs_per_viewport: bool,
    pub ucs_origin: [f64; 3],
    pub ucs_x: [f64; 3],
    pub ucs_y: [f64; 3],
    pub ucs_elevation: f64,
    pub ucs_ortho: u16,
    pub frozen_layers: Vec<u64>,
    pub clip_boundary: u64,
    pub entity_header: u64,
    pub named_ucs: u64,
    pub base_ucs: u64,
}

#[derive(Debug)]
pub struct RawText {
    pub flags: u8,
    pub insertion: [f64; 3],
    pub alignment: Option<[f64; 3]>,
    pub value: String,
    pub height: f64,
    pub width_factor: f64,
    pub rotation: f64,
    pub oblique: f64,
    pub generation: u16,
    pub horizontal_alignment: u16,
    pub vertical_alignment: u16,
    pub style: u64,
}

#[derive(Debug)]
pub struct RawInsert {
    pub position: [f64; 3],
    pub scale_flags: u8,
    pub scale: [f64; 3],
    pub rotation: f64,
    pub has_attributes: bool,
    pub block: u64,
    pub first_attribute: Option<u64>,
    pub last_attribute: Option<u64>,
    pub sequence_end: Option<u64>,
}

#[derive(Debug)]
pub struct RawGeometry {
    pub common: Common,
    pub geometry: Geometry,
    pub thickness: f64,
    pub extrusion: [f64; 3],
}

fn read<T>(value: ezdwg_core::core::result::Result<T>) -> Result<T> {
    value.map_err(|_| StrictError::Malformed)
}

fn number(value: f64) -> Result<f64> {
    if !value.is_finite() || value.abs() > 1e9 {
        return Err(StrictError::Malformed);
    }
    Ok(value)
}

fn point(value: (f64, f64, f64)) -> Result<[f64; 3]> {
    Ok([number(value.0)?, number(value.1)?, number(value.2)?])
}

fn raw_pair(reader: &mut BitReader<'_>) -> Result<[f64; 2]> {
    Ok([number(read(reader.read_rd(Endian::Little))?)?, number(read(reader.read_rd(Endian::Little))?)?])
}

pub(super) fn reference(reader: &mut BitReader<'_>, base: u64) -> Result<u64> {
    let handle = read(reader.read_h())?;
    match handle.code {
        0..=5 => Ok(handle.value),
        6 if handle.counter == 0 => base.checked_add(1).ok_or(StrictError::Malformed),
        8 if handle.counter == 0 => base.checked_sub(1).ok_or(StrictError::Malformed),
        10 => base.checked_add(handle.value).ok_or(StrictError::Malformed),
        12 => base.checked_sub(handle.value).ok_or(StrictError::Malformed),
        _ => Err(StrictError::Malformed),
    }
}

pub(super) fn parse(body: &[u8], expected_handle: u64, text_budget: &mut usize) -> Result<RawGeometry> {
    let mut reader = BitReader::new(body);
    reader.set_pre_r2004_layout(true);
    let type_code = read(reader.read_bs())?;
    if ![0x13, 0x11, 1, 7, 0x22, 4, 5].contains(&type_code) {
        return Err(StrictError::UnsupportedEntity);
    }
    let data_end = u64::from(read(reader.read_rl(Endian::Little))?);
    if data_end > reader.total_bits() || data_end < reader.tell_bits() {
        return Err(StrictError::Malformed);
    }
    let handle = read(reader.read_h())?;
    if handle.code != 0 || handle.value != expected_handle {
        return Err(StrictError::Malformed);
    }
    if read(reader.read_bs())? != 0 {
        return Err(StrictError::UnsupportedFeature);
    }
    let graphic_present = read(reader.read_b())? != 0;
    let graphic_bytes = if graphic_present { read(reader.read_rl(Endian::Little))? } else { 0 };
    if graphic_bytes != 0 {
        return Err(StrictError::UnsupportedProxy);
    }
    let entity_mode = read(reader.read_bb())?;
    if entity_mode > 2 {
        return Err(StrictError::Malformed);
    }
    let reactor_count = read(reader.read_bl())? as usize;
    if reactor_count > OBJECTS {
        return Err(StrictError::Budget);
    }
    let links = read(reader.read_b())? == 0;
    let mut color_index = None;
    let mut color_flags = 0;
    let mut true_color = None;
    let mut transparency = None;
    if read(reader.read_b())? == 0 {
        if read(reader.read_b())? != 0 {
            color_index = Some(u16::from(read(reader.read_rc())?));
        } else {
            color_flags = read(reader.read_rs(Endian::Little))?;
            color_index = Some(color_flags & 0x1ff);
            if color_flags & 0x8000 != 0 {
                true_color = Some(read(reader.read_bl())?);
            }
            if color_flags & 0x2000 != 0 {
                transparency = Some(read(reader.read_bl())?);
            }
        }
    } else {
        read(reader.read_b())?;
    }
    let ltype_scale = number(read(reader.read_bd())?)?;
    let ltype_flags = read(reader.read_bb())?;
    let plotstyle_flags = read(reader.read_bb())?;
    let invisibility = read(reader.read_bs())?;
    let lineweight = read(reader.read_rc())?;
    let mut geometry;
    let thickness;
    let extrusion;
    if type_code == 0x13 {
        let zero_z = read(reader.read_b())? != 0;
        let start_x = number(read(reader.read_rd(Endian::Little))?)?;
        let end_x = number(read(reader.read_dd(start_x))?)?;
        let start_y = number(read(reader.read_rd(Endian::Little))?)?;
        let end_y = number(read(reader.read_dd(start_y))?)?;
        let (start_z, end_z) = if zero_z {
            (0.0, 0.0)
        } else {
            let start = number(read(reader.read_rd(Endian::Little))?)?;
            (start, number(read(reader.read_dd(start))?)?)
        };
        thickness = number(read(reader.read_bt())?)?;
        extrusion = point(read(reader.read_be())?)?;
        geometry = Geometry::Line { start: [start_x, start_y, start_z], end: [end_x, end_y, end_z] };
    } else if type_code == 0x11 {
        let center = point(read(reader.read_3bd())?)?;
        let radius = number(read(reader.read_bd())?)?;
        thickness = number(read(reader.read_bt())?)?;
        extrusion = point(read(reader.read_be())?)?;
        let start = number(read(reader.read_bd())?)?;
        let end = number(read(reader.read_bd())?)?;
        geometry = Geometry::Arc { center, radius, start, end };
    } else if type_code == 1 {
        // R2000 TEXT data flags supply explicit format-defined defaults.
        // No later-version string-stream fallback or field rescoring is used.
        let flags = read(reader.read_rc())?;
        let elevation = if flags & 1 == 0 { number(read(reader.read_rd(Endian::Little))?)? } else { 0.0 };
        let x = number(read(reader.read_rd(Endian::Little))?)?;
        let y = number(read(reader.read_rd(Endian::Little))?)?;
        let alignment = if flags & 2 == 0 {
            Some([number(read(reader.read_dd(x))?)?, number(read(reader.read_dd(y))?)?, elevation])
        } else { None };
        extrusion = point(read(reader.read_be())?)?;
        thickness = number(read(reader.read_bt())?)?;
        let oblique = if flags & 4 == 0 { number(read(reader.read_rd(Endian::Little))?)? } else { 0.0 };
        let rotation = if flags & 8 == 0 { number(read(reader.read_rd(Endian::Little))?)? } else { 0.0 };
        let height = number(read(reader.read_rd(Endian::Little))?)?;
        let width_factor = if flags & 16 == 0 { number(read(reader.read_rd(Endian::Little))?)? } else { 1.0 };
        let value = ascii_text(&mut reader, text_budget)?;
        let generation = if flags & 32 == 0 { read(reader.read_bs())? } else { 0 };
        let horizontal_alignment = if flags & 64 == 0 { read(reader.read_bs())? } else { 0 };
        let vertical_alignment = if flags & 128 == 0 { read(reader.read_bs())? } else { 0 };
        geometry = Geometry::Text(RawText {
            flags, insertion: [x, y, elevation], alignment, value, height,
            width_factor, rotation, oblique, generation, horizontal_alignment,
            vertical_alignment, style: 0,
        });
    } else if type_code == 7 {
        let position = point(read(reader.read_3bd())?)?;
        let scale_flags = read(reader.read_bb())?;
        let scale = match scale_flags {
            3 => [1.0, 1.0, 1.0],
            1 => [1.0, number(read(reader.read_dd(1.0))?)?, number(read(reader.read_dd(1.0))?)?],
            2 => { let x = number(read(reader.read_rd(Endian::Little))?)?; [x, x, x] },
            0 => { let x = number(read(reader.read_rd(Endian::Little))?)?; [x, number(read(reader.read_dd(x))?)?, number(read(reader.read_dd(x))?)?] },
            _ => return Err(StrictError::Malformed),
        };
        let rotation = number(read(reader.read_bd())?)?;
        extrusion = point(read(reader.read_3bd())?)?;
        thickness = 0.0;
        let has_attributes = read(reader.read_b())? != 0;
        geometry = Geometry::Insert(RawInsert {
            position, scale_flags, scale, rotation, has_attributes, block: 0,
            first_attribute: None, last_attribute: None, sequence_end: None,
        });
    } else if type_code == 0x22 {
        let center = point(read(reader.read_3bd())?)?;
        let width = number(read(reader.read_bd())?)?;
        let height = number(read(reader.read_bd())?)?;
        let target = point(read(reader.read_3bd())?)?;
        let direction = point(read(reader.read_3bd())?)?;
        let twist = number(read(reader.read_bd())?)?;
        let view_height = number(read(reader.read_bd())?)?;
        let lens = number(read(reader.read_bd())?)?;
        let front_clip = number(read(reader.read_bd())?)?;
        let back_clip = number(read(reader.read_bd())?)?;
        let snap_angle = number(read(reader.read_bd())?)?;
        let view_center_dcs = raw_pair(&mut reader)?;
        let snap_base = raw_pair(&mut reader)?;
        let snap_spacing = raw_pair(&mut reader)?;
        let grid_spacing = raw_pair(&mut reader)?;
        let circle_zoom = read(reader.read_bs())?;
        let frozen_count = read(reader.read_bl())? as usize;
        if frozen_count > OBJECTS { return Err(StrictError::Budget); }
        let status_flags = read(reader.read_bl())?;
        let style_sheet = ascii_text(&mut reader, text_budget)?;
        let render_mode = read(reader.read_rc())?;
        let ucs_at_origin = read(reader.read_b())? != 0;
        let ucs_per_viewport = read(reader.read_b())? != 0;
        let ucs_origin = point(read(reader.read_3bd())?)?;
        let ucs_x = point(read(reader.read_3bd())?)?;
        let ucs_y = point(read(reader.read_3bd())?)?;
        let ucs_elevation = number(read(reader.read_bd())?)?;
        let ucs_ortho = read(reader.read_bs())?;
        thickness = 0.0;
        // VIEWPORT has no entity extrusion field; camera direction and UCS
        // above retain its orientation. This is not a planar emission gate.
        extrusion = [0.0, 0.0, 1.0];
        geometry = Geometry::Viewport(Box::new(RawViewport {
            center, width, height, target, direction, twist, view_height, lens,
            front_clip, back_clip, snap_angle, view_center_dcs, snap_base,
            snap_spacing, grid_spacing, circle_zoom, frozen_count, status_flags,
            style_sheet, render_mode, ucs_at_origin, ucs_per_viewport, ucs_origin,
            ucs_x, ucs_y, ucs_elevation, ucs_ortho, frozen_layers: Vec::new(),
            clip_boundary: 0, entity_header: 0, named_ucs: 0, base_ucs: 0,
        }));
    } else {
        thickness = 0.0;
        extrusion = [0.0, 0.0, 1.0];
        geometry = if type_code == 4 {
            Geometry::BlockBegin(ascii_text(&mut reader, text_budget)?)
        } else { Geometry::BlockEnd };
    }
    if reader.tell_bits() != data_end {
        return Err(StrictError::Malformed);
    }
    let owner = if entity_mode == 0 { Some(reference(&mut reader, handle.value)?) } else { None };
    checked_count(reactor_count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
    let mut reactors = Vec::with_capacity(reactor_count);
    for _ in 0..reactor_count {
        reactors.push(reference(&mut reader, handle.value)?);
    }
    let xdictionary = reference(&mut reader, handle.value)?;
    let (previous, next) = if links {
        (Some(reference(&mut reader, handle.value)?), Some(reference(&mut reader, handle.value)?))
    } else {
        (None, None)
    };
    let layer = reference(&mut reader, handle.value)?;
    if layer == 0 {
        return Err(StrictError::Malformed);
    }
    let ltype = if ltype_flags == 3 { Some(reference(&mut reader, handle.value)?) } else { None };
    let plotstyle = if plotstyle_flags == 3 { Some(reference(&mut reader, handle.value)?) } else { None };
    match &mut geometry {
        Geometry::Text(text) => {
            text.style = reference(&mut reader, handle.value)?;
            if text.style == 0 { return Err(StrictError::Malformed); }
        }
        Geometry::Insert(insert) => {
            insert.block = reference(&mut reader, handle.value)?;
            if insert.block == 0 { return Err(StrictError::Malformed); }
            if insert.has_attributes {
                insert.first_attribute = Some(reference(&mut reader, handle.value)?);
                insert.last_attribute = Some(reference(&mut reader, handle.value)?);
                insert.sequence_end = Some(reference(&mut reader, handle.value)?);
            }
        }
        Geometry::Viewport(viewport) => {
            checked_count(viewport.frozen_count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
            viewport.frozen_layers = Vec::with_capacity(viewport.frozen_count);
            for _ in 0..viewport.frozen_count {
                viewport.frozen_layers.push(reference(&mut reader, handle.value)?);
            }
            viewport.clip_boundary = reference(&mut reader, handle.value)?;
            viewport.entity_header = reference(&mut reader, handle.value)?;
            viewport.named_ucs = reference(&mut reader, handle.value)?;
            viewport.base_ucs = reference(&mut reader, handle.value)?;
        }
        _ => {},
    }
    if reader.total_bits() - reader.tell_bits() >= 8 {
        return Err(StrictError::Malformed);
    }
    while reader.tell_bits() < reader.total_bits() {
        read(reader.read_b())?;
    }
    Ok(RawGeometry {
        common: Common {
            handle: handle.value, entity_mode, graphic_present, graphic_bytes,
            color_index, color_flags, true_color, transparency, ltype_scale, ltype_flags,
            plotstyle_flags, invisibility, lineweight, owner, reactors, xdictionary,
            previous, next, layer, ltype, plotstyle,
        },
        geometry, thickness, extrusion,
    })
}

/// Checksum-checked raw LINE/ARC/TEXT/INSERT/VIEWPORT inspection. This does not accept a complete
/// drawing or resolve referenced handles. Every other requested type fails.
pub fn inspect_ac1015_geometry(bytes: &[u8], handle: u64) -> Result<RawGeometry> {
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
    fn actual_original_line_and_arc_retain_common_and_geometry_fields() {
        let line = inspect_ac1015_geometry(ORIGINAL, 0x48).unwrap();
        match line.geometry {
            Geometry::Line { start, end } => {
                assert_eq!(start, [10.0, 20.0, 0.0]);
                assert_eq!(end, [30.0, 20.0, 0.0]);
            }
            _ => panic!("line type"),
        }
        assert_eq!(line.thickness, 0.0);
        assert_eq!(line.extrusion, [0.0, 0.0, 1.0]);
        assert_eq!(line.common.entity_mode, 2);
        assert_eq!(line.common.owner, None);
        assert_eq!(line.common.layer, 0x3c);
        assert_eq!(line.common.invisibility, 0);
        assert_eq!(line.common.graphic_bytes, 0);
        let arc = inspect_ac1015_geometry(ORIGINAL, 0x49).unwrap();
        match arc.geometry {
            Geometry::Arc { center, radius, start, end } => {
                assert_eq!(center, [15.0, 25.0, 0.0]);
                assert_eq!(radius, 5.0);
                assert_eq!(start, 0.0);
                assert_eq!(end, std::f64::consts::FRAC_PI_2);
            }
            _ => panic!("arc type"),
        }
        let block_line = inspect_ac1015_geometry(ORIGINAL, 0x4e).unwrap();
        assert_eq!(block_line.common.entity_mode, 0);
        assert_eq!(block_line.common.owner, Some(0x4b));
        assert!(matches!(inspect_ac1015_geometry(ORIGINAL, 0x4b), Err(StrictError::UnsupportedEntity)));
    }

    #[test]
    fn original_text_and_insert_preserve_style_alignment_and_normal() {
        let text = inspect_ac1015_geometry(ORIGINAL, 0x4a).unwrap();
        match text.geometry {
            Geometry::Text(raw) => {
                assert_eq!(raw.value, "Wyreup fixture");
                assert_eq!(raw.insertion, [12.0, 24.0, 0.0]);
                assert_eq!(raw.height, 2.0);
                assert_eq!(raw.width_factor, 1.0);
                assert_eq!(raw.rotation, 0.0);
                assert_eq!(raw.oblique, 0.0);
                assert_eq!(raw.generation, 0);
                assert_eq!(raw.horizontal_alignment, 0);
                assert_eq!(raw.vertical_alignment, 0);
                assert_ne!(raw.style, 0);
            }
            _ => panic!("text type"),
        }
        assert_eq!(text.thickness, 0.0);
        assert_eq!(text.extrusion, [0.0, 0.0, 1.0]);
        let insert = inspect_ac1015_geometry(ORIGINAL, 0x4f).unwrap();
        match insert.geometry {
            Geometry::Insert(raw) => {
                assert_eq!(raw.position, [20.0, 30.0, 0.0]);
                assert_eq!(raw.scale, [2.0, 2.0, 2.0]);
                assert_eq!(raw.rotation, std::f64::consts::FRAC_PI_2);
                assert_eq!(raw.block, 0x4b);
                assert!(!raw.has_attributes);
                assert_eq!(raw.first_attribute, None);
                assert_eq!(raw.last_attribute, None);
                assert_eq!(raw.sequence_end, None);
            }
            _ => panic!("insert type"),
        }
        assert_eq!(insert.common.entity_mode, 2);
        assert_eq!(insert.extrusion, [0.0, 0.0, 1.0]);
    }

    #[test]
    fn original_viewport_retains_camera_ucs_and_all_references_without_guessing_id() {
        let viewport = inspect_ac1015_geometry(ORIGINAL, 0x50).unwrap();
        assert_eq!(viewport.common.entity_mode, 1);
        match viewport.geometry {
            Geometry::Viewport(raw) => {
                assert_eq!(raw.center, [100.0, 100.0, 0.0]);
                assert_eq!(raw.width, 160.0);
                assert_eq!(raw.height, 160.0);
                assert_eq!(raw.target, [10.0, 20.0, 0.0]);
                assert_eq!(raw.direction, [0.0, 0.0, 1.0]);
                assert_eq!(raw.view_height, 80.0);
                assert_eq!(raw.view_center_dcs, [0.0, 0.0]);
                assert_eq!(raw.twist, 0.0);
                assert_eq!(raw.render_mode, 0);
                assert_eq!(raw.ucs_origin, [0.0, 0.0, 0.0]);
                assert_eq!(raw.ucs_x, [1.0, 0.0, 0.0]);
                assert_eq!(raw.ucs_y, [0.0, 1.0, 0.0]);
                assert_eq!(raw.clip_boundary, 0);
                assert_eq!(raw.entity_header, 0);
                assert_eq!(raw.named_ucs, 0);
                assert_eq!(raw.base_ucs, 0);
                assert!(raw.frozen_layers.is_empty());
                assert_eq!(raw.frozen_count, 0);
            }
            _ => panic!("viewport type"),
        }
    }

    #[test]
    fn proxy_bytes_are_rejected_before_any_payload_read_or_allocation() {
        let mut writer = BitWriter::new();
        writer.write_bs(0x13).unwrap();
        writer.write_rl(Endian::Little, 1000).unwrap();
        writer.write_rc(1).unwrap();
        writer.write_rc(1).unwrap();
        writer.write_bs(0).unwrap();
        writer.write_b(1).unwrap();
        writer.write_rl(Endian::Little, u32::MAX).unwrap();
        let mut body = writer.into_bytes();
        body.resize(125, 0);
        assert!(matches!(parse(&body, 1, &mut 0), Err(StrictError::UnsupportedProxy)));
    }

    #[test]
    fn relative_handles_do_not_saturate_and_unknown_codes_fail() {
        for (bytes, base) in [(&[0x60u8][..], u64::MAX), (&[0x80][..], 0), (&[0xc1, 5][..], 4), (&[0xa1, 1][..], u64::MAX), (&[0xf0][..], 1), (&[0x61, 1][..], 1)] {
            assert_eq!(reference(&mut BitReader::new(bytes), base), Err(StrictError::Malformed));
        }
        assert_eq!(reference(&mut BitReader::new(&[0x60]), 1), Ok(2));
        assert_eq!(reference(&mut BitReader::new(&[0xc1, 3]), 5), Ok(2));
        for value in [f64::NAN, f64::INFINITY, -f64::INFINITY, 1e9 + 1.0] {
            assert_eq!(number(value), Err(StrictError::Malformed));
        }
    }
}

use super::budget::{checked_count, OBJECTS};
use super::entity::reference;
use super::inventory::{ascii_text, inventory_ac1015};
use super::{Result, StrictError};
use ezdwg_core::bit::{BitReader, Endian};

/// Raw R2000 LAYOUT and PLOTSETTINGS fields. No paper fitting, unit inference,
/// active-layout selection or viewport eligibility is performed here.
#[derive(Debug)]
pub struct RawLayout {
    pub handle: u64,
    pub page_setup: String,
    pub printer: String,
    pub plot_flags: u16,
    pub margins_mm: [f64; 4],
    pub sheet_mm: [f64; 2],
    pub paper_size: String,
    pub plot_origin_mm: [f64; 2],
    pub paper_units: u16,
    pub rotation: u16,
    pub plot_type: u16,
    pub window_min: [f64; 2],
    pub window_max: [f64; 2],
    pub plot_view: String,
    pub scale_numerator: f64,
    pub scale_denominator: f64,
    pub style_sheet: String,
    pub scale_type: u16,
    pub scale_factor: f64,
    pub paper_image_origin: [f64; 2],
    pub name: String,
    pub tab_order: u32,
    pub flags: u16,
    pub ucs_origin: [f64; 3],
    pub limits_min: [f64; 2],
    pub limits_max: [f64; 2],
    pub insertion_base: [f64; 3],
    pub ucs_x: [f64; 3],
    pub ucs_y: [f64; 3],
    pub elevation: f64,
    pub ortho_view: u16,
    pub extents_min: [f64; 3],
    pub extents_max: [f64; 3],
    pub parent: u64,
    pub reactors: Vec<u64>,
    pub xdictionary: u64,
    pub block: u64,
    pub last_active_viewport: u64,
    pub base_ucs: u64,
    pub named_ucs: u64,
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

fn bd(reader: &mut BitReader<'_>) -> Result<f64> {
    number(read(reader.read_bd())?)
}

fn pair(reader: &mut BitReader<'_>) -> Result<[f64; 2]> {
    Ok([bd(reader)?, bd(reader)?])
}

fn raw_pair(reader: &mut BitReader<'_>) -> Result<[f64; 2]> {
    Ok([number(read(reader.read_rd(Endian::Little))?)?, number(read(reader.read_rd(Endian::Little))?)?])
}

fn point(reader: &mut BitReader<'_>) -> Result<[f64; 3]> {
    Ok([bd(reader)?, bd(reader)?, bd(reader)?])
}

fn parse(body: &[u8], expected: u64, class: u16, text_budget: &mut usize) -> Result<RawLayout> {
    let mut reader = BitReader::new(body);
    reader.set_pre_r2004_layout(true);
    if read(reader.read_bs())? != class {
        return Err(StrictError::Malformed);
    }
    let data_end = u64::from(read(reader.read_rl(Endian::Little))?);
    if data_end > reader.total_bits() || data_end < reader.tell_bits() {
        return Err(StrictError::Malformed);
    }
    let self_handle = read(reader.read_h())?;
    if self_handle.code != 0 || self_handle.value != expected {
        return Err(StrictError::Malformed);
    }
    if read(reader.read_bs())? != 0 {
        return Err(StrictError::UnsupportedFeature);
    }
    let reactor_count = read(reader.read_bl())? as usize;
    if reactor_count > OBJECTS {
        return Err(StrictError::Budget);
    }
    let page_setup = ascii_text(&mut reader, text_budget)?;
    let printer = ascii_text(&mut reader, text_budget)?;
    let plot_flags = read(reader.read_bs())?;
    let margins_mm = [bd(&mut reader)?, bd(&mut reader)?, bd(&mut reader)?, bd(&mut reader)?];
    let sheet_mm = pair(&mut reader)?;
    let paper_size = ascii_text(&mut reader, text_budget)?;
    let plot_origin_mm = pair(&mut reader)?;
    let paper_units = read(reader.read_bs())?;
    let rotation = read(reader.read_bs())?;
    let plot_type = read(reader.read_bs())?;
    let window_min = pair(&mut reader)?;
    let window_max = pair(&mut reader)?;
    let plot_view = ascii_text(&mut reader, text_budget)?;
    let scale_numerator = bd(&mut reader)?;
    let scale_denominator = bd(&mut reader)?;
    let style_sheet = ascii_text(&mut reader, text_budget)?;
    let scale_type = read(reader.read_bs())?;
    let scale_factor = bd(&mut reader)?;
    let paper_image_origin = pair(&mut reader)?;
    let name = ascii_text(&mut reader, text_budget)?;
    let tab_order = read(reader.read_bl())?;
    let flags = read(reader.read_bs())?;
    let ucs_origin = point(&mut reader)?;
    let limits_min = raw_pair(&mut reader)?;
    let limits_max = raw_pair(&mut reader)?;
    let insertion_base = point(&mut reader)?;
    let ucs_x = point(&mut reader)?;
    let ucs_y = point(&mut reader)?;
    let elevation = bd(&mut reader)?;
    let ortho_view = read(reader.read_bs())?;
    let extents_min = point(&mut reader)?;
    let extents_max = point(&mut reader)?;
    if name.is_empty() || reader.tell_bits() != data_end {
        return Err(StrictError::Malformed);
    }
    let parent = reference(&mut reader, expected)?;
    checked_count(reactor_count, 1, ((reader.total_bits() - reader.tell_bits()) / 8) as usize, OBJECTS)?;
    let mut reactors = Vec::with_capacity(reactor_count);
    for _ in 0..reactor_count {
        reactors.push(reference(&mut reader, expected)?);
    }
    let xdictionary = reference(&mut reader, expected)?;
    let block = reference(&mut reader, expected)?;
    let last_active_viewport = reference(&mut reader, expected)?;
    let base_ucs = reference(&mut reader, expected)?;
    let named_ucs = reference(&mut reader, expected)?;
    if parent == 0 || block == 0 || reader.total_bits() - reader.tell_bits() >= 8 {
        return Err(StrictError::Malformed);
    }
    while reader.tell_bits() < reader.total_bits() {
        read(reader.read_b())?;
    }
    Ok(RawLayout {
        handle: expected, page_setup, printer, plot_flags, margins_mm, sheet_mm,
        paper_size, plot_origin_mm, paper_units, rotation, plot_type, window_min,
        window_max, plot_view, scale_numerator, scale_denominator, style_sheet,
        scale_type, scale_factor, paper_image_origin, name, tab_order, flags,
        ucs_origin, limits_min, limits_max, insertion_base, ucs_x, ucs_y, elevation,
        ortho_view, extents_min, extents_max, parent, reactors, xdictionary, block,
        last_active_viewport, base_ucs, named_ucs,
    })
}

/// All raw LAYOUT records, identified only by the checked CLASS records.
/// R2000 has no per-layout viewport array; block ownership must supply it.
pub fn inspect_ac1015_layouts(bytes: &[u8]) -> Result<Vec<RawLayout>> {
    let inventory = inventory_ac1015(bytes)?;
    let mut result = Vec::new();
    let mut text_budget = 0;
    for object in &inventory.objects {
        let Some(class) = inventory.classes.iter().find(|class| class.number == object.type_code) else { continue; };
        if class.dxf_name != "LAYOUT" { continue; }
        if class.cpp_name != "AcDbLayout" || class.item_class != 0x1f3 || class.zombie {
            return Err(StrictError::UnsupportedFeature);
        }
        if result.len() == 16 { return Err(StrictError::Budget); }
        let record = inventory.checked.objects.iter().find(|record| record.handle == object.handle).ok_or(StrictError::Malformed)?;
        result.push(parse(&bytes[record.body.clone()], object.handle, class.number, &mut text_budget)?);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    const ORIGINAL: &[u8] = include_bytes!("../../tests/fixtures/wyreup-original-AC1015.dwg");

    #[test]
    fn original_layout_retains_physical_and_ucs_metadata() {
        let layouts = inspect_ac1015_layouts(ORIGINAL).unwrap();
        let layout = layouts.iter().find(|layout| layout.name == "Layout1").unwrap();
        assert_eq!(layout.sheet_mm, [210.0, 297.0]);
        assert_eq!(layout.paper_units, 1);
        assert_eq!(layout.rotation, 0);
        assert_eq!(layout.plot_type, 5);
        assert_eq!(layout.plot_flags, 0);
        assert_eq!(layout.plot_origin_mm, [0.0, 0.0]);
        assert_eq!(layout.scale_numerator, 1.0);
        assert_eq!(layout.scale_denominator, 1.0);
        assert_eq!(layout.ucs_origin, [0.0, 0.0, 0.0]);
        assert_eq!(layout.ucs_x, [1.0, 0.0, 0.0]);
        assert_eq!(layout.ucs_y, [0.0, 1.0, 0.0]);
        assert_ne!(layout.block, 0);
        assert!(layout.reactors.is_empty());
    }
}

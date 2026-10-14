use super::{Result, StrictError};

pub const INPUT_BYTES: usize = 4 * 1024 * 1024;
pub const SECTION_BYTES: usize = 16 * 1024 * 1024;
pub const TOTAL_SECTION_BYTES: usize = 32 * 1024 * 1024;
pub const RECORD_BYTES: usize = 1024 * 1024;
pub const OBJECTS: usize = 20_000;
pub const PAGES: usize = 4096;

pub fn checked_range(start: usize, length: usize, available: usize) -> Result<std::ops::Range<usize>> {
    let end = start.checked_add(length).ok_or(StrictError::Malformed)?;
    if end > available {
        return Err(StrictError::Malformed);
    }
    Ok(start..end)
}

pub fn checked_count(count: usize, width: usize, available: usize, limit: usize) -> Result<usize> {
    if count > limit {
        return Err(StrictError::Budget);
    }
    let bytes = count.checked_mul(width).ok_or(StrictError::Malformed)?;
    if bytes > available {
        return Err(StrictError::Malformed);
    }
    Ok(bytes)
}

#[derive(Default)]
pub struct SectionBudget {
    used: usize,
}

impl SectionBudget {
    pub fn charge(&mut self, length: usize) -> Result<()> {
        if length > SECTION_BYTES {
            return Err(StrictError::Budget);
        }
        let next = self.used.checked_add(length).ok_or(StrictError::Budget)?;
        if next > TOTAL_SECTION_BYTES {
            return Err(StrictError::Budget);
        }
        self.used = next;
        Ok(())
    }
}

pub mod budget;
pub mod block;
pub mod entity;
pub mod integrity;
pub mod inventory;
pub mod layer;
pub mod layout;
pub mod draw_order;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StrictError {
    Malformed,
    Integrity,
    Budget,
    UnsupportedVersion,
    UnsupportedEntity,
    UnsupportedFeature,
    UnsupportedProxy,
}

pub type Result<T> = std::result::Result<T, StrictError>;

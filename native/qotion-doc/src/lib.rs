//! Page documents for the Qotion phone apps. A page body is a Yjs document that the web editor, the phones and
//! the server change at the same time; this library merges those changes and speaks the `/collab` protocol.
//! Everything on screen belongs to the Kotlin and Swift apps.
mod blocks;
mod inline;
mod node;
mod session;

pub use blocks::{Block, Caret, Cell, CellRef, PropValue};
pub use inline::{Embed, Run, Style, StyleChange, EMBED_CHAR};
pub use session::{DocError, PageDoc, Peer, Received, SyncEvent};

uniffi::setup_scaffolding!();

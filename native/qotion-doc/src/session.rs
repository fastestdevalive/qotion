//! The `/collab` protocol (Hocuspocus 4) and the document it keeps in step with the server.
use crate::blocks::{self, Block, Caret, CellRef, Editor, PropValue};
use crate::inline::{Embed, Style, StyleChange};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use yrs::encoding::read::{Cursor, Read};
use yrs::encoding::write::Write;
use yrs::undo::Options as UndoOptions;
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Doc, OffsetKind, Options, ReadTxn, StateVector, Transact, UndoManager, Update, XmlFragmentRef};

const FRAGMENT: &str = "document-store";
const LOCAL: &str = "local";
const PROVIDER_VERSION: &str = "4.9.0";

const SYNC: u32 = 0;
const AWARENESS: u32 = 1;
const AUTH: u32 = 2;
const QUERY_AWARENESS: u32 = 3;
const STATELESS: u32 = 5;
const CLOSE: u32 = 7;
const SYNC_STATUS: u32 = 8;
const PING: u8 = 9;
const PONG: u8 = 10;

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum DocError {
    #[error("The saved page could not be read")]
    Unreadable,
}

/// What a server message meant for the screen.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum SyncEvent {
    /// The server accepted this page; `read_only` when it takes no edits.
    Opened { read_only: bool },
    Denied { reason: String },
    /// Everything the server has is here.
    Synced,
    Changed,
    /// The server saved an edit, or everything when `pending` is 0.
    Saved { pending: u32 },
    Stateless { payload: String },
    PeersChanged,
    Closed { reason: String },
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Received {
    pub replies: Vec<Vec<u8>>,
    pub events: Vec<SyncEvent>,
}

/// Someone else who has the page open.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Peer {
    pub user_id: String,
    pub name: String,
    pub color: String,
}

struct State {
    undo: UndoManager,
    /// Edits made here and not yet handed to the socket.
    outbox: Vec<Vec<u8>>,
    opened: bool,
    pending: u32,
    me: Option<String>,
    clock: u32,
    peers: HashMap<u64, (u32, Option<Peer>)>,
}

#[derive(uniffi::Object)]
pub struct PageDoc {
    page_id: String,
    doc: Doc,
    root: XmlFragmentRef,
    state: Mutex<State>,
    updates: Arc<Mutex<Vec<Vec<u8>>>>,
}

fn read_var<'a>(input: &mut Cursor<'a>) -> Option<u32> {
    input.read_var().ok()
}

impl PageDoc {
    fn frame(&self, kind: u32, body: impl FnOnce(&mut Vec<u8>)) -> Vec<u8> {
        let mut out = vec![];
        out.write_string(&self.page_id);
        out.write_var(kind);
        body(&mut out);
        out
    }

    fn edit<R>(&self, f: impl FnOnce(&mut Editor) -> R) -> R {
        let mut state = self.state.lock().unwrap();
        let result = {
            let mut txn = self.doc.transact_mut_with(LOCAL);
            f(&mut Editor { root: &self.root, txn: &mut txn })
        };
        self.collect(&mut state);
        result
    }

    /// Moves what the document just emitted to the outbox.
    fn collect(&self, state: &mut State) {
        state.outbox.append(&mut self.updates.lock().unwrap());
    }

    fn awareness_frame(&self, state: &mut State) -> Option<Vec<u8>> {
        let me = state.me.clone()?;
        state.clock += 1;
        let clock = state.clock;
        Some(self.frame(AWARENESS, |out| {
            let mut update: Vec<u8> = vec![];
            update.write_var(1u32);
            update.write_var(self.doc.client_id().get());
            update.write_var(clock);
            update.write_string(&me);
            out.write_buf(&update);
        }))
    }

    fn receive_sync(&self, input: &mut Cursor, state: &mut State, out: &mut Received) -> Option<()> {
        match read_var(input)? {
            0 => {
                let theirs = StateVector::decode_v1(input.read_buf().ok()?).ok()?;
                let missing = self.doc.transact().encode_diff_v1(&theirs);
                out.replies.push(self.frame(SYNC, |f| {
                    f.write_var(1u32);
                    f.write_buf(&missing);
                }));
            }
            step @ (1 | 2) => {
                let update = Update::decode_v1(input.read_buf().ok()?).ok()?;
                let before = self.doc.transact().state_vector();
                let deleted = self.doc.transact().snapshot().delete_set;
                self.doc.transact_mut_with("server").apply_update(update).ok()?;
                self.updates.lock().unwrap().clear();
                let after = self.doc.transact().snapshot();
                if after.state_map != before || after.delete_set != deleted {
                    out.events.push(SyncEvent::Changed);
                }
                if step == 1 {
                    out.events.push(SyncEvent::Synced);
                }
            }
            _ => {}
        }
        let _ = state;
        Some(())
    }

    fn receive_awareness(&self, input: &mut Cursor, state: &mut State, out: &mut Received) -> Option<()> {
        let update = input.read_buf().ok()?;
        let mut input = Cursor::new(update);
        for _ in 0..read_var(&mut input)? {
            let client: u64 = input.read_var().ok()?;
            let clock = read_var(&mut input)?;
            let json: serde_json::Value = serde_json::from_str(input.read_string().ok()?).unwrap_or_default();
            if client == self.doc.client_id().get() || state.peers.get(&client).is_some_and(|(c, _)| *c > clock) {
                continue;
            }
            let text = |key: &str| json["user"][key].as_str().map(str::to_string);
            let peer = text("id").map(|user_id| Peer {
                user_id,
                name: text("name").unwrap_or_default(),
                color: text("color").unwrap_or_default(),
            });
            let before = state.peers.insert(client, (clock, peer.clone())).and_then(|(_, p)| p);
            if before != peer && !out.events.contains(&SyncEvent::PeersChanged) {
                out.events.push(SyncEvent::PeersChanged);
            }
        }
        Some(())
    }

    fn receive_message(&self, bytes: &[u8], state: &mut State, out: &mut Received) -> Option<()> {
        if bytes == [PING] {
            out.replies.push(vec![PONG]);
            return Some(());
        }
        let mut input = Cursor::new(bytes);
        if input.read_string().ok()? != self.page_id {
            return None;
        }
        match read_var(&mut input)? {
            SYNC => self.receive_sync(&mut input, state, out)?,
            AWARENESS => self.receive_awareness(&mut input, state, out)?,
            AUTH => match read_var(&mut input)? {
                1 => out.events.push(SyncEvent::Denied { reason: input.read_string().ok()?.to_string() }),
                2 => {
                    state.opened = true;
                    out.events.push(SyncEvent::Opened { read_only: input.read_string().ok()? == "readonly" });
                }
                _ => {}
            },
            QUERY_AWARENESS => out.replies.extend(self.awareness_frame(state)),
            STATELESS => out.events.push(SyncEvent::Stateless { payload: input.read_string().ok()?.to_string() }),
            SYNC_STATUS => {
                // 1, whether read as lib0's signed or unsigned variable-length number.
                if input.read_u8().ok()? == 1 && state.pending > 0 {
                    state.pending -= 1;
                    out.events.push(SyncEvent::Saved { pending: state.pending });
                }
            }
            CLOSE => {
                state.opened = false;
                out.events.push(SyncEvent::Closed { reason: input.read_string().ok()?.to_string() });
            }
            _ => {}
        }
        Some(())
    }
}

#[uniffi::export]
impl PageDoc {
    /// Opens a page, from what `save` returned earlier if there is any.
    #[uniffi::constructor]
    pub fn new(page_id: String, saved: Option<Vec<u8>>) -> Result<Arc<Self>, DocError> {
        let doc = Doc::with_options(Options { offset_kind: OffsetKind::Utf16, ..Options::default() });
        let root = doc.get_or_insert_xml_fragment(FRAGMENT);
        if let Some(saved) = saved {
            let update = Update::decode_v1(&saved).map_err(|_| DocError::Unreadable)?;
            doc.transact_mut().apply_update(update).map_err(|_| DocError::Unreadable)?;
        }
        let updates: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        let sink = updates.clone();
        doc.observe_update_v1("outbox", move |_, event| sink.lock().unwrap().push(event.update.clone()))
            .expect("nothing else is using a new document");
        let mut undo = UndoManager::with_options(UndoOptions::default());
        undo.expand_scope(&doc, &root);
        undo.include_origin(LOCAL);
        Ok(Arc::new(PageDoc {
            page_id,
            doc,
            root,
            state: Mutex::new(State {
                undo,
                outbox: vec![],
                opened: false,
                pending: 0,
                me: None,
                clock: 0,
                peers: HashMap::new(),
            }),
            updates,
        }))
    }

    /// The whole document, to keep on the phone.
    pub fn save(&self) -> Vec<u8> {
        let _state = self.state.lock().unwrap();
        let txn = self.doc.transact();
        txn.encode_state_as_update_v1(&StateVector::default())
    }

    pub fn blocks(&self) -> Vec<Block> {
        let _state = self.state.lock().unwrap();
        blocks::read_all(&self.root, &self.doc.transact())
    }

    /// Who this phone says it is to the other people on the page.
    pub fn set_user(&self, user_id: String, name: String, color: String) {
        let user = serde_json::json!({ "user": { "id": user_id, "name": name, "color": color } });
        self.state.lock().unwrap().me = Some(user.to_string());
    }

    pub fn peers(&self) -> Vec<Peer> {
        let state = self.state.lock().unwrap();
        let mut peers: Vec<Peer> = state.peers.values().filter_map(|(_, p)| p.clone()).collect();
        peers.sort_by(|a, b| (&a.name, &a.user_id).cmp(&(&b.name, &b.user_id)));
        peers.dedup_by(|a, b| a.user_id == b.user_id);
        peers
    }

    /// The first messages on a new socket.
    pub fn connect(&self) -> Vec<Vec<u8>> {
        let mut state = self.state.lock().unwrap();
        state.opened = false;
        // The answer to the server's own first step carries every edit the outbox could hold.
        state.outbox.clear();
        state.pending = 1;
        state.peers.clear();
        let mine = self.doc.transact().state_vector().encode_v1();
        let mut out = vec![
            self.frame(AUTH, |f| {
                f.write_var(0u32);
                f.write_string("");
                f.write_string(PROVIDER_VERSION);
            }),
            self.frame(SYNC, |f| {
                f.write_var(0u32);
                f.write_buf(&mine);
            }),
        ];
        out.extend(self.awareness_frame(&mut state));
        out
    }

    pub fn disconnected(&self) {
        let mut state = self.state.lock().unwrap();
        state.opened = false;
        state.peers.clear();
    }

    pub fn receive(&self, message: Vec<u8>) -> Received {
        let mut state = self.state.lock().unwrap();
        let mut out = Received { replies: vec![], events: vec![] };
        self.receive_message(&message, &mut state, &mut out);
        out
    }

    /// Messages for the edits made since the last call. Empty while the page is not open on the server.
    pub fn take_outgoing(&self) -> Vec<Vec<u8>> {
        let mut state = self.state.lock().unwrap();
        if !state.opened {
            return vec![];
        }
        let updates = std::mem::take(&mut state.outbox);
        state.pending += updates.len() as u32;
        updates
            .iter()
            .map(|update| {
                self.frame(SYNC, |f| {
                    f.write_var(2u32);
                    f.write_buf(update);
                })
            })
            .collect()
    }

    /// Keeps this phone listed on the page; the server forgets a silent client after 30 seconds.
    pub fn heartbeat(&self) -> Option<Vec<u8>> {
        let mut state = self.state.lock().unwrap();
        if state.opened { self.awareness_frame(&mut state) } else { None }
    }

    pub fn replace_text(&self, block_id: String, cell: Option<CellRef>, start: u32, end: u32, text: String, style: Style) -> bool {
        self.edit(|e| e.replace_text(&block_id, &cell, start, end, &text, &style))
    }

    pub fn format(&self, block_id: String, cell: Option<CellRef>, start: u32, end: u32, change: StyleChange) -> bool {
        self.edit(|e| e.format(&block_id, &cell, start, end, &change))
    }

    pub fn insert_embed(&self, block_id: String, cell: Option<CellRef>, offset: u32, embed: Embed) -> bool {
        self.edit(|e| e.insert_embed(&block_id, &cell, offset, &embed))
    }

    pub fn set_prop(&self, block_id: String, key: String, value: PropValue) -> bool {
        self.edit(|e| e.set_prop(&block_id, &key, &value))
    }

    pub fn insert_after(&self, block_id: Option<String>, kind: String, props: HashMap<String, PropValue>) -> Option<String> {
        self.edit(|e| e.insert_after(block_id.as_deref(), &kind, &props))
    }

    pub fn turn_into(&self, block_id: String, kind: String, props: HashMap<String, PropValue>) -> bool {
        self.edit(|e| e.turn_into(&block_id, &kind, &props))
    }

    /// Enter with `start..end` selected. `collapsed`: the block's children are folded away on this phone.
    pub fn enter(&self, block_id: String, start: u32, end: u32, collapsed: bool) -> Option<Caret> {
        self.edit(|e| e.enter(&block_id, start, end, collapsed))
    }

    pub fn backspace_at_start(&self, block_id: String) -> Option<Caret> {
        self.edit(|e| e.backspace_at_start(&block_id))
    }

    /// Applies a Markdown shortcut (`# `, `- `, `[] `, ...) typed at the start of the block, if there is one.
    pub fn apply_shortcut(&self, block_id: String) -> Option<Caret> {
        self.edit(|e| e.apply_shortcut(&block_id))
    }

    pub fn indent(&self, block_id: String) -> bool {
        self.edit(|e| e.indent(&block_id))
    }

    pub fn outdent(&self, block_id: String) -> bool {
        self.edit(|e| e.outdent(&block_id))
    }

    pub fn move_after(&self, block_id: String, after: Option<String>) -> bool {
        self.edit(|e| e.move_after(&block_id, after.as_deref()))
    }

    pub fn move_by_one(&self, block_id: String, down: bool) -> bool {
        self.edit(|e| e.move_by_one(&block_id, down))
    }

    pub fn duplicate(&self, block_id: String) -> Option<String> {
        self.edit(|e| e.duplicate(&block_id))
    }

    pub fn delete(&self, block_ids: Vec<String>) {
        self.edit(|e| e.delete(&block_ids))
    }

    pub fn insert_row(&self, block_id: String, at: u32) -> bool {
        self.edit(|e| e.insert_row(&block_id, at))
    }

    pub fn insert_column(&self, block_id: String, at: u32) -> bool {
        self.edit(|e| e.insert_column(&block_id, at))
    }

    pub fn delete_row(&self, block_id: String, at: u32) -> bool {
        self.edit(|e| e.delete_row(&block_id, at))
    }

    pub fn delete_column(&self, block_id: String, at: u32) -> bool {
        self.edit(|e| e.delete_column(&block_id, at))
    }

    pub fn can_undo(&self) -> bool {
        self.state.lock().unwrap().undo.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.state.lock().unwrap().undo.can_redo()
    }

    pub fn undo(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        let done = state.undo.undo_blocking();
        self.collect(&mut state);
        done
    }

    pub fn redo(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        let done = state.undo.redo_blocking();
        self.collect(&mut state);
        done
    }

    /// Ends the current undo step, so the next edit is undone on its own.
    pub fn end_undo_step(&self) {
        self.state.lock().unwrap().undo.reset();
    }
}

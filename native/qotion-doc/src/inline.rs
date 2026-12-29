//! Text of one block. Offsets count UTF-16 units over the whole block; a mention counts as one unit.
use crate::node::*;
use yrs::types::Attrs;
use yrs::{Any, ReadTxn, Text, TransactionMut, XmlElementRef, XmlFragment, XmlOut, XmlTextPrelim, XmlTextRef};

/// Stands for a mention in a block's plain text.
pub const EMBED_CHAR: &str = "\u{FFFC}";

#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct Style {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub code: bool,
    pub text_color: Option<String>,
    pub background_color: Option<String>,
    pub link: Option<String>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum Embed {
    User { user_id: String },
    Page { page_id: String },
    Date { date: String },
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Run {
    pub text: String,
    pub style: Style,
    pub embed: Option<Embed>,
}

/// One change of style for a range.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum StyleChange {
    Bold { on: bool },
    Italic { on: bool },
    Underline { on: bool },
    Strike { on: bool },
    Code { on: bool },
    TextColor { color: Option<String> },
    BackgroundColor { color: Option<String> },
    Link { href: Option<String> },
}

fn flag(on: bool) -> Any {
    if on { any_map(&[]) } else { Any::Null }
}

fn color(value: &Option<String>) -> Any {
    match value {
        Some(c) if c != "default" => any_map(&[("stringValue", any_str(c))]),
        _ => Any::Null,
    }
}

impl StyleChange {
    fn attrs(&self) -> Attrs {
        let (key, value) = match self {
            StyleChange::Bold { on } => ("bold", flag(*on)),
            StyleChange::Italic { on } => ("italic", flag(*on)),
            StyleChange::Underline { on } => ("underline", flag(*on)),
            StyleChange::Strike { on } => ("strike", flag(*on)),
            StyleChange::Code { on } => ("code", flag(*on)),
            StyleChange::TextColor { color: c } => ("textColor", color(c)),
            StyleChange::BackgroundColor { color: c } => ("backgroundColor", color(c)),
            StyleChange::Link { href } => (
                "link",
                href.as_ref().map(|h| any_map(&[("href", any_str(h))])).unwrap_or(Any::Null),
            ),
        };
        Attrs::from([(key.into(), value)])
    }
}

impl Style {
    pub fn to_attrs(&self) -> Attrs {
        let mut attrs = Attrs::default();
        for (key, on) in [
            ("bold", self.bold),
            ("italic", self.italic),
            ("underline", self.underline),
            ("strike", self.strike),
            ("code", self.code),
        ] {
            if on {
                attrs.insert(key.into(), any_map(&[]));
            }
        }
        for (key, value) in [("textColor", color(&self.text_color)), ("backgroundColor", color(&self.background_color))] {
            if value != Any::Null {
                attrs.insert(key.into(), value);
            }
        }
        if let Some(href) = &self.link {
            attrs.insert("link".into(), any_map(&[("href", any_str(href))]));
        }
        attrs
    }

    fn from_attrs(attrs: &Attrs) -> Style {
        let on = |key: &str| matches!(attrs.get(key), Some(v) if *v != Any::Null && *v != Any::Bool(false));
        let member = |key: &str, field: &str| match attrs.get(key) {
            Some(Any::Map(m)) => match m.get(field) {
                Some(Any::String(s)) => Some(s.to_string()),
                _ => None,
            },
            _ => None,
        };
        Style {
            bold: on("bold"),
            italic: on("italic"),
            underline: on("underline"),
            strike: on("strike"),
            code: on("code"),
            text_color: member("textColor", "stringValue"),
            background_color: member("backgroundColor", "stringValue"),
            link: member("link", "href"),
        }
    }
}

fn embed_of<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> Option<Embed> {
    let get = |key: &str| attr_string(el, txn, key).unwrap_or_default();
    match el.tag().as_ref() {
        "mention" => Some(Embed::User { user_id: get("userId") }),
        "pageMention" => Some(Embed::Page { page_id: get("pageId") }),
        "dateMention" => Some(Embed::Date { date: get("date") }),
        _ => None,
    }
}

fn embed_node(embed: &Embed) -> Node {
    let (tag, key, value) = match embed {
        Embed::User { user_id } => ("mention", "userId", user_id),
        Embed::Page { page_id } => ("pageMention", "pageId", page_id),
        Embed::Date { date } => ("dateMention", "date", date),
    };
    Node::element(tag, vec![(key, any_str(value))], vec![])
}

pub fn read<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> Vec<Run> {
    let mut out: Vec<Run> = vec![];
    for child in el.children(txn) {
        match child {
            XmlOut::Text(t) => {
                for (text, attrs) in text_runs(&t, txn) {
                    let style = Style::from_attrs(&attrs);
                    match out.last_mut() {
                        Some(last) if last.embed.is_none() && last.style == style => last.text.push_str(&text),
                        _ => out.push(Run { text, style, embed: None }),
                    }
                }
            }
            // An inline this version does not know still takes its one unit, so offsets stay right.
            XmlOut::Element(e) => out.push(Run { text: EMBED_CHAR.into(), style: Style::default(), embed: embed_of(&e, txn) }),
            XmlOut::Fragment(_) => {}
        }
    }
    out
}

struct Piece {
    index: u32,
    start: u32,
    len: u32,
    text: Option<XmlTextRef>,
}

fn pieces<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> Vec<Piece> {
    let mut start = 0;
    el.children(txn)
        .enumerate()
        .map(|(i, child)| {
            let (len, text) = match child {
                XmlOut::Text(t) => (t.len(txn), Some(t)),
                _ => (1, None),
            };
            let piece = Piece { index: i as u32, start, len, text };
            start += len;
            piece
        })
        .collect()
}

pub fn len<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> u32 {
    pieces(el, txn).iter().map(|p| p.len).sum()
}

fn delete(txn: &mut TransactionMut, el: &XmlElementRef, start: u32, end: u32) {
    for piece in pieces(el, txn).into_iter().rev() {
        let from = start.max(piece.start);
        let to = end.min(piece.start + piece.len);
        if from >= to {
            continue;
        }
        match piece.text {
            Some(text) => text.remove_range(txn, from - piece.start, to - from),
            None => el.remove_range(txn, piece.index, 1),
        }
    }
}

/// The text node to type into at `offset` (created when there is none) and the offset inside it.
fn text_at(txn: &mut TransactionMut, el: &XmlElementRef, offset: u32) -> (XmlTextRef, u32) {
    let all = pieces(el, txn);
    for piece in &all {
        if let Some(text) = &piece.text {
            if offset >= piece.start && offset <= piece.start + piece.len {
                return (text.clone(), offset - piece.start);
            }
        }
    }
    let index = all.iter().find(|p| p.start >= offset).map(|p| p.index).unwrap_or(all.len() as u32);
    (el.insert(txn, index, XmlTextPrelim::new("")), 0)
}

pub fn replace(txn: &mut TransactionMut, el: &XmlElementRef, start: u32, end: u32, text: &str, style: &Style) {
    let total = len(el, txn);
    let (start, end) = (start.min(total), end.min(total));
    if start < end {
        delete(txn, el, start, end);
    }
    if !text.is_empty() {
        let (node, at) = text_at(txn, el, start);
        insert_run(txn, &node, at, text, style.to_attrs());
    }
}

pub fn format(txn: &mut TransactionMut, el: &XmlElementRef, start: u32, end: u32, change: &StyleChange) {
    for piece in pieces(el, txn) {
        let from = start.max(piece.start);
        let to = end.min(piece.start + piece.len);
        if let (Some(text), true) = (piece.text, from < to) {
            text.format(txn, from - piece.start, to - from, change.attrs());
        }
    }
}

pub fn insert_embed(txn: &mut TransactionMut, el: &XmlElementRef, offset: u32, embed: &Embed) {
    let offset = offset.min(len(el, txn));
    let tail = take_tail(txn, el, offset);
    let end = el.len(txn);
    write_node(txn, el, end, &embed_node(embed));
    append(txn, el, &tail);
}

/// Removes everything from `offset` on and returns it.
pub fn take_tail(txn: &mut TransactionMut, el: &XmlElementRef, offset: u32) -> Vec<Node> {
    let mut tail = vec![];
    for piece in pieces(el, txn) {
        if piece.start + piece.len <= offset {
            continue;
        }
        match &piece.text {
            Some(text) => {
                let skip = offset.saturating_sub(piece.start);
                let mut at = 0;
                let mut runs = vec![];
                for (chunk, attrs) in text_runs(text, txn) {
                    let n = utf16_len(&chunk);
                    if at + n > skip {
                        runs.push((utf16_slice(&chunk, skip.saturating_sub(at), n), attrs));
                    }
                    at += n;
                }
                tail.push(Node::Text(runs));
            }
            None => {
                if let Some(XmlOut::Element(e)) = el.get(txn, piece.index) {
                    tail.push(copy_element(&e, txn));
                }
            }
        }
    }
    let total = len(el, txn);
    if offset < total {
        delete(txn, el, offset, total);
    }
    tail
}

pub fn append(txn: &mut TransactionMut, el: &XmlElementRef, nodes: &[Node]) {
    for node in nodes {
        // Continue the last text node, so one line of text stays one node.
        if let Node::Text(runs) = node {
            let count = el.len(txn);
            if let Some(XmlOut::Text(last)) = count.checked_sub(1).and_then(|i| el.get(txn, i)) {
                for (chunk, attrs) in runs {
                    let at = last.len(txn);
                    insert_run(txn, &last, at, chunk, attrs.clone());
                }
                continue;
            }
        }
        let end = el.len(txn);
        write_node(txn, el, end, node);
    }
}

pub fn copy<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> Vec<Node> {
    match copy_element(el, txn) {
        Node::Element { children, .. } => children,
        Node::Text(_) => vec![],
    }
}


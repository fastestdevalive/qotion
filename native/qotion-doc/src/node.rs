//! Reading, copying and writing the XML nodes BlockNote keeps in a page's Yjs document.
use std::collections::HashMap;
use std::sync::Arc;
use yrs::types::text::YChange;
use yrs::types::Attrs;
use yrs::{
    Any, Out, ReadTxn, Text, TransactionMut, Xml, XmlElementPrelim, XmlElementRef, XmlFragment, XmlOut, XmlTextPrelim,
    XmlTextRef,
};

/// A copy of a node that no longer belongs to a document, so it can be written somewhere else.
/// Yjs cannot move a node: moving is copying and deleting, as the web editor does it.
#[derive(Clone, Debug, PartialEq)]
pub enum Node {
    Element { tag: String, attrs: Vec<(String, Any)>, children: Vec<Node> },
    Text(Vec<(String, Attrs)>),
}

impl Node {
    pub fn element(tag: &str, attrs: Vec<(&str, Any)>, children: Vec<Node>) -> Node {
        Node::Element {
            tag: tag.to_string(),
            attrs: attrs.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
            children,
        }
    }
}

pub fn text_runs<T: ReadTxn>(text: &XmlTextRef, txn: &T) -> Vec<(String, Attrs)> {
    text.diff(txn, YChange::identity)
        .into_iter()
        .filter_map(|d| match d.insert {
            Out::Any(Any::String(s)) => Some((s.to_string(), d.attributes.map(|a| *a).unwrap_or_default())),
            _ => None,
        })
        .collect()
}

pub fn attrs_of<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> Vec<(String, Any)> {
    let mut out: Vec<(String, Any)> = el
        .attributes(txn)
        .filter_map(|(k, v)| match v {
            Out::Any(any) => Some((k.to_string(), any)),
            _ => None,
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub fn copy_element<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> Node {
    Node::Element {
        tag: el.tag().to_string(),
        attrs: attrs_of(el, txn),
        children: el
            .children(txn)
            .filter_map(|c| match c {
                XmlOut::Element(e) => Some(copy_element(&e, txn)),
                XmlOut::Text(t) => Some(Node::Text(text_runs(&t, txn))),
                XmlOut::Fragment(_) => None,
            })
            .collect(),
    }
}

/// Writes a copied node into `parent` at `index`. Returns the element, or None for a text node.
pub fn write_node(txn: &mut TransactionMut, parent: &XmlElementRef, index: u32, node: &Node) -> Option<XmlElementRef> {
    match node {
        Node::Element { tag, attrs, children } => {
            let el = parent.insert(txn, index, XmlElementPrelim::empty(tag.as_str()));
            for (key, value) in attrs {
                el.insert_attribute(txn, key.as_str(), value.clone());
            }
            for (i, child) in children.iter().enumerate() {
                write_node(txn, &el, i as u32, child);
            }
            Some(el)
        }
        Node::Text(runs) => {
            let text = parent.insert(txn, index, XmlTextPrelim::new(""));
            let mut at = 0;
            for (chunk, attrs) in runs {
                insert_run(txn, &text, at, chunk, attrs.clone());
                at += utf16_len(chunk);
            }
            None
        }
    }
}

/// Inserts text with exactly these attributes: marks active at that point are not inherited.
pub fn insert_run(txn: &mut TransactionMut, text: &XmlTextRef, at: u32, chunk: &str, attrs: Attrs) {
    if !chunk.is_empty() {
        text.insert_with_attributes(txn, at, chunk, attrs);
    }
}

pub fn utf16_len(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// `s[start..end]` counted in UTF-16 units, as both phone platforms and Yjs count.
pub fn utf16_slice(s: &str, start: u32, end: u32) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let end = (end as usize).min(units.len());
    let start = (start as usize).min(end);
    String::from_utf16_lossy(&units[start..end])
}

pub fn any_str(s: &str) -> Any {
    Any::String(Arc::from(s))
}

pub fn any_map(entries: &[(&str, Any)]) -> Any {
    let map: HashMap<String, Any> = entries.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
    Any::Map(Arc::new(map))
}

pub fn child_elements<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> Vec<(u32, XmlElementRef)> {
    el.children(txn)
        .enumerate()
        .filter_map(|(i, c)| match c {
            XmlOut::Element(e) => Some((i as u32, e)),
            _ => None,
        })
        .collect()
}

pub fn attr_string<T: ReadTxn>(el: &XmlElementRef, txn: &T, key: &str) -> Option<String> {
    match el.get_attribute(txn, key) {
        Some(Out::Any(Any::String(s))) => Some(s.to_string()),
        _ => None,
    }
}

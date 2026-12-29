//! The block tree: `blockGroup > blockContainer(id) > [content, blockGroup?]`, as BlockNote stores it.
use crate::inline::{self, Embed, Run, Style, StyleChange};
use crate::node::*;
use std::collections::HashMap;
use yrs::{Any, Number, ReadTxn, TransactionMut, Xml, XmlElementRef, XmlFragment, XmlFragmentRef, XmlOut};

pub const LIST_KINDS: [&str; 4] = ["bulletListItem", "numberedListItem", "checkListItem", "toggleListItem"];

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Cell {
    pub runs: Vec<Run>,
    pub header: bool,
}

/// One block as a screen shows it: a flat list in reading order, with its depth.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Block {
    pub id: String,
    pub kind: String,
    pub depth: u32,
    pub parent_id: Option<String>,
    pub has_children: bool,
    /// Plain property values: text as is, numbers in decimal, flags as `true` or `false`.
    pub props: HashMap<String, String>,
    pub runs: Vec<Run>,
    /// Position in its numbered list, for `numberedListItem`.
    pub number: Option<u32>,
    pub table: Option<Vec<Vec<Cell>>>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum PropValue {
    Text { value: String },
    Number { value: i64 },
    Flag { value: bool },
}

/// Where the caret goes after an edit.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct Caret {
    pub block_id: String,
    pub offset: u32,
}

/// The editable text of a block, or of one cell of a table block.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct CellRef {
    pub row: u32,
    pub column: u32,
}

impl PropValue {
    pub fn to_any(&self) -> Any {
        match self {
            PropValue::Text { value } => any_str(value),
            PropValue::Number { value } => Any::Number(Number::Int(*value)),
            PropValue::Flag { value } => Any::Bool(*value),
        }
    }
}

fn prop_text(value: &Any) -> Option<String> {
    match value {
        Any::String(s) => Some(s.to_string()),
        Any::Bool(b) => Some(b.to_string()),
        Any::Number(Number::Int(n)) => Some(n.to_string()),
        Any::Number(Number::Float(n)) => Some(n.to_string()),
        _ => None,
    }
}

pub fn has_text(kind: &str) -> bool {
    !matches!(kind, "divider" | "image" | "file" | "databaseView" | "table")
}

/// The properties BlockNote gives a new block of this kind.
fn defaults(kind: &str) -> Vec<(&'static str, Any)> {
    let color = |bg: &str| vec![("backgroundColor", any_str(bg)), ("textColor", any_str("default"))];
    let text = || {
        let mut v = color("default");
        v.push(("textAlignment", any_str("left")));
        v
    };
    match kind {
        "quote" => color("default"),
        "callout" => {
            let mut v = color("gray");
            v.push(("icon", any_str("💡")));
            v
        }
        "heading" => {
            let mut v = text();
            v.push(("level", Any::Number(Number::Int(1))));
            v.push(("isToggleable", Any::Bool(false)));
            v
        }
        "checkListItem" => {
            let mut v = text();
            v.push(("checked", Any::Bool(false)));
            v
        }
        "codeBlock" => vec![("language", any_str("text"))],
        "divider" => vec![],
        "image" => vec![
            ("textAlignment", any_str("left")),
            ("backgroundColor", any_str("default")),
            ("name", any_str("")),
            ("url", any_str("")),
            ("caption", any_str("")),
            ("showPreview", Any::Bool(true)),
        ],
        "file" => vec![
            ("backgroundColor", any_str("default")),
            ("name", any_str("")),
            ("url", any_str("")),
            ("caption", any_str("")),
        ],
        "databaseView" => vec![("databaseId", any_str("")), ("viewId", any_str(""))],
        "table" => vec![("textColor", any_str("default"))],
        _ => text(),
    }
}

fn cell_node(header: bool, content: Vec<Node>) -> Node {
    Node::element(
        if header { "tableHeader" } else { "tableCell" },
        vec![
            ("textColor", any_str("default")),
            ("backgroundColor", any_str("default")),
            ("textAlignment", any_str("left")),
            ("colspan", Any::Number(Number::Int(1))),
            ("rowspan", Any::Number(Number::Int(1))),
        ],
        vec![Node::element("tableParagraph", vec![], content)],
    )
}

fn content_node(kind: &str, props: &HashMap<String, PropValue>, content: Vec<Node>) -> Node {
    let mut attrs: Vec<(String, Any)> = defaults(kind).into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    for (key, value) in props {
        attrs.retain(|(k, _)| k != key);
        attrs.push((key.clone(), value.to_any()));
    }
    let children = if kind == "table" {
        (0..3)
            .map(|_| Node::element("tableRow", vec![], (0..3).map(|_| cell_node(false, vec![])).collect()))
            .collect()
    } else if has_text(kind) {
        content
    } else {
        vec![]
    };
    Node::Element { tag: kind.to_string(), attrs, children }
}

pub fn new_id() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("random numbers");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

fn container_node(id: &str, content: Node, children: Vec<Node>) -> Node {
    let mut nodes = vec![content];
    if !children.is_empty() {
        nodes.push(Node::element("blockGroup", vec![], children));
    }
    Node::element("blockContainer", vec![("id", any_str(id))], nodes)
}

/// Rebuilds a copied node with fresh block ids, for duplicating.
fn renew_ids(node: Node) -> Node {
    match node {
        Node::Element { tag, mut attrs, children } => {
            if tag == "blockContainer" {
                attrs.retain(|(k, _)| k != "id");
                attrs.push(("id".into(), any_str(&new_id())));
            }
            Node::Element { tag, attrs, children: children.into_iter().map(renew_ids).collect() }
        }
        text => text,
    }
}

/// A block found in the document.
#[derive(Clone)]
struct Found {
    group: XmlElementRef,
    index: u32,
    container: XmlElementRef,
    /// The container this block is nested in, if any.
    parent: Option<XmlElementRef>,
}

fn root_group<T: ReadTxn>(root: &XmlFragmentRef, txn: &T) -> Option<XmlElementRef> {
    root.children(txn).find_map(|c| match c {
        XmlOut::Element(e) if e.tag().as_ref() == "blockGroup" => Some(e),
        _ => None,
    })
}

fn content_of<T: ReadTxn>(container: &XmlElementRef, txn: &T) -> Option<XmlElementRef> {
    child_elements(container, txn).into_iter().map(|(_, e)| e).find(|e| e.tag().as_ref() != "blockGroup")
}

fn group_of<T: ReadTxn>(container: &XmlElementRef, txn: &T) -> Option<XmlElementRef> {
    child_elements(container, txn).into_iter().map(|(_, e)| e).find(|e| e.tag().as_ref() == "blockGroup")
}

fn id_of<T: ReadTxn>(container: &XmlElementRef, txn: &T) -> String {
    attr_string(container, txn, "id").unwrap_or_default()
}

fn kind_of<T: ReadTxn>(container: &XmlElementRef, txn: &T) -> String {
    content_of(container, txn).map(|c| c.tag().to_string()).unwrap_or_default()
}

fn find_in<T: ReadTxn>(group: &XmlElementRef, parent: Option<&XmlElementRef>, id: &str, txn: &T) -> Option<Found> {
    for (index, container) in child_elements(group, txn) {
        if id_of(&container, txn) == id {
            return Some(Found { group: group.clone(), index, container, parent: parent.cloned() });
        }
        if let Some(nested) = group_of(&container, txn) {
            if let Some(found) = find_in(&nested, Some(&container), id, txn) {
                return Some(found);
            }
        }
    }
    None
}

fn find<T: ReadTxn>(root: &XmlFragmentRef, id: &str, txn: &T) -> Option<Found> {
    find_in(&root_group(root, txn)?, None, id, txn)
}

fn read_group<T: ReadTxn>(group: &XmlElementRef, depth: u32, parent_id: Option<&str>, txn: &T, out: &mut Vec<Block>) {
    let mut number = 0;
    for (_, container) in child_elements(group, txn) {
        let Some(content) = content_of(&container, txn) else { continue };
        let id = id_of(&container, txn);
        let kind = content.tag().to_string();
        let nested = group_of(&container, txn);
        let props: HashMap<String, String> =
            attrs_of(&content, txn).into_iter().filter_map(|(k, v)| Some((k, prop_text(&v)?))).collect();
        number = if kind == "numberedListItem" {
            if number == 0 { props.get("start").and_then(|s| s.parse().ok()).unwrap_or(1) } else { number + 1 }
        } else {
            0
        };
        out.push(Block {
            id: id.clone(),
            depth,
            parent_id: parent_id.map(str::to_string),
            has_children: nested.as_ref().is_some_and(|g| !child_elements(g, txn).is_empty()),
            runs: if has_text(&kind) { inline::read(&content, txn) } else { vec![] },
            number: (number > 0).then_some(number),
            table: (kind == "table").then(|| read_table(&content, txn)),
            props,
            kind,
        });
        if let Some(nested) = nested {
            read_group(&nested, depth + 1, Some(&id), txn, out);
        }
    }
}

fn read_table<T: ReadTxn>(table: &XmlElementRef, txn: &T) -> Vec<Vec<Cell>> {
    child_elements(table, txn)
        .into_iter()
        .map(|(_, row)| {
            child_elements(&row, txn)
                .into_iter()
                .map(|(_, cell)| Cell {
                    header: cell.tag().as_ref() == "tableHeader",
                    runs: child_elements(&cell, txn).first().map(|(_, p)| inline::read(p, txn)).unwrap_or_default(),
                })
                .collect()
        })
        .collect()
}

pub fn read_all<T: ReadTxn>(root: &XmlFragmentRef, txn: &T) -> Vec<Block> {
    let mut out = vec![];
    if let Some(group) = root_group(root, txn) {
        read_group(&group, 0, None, txn, &mut out);
    }
    out
}

/// The element holding the text of a block or of one table cell.
fn text_element<T: ReadTxn>(root: &XmlFragmentRef, id: &str, cell: &Option<CellRef>, txn: &T) -> Option<XmlElementRef> {
    let content = content_of(&find(root, id, txn)?.container, txn)?;
    match cell {
        None => has_text(content.tag()).then_some(content),
        Some(at) => {
            let (_, row) = child_elements(&content, txn).into_iter().nth(at.row as usize)?;
            let (_, cell) = child_elements(&row, txn).into_iter().nth(at.column as usize)?;
            child_elements(&cell, txn).into_iter().next().map(|(_, p)| p)
        }
    }
}

/// Every edit of a page. Each returns None (or false) when the block is no longer there.
pub struct Editor<'a, 'doc> {
    pub root: &'a XmlFragmentRef,
    pub txn: &'a mut TransactionMut<'doc>,
}

impl Editor<'_, '_> {
    fn find(&self, id: &str) -> Option<Found> {
        find(self.root, id, self.txn)
    }

    fn write_container(&mut self, group: &XmlElementRef, index: u32, node: &Node) {
        write_node(self.txn, group, index, node);
    }

    fn ensure_group(&mut self, container: &XmlElementRef) -> XmlElementRef {
        if let Some(group) = group_of(container, self.txn) {
            return group;
        }
        let end = container.len(self.txn);
        write_node(self.txn, container, end, &Node::element("blockGroup", vec![], vec![])).expect("an element")
    }

    /// Removes a block, and the group around it when that leaves the group empty (BlockNote allows no empty group).
    fn remove(&mut self, found: &Found) {
        found.group.remove_range(self.txn, found.index, 1);
        if let (Some(parent), true) = (&found.parent, child_elements(&found.group, self.txn).is_empty()) {
            for (index, child) in child_elements(parent, self.txn).into_iter().rev() {
                if child.tag().as_ref() == "blockGroup" {
                    parent.remove_range(self.txn, index, 1);
                }
            }
        }
    }

    pub fn replace_text(&mut self, id: &str, cell: &Option<CellRef>, start: u32, end: u32, text: &str, style: &Style) -> bool {
        let Some(el) = text_element(self.root, id, cell, self.txn) else { return false };
        inline::replace(self.txn, &el, start, end, text, style);
        true
    }

    pub fn format(&mut self, id: &str, cell: &Option<CellRef>, start: u32, end: u32, change: &StyleChange) -> bool {
        let Some(el) = text_element(self.root, id, cell, self.txn) else { return false };
        inline::format(self.txn, &el, start, end, change);
        true
    }

    pub fn insert_embed(&mut self, id: &str, cell: &Option<CellRef>, offset: u32, embed: &Embed) -> bool {
        let Some(el) = text_element(self.root, id, cell, self.txn) else { return false };
        inline::insert_embed(self.txn, &el, offset, embed);
        true
    }

    pub fn set_prop(&mut self, id: &str, key: &str, value: &PropValue) -> bool {
        let Some(content) = self.find(id).and_then(|f| content_of(&f.container, self.txn)) else { return false };
        content.insert_attribute(self.txn, key, value.to_any());
        true
    }

    /// Adds a block after `after`, or first on the page.
    pub fn insert_after(&mut self, after: Option<&str>, kind: &str, props: &HashMap<String, PropValue>) -> Option<String> {
        let id = new_id();
        let node = container_node(&id, content_node(kind, props, vec![]), vec![]);
        let (group, index) = match after {
            Some(after) => {
                let found = self.find(after)?;
                (found.group, found.index + 1)
            }
            None => (root_group(self.root, self.txn)?, 0),
        };
        self.write_container(&group, index, &node);
        Some(id)
    }

    /// Gives a block another kind, keeping its text and children.
    pub fn turn_into(&mut self, id: &str, kind: &str, props: &HashMap<String, PropValue>) -> bool {
        let Some(found) = self.find(id) else { return false };
        let Some((index, old)) =
            child_elements(&found.container, self.txn).into_iter().find(|(_, e)| e.tag().as_ref() != "blockGroup")
        else {
            return false;
        };
        let mut content = if has_text(old.tag()) { inline::copy(&old, self.txn) } else { vec![] };
        if kind == "codeBlock" {
            // Code holds plain text only.
            let text: String = inline::read(&old, self.txn).iter().filter(|r| r.embed.is_none()).map(|r| r.text.as_str()).collect();
            content = vec![Node::Text(vec![(text, Default::default())])];
        }
        let mut props = props.clone();
        // Colours belong to the block, not to its kind; a callout's own background is only its default.
        if old.tag().as_ref() != "callout" && kind != "callout" && has_text(kind) && kind != "codeBlock" {
            for key in ["textColor", "backgroundColor"] {
                if let (Some(value), false) = (attr_string(&old, self.txn, key), props.contains_key(key)) {
                    props.insert(key.into(), PropValue::Text { value });
                }
            }
        }
        let node = content_node(kind, &props, content);
        found.container.remove_range(self.txn, index, 1);
        write_node(self.txn, &found.container, index, &node);
        true
    }

    /// Enter: splits the block at the caret, or leaves an empty list item.
    pub fn enter(&mut self, id: &str, start: u32, end: u32, collapsed: bool) -> Option<Caret> {
        let found = self.find(id)?;
        let content = content_of(&found.container, self.txn)?;
        let kind = content.tag().to_string();
        if !has_text(&kind) {
            return self.insert_after(Some(id), "paragraph", &HashMap::new()).map(|block_id| Caret { block_id, offset: 0 });
        }
        inline::replace(self.txn, &content, start, end, "", &Style::default());
        let length = inline::len(&content, self.txn);
        let is_list = LIST_KINDS.contains(&kind.as_str());
        if length == 0 && is_list {
            if found.parent.is_none() || !self.outdent(id) {
                self.turn_into(id, "paragraph", &HashMap::new());
            }
            return Some(Caret { block_id: id.into(), offset: 0 });
        }
        if start == 0 && length > 0 {
            // At the start of the text the block moves down as it is, so its children stay with it.
            let new_kind = if is_list { kind.as_str() } else { "paragraph" };
            let node = container_node(&new_id(), content_node(new_kind, &HashMap::new(), vec![]), vec![]);
            self.write_container(&found.group, found.index, &node);
            return Some(Caret { block_id: id.into(), offset: 0 });
        }
        let new_kind = if is_list || (start < length && kind == "quote") { kind.clone() } else { "paragraph".into() };
        let tail = inline::take_tail(self.txn, &content, start);
        let new = new_id();
        let has_children = group_of(&found.container, self.txn).is_some_and(|g| !child_elements(&g, self.txn).is_empty());
        let inside = (has_children && !collapsed) || (kind == "toggleListItem" && !collapsed);
        let kind = if inside && new_kind == "toggleListItem" { "paragraph" } else { new_kind.as_str() };
        let node = container_node(&new, content_node(kind, &HashMap::new(), tail), vec![]);
        if inside {
            let group = self.ensure_group(&found.container);
            self.write_container(&group, 0, &node);
        } else {
            self.write_container(&found.group, found.index + 1, &node);
        }
        Some(Caret { block_id: new, offset: 0 })
    }

    /// Backspace at the start of a block: back to plain text, then out of its parent, then into the block above.
    pub fn backspace_at_start(&mut self, id: &str) -> Option<Caret> {
        let found = self.find(id)?;
        let here = Caret { block_id: id.into(), offset: 0 };
        let kind = kind_of(&found.container, self.txn);
        if kind != "paragraph" && has_text(&kind) {
            self.turn_into(id, "paragraph", &HashMap::new());
            return Some(here);
        }
        let is_last = found.index + 1 == found.group.len(self.txn);
        if found.parent.is_some() && is_last && self.outdent(id) {
            return Some(here);
        }
        let all = read_all(self.root, self.txn);
        let at = all.iter().position(|b| b.id == id)?;
        let above = all[..at].last()?.clone();
        let empty = has_text(&kind) && all[at].runs.is_empty();
        if !has_text(&above.kind) {
            // A picture or divider: an empty line goes away, otherwise the block above does.
            let remove = if empty { id } else { above.id.as_str() };
            if above.kind == "table" && !empty {
                return Some(here);
            }
            self.delete(&[remove.to_string()]);
            return Some(if empty { Caret { block_id: above.id, offset: 0 } } else { here });
        }
        let content = content_of(&found.container, self.txn)?;
        let target = content_of(&self.find(&above.id)?.container, self.txn)?;
        let offset = inline::len(&target, self.txn);
        let nodes = if above.kind == "codeBlock" {
            vec![Node::Text(vec![(all[at].runs.iter().map(|r| r.text.as_str()).collect(), Default::default())])]
        } else {
            inline::copy(&content, self.txn)
        };
        inline::append(self.txn, &target, &nodes);
        let children: Vec<Node> = group_of(&found.container, self.txn)
            .map(|g| child_elements(&g, self.txn).iter().map(|(_, c)| copy_element(c, self.txn)).collect())
            .unwrap_or_default();
        for (i, child) in children.iter().enumerate() {
            self.write_container(&found.group, found.index + 1 + i as u32, child);
        }
        self.remove(&self.find(id)?);
        Some(Caret { block_id: above.id, offset })
    }

    /// Nests a block under the one above it.
    pub fn indent(&mut self, id: &str) -> bool {
        let Some(found) = self.find(id) else { return false };
        let before = child_elements(&found.group, self.txn).into_iter().filter(|(i, _)| *i < found.index).last();
        let Some((_, above)) = before else { return false };
        let node = copy_element(&found.container, self.txn);
        found.group.remove_range(self.txn, found.index, 1);
        let group = self.ensure_group(&above);
        let end = group.len(self.txn);
        self.write_container(&group, end, &node);
        true
    }

    /// Moves a block out of its parent. The blocks after it become its children, so nothing changes place on screen.
    pub fn outdent(&mut self, id: &str) -> bool {
        let Some(found) = self.find(id) else { return false };
        let Some(parent) = &found.parent else { return false };
        let Some(outer) = self.find(&id_of(parent, self.txn)) else { return false };
        let after: Vec<(u32, XmlElementRef)> =
            child_elements(&found.group, self.txn).into_iter().filter(|(i, _)| *i > found.index).collect();
        let followers: Vec<Node> = after.iter().map(|(_, c)| copy_element(c, self.txn)).collect();
        let mut node = copy_element(&found.container, self.txn);
        if let (Node::Element { children, .. }, false) = (&mut node, followers.is_empty()) {
            let group = children.iter_mut().find_map(|c| match c {
                Node::Element { tag, children, .. } if tag == "blockGroup" => Some(children),
                _ => None,
            });
            match group {
                Some(group) => group.extend(followers),
                None => children.push(Node::element("blockGroup", vec![], followers)),
            }
        }
        if let Some((first, _)) = after.first() {
            let count = found.group.len(self.txn) - first;
            found.group.remove_range(self.txn, *first, count);
        }
        self.remove(&found);
        self.write_container(&outer.group, outer.index + 1, &node);
        true
    }

    /// Moves a block, with its children, to just after `after`, or to the top of the page.
    pub fn move_after(&mut self, id: &str, after: Option<&str>) -> bool {
        let Some(found) = self.find(id) else { return false };
        if let Some(after) = after {
            let inside = group_of(&found.container, self.txn).is_some_and(|g| find_in(&g, None, after, self.txn).is_some());
            if after == id || inside || self.find(after).is_none() {
                return false;
            }
        }
        let node = copy_element(&found.container, self.txn);
        self.remove(&found);
        let place = match after {
            Some(after) => self.find(after).map(|f| (f.group, f.index + 1)),
            None => root_group(self.root, self.txn).map(|g| (g, 0)),
        };
        let Some((group, index)) = place else { return false };
        self.write_container(&group, index, &node);
        true
    }

    /// Swaps a block with the sibling above or below it.
    pub fn move_by_one(&mut self, id: &str, down: bool) -> bool {
        let Some(found) = self.find(id) else { return false };
        let count = found.group.len(self.txn);
        if (down && found.index + 1 >= count) || (!down && found.index == 0) {
            return false;
        }
        let node = copy_element(&found.container, self.txn);
        let index = if down { found.index + 1 } else { found.index - 1 };
        found.group.remove_range(self.txn, found.index, 1);
        self.write_container(&found.group, index, &node);
        true
    }

    pub fn duplicate(&mut self, id: &str) -> Option<String> {
        let found = self.find(id)?;
        let node = renew_ids(copy_element(&found.container, self.txn));
        self.write_container(&found.group, found.index + 1, &node);
        child_elements(&found.group, self.txn).into_iter().find(|(i, _)| *i == found.index + 1).map(|(_, c)| id_of(&c, self.txn))
    }

    /// Deletes blocks with their children. A page always keeps one paragraph.
    pub fn delete(&mut self, ids: &[String]) {
        for id in ids {
            if let Some(found) = self.find(id) {
                self.remove(&found);
            }
        }
        if let Some(group) = root_group(self.root, self.txn) {
            if child_elements(&group, self.txn).is_empty() {
                let node = container_node(&new_id(), content_node("paragraph", &HashMap::new(), vec![]), vec![]);
                self.write_container(&group, 0, &node);
            }
        }
    }

    /// Markdown shortcuts, right after a space (or the last character of ``` and ---) was typed at the start.
    pub fn apply_shortcut(&mut self, id: &str) -> Option<Caret> {
        let found = self.find(id)?;
        let content = content_of(&found.container, self.txn)?;
        let kind = content.tag().to_string();
        if kind != "paragraph" && !(LIST_KINDS.contains(&kind.as_str())) {
            return None;
        }
        let text: String = inline::read(&content, self.txn).iter().map(|r| r.text.as_str()).collect();
        let level = |value: i64| HashMap::from([("level".to_string(), PropValue::Number { value })]);
        let checked = |value: bool| HashMap::from([("checked".to_string(), PropValue::Flag { value })]);
        let none = HashMap::new;
        if text == "---" && kind == "paragraph" {
            self.turn_into(id, "divider", &none());
            let block_id = self.insert_after(Some(id), "paragraph", &none())?;
            return Some(Caret { block_id, offset: 0 });
        }
        let number = text.split_once(". ").and_then(|(n, _)| n.parse::<i64>().ok().filter(|n| *n >= 0 && *n < 1000));
        let (taken, to, props) = if text == "```" {
            (3, "codeBlock", none())
        } else if let Some(n) = number {
            let props = if n == 1 { none() } else { HashMap::from([("start".to_string(), PropValue::Number { value: n })]) };
            (utf16_len(&n.to_string()) + 2, "numberedListItem", props)
        } else {
            let rules: [(&str, &str, HashMap<String, PropValue>); 13] = [
                ("### ", "heading", level(3)),
                ("## ", "heading", level(2)),
                ("# ", "heading", level(1)),
                ("- ", "bulletListItem", none()),
                ("* ", "bulletListItem", none()),
                ("+ ", "bulletListItem", none()),
                ("[] ", "checkListItem", checked(false)),
                ("[ ] ", "checkListItem", checked(false)),
                ("[x] ", "checkListItem", checked(true)),
                ("> ", "toggleListItem", none()),
                ("\" ", "quote", none()),
                ("“ ", "quote", none()),
                ("” ", "quote", none()),
            ];
            let (prefix, to, props) = rules.into_iter().find(|(p, _, _)| text.starts_with(p))?;
            (utf16_len(prefix), to, props)
        };
        if to == kind {
            return None;
        }
        inline::replace(self.txn, &content, 0, taken, "", &Style::default());
        self.turn_into(id, to, &props);
        Some(Caret { block_id: id.into(), offset: 0 })
    }

    fn table(&self, id: &str) -> Option<XmlElementRef> {
        content_of(&self.find(id)?.container, self.txn).filter(|c| c.tag().as_ref() == "table")
    }

    pub fn insert_row(&mut self, id: &str, at: u32) -> bool {
        let Some(table) = self.table(id) else { return false };
        let columns = child_elements(&table, self.txn).first().map(|(_, r)| r.len(self.txn)).unwrap_or(1);
        let row = Node::element("tableRow", vec![], (0..columns).map(|_| cell_node(false, vec![])).collect());
        let at = at.min(table.len(self.txn));
        write_node(self.txn, &table, at, &row);
        true
    }

    pub fn insert_column(&mut self, id: &str, at: u32) -> bool {
        let Some(table) = self.table(id) else { return false };
        for (_, row) in child_elements(&table, self.txn) {
            let cells = child_elements(&row, self.txn);
            // A header row stays a header row; a header column alone does not spread.
            let header = !cells.is_empty() && cells.iter().all(|(_, c)| c.tag().as_ref() == "tableHeader");
            let at = at.min(row.len(self.txn));
            write_node(self.txn, &row, at, &cell_node(header, vec![]));
        }
        true
    }

    pub fn delete_row(&mut self, id: &str, at: u32) -> bool {
        let Some(table) = self.table(id) else { return false };
        let rows = table.len(self.txn);
        if at >= rows {
            return false;
        }
        if rows == 1 {
            self.delete(&[id.to_string()]);
        } else {
            table.remove_range(self.txn, at, 1);
        }
        true
    }

    pub fn delete_column(&mut self, id: &str, at: u32) -> bool {
        let Some(table) = self.table(id) else { return false };
        let rows = child_elements(&table, self.txn);
        if rows.iter().any(|(_, r)| r.len(self.txn) <= 1) {
            self.delete(&[id.to_string()]);
            return true;
        }
        for (_, row) in rows {
            if at < row.len(self.txn) {
                row.remove_range(self.txn, at, 1);
            }
        }
        true
    }
}

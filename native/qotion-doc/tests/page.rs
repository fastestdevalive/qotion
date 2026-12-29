use base64::Engine;
use qotion_doc::*;
use std::collections::HashMap;
use std::sync::Arc;

const PAGE: &str = "01950000-0000-7000-8000-000000000030";

fn golden(name: &str) -> (Arc<PageDoc>, serde_json::Value) {
    let path = format!("{}/../../apps/server/src/modules/content/docs/__golden__/cases/{name}.json", env!("CARGO_MANIFEST_DIR"));
    let case: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let update = base64::engine::general_purpose::STANDARD.decode(case["update"].as_str().unwrap()).unwrap();
    (PageDoc::new(PAGE.into(), Some(update)).unwrap(), case)
}

fn text(b: &Block) -> String {
    b.runs.iter().map(|r| r.text.as_str()).collect()
}

/// `depth kind text` per block.
fn outline(doc: &PageDoc) -> Vec<String> {
    doc.blocks().iter().map(|b| format!("{} {} {}", b.depth, b.kind, text(b)).trim_end().to_string()).collect()
}

fn flat(blocks: &serde_json::Value, depth: usize, out: &mut Vec<String>) {
    for b in blocks.as_array().unwrap() {
        out.push(format!("{depth} {} {}", b["type"].as_str().unwrap(), b["id"].as_str().unwrap()));
        flat(&b["children"], depth + 1, out);
    }
}

fn type_in(doc: &PageDoc, id: &str, at: u32, s: &str) {
    assert!(doc.replace_text(id.into(), None, at, at, s.into(), Style::default()));
}

#[test]
fn reads_what_the_web_editor_wrote() {
    for name in ["basic", "callout", "lists+checklist", "image", "databaseView", "mention", "pageMention", "dateMention"] {
        let (doc, case) = golden(name);
        let mut expected = vec![];
        flat(&case["blocks"], 0, &mut expected);
        let got: Vec<String> = doc.blocks().iter().map(|b| format!("{} {} {}", b.depth, b.kind, b.id)).collect();
        assert_eq!(got, expected, "{name}");
    }
    let (doc, _) = golden("basic");
    let p = &doc.blocks()[1];
    assert_eq!(text(p), "Hello bold site");
    assert!(p.runs[1].style.bold);
    assert_eq!(p.runs[3].style.link.as_deref(), Some("https://example.com"));
    let (doc, _) = golden("mention");
    assert!(matches!(doc.blocks()[0].runs[1].embed, Some(Embed::User { .. })));
}

#[test]
fn typing_keeps_the_style_it_is_given() {
    let (doc, _) = golden("basic");
    let plain = Style::default();
    // Right after "bold": plain text must not become bold.
    doc.replace_text("b-p1".into(), None, 10, 10, "X".into(), plain.clone());
    let runs = &doc.blocks()[1].runs;
    assert_eq!((runs[1].text.as_str(), runs[1].style.bold), ("bold", true));
    assert!(runs[2].text.starts_with('X') && !runs[2].style.bold);
    doc.format("b-p1".into(), None, 0, 5, StyleChange::TextColor { color: Some("red".into()) });
    assert_eq!(doc.blocks()[1].runs[0].style.text_color.as_deref(), Some("red"));
    doc.format("b-p1".into(), None, 0, 5, StyleChange::TextColor { color: None });
    assert_eq!(doc.blocks()[1].runs[0].style, plain);
    // Emoji take two units.
    doc.replace_text("b-p1".into(), None, 0, 0, "👍".into(), plain.clone());
    doc.replace_text("b-p1".into(), None, 2, 2, "!".into(), plain);
    assert!(text(&doc.blocks()[1]).starts_with("👍!Hello"));
}

#[test]
fn mentions_count_as_one_character() {
    let (doc, _) = golden("mention");
    type_in(&doc, "m-1", 13, " today");
    assert!(doc.insert_embed("m-1".into(), None, 3, Embed::Date { date: "2026-12-26".into() }));
    assert_eq!(text(&doc.blocks()[0]), "Ass\u{FFFC}igned to \u{FFFC} today");
    doc.replace_text("m-1".into(), None, 2, 5, "".into(), Style::default());
    assert_eq!(text(&doc.blocks()[0]), "Asgned to \u{FFFC} today");
}

#[test]
fn enter_and_backspace() {
    let (doc, _) = golden("basic");
    let caret = doc.enter("b-p1".into(), 5, 6, false).unwrap();
    assert_eq!(outline(&doc)[1..3], ["0 paragraph Hello", "0 paragraph bold site"]);
    assert!(doc.blocks()[2].runs[0].style.bold);
    let back = doc.backspace_at_start(caret.block_id).unwrap();
    assert_eq!((back.block_id.as_str(), back.offset), ("b-p1", 5));
    assert_eq!(outline(&doc)[1], "0 paragraph Hellobold site");
    // A heading goes back to plain text first.
    assert_eq!(doc.backspace_at_start("b-h1".into()).unwrap().block_id, "b-h1");
    assert_eq!(outline(&doc)[0], "0 paragraph Title");
    assert_eq!(doc.backspace_at_start("b-h1".into()), None);
}

#[test]
fn lists_nest_and_unnest() {
    let (doc, _) = golden("lists+checklist");
    assert!(doc.indent("l-c1".into()));
    assert_eq!(outline(&doc)[2..5], ["0 numberedListItem First item", "1 checkListItem Done", "0 checkListItem Todo"]);
    assert!(doc.indent("l-c2".into()));
    assert!(doc.outdent("l-c1".into()));
    assert_eq!(outline(&doc)[2..5], ["0 numberedListItem First item", "0 checkListItem Done", "1 checkListItem Todo"]);
    assert!(!doc.outdent("l-c1".into()));
    // Enter on a parent opens its first child; Enter on an empty item leaves the list.
    let caret = doc.enter("l-b1".into(), 13, 13, false).unwrap();
    assert_eq!(outline(&doc)[0..3], ["0 bulletListItem Parent bullet", "1 bulletListItem", "1 bulletListItem Child bullet"]);
    doc.enter(caret.block_id.clone(), 0, 0, false).unwrap();
    assert_eq!(outline(&doc)[1..3], ["0 bulletListItem", "1 bulletListItem Child bullet"]);
    doc.enter(caret.block_id, 0, 0, false).unwrap();
    assert_eq!(outline(&doc)[1], "0 paragraph");
}

#[test]
fn shortcuts_and_turning_into() {
    let (doc, _) = golden("basic");
    let id = doc.insert_after(Some("b-p1".into()), "paragraph".into(), HashMap::new()).unwrap();
    for (typed, line) in [("## ", "0 heading"), ("[x] ", "0 checkListItem"), ("3. ", "0 numberedListItem"), ("> ", "0 toggleListItem")] {
        doc.turn_into(id.clone(), "paragraph".into(), HashMap::new());
        type_in(&doc, &id, 0, typed);
        assert!(doc.apply_shortcut(id.clone()).is_some(), "{typed}");
        assert_eq!(outline(&doc)[2], line);
    }
    doc.turn_into(id.clone(), "paragraph".into(), HashMap::new());
    type_in(&doc, &id, 0, "---");
    let caret = doc.apply_shortcut(id).unwrap();
    assert_eq!(outline(&doc)[2..4], ["0 divider", "0 paragraph"]);
    assert_eq!(doc.blocks()[3].id, caret.block_id);
    doc.turn_into("b-p1".into(), "callout".into(), HashMap::new());
    let callout = &doc.blocks()[1];
    assert_eq!((text(callout).as_str(), callout.props["backgroundColor"].as_str()), ("Hello bold site", "gray"));
}

#[test]
fn tables() {
    let (doc, _) = golden("basic");
    let id = doc.insert_after(Some("b-p1".into()), "table".into(), HashMap::new()).unwrap();
    let cell = Some(CellRef { row: 1, column: 2 });
    assert!(doc.replace_text(id.clone(), cell, 0, 0, "x".into(), Style::default()));
    doc.insert_row(id.clone(), 0);
    doc.delete_column(id.clone(), 0);
    let table = doc.blocks()[2].table.clone().unwrap();
    assert_eq!((table.len(), table[0].len()), (4, 2));
    assert_eq!(table[2][1].runs[0].text, "x");
}

#[test]
fn undo_moves_and_deletes() {
    let (doc, _) = golden("lists+checklist");
    let before = outline(&doc);
    assert!(!doc.can_undo());
    doc.move_after("l-b1".into(), Some("l-t1".into()));
    assert_eq!(outline(&doc)[4], "0 bulletListItem Parent bullet");
    assert!(!doc.move_after("l-b1".into(), Some("l-b2".into())), "a block cannot go inside itself");
    assert!(doc.undo());
    assert_eq!(outline(&doc), before);
    assert!(doc.redo());
    let ids = doc.blocks().iter().map(|b| b.id.clone()).collect();
    doc.delete(ids);
    assert_eq!(outline(&doc), ["0 paragraph"]);
}

/// Two phones editing at once end with the same page.
#[test]
fn merges_edits_made_apart() {
    let (a, _) = golden("lists+checklist");
    let (b, _) = golden("lists+checklist");
    type_in(&a, "l-n1", 0, "A");
    type_in(&b, "l-n1", 10, "B");
    b.enter("l-c1".into(), 2, 2, false);
    let merged = |x: &PageDoc, y: &PageDoc| {
        // The server's side of the protocol: hand over what the other one saved.
        let mut frame = vec![PAGE.len() as u8];
        frame.extend(PAGE.as_bytes());
        frame.extend([0, 1]);
        let update = y.save();
        let mut n = update.len();
        while n > 127 {
            frame.push((n & 127) as u8 | 128);
            n >>= 7;
        }
        frame.push(n as u8);
        frame.extend(update);
        x.receive(frame)
    };
    let first = merged(&a, &b);
    assert_eq!(first.events, [SyncEvent::Changed, SyncEvent::Synced]);
    assert_eq!(merged(&a, &b).events, [SyncEvent::Synced], "nothing new the second time");
    merged(&b, &a);
    assert_eq!(outline(&a), outline(&b));
    assert!(outline(&a).contains(&"0 numberedListItem AFirst itemB".to_string()));
}

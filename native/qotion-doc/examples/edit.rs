//! Edits a page and prints the document in base64, for `scripts/check-with-yjs.ts` to read with the web editor's code.
use base64::Engine;
use qotion_doc::*;
use std::collections::HashMap;

fn main() {
    let b64 = base64::engine::general_purpose::STANDARD;
    let saved = std::env::args().nth(1).map(|s| b64.decode(s).unwrap());
    let doc = PageDoc::new("page".into(), saved).unwrap();
    let first = doc.blocks()[0].id.clone();
    let style = |bold| Style { bold, text_color: Some("red".into()), link: Some("https://example.com".into()), ..Style::default() };
    doc.replace_text(first.clone(), None, 0, 0, "plain 👍 ".into(), Style::default());
    doc.replace_text(first.clone(), None, 9, 9, "linked".into(), style(true));
    doc.insert_embed(first.clone(), None, 5, Embed::Date { date: "2026-12-26".into() });
    let mut after = Some(first.clone());
    for kind in [
        "heading", "quote", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "codeBlock", "callout",
        "divider", "table", "image", "file",
    ] {
        after = doc.insert_after(after, kind.into(), HashMap::new());
        let id = after.clone().unwrap();
        doc.replace_text(id.clone(), None, 0, 0, kind.into(), Style::default());
        if kind == "table" {
            doc.replace_text(id, Some(CellRef { row: 0, column: 1 }), 0, 0, "cell".into(), Style::default());
        }
    }
    let ids: Vec<String> = doc.blocks().iter().map(|b| b.id.clone()).collect();
    doc.set_prop(ids[1].clone(), "level".into(), PropValue::Number { value: 2 });
    doc.set_prop(ids[5].clone(), "checked".into(), PropValue::Flag { value: true });
    doc.indent(ids[4].clone());
    doc.enter(ids[2].clone(), 2, 2, false);
    doc.turn_into(ids[6].clone(), "paragraph".into(), HashMap::new());
    doc.duplicate(ids[3].clone());
    println!("{}", b64.encode(doc.save()));
}

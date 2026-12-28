import SwiftUI
import UIKit
import QotionCore

/// How the letters of one kind of block look before their own styles.
struct TextLook: Equatable {
    var size: CGFloat = 16
    var weight: UIFont.Weight = .regular
    var mono = false, done = false
    var color: String?
    var line: CGFloat { mono ? 1.5 : size > 18 ? 1.3 : 1.45 }

    /// The height one line takes on screen, for putting marks beside it.
    var lineHeight: CGFloat { UIFontMetrics.default.scaledValue(for: size) * line }

    static func of(_ block: Block, small: Bool) -> TextLook {
        var look = TextLook(size: small ? 14 : 16, color: block.props["textColor"])
        switch block.kind {
        case "heading": look.size = [27, 22, 19][min(max(block.level, 1), 3) - 1]; look.weight = .semibold
        case "codeBlock": look.size = 14; look.mono = true
        default: look.done = block.kind == "checkListItem" && block.isChecked
        }
        return look
    }

    private var ink: UIColor { done ? Ink.text3 : color.flatMap { INK_TEXT[$0] } ?? Ink.text }

    func attributes(_ s: Style, _ embed: Embed? = nil) -> [NSAttributedString.Key: Any] {
        let base = s.code && !mono ? size * 0.88 : size
        var font = mono || s.code ? UIFont.monospacedSystemFont(ofSize: base, weight: weight) : UIFont.systemFont(ofSize: base, weight: weight)
        var traits = font.fontDescriptor.symbolicTraits
        if s.bold { traits.insert(.traitBold) }
        if s.italic { traits.insert(.traitItalic) }
        if s.bold || s.italic, let d = font.fontDescriptor.withSymbolicTraits(traits) { font = UIFont(descriptor: d, size: base) }
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = lineHeight
        var out: [NSAttributedString.Key: Any] = [
            .font: UIFontMetrics.default.scaledFont(for: font), .paragraphStyle: paragraph, .look: "\(self)\(s)" as NSString,
            .foregroundColor: s.link != nil ? Ink.link : s.code ? Ink.code : s.textColor.flatMap { INK_TEXT[$0] } ?? ink,
        ]
        // A taller line puts its letters at the bottom; this brings them back to the middle.
        let scaled = UIFontMetrics.default.scaledFont(for: font)
        out[.baselineOffset] = max(0, (lineHeight - scaled.lineHeight) / 2)
        if s.underline || s.link != nil { out[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        if s.strike || done { out[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        if s.code { out[.backgroundColor] = Ink.hover } else if let back = s.backgroundColor.flatMap({ INK_BACK[$0] }) { out[.backgroundColor] = back }
        return out
    }
}

extension NSAttributedString.Key {
    /// Names the look and style of these letters, so that only changed ones are styled again.
    static let look = NSAttributedString.Key("qotion.look")
}

/// A mention, which is one letter in the text and a name on screen.
private final class MentionMark: NSTextAttachment {
    let name: String
    init(_ name: String, _ look: TextLook, page: Bool, width: CGFloat) {
        self.name = name
        super.init(data: nil, ofType: nil)
        let font = UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: look.size, weight: page ? .medium : look.weight))
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingTail
        var attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: page && !look.done ? Ink.text : Ink.text2, .paragraphStyle: style]
        if page { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue; attributes[.underlineColor] = Ink.text3 }
        let text = NSAttributedString(string: name, attributes: attributes)
        let size = CGSize(width: min(ceil(text.size().width), max(60, width)), height: ceil(font.lineHeight))
        image = UIGraphicsImageRenderer(size: size).image { _ in text.draw(in: CGRect(origin: .zero, size: size)) }
        bounds = CGRect(x: 0, y: font.descender, width: size.width, height: size.height)
        isAccessibilityElement = true
        accessibilityLabel = name
    }
    required init?(coder: NSCoder) { nil }
}

/// The text of one spot. It follows the page, and tells the editor what the keyboard does.
final class BlockTextView: UITextView, UITextViewDelegate, SpotView, UIGestureRecognizerDelegate {
    let editor: EditorState
    let spot: Spot
    private let storage = NSTextStorage()
    var look = TextLook()
    var onOpen: (Run) -> Void = { _ in }
    private var rendering = false
    private var shownRuns: [Run]?
    private var shownLook: TextLook?
    private var shownNames: [String] = []

    init(_ editor: EditorState, _ spot: Spot) {
        self.editor = editor; self.spot = spot
        // The older text system: it keeps its own storage and handles mentions well on iOS 16.
        let layout = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        container.lineFragmentPadding = 0
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
        super.init(frame: .zero, textContainer: container)
        delegate = self
        backgroundColor = .clear
        isScrollEnabled = false
        textContainerInset = .zero
        tintColor = Ink.link
        smartInsertDeleteType = .no
        setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        // A tap on a link opens it, unless the caret is already in this text.
        let tap = UITapGestureRecognizer(target: self, action: #selector(openLink(_:)))
        tap.delegate = self
        addGestureRecognizer(tap)
    }
    required init?(coder: NSCoder) { nil }

    private var field: SpotField { editor.field(spot) }

    // MARK: Showing the page

    private func attributed(_ runs: [Run]) -> NSAttributedString {
        let out = NSMutableAttributedString()
        for r in runs {
            guard let embed = r.embed else { out.append(NSAttributedString(string: r.text, attributes: look.attributes(r.style))); continue }
            var isPage = false, name = editor.runText(r)
            if case .page(let id) = embed { isPage = true; name = (editor.store.state.page(id)?.icon.map { $0 + " " } ?? "") + name }
            let mark = NSMutableAttributedString(attachment: MentionMark(name, look, page: isPage, width: bounds.width > 0 ? bounds.width : 300))
            mark.addAttributes(look.attributes(r.style), range: NSRange(location: 0, length: mark.length))
            mark.addAttribute(.look, value: "\(look)\(name)" as NSString, range: NSRange(location: 0, length: mark.length))
            out.append(mark)
        }
        return out
    }

    func render() {
        // Letters still being composed (Japanese, Chinese) must not be touched.
        guard markedTextRange == nil else { return }
        let f = field
        f.view = self
        let runs = editor.runs(spot)
        let names = runs.filter { $0.embed != nil }.map { run -> String in
            if case .page(let id) = run.embed { return (editor.store.state.page(id)?.icon ?? "") + editor.runText(run) }
            return editor.runText(run)
        }
        rendering = true
        defer { rendering = false }
        if runs != shownRuns || look != shownLook || names != shownNames {
            let wanted = attributed(runs)
            if storage.string != wanted.string { storage.setAttributedString(wanted); invalidateIntrinsicContentSize() } else {
                storage.beginEditing()
                wanted.enumerateAttributes(in: NSRange(location: 0, length: wanted.length)) { attributes, range, _ in
                    var same = NSRange()
                    let now = storage.attribute(.look, at: range.location, longestEffectiveRange: &same, in: range) as? NSString
                    if now != attributes[.look] as? NSString || same != range { storage.setAttributes(attributes, range: range) }
                }
                storage.endEditing()
            }
            shownRuns = runs; shownLook = look; shownNames = names
        }
        let range = NSRange(location: f.start, length: f.end - f.start)
        if isFirstResponder, selectedRange != range { selectedRange = range }
        if isFirstResponder || storage.length == 0 { typingAttributes = look.attributes(isFirstResponder && f.start == f.end ? editor.activeStyle : .plain) }
        isEditable = editor.canEdit && editor.picked == nil
        isSelectable = editor.picked == nil
    }

    func takeFocus() -> Bool {
        guard window != nil, becomeFirstResponder() else { return false }
        let f = field
        rendering = true
        selectedRange = NSRange(location: f.start, length: f.end - f.start)
        rendering = false
        showCaret()
        return true
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { DispatchQueue.main.async { [weak self] in guard let self else { return }; self.editor.shown(self.spot) } }
    }

    override func traitCollectionDidChange(_ old: UITraitCollection?) {
        super.traitCollectionDidChange(old)
        guard old != nil, traitCollection.hasDifferentColorAppearance(comparedTo: old) || traitCollection.preferredContentSizeCategory != old?.preferredContentSizeCategory else { return }
        shownRuns = nil
        storage.setAttributedString(NSAttributedString())
        render()
    }

    /// Keeps the caret in sight while the page around it scrolls.
    private func showCaret() {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isFirstResponder, let end = self.selectedTextRange?.end else { return }
            var parent = self.superview
            while let p = parent, !((p as? UIScrollView)?.alwaysBounceVertical == true || (p as? UIScrollView).map { $0.contentSize.height > $0.bounds.height + 1 } == true) { parent = p.superview }
            guard let scroll = parent as? UIScrollView else { return }
            let caret = self.convert(self.caretRect(for: end), to: scroll).insetBy(dx: 0, dy: -14)
            if caret.origin.y.isFinite, caret.height.isFinite { scroll.scrollRectToVisible(CGRect(x: scroll.contentOffset.x, y: caret.minY, width: 1, height: caret.height), animated: false) }
        }
    }

    // MARK: What the keyboard does

    override func deleteBackward() {
        if selectedRange == NSRange(location: 0, length: 0), markedTextRange == nil { editor.backspaceAtStart(field) } else { super.deleteBackward() }
    }

    func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard text.contains("\n"), editor.find(spot.blockId)?.kind != "codeBlock", markedTextRange == nil else { return true }
        editor.replace(field, range.location, range.location + range.length, text)
        return false
    }

    func textViewDidChange(_ view: UITextView) {
        guard !rendering else { return }
        invalidateIntrinsicContentSize()
        guard markedTextRange == nil else { return }
        editor.typed(field, storage.string, selectedRange.location)
        showCaret()
    }

    func textViewDidChangeSelection(_ view: UITextView) {
        guard !rendering, markedTextRange == nil, isFirstResponder, storage.string == field.text else { return }
        editor.moved(field, selectedRange.location, selectedRange.location + selectedRange.length)
        typingAttributes = look.attributes(selectedRange.length == 0 ? editor.activeStyle : .plain)
    }

    func textViewDidBeginEditing(_ view: UITextView) {
        editor.began(spot)
        field.view = self
        editor.moved(field, selectedRange.location, selectedRange.location + selectedRange.length)
        showCaret()
    }
    func textViewDidEndEditing(_ view: UITextView) {
        // Letters still being composed count as typed.
        if storage.string != field.text { editor.typed(field, storage.string, selectedRange.location) }
        editor.ended(spot)
    }

    /// Copies mentions as their names.
    override func copy(_ sender: Any?) { UIPasteboard.general.string = selectedWords() }
    override func cut(_ sender: Any?) {
        UIPasteboard.general.string = selectedWords()
        editor.replace(field, selectedRange.location, selectedRange.location + selectedRange.length, "")
    }
    private func selectedWords() -> String {
        var out = ""
        storage.enumerateAttribute(.attachment, in: selectedRange) { mark, range, _ in out += (mark as? MentionMark)?.name ?? (storage.string as NSString).substring(with: range) }
        return out
    }
    override func paste(_ sender: Any?) {
        guard let text = UIPasteboard.general.string else { return }
        editor.replace(field, selectedRange.location, selectedRange.location + selectedRange.length, text)
    }
    override func toggleBoldface(_ sender: Any?) { editor.style(.bold(on: !editor.activeStyle.bold)) }
    override func toggleItalics(_ sender: Any?) { editor.style(.italic(on: !editor.activeStyle.italic)) }
    override func toggleUnderline(_ sender: Any?) { editor.style(.underline(on: !editor.activeStyle.underline)) }

    /// Keys of a keyboard that is attached to the tablet.
    override var keyCommands: [UIKeyCommand]? {
        let keys = [
            UIKeyCommand(input: "z", modifierFlags: .command, action: #selector(undoPage)), UIKeyCommand(input: "z", modifierFlags: [.command, .shift], action: #selector(redoPage)),
            UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(indentBlock)), UIKeyCommand(input: "\t", modifierFlags: .shift, action: #selector(outdentBlock)),
        ]
        keys.forEach { $0.wantsPriorityOverSystemBehavior = true }
        return keys + arrows()
    }
    @objc private func undoPage() { editor.undo() }
    @objc private func redoPage() { editor.redo() }
    @objc private func indentBlock() { if editor.find(spot.blockId)?.kind == "codeBlock" { editor.type("  ") } else if spot.cell == nil { editor.edit { _ = $0.indent(blockId: spot.blockId) } } }
    @objc private func outdentBlock() { if spot.cell == nil { editor.edit { _ = $0.outdent(blockId: spot.blockId) } } }

    /// Up in the first line and Down in the last one go to the next text.
    private func arrows() -> [UIKeyCommand] {
        guard spot.cell == nil, selectedRange.length == 0, let at = selectedTextRange?.start else { return [] }
        let caret = caretRect(for: at)
        var out: [UIKeyCommand] = []
        if caret.minY < caretRect(for: beginningOfDocument).maxY - 2 { out.append(UIKeyCommand(input: UIKeyCommand.inputUpArrow, modifierFlags: [], action: #selector(goUp))) }
        if caret.maxY > caretRect(for: endOfDocument).minY + 2 { out.append(UIKeyCommand(input: UIKeyCommand.inputDownArrow, modifierFlags: [], action: #selector(goDown))) }
        out.forEach { $0.wantsPriorityOverSystemBehavior = true }
        return out
    }
    @objc private func goUp() { step(-1) }
    @objc private func goDown() { step(1) }
    private func step(_ by: Int) {
        let blocks = editor.visible
        guard var i = blocks.firstIndex(where: { $0.id == spot.blockId }) else { return }
        repeat { i += by } while blocks.indices.contains(i) && !blocks[i].hasText
        if blocks.indices.contains(i) { editor.placeCaret(Spot(blocks[i].id), by < 0 ? blocks[i].text.utf16.count : 0) }
    }

    // MARK: Links

    private func run(at point: CGPoint) -> Run? {
        guard storage.length > 0 else { return nil }
        var part: CGFloat = 0
        let at = layoutManager.characterIndex(for: point, in: textContainer, fractionOfDistanceBetweenInsertionPoints: &part)
        let glyph = layoutManager.glyphIndexForCharacter(at: at)
        guard layoutManager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: textContainer).insetBy(dx: -4, dy: -4).contains(point) else { return nil }
        var from = 0
        for r in editor.runs(spot) {
            let end = from + r.text.utf16.count
            if at >= from && at < end { if case .page = r.embed { return r }; return r.style.link != nil ? r : nil }
            from = end
        }
        return nil
    }
    override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        if let tap = recognizer as? UITapGestureRecognizer, tap.delegate === self { return !isFirstResponder && run(at: tap.location(in: self)) != nil }
        // The text view's own taps wait while a link is under the finger.
        if recognizer is UITapGestureRecognizer, !isFirstResponder, run(at: recognizer.location(in: self)) != nil { return false }
        return super.gestureRecognizerShouldBegin(recognizer)
    }
    @objc private func openLink(_ tap: UITapGestureRecognizer) { if let r = run(at: tap.location(in: self)) { onOpen(r) } }
}

/// The text of one spot, for SwiftUI.
struct SpotText: UIViewRepresentable {
    let editor: EditorState, spot: Spot
    let runs: [Run], look: TextLook, label: String
    /// Changes when the text view must look at the editor again.
    let mode: String
    let onOpen: (Run) -> Void

    func makeUIView(context: Context) -> BlockTextView {
        let view = BlockTextView(editor, spot)
        view.autocapitalizationType = look.mono ? .none : .sentences
        if look.mono { view.autocorrectionType = .no; view.smartQuotesType = .no; view.smartDashesType = .no; view.spellCheckingType = .no }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-fresh") { view.autocorrectionType = .no; view.spellCheckingType = .no }
        #endif
        return view
    }
    func updateUIView(_ view: BlockTextView, context: Context) {
        view.look = look
        view.onOpen = onOpen
        view.accessibilityLabel = label
        view.render()
    }
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: BlockTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        let fit = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: max(ceil(fit.height), ceil(look.lineHeight)))
    }
    static func dismantleUIView(_ view: BlockTextView, coordinator: ()) {
        if view.isFirstResponder { view.resignFirstResponder() }
        view.editor.forget(view.spot, view)
    }
}

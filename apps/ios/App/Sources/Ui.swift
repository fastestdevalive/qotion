import SwiftUI
import UIKit
import QotionCore

/// Plain text in the app's colours. Sizes follow the text size set on the device.
struct T: View {
    let text: String
    @ScaledMetric private var size: CGFloat
    let color: Color, weight: Font.Weight, lines: Int?
    init(_ text: String, _ size: CGFloat = 16, _ color: Color = .text, _ weight: Font.Weight = .regular, lines: Int? = nil) {
        self.text = text; _size = ScaledMetric(wrappedValue: size); self.color = color; self.weight = weight; self.lines = lines
    }
    var body: some View { Text(text).font(.system(size: size, weight: weight)).foregroundColor(color).lineLimit(lines) }
}

/// An icon with a full-size touch target.
struct IconButton: View {
    let icon: Icon, label: String
    var size: CGFloat = 22, color: Color = .text2, area: CGFloat = 44, enabled = true
    let action: () -> Void
    init(_ icon: Icon, _ label: String, size: CGFloat = 22, color: Color = .text2, area: CGFloat = 44, enabled: Bool = true, action: @escaping () -> Void) {
        self.icon = icon; self.label = label; self.size = size; self.color = color; self.area = area; self.enabled = enabled; self.action = action
    }
    var body: some View {
        Button(action: action) { Glyph(icon, size: size, color: enabled ? color : Color.text3.opacity(0.35)).frame(width: area, height: area).contentShape(Rectangle()) }
            .buttonStyle(.plain).disabled(!enabled).accessibilityLabel(label)
    }
}

/// Shows a touch on a whole row, as lists do.
struct RowButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.contentShape(Rectangle()).background(configuration.isPressed ? Color.hover : Color.clear) }
}

/// A page's own emoji, or a page glyph.
struct PageIcon: View {
    let icon: String?, size: CGFloat, database: Bool
    init(_ icon: String?, _ size: CGFloat = 20, database: Bool = false) { self.icon = icon; self.size = size; self.database = database }
    var body: some View {
        Group {
            if let icon, !icon.isEmpty { Text(icon).font(.system(size: size * 0.86)).fixedSize() } else { Glyph(database ? .database : .page, size: size, color: .text3) }
        }.frame(width: size + 2, height: size + 2)
    }
}

struct Avatar: View {
    let name: String?, size: CGFloat, seed: String
    init(_ name: String?, _ size: CGFloat = 24, seed: String? = nil) { self.name = name; self.size = size; self.seed = seed ?? name ?? "" }
    var body: some View {
        let tints = ["blue", "green", "orange", "purple", "pink", "red", "brown", "yellow"]
        let hash = seed.utf16.reduce(Int32(0)) { $0 &* 31 &+ Int32($1) }
        Text((name?.trimmingCharacters(in: .whitespaces).first.map(String.init) ?? "?").uppercased()).font(.system(size: size * 0.46, weight: .medium)).foregroundColor(.white)
            .frame(width: size, height: size).background(Tint.of(tints[Int(hash & 0x7fffffff) % tints.count]).dot).clipShape(Circle())
            .accessibilityHidden(true)
    }
}

struct Pill: View {
    let name: String, color: String?, dot: Bool
    init(_ option: SelectOption, dot: Bool = false) { name = option.name; color = option.color; self.dot = dot }
    var body: some View {
        let tint = Tint.of(color)
        HStack(spacing: 5) {
            if dot { Circle().fill(tint.dot).frame(width: 8, height: 8) }
            T(name, 14, tint.onPill, lines: 1)
        }
        .padding(.horizontal, dot ? 8 : 6).padding(.vertical, 2)
        .background(tint.pill).clipShape(RoundedRectangle(cornerRadius: dot ? 12 : 4))
    }
}

struct Rule: View { var body: some View { Color.border.frame(height: 1).frame(maxWidth: .infinity) } }

struct Heading: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { T(text, 13, .text3, .medium).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 4) }
}

struct PrimaryButton: View {
    let label: String
    var enabled = true, busy = false, wide = false
    let action: () -> Void
    init(_ label: String, enabled: Bool = true, busy: Bool = false, wide: Bool = false, action: @escaping () -> Void) { self.label = label; self.enabled = enabled; self.busy = busy; self.wide = wide; self.action = action }
    var body: some View {
        Button(action: action) {
            Group { if busy { ProgressView().tint(.onAccent) } else { T(label, 16, .onAccent, .medium, lines: 1) } }
                .frame(maxWidth: wide ? .infinity : nil, minHeight: 46).padding(.horizontal, 18)
                .background(Color.accent.opacity(enabled ? 1 : 0.35)).clipShape(RoundedRectangle(cornerRadius: 8))
        }.buttonStyle(.plain).disabled(!enabled || busy)
    }
}

struct Chip: View {
    let label: String, active: Bool, icon: Icon?
    let action: () -> Void
    init(_ label: String, _ active: Bool = false, icon: Icon? = nil, action: @escaping () -> Void) { self.label = label; self.active = active; self.icon = icon; self.action = action }
    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let icon { Glyph(icon, size: 14, color: active ? .link : .text2) }
                T(label, 14, active ? .link : .text2, lines: 1)
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(active ? Color.link.opacity(0.12) : Color.clear).clipShape(Capsule())
            .overlay(Capsule().strokeBorder(active ? Color.clear : Color.border, lineWidth: 1))
            .contentShape(Capsule())
        }.buttonStyle(.plain)
    }
}

/// A one-line (or growing) text box.
struct Field: View {
    @Binding var text: String
    let hint: String
    var icon: Icon?, growing = false, focus = false, keyboard: UIKeyboardType = .default, plain = false
    var onDone: (() -> Void)?
    @FocusState private var focused: Bool
    init(_ text: Binding<String>, _ hint: String, icon: Icon? = nil, growing: Bool = false, focus: Bool = false, keyboard: UIKeyboardType = .default, plain: Bool = false, onDone: (() -> Void)? = nil) {
        _text = text; self.hint = hint; self.icon = icon; self.growing = growing; self.focus = focus; self.keyboard = keyboard; self.plain = plain; self.onDone = onDone
    }
    var body: some View {
        HStack(spacing: 8) {
            if let icon { Glyph(icon, size: 18, color: .text3) }
            TextField(hint, text: $text, axis: growing ? .vertical : .horizontal)
                .font(.body).foregroundColor(.text).tint(.link).focused($focused).keyboardType(keyboard)
                .textInputAutocapitalization(plain ? .never : .sentences).autocorrectionDisabled(plain)
                .submitLabel(onDone == nil ? .return : .done).onSubmit { onDone?() }
        }
        .padding(.horizontal, 12).padding(.vertical, 10).frame(minHeight: 44)
        .background(Color.hover).clipShape(RoundedRectangle(cornerRadius: 8))
        // A sheet that is still sliding in refuses the keyboard.
        .onAppear { if focus { later(0.45) { focused = true } } }
    }
}

/// A screen or list with nothing to show.
struct Empty: View {
    let text: String, icon: Icon?, action: String?
    let onAction: () -> Void
    init(_ text: String, _ icon: Icon? = nil, action: String? = nil, onAction: @escaping () -> Void = {}) { self.text = text; self.icon = icon; self.action = action; self.onAction = onAction }
    var body: some View {
        VStack(spacing: 12) {
            if let icon { Glyph(icon, size: 32, color: .text3) }
            T(text, 15, .text2).multilineTextAlignment(.center)
            if let action { PrimaryButton(action, action: onAction) }
        }.padding(32).frame(maxWidth: .infinity)
    }
}

struct Busy: View { var body: some View { ProgressView().frame(maxWidth: .infinity).padding(40) } }

struct MenuRow<Lead: View, Trail: View>: View {
    let label: String, detail: String?, danger: Bool, checked: Bool, enabled: Bool
    let lead: Lead, trail: Trail
    let action: () -> Void
    init(_ label: String, detail: String? = nil, danger: Bool = false, checked: Bool = false, enabled: Bool = true, action: @escaping () -> Void, @ViewBuilder lead: () -> Lead, @ViewBuilder trail: () -> Trail) {
        self.label = label; self.detail = detail; self.danger = danger; self.checked = checked; self.enabled = enabled; self.lead = lead(); self.trail = trail(); self.action = action
    }
    var body: some View {
        HStack(spacing: 0) {
            Button(action: action) {
                HStack(spacing: 14) {
                    lead
                    if !label.isEmpty { T(label, 16, !enabled ? .text3 : danger ? .danger : .text, lines: 2).multilineTextAlignment(.leading) }
                    Spacer(minLength: 0)
                    if let detail { T(detail, 15, .text3, lines: 1) }
                    if checked { Glyph(.check, size: 16, color: .text) }
                }.padding(.horizontal, 20).padding(.vertical, 8).frame(minHeight: 48)
            }.buttonStyle(RowButton()).disabled(!enabled).accessibilityAddTraits(checked ? .isSelected : [])
            trail
        }
    }
}
extension MenuRow where Lead == Glyph?, Trail == EmptyView {
    init(_ label: String, _ icon: Icon? = nil, detail: String? = nil, danger: Bool = false, checked: Bool = false, enabled: Bool = true, action: @escaping () -> Void) {
        self.label = label; self.detail = detail; self.danger = danger; self.checked = checked; self.enabled = enabled; self.action = action
        lead = icon.map { Glyph($0, color: danger ? .danger : .text2) }; trail = EmptyView()
    }
}
extension MenuRow where Lead == Glyph? {
    init(_ label: String, _ icon: Icon?, detail: String? = nil, checked: Bool = false, enabled: Bool = true, action: @escaping () -> Void, @ViewBuilder trail: () -> Trail) {
        self.label = label; self.detail = detail; danger = false; self.checked = checked; self.enabled = enabled; self.action = action
        lead = icon.map { Glyph($0) }; self.trail = trail()
    }
}
extension MenuRow where Trail == EmptyView {
    init(_ label: String, detail: String? = nil, checked: Bool = false, action: @escaping () -> Void, @ViewBuilder lead: () -> Lead) {
        self.init(label, detail: detail, checked: checked, action: action, lead: lead, trail: { EmptyView() })
    }
}

struct SwitchRow: View {
    let label: String, icon: Icon?, on: Bool
    let onChange: (Bool) -> Void
    init(_ label: String, _ on: Bool, _ icon: Icon? = nil, onChange: @escaping (Bool) -> Void) { self.label = label; self.on = on; self.icon = icon; self.onChange = onChange }
    var body: some View {
        Toggle(isOn: Binding(get: { on }, set: { onChange($0) })) { HStack(spacing: 14) { if let icon { Glyph(icon) }; T(label) } }
            .tint(.link).padding(.horizontal, 20).frame(minHeight: 48)
    }
}

/// What a sheet from the bottom holds: a title, a button, and rows.
struct Sheet<Action: View, Content: View>: View {
    let title: String?, full: Bool, scroll: Bool
    let action: Action, content: Content
    init(_ title: String?, full: Bool = false, scroll: Bool = true, @ViewBuilder action: () -> Action, @ViewBuilder content: () -> Content) {
        self.title = title; self.full = full; self.scroll = scroll; self.action = action(); self.content = content()
    }
    var body: some View {
        VStack(spacing: 0) {
            HStack { T(title ?? "", 17, .text, .semibold, lines: 1); Spacer(minLength: 8); action }.padding(.leading, 20).padding(.trailing, 12).padding(.top, 20).padding(.bottom, 6).frame(minHeight: 44)
            if scroll { ScrollView { VStack(spacing: 0) { content }.padding(.bottom, 16) } } else { VStack(spacing: 0) { content }; Spacer(minLength: 0) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Color.raised.ignoresSafeArea())
        .presentationDetents(full ? [.large] : [.medium, .large]).presentationDragIndicator(.visible)
    }
}
extension Sheet where Action == EmptyView {
    init(_ title: String?, full: Bool = false, scroll: Bool = true, @ViewBuilder content: () -> Content) { self.init(title, full: full, scroll: scroll, action: { EmptyView() }, content: content) }
}

/// Asks for one line of text, inside a sheet.
struct Prompt: View {
    let title: String, label: String, hint: String, keyboard: UIKeyboardType, plain: Bool, allowEmpty: Bool
    let onDone: (String) -> Void
    @State private var text: String
    init(_ title: String, _ start: String, _ label: String, hint: String = "", keyboard: UIKeyboardType = .default, plain: Bool = false, allowEmpty: Bool = false, onDone: @escaping (String) -> Void) {
        self.title = title; self.label = label; self.hint = hint; self.keyboard = keyboard; self.plain = plain; self.allowEmpty = allowEmpty; self.onDone = onDone; _text = State(initialValue: start)
    }
    private var ready: Bool { allowEmpty || !text.trimmed.isEmpty }
    var body: some View {
        Sheet(title, action: { Chip(label, true) { if ready { onDone(text.trimmed) } } }) {
            Field($text, hint, focus: true, keyboard: keyboard, plain: plain) { if ready { onDone(text.trimmed) } }.padding(.horizontal, 20).padding(.vertical, 6)
        }
    }
}

/// Asks before something that cannot be undone, inside a sheet.
struct Confirm: View {
    let title: String, text: String, label: String
    let onNo: () -> Void, onYes: () -> Void
    var body: some View {
        Sheet(title) {
            T(text, 15, .text2).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 8)
            MenuRow(label, .trash, danger: true, action: onYes)
            MenuRow("Cancel", .close, action: onNo)
        }
    }
}

/// A sheet that shows `item` while it is set. Setting another item changes what the open sheet shows.
private struct Panel<Item, Inside: View>: ViewModifier {
    @Binding var item: Item?
    @ViewBuilder let inside: (Item) -> Inside
    @State private var last: Item?
    func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { item != nil }, set: { if !$0 { item = nil } })) {
            // While the sheet slides away the item is gone already.
            if let now = item ?? last { inside(now).onAppear { last = now } }
        }
    }
}
extension View {
    func panel<Item, Inside: View>(_ item: Binding<Item?>, @ViewBuilder _ inside: @escaping (Item) -> Inside) -> some View { modifier(Panel(item: item, inside: inside)) }
    func panel<Inside: View>(isPresented: Binding<Bool>, @ViewBuilder _ inside: @escaping () -> Inside) -> some View { sheet(isPresented: isPresented, content: inside) }
}

/// Lays views out in lines, as words in a text.
struct Flow: Layout {
    var spacing: CGFloat = 5
    private func lines(_ width: CGFloat, _ subviews: Subviews) -> (places: [CGPoint], size: CGSize) {
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        var places: [CGPoint] = []
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width { x = 0; y += line + spacing; line = 0 }
            places.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return (places, CGSize(width: widest, height: y + line))
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { lines(proposal.width ?? .infinity, subviews).size }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, at) in zip(subviews, lines(bounds.width, subviews).places) { view.place(at: CGPoint(x: bounds.minX + at.x, y: bounds.minY + at.y), anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: nil)) }
    }
}

extension String { var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) } }

/// Runs something a moment from now, such as after a sheet has closed.
@MainActor func later(_ seconds: Double, _ work: @escaping @MainActor () -> Void) { Task { @MainActor in try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)); work() } }

/// Closes the keyboard, wherever it is.
@MainActor func hideKeyboard() { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }

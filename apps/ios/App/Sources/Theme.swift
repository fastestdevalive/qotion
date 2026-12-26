import SwiftUI
import UIKit
import QotionCore

/// A colour given as `RRGGBB` or `AARRGGBB` digits, for light and for dark.
func shade(_ light: UInt32, _ dark: UInt32) -> UIColor {
    func color(_ v: UInt32) -> UIColor {
        let alpha = v > 0xFFFFFF ? CGFloat(v >> 24) / 255 : 1
        return UIColor(red: CGFloat(v >> 16 & 255) / 255, green: CGFloat(v >> 8 & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: alpha)
    }
    let a = color(light), b = color(dark)
    return UIColor { $0.userInterfaceStyle == .dark ? b : a }
}

/// Qotion's colours (apps/web/src/styles/tokens*.css). They follow light and dark by themselves.
enum Ink {
    static let text = shade(0x2C2C2B, 0xF0EFED), text2 = shade(0xA637352F, 0x99FFFFFF), text3 = shade(0x7337352F, 0x7D7A75)
    static let bg = shade(0xFFFFFF, 0x191919), sidebar = shade(0xF7F7F5, 0x202020), raised = shade(0xFFFFFF, 0x252525), border = shade(0xE9E9E7, 0x2F2F2F)
    static let hover = shade(0x0F37352F, 0x14FFFFFF), accent = shade(0x333333, 0xD9D9D9), onAccent = shade(0xFFFFFF, 0x191919)
    static let link = shade(0x2383E2, 0x5E9FE8), danger = shade(0xC43E3A, 0xE9716B), badge = shade(0xEB5757, 0xEB5757), code = shade(0xC7372F, 0xEB7A74)
}

extension Color {
    static let text = Color(uiColor: Ink.text), text2 = Color(uiColor: Ink.text2), text3 = Color(uiColor: Ink.text3)
    static let bg = Color(uiColor: Ink.bg), sidebar = Color(uiColor: Ink.sidebar), raised = Color(uiColor: Ink.raised), border = Color(uiColor: Ink.border)
    static let hover = Color(uiColor: Ink.hover), accent = Color(uiColor: Ink.accent), onAccent = Color(uiColor: Ink.onAccent)
    static let link = Color(uiColor: Ink.link), danger = Color(uiColor: Ink.danger), badge = Color(uiColor: Ink.badge)
}

/// How one option colour looks: its pill, its dot and its board column.
struct Tint {
    let pill: Color, onPill: Color, dot: Color, column: Color
    private init(_ pill: UIColor, _ onPill: UInt32, _ dot: UIColor, _ column: UIColor) {
        self.pill = Color(uiColor: pill); self.onPill = Color(uiColor: shade(onPill, 0xCFFFFFFF)); self.dot = Color(uiColor: dot); self.column = Color(uiColor: column)
    }
    private static let all: [String: Tint] = [
        "default": Tint(shade(0x14544831, 0x1AFFFFFF), 0x32302C, shade(0x91918E, 0x8C8C8C), shade(0xF9F8F7, 0x252525)),
        "gray": Tint(shade(0xE3E2E0, 0x454545), 0x32302C, shade(0x91918E, 0x8C8C8C), shade(0xF8F8F7, 0x2B2B2B)),
        "brown": Tint(shade(0xEEE0DA, 0x563F34), 0x442A1E, shade(0x9F6B53, 0xAF816A), shade(0xFAF6F5, 0x2F2A28)),
        "orange": Tint(shade(0xFADEC9, 0x6F4120), 0x49290E, shade(0xD9730D, 0xE77423), shade(0xFCF6F0, 0x322A25)),
        "yellow": Tint(shade(0xFDECC8, 0x6E551C), 0x402C1B, shade(0xCB912F, 0xD4A435), shade(0xFAF7ED, 0x322E25)),
        "green": Tint(shade(0xDBEDDB, 0x2D5339), 0x1C3829, shade(0x448361, 0x4DB26F), shade(0xF4F8F3, 0x252D27)),
        "blue": Tint(shade(0xD3E5EF, 0x23455C), 0x183347, shade(0x337EA9, 0x4190C8), shade(0xF1F8FB, 0x232A2F)),
        "purple": Tint(shade(0xE8DEEE, 0x4B325D), 0x412454, shade(0x9065B0, 0xA070C2), shade(0xF9F6FC, 0x2C2631)),
        "pink": Tint(shade(0xF5E0E9, 0x642B47), 0x4C2337, shade(0xC14C8A, 0xCF5994), shade(0xFBF5F8, 0x31262B)),
        "red": Tint(shade(0xFFE2DD, 0x682D27), 0x5D1715, shade(0xD44C47, 0xDA5A4E), shade(0xFDF5F3, 0x312726)),
    ]
    static func of(_ name: String?) -> Tint { name.flatMap { all[$0] } ?? all["default"]! }
}

/// The editor's text and highlight colours, which are BlockNote's.
let INK_NAMES = ["gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"]
let INK_TEXT: [String: UIColor] = [
    "gray": shade(0x9b9a97, 0xbebdb8), "brown": shade(0x64473a, 0xb98d78), "red": shade(0xe03e3e, 0xec6b6b), "orange": shade(0xd9730d, 0xe3790d), "yellow": shade(0xdfab01, 0xdfab01),
    "green": shade(0x4d6461, 0x7fa39e), "blue": shade(0x0b6e99, 0x3aa5d6), "purple": shade(0x6940a5, 0xa27be6), "pink": shade(0xad1a72, 0xe0529f),
]
let INK_BACK: [String: UIColor] = [
    "gray": shade(0xebeced, 0x739b9a97), "brown": shade(0xe9e5e3, 0x7364473a), "red": shade(0xfbe4e4, 0x73be3434), "orange": shade(0xf6e9d9, 0x73b7600a), "yellow": shade(0xfbf3db, 0x73b58b00),
    "green": shade(0xddedea, 0x734d6461), "blue": shade(0xddebf1, 0x730b6e99), "purple": shade(0xeae4f2, 0x736940a5), "pink": shade(0xf4dfeb, 0x73ad1a72),
]
func inkText(_ name: String?) -> Color? { name.flatMap { INK_TEXT[$0] }.map { Color(uiColor: $0) } }
func inkBack(_ name: String?) -> Color? { name.flatMap { INK_BACK[$0] }.map { Color(uiColor: $0) } }

/// Built-in page covers (apps/web/src/common/ui/cover/coverGallery.ts).
let COVERS: [(id: String, from: UInt32, to: UInt32)] = [
    ("red", 0xe16259, 0xe16259), ("yellow", 0xe9b949, 0xe9b949), ("blue", 0x4a90c2, 0x4a90c2), ("green", 0x5b9a78, 0x5b9a78), ("beige", 0xe3d5c3, 0xe3d5c3),
    ("sunset", 0xf6a35b, 0xd9577e), ("ocean", 0x2b5876, 0x4e97c9), ("meadow", 0xa8c66c, 0x3f8f6b), ("dusk", 0x41366b, 0xa36fa8),
    ("peach", 0xffd3a5, 0xfd8e8e), ("mist", 0xcfd9df, 0x8fa4b3), ("night", 0x141e30, 0x35577d),
]

struct GalleryCover: View {
    let id: String
    var body: some View {
        let c = COVERS.first { $0.id == id } ?? COVERS[0]
        LinearGradient(colors: [Color(uiColor: shade(c.from, c.from)), Color(uiColor: shade(c.to, c.to))], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

/// One of Qotion's own icons, as path data.
struct Icon {
    let width: CGFloat, height: CGFloat, stroke: CGFloat
    let shapes: [(path: Path, filled: Bool)]
    init(_ width: CGFloat, _ height: CGFloat, _ stroke: CGFloat, _ shapes: [(String, Bool)]) {
        self.width = width; self.height = height; self.stroke = stroke
        self.shapes = shapes.map { data, filled in
            var path = Path()
            for step in pathSteps(data) {
                switch step {
                case .move(let p): path.move(to: p)
                case .line(let p): path.addLine(to: p)
                case .curve(let a, let b, let p): path.addCurve(to: p, control1: a, control2: b)
                case .close: path.closeSubpath()
                }
            }
            return (path, filled)
        }
    }
}

struct Glyph: View {
    let icon: Icon
    var size: CGFloat = 20
    var color: Color = .text2
    init(_ icon: Icon, size: CGFloat = 20, color: Color = .text2) { self.icon = icon; self.size = size; self.color = color }

    var body: some View {
        Canvas { context, area in
            let scale = min(area.width / icon.width, area.height / icon.height)
            context.translateBy(x: (area.width - icon.width * scale) / 2, y: (area.height - icon.height * scale) / 2)
            context.scaleBy(x: scale, y: scale)
            for shape in icon.shapes {
                if shape.filled { context.fill(shape.path, with: .color(color)) }
                else { context.stroke(shape.path, with: .color(color), style: StrokeStyle(lineWidth: icon.stroke, lineCap: .round, lineJoin: .round)) }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

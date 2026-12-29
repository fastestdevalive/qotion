import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

/// A drawing step of an icon, in the icon's own units.
public enum PathStep: Equatable {
    case move(CGPoint), line(CGPoint), curve(CGPoint, CGPoint, CGPoint), close
}

/// Reads SVG path data into steps with absolute points. Arcs and quadratic curves become cubic ones.
public func pathSteps(_ data: String) -> [PathStep] {
    let chars = Array(data.utf8)
    var at = 0
    var out: [PathStep] = []
    var here = CGPoint.zero, start = CGPoint.zero, handle = CGPoint.zero
    var last: UInt8 = 0

    func skip() { while at < chars.count, chars[at] == 32 || chars[at] == 44 || chars[at] == 10 { at += 1 } }
    func isNumber() -> Bool { skip(); return at < chars.count && (chars[at] == 45 || chars[at] == 43 || chars[at] == 46 || (48...57).contains(chars[at])) }
    func number() -> CGFloat {
        skip()
        let from = at
        var dot = false
        if at < chars.count, chars[at] == 45 || chars[at] == 43 { at += 1 }
        while at < chars.count, (48...57).contains(chars[at]) || (chars[at] == 46 && !dot) { dot = dot || chars[at] == 46; at += 1 }
        return CGFloat(Double(String(decoding: chars[from..<at], as: UTF8.self)) ?? 0)
    }
    // The two flags of an arc may stand without a space between them.
    func flag() -> Bool { skip(); defer { at += 1 }; return at < chars.count && chars[at] == 49 }

    while at < chars.count {
        skip()
        guard at < chars.count else { break }
        var command = chars[at]
        at += 1
        repeat {
            let relative = command >= 97
            func point() -> CGPoint { let x = number(), y = number(); return relative ? CGPoint(x: here.x + x, y: here.y + y) : CGPoint(x: x, y: y) }
            let kind = command & 0xDF
            switch kind {
            case 77: // M
                here = point(); start = here
                out.append(.move(here))
                command = relative ? 108 : 76
            case 76: here = point(); out.append(.line(here)) // L
            case 72: let x = number(); here.x = relative ? here.x + x : x; out.append(.line(here)) // H
            case 86: let y = number(); here.y = relative ? here.y + y : y; out.append(.line(here)) // V
            case 67, 83: // C, S
                let a = kind == 67 ? point() : (last == 67 || last == 83 ? CGPoint(x: 2 * here.x - handle.x, y: 2 * here.y - handle.y) : here)
                let b = point(), end = point()
                out.append(.curve(a, b, end))
                handle = b; here = end
            case 81, 84: // Q, T
                let q = kind == 81 ? point() : (last == 81 || last == 84 ? CGPoint(x: 2 * here.x - handle.x, y: 2 * here.y - handle.y) : here)
                let end = point()
                out.append(.curve(CGPoint(x: here.x + (q.x - here.x) * 2 / 3, y: here.y + (q.y - here.y) * 2 / 3), CGPoint(x: end.x + (q.x - end.x) * 2 / 3, y: end.y + (q.y - end.y) * 2 / 3), end))
                handle = q; here = end
            case 65: // A
                let rx = number(), ry = number(), turn = number() * .pi / 180
                let large = flag(), sweep = flag(), end = point()
                out += arc(from: here, to: end, rx: abs(rx), ry: abs(ry), turn: turn, large: large, sweep: sweep)
                here = end
            case 90: out.append(.close); here = start // Z
            default: return out
            }
            last = kind
        } while isNumber()
    }
    return out
}

private func arc(from a: CGPoint, to b: CGPoint, rx: CGFloat, ry: CGFloat, turn: CGFloat, large: Bool, sweep: Bool) -> [PathStep] {
    if a == b { return [] }
    if rx == 0 || ry == 0 { return [.line(b)] }
    var rx = rx, ry = ry
    let c = cos(turn), s = sin(turn)
    let x = c * (a.x - b.x) / 2 + s * (a.y - b.y) / 2, y = -s * (a.x - b.x) / 2 + c * (a.y - b.y) / 2
    let need = x * x / (rx * rx) + y * y / (ry * ry)
    if need > 1 { rx *= need.squareRoot(); ry *= need.squareRoot() }
    let low = rx * rx * y * y + ry * ry * x * x
    let k = max(0, (rx * rx * ry * ry - low) / low).squareRoot() * (large == sweep ? -1 : 1)
    let u = k * rx * y / ry, v = -k * ry * x / rx
    let middle = CGPoint(x: c * u - s * v + (a.x + b.x) / 2, y: s * u + c * v + (a.y + b.y) / 2)
    let first = atan2((y - v) / ry, (x - u) / rx)
    var spread = atan2((-y - v) / ry, (-x - u) / rx) - first
    if sweep && spread < 0 { spread += 2 * .pi }
    if !sweep && spread > 0 { spread -= 2 * .pi }
    let parts = max(1, Int((abs(spread) / (.pi / 2) - 1e-9).rounded(.up)))
    let step = spread / CGFloat(parts), h = 4 / 3 * tan(step / 4)
    func place(_ px: CGFloat, _ py: CGFloat) -> CGPoint { CGPoint(x: middle.x + c * px * rx - s * py * ry, y: middle.y + s * px * rx + c * py * ry) }
    return (0..<parts).map { i in
        let t = first + CGFloat(i) * step, n = t + step
        return .curve(place(cos(t) - h * sin(t), sin(t) + h * cos(t)), place(cos(n) + h * sin(n), sin(n) - h * cos(n)), i == parts - 1 ? b : place(cos(n), sin(n)))
    }
}

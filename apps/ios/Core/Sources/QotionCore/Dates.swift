import Foundation

/// A calendar day, without a time or a time zone.
public struct Day: Hashable, Comparable, Sendable, CustomStringConvertible {
    public let year: Int
    public let month: Int
    public let day: Int

    /// Nil for days that do not exist, like February 30.
    public init?(_ year: Int, _ month: Int, _ day: Int) {
        guard (1...12).contains(month), day >= 1, day <= Day.length(year, month) else { return nil }
        self.year = year; self.month = month; self.day = day
    }

    /// Reads `2026-12-09`.
    public init?(_ text: String) {
        let u = Array(text.utf8)
        guard u.count == 10, u[4] == 45, u[7] == 45 else { return nil }
        func number(_ range: Range<Int>) -> Int? {
            var n = 0
            for c in u[range] { guard c >= 48, c <= 57 else { return nil }; n = n * 10 + Int(c - 48) }
            return n
        }
        guard let y = number(0..<4), let m = number(5..<7), let d = number(8..<10) else { return nil }
        self.init(y, m, d)
    }

    /// Days since 1970-01-01.
    public init(number: Int) {
        let z = number + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        day = doy - (153 * mp + 2) / 5 + 1
        month = mp < 10 ? mp + 3 : mp - 9
        year = yoe + era * 400 + (month <= 2 ? 1 : 0)
    }

    public init(_ instant: Date, _ zone: TimeZone) {
        self.init(number: Int(((instant.timeIntervalSince1970 + Double(zone.secondsFromGMT(for: instant))) / 86_400).rounded(.down)))
    }

    public var number: Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let doy = (153 * (month > 2 ? month - 3 : month + 9) + 2) / 5 + day - 1
        return era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
    }

    public static func length(_ year: Int, _ month: Int) -> Int {
        switch month {
        case 2: return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) ? 29 : 28
        case 4, 6, 9, 11: return 30
        default: return 31
        }
    }

    /// 0 is Sunday.
    public var weekday: Int { ((number + 4) % 7 + 7) % 7 }
    public var firstOfMonth: Day { Day(year, month, 1)! }
    public func adding(days: Int) -> Day { Day(number: number + days) }
    public func adding(months: Int) -> Day {
        let at = year * 12 + month - 1 + months
        let (y, m) = (Int((Double(at) / 12).rounded(.down)), ((at % 12) + 12) % 12 + 1)
        return Day(y, m, min(day, Day.length(y, m)))!
    }

    public static func < (a: Day, b: Day) -> Bool { (a.year, a.month, a.day) < (b.year, b.month, b.day) }
    public var description: String { String(format: "%04d-%02d-%02d", year, month, day) }
}

private let MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
public let WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/// A calendar day (`2026-12-09`) or an instant (`2026-12-09T15:30:00.000Z`), with an optional end and time zone.
public struct DateValue: Hashable, Sendable {
    public var start: String
    public var end: String?
    public var zone: String?

    public init(_ start: String, end: String? = nil, zone: String? = nil) { self.start = start; self.end = end; self.zone = zone }

    public var hasTime: Bool { start.contains("T") }
    public var json: JSON { .of(["start": .string(start), "end": end.map(JSON.string), "zone": zone.map(JSON.string)]) }

    /// The calendar day it starts on: a plain day as it is, an instant in its own zone, else in `zone`.
    public func day(_ zone: TimeZone) -> Day {
        if hasTime, let at = instant(start) { return Day(at, zoneOf(self.zone) ?? zone) }
        return Day(String(start.prefix(10))) ?? Day(number: 0)
    }
    public func endDay(_ zone: TimeZone) -> Day? { end.map { DateValue($0, zone: self.zone).day(zone) } }

    /// Reads a stored date; nil when it is not one. An unknown time zone is left out.
    public init?(_ raw: JSON?) {
        guard let doc = raw.obj, let start = point(doc["start"].str) else { return nil }
        let end = point(doc["end"].str)
        if doc["end"] != nil && end == nil { return nil }
        if let end, end.contains("T") != start.contains("T") || end < start { return nil }
        if doc["zone"] != nil && doc["zone"].str == nil { return nil }
        let zone = doc["zone"].str.flatMap { zoneOf($0) == nil ? nil : $0 }
        if zone != nil && !start.contains("T") { return nil }
        self.init(start, end: end, zone: zone)
    }
}

/// What "today", "this week" and "me" mean for the person looking.
public struct QueryContext {
    public var now: Date
    public var zone: TimeZone
    /// 0 is Sunday, 1 is Monday.
    public var weekStart = 0
    public var me: String?
    public var people: [String: String] = [:]
    public var related: [String: String] = [:]

    public init(now: Date, zone: TimeZone, weekStart: Int = 0, me: String? = nil, people: [String: String] = [:], related: [String: String] = [:]) {
        self.now = now; self.zone = zone; self.weekStart = weekStart; self.me = me; self.people = people; self.related = related
    }
    public var today: Day { Day(now, zone) }
}

public func zoneOf(_ name: String?) -> TimeZone? { name.flatMap { $0.isEmpty ? nil : TimeZone(identifier: $0) } }

/// Reads `2026-12-09T15:30:00.000Z`; seconds and fractions may be missing.
public func instant(_ text: String) -> Date? {
    let u = Array(text.utf8)
    guard u.count >= 17, u.last == UInt8(ascii: "Z"), u[10] == UInt8(ascii: "T"), let day = Day(String(text.prefix(10))) else { return nil }
    let parts = String(decoding: u[11..<u.count - 1], as: UTF8.self).split(separator: ":", omittingEmptySubsequences: false)
    guard parts.count == 2 || parts.count == 3, parts[0].count == 2, parts[1].count == 2, let h = Int(parts[0]), let m = Int(parts[1]), h < 24, m < 60, h >= 0, m >= 0 else { return nil }
    let s = parts.count == 3 ? Double(parts[2]) : 0
    guard let s, s >= 0, s < 60 else { return nil }
    // Thousandths, so a time read and written again stays the same text.
    let ms = Double(day.number) * 86_400_000 + Double(h * 3_600_000 + m * 60_000) + (s * 1000).rounded(.down)
    return Date(timeIntervalSince1970: ms / 1000)
}

public func instantText(_ at: Date) -> String {
    let ms = Int((at.timeIntervalSince1970 * 1000).rounded())
    let day = Int((Double(ms) / 86_400_000).rounded(.down))
    let rest = ms - day * 86_400_000
    return String(format: "%@T%02d:%02d:%02d.%03dZ", Day(number: day).description as NSString, rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000)
}

private func point(_ raw: String?) -> String? {
    guard let raw else { return nil }
    if raw.utf8.count == 10 { return Day(raw)?.description }
    return instant(raw).map(instantText)
}

public enum RelativeDay: String, CaseIterable {
    case today, tomorrow, yesterday
    case weekAgo = "one_week_ago", weekFromNow = "one_week_from_now", monthAgo = "one_month_ago", monthFromNow = "one_month_from_now"

    public var label: String { words(rawValue) }
    public func resolve(_ today: Day) -> Day {
        switch self {
        case .today: return today
        case .tomorrow: return today.adding(days: 1)
        case .yesterday: return today.adding(days: -1)
        case .weekAgo: return today.adding(days: -7)
        case .weekFromNow: return today.adding(days: 7)
        case .monthAgo: return today.adding(months: -1)
        case .monthFromNow: return today.adding(months: 1)
        }
    }
}

public enum RelativeRange: String, CaseIterable {
    case thisWeek = "this_week", pastWeek = "past_week", nextWeek = "next_week", thisMonth = "this_month", pastMonth = "past_month", nextMonth = "next_month"

    public var label: String { words(rawValue) }
    public func resolve(_ ctx: QueryContext) -> ClosedRange<Day> {
        let today = ctx.today
        switch self {
        case .thisWeek: let s = weekStart(today, ctx.weekStart); return s...s.adding(days: 6)
        case .pastWeek: return today.adding(days: -7)...today
        case .nextWeek: return today...today.adding(days: 7)
        case .thisMonth: let s = today.firstOfMonth; return s...s.adding(months: 1).adding(days: -1)
        case .pastMonth: return today.adding(months: -1)...today
        case .nextMonth: return today...today.adding(months: 1)
        }
    }
}

public func weekStart(_ day: Day, _ startsOn: Int) -> Day { day.adding(days: -((day.weekday - startsOn + 7) % 7)) }

/// "one_week_ago" becomes "One week ago".
public func words(_ key: String) -> String {
    let text = key.replacingOccurrences(of: "_", with: " ")
    return text.prefix(1).uppercased() + text.dropFirst()
}

private enum DayStyle { case long, medium, short }
private func dayText(_ d: Day, _ style: DayStyle) -> String {
    let month = MONTHS[d.month - 1]
    switch style {
    case .long: return "\(month) \(d.day), \(d.year)"
    case .medium: return "\(month.prefix(3)) \(d.day), \(d.year)"
    case .short: return "\(month.prefix(3)) \(d.day)"
    }
}

/// "3:30 PM"
public func timeText(_ at: Date, _ zone: TimeZone) -> String {
    let (h, m) = clock(at, zone)
    return "\(h % 12 == 0 ? 12 : h % 12):\(m < 10 ? "0" : "")\(m) \(h < 12 ? "AM" : "PM")"
}

/// The hour and minute clocks in `zone` show.
public func clock(_ at: Date, _ zone: TimeZone) -> (hour: Int, minute: Int) {
    let s = Int((at.timeIntervalSince1970 + Double(zone.secondsFromGMT(for: at))).rounded(.down))
    let day = ((s % 86_400) + 86_400) % 86_400
    return (day / 3600, day / 60 % 60)
}

private func format(_ value: DateValue?, _ zone: TimeZone, _ style: DayStyle) -> String {
    guard let value else { return "" }
    let own = zoneOf(value.zone) ?? zone
    func one(_ raw: String) -> String {
        if let at = instant(raw) { return dayText(Day(at, own), style) + " " + timeText(at, own) }
        return Day(raw).map { dayText($0, style) } ?? raw
    }
    return one(value.start) + (value.end.map { " → " + one($0) } ?? "")
}

/// "December 9, 2026", plus " 3:30 PM" for an instant.
public func formatDate(_ value: DateValue?, _ zone: TimeZone) -> String { format(value, zone, .long) }
/// "Dec 9, 2026", for cells and cards.
public func formatDateMedium(_ value: DateValue?, _ zone: TimeZone) -> String { format(value, zone, .medium) }
public func formatDay(_ day: Day) -> String { dayText(day, .short) }
public func monthText(_ day: Day) -> String { "\(MONTHS[day.month - 1]) \(day.year)" }

/// "Just now", "5m ago", "3h ago", "Yesterday", then the day.
public func formatAgo(_ at: String, _ now: Date, _ zone: TimeZone) -> String {
    guard let then = instant(at) else { return "" }
    let minutes = Int(now.timeIntervalSince(then) / 60)
    let day = Day(then, zone), today = Day(now, zone)
    if minutes < 1 { return "Just now" }
    if minutes < 60 { return "\(minutes)m ago" }
    if day == today { return "\(minutes / 60)h ago" }
    if day == today.adding(days: -1) { return "Yesterday" }
    return dayText(day, day.year == today.year ? .short : .medium)
}

/// The instant at which clocks in `zone` show this day and time.
public func zonedInstant(_ day: Day, _ hour: Int, _ minute: Int, _ zone: TimeZone) -> String {
    let wall = Double(day.number * 86_400 + hour * 3600 + minute * 60)
    var at = Date(timeIntervalSince1970: wall - Double(zone.secondsFromGMT(for: Date(timeIntervalSince1970: wall))))
    at = Date(timeIntervalSince1970: wall - Double(zone.secondsFromGMT(for: at)))
    return instantText(at)
}

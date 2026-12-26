#if canImport(Combine)
@_exported import Combine
#else
// The tests also run on Linux, which has no Combine. There nothing watches these objects.
public protocol ObservableObject: AnyObject {}
@propertyWrapper public struct Published<Value> {
    public var wrappedValue: Value
    public init(wrappedValue: Value) { self.wrappedValue = wrappedValue }
}
#endif

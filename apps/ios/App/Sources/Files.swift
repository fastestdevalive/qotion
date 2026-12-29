import SwiftUI
import UIKit
import PhotosUI
import QuickLook
import UniformTypeIdentifiers
import QotionCore

extension WorkspaceStore {
    func fileUrl(_ id: String) -> String { "/api/v1/files/\(id)" }
    private func isHere(_ url: String) -> Bool { url.hasPrefix("/") || url.hasPrefix(api.server.origin + "/") }

    /// The bytes behind a link. Only this server gets the sign-in.
    func bytes(_ url: String) async throws -> Data {
        if isHere(url) {
            var r = api.server.request(url.hasPrefix("/") ? url : String(url.dropFirst(api.server.origin.count)))
            for (k, v) in api.pins() { r.setValue(v, forHTTPHeaderField: k) }
            return try await api.server.send(r)
        }
        guard let link = URL(string: url), link.scheme == "https" else { throw ApiError("FILE", "This file couldn't be opened.") }
        return try await URLSession.shared.data(from: link).0
    }

    /// Fetches a file and returns where it was put, ready to be shown.
    func fetch(_ url: String, _ name: String) async -> URL? {
        await attempt {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("files/\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let safe = String(name.map { "/\\:".contains($0) ? "_" : $0 }.suffix(80))
            let file = folder.appendingPathComponent(safe.isEmpty ? "file" : safe)
            try await self.bytes(url).write(to: file, options: .completeFileProtection)
            return file
        }
    }

    func upload(_ pageId: String, _ file: Picked) async throws -> FileMeta { try await api.upload(workspaceId, pageId, name: file.name, mime: file.mime, file.data) }
}

/// A photo or file chosen on this device.
struct Picked { let name: String, mime: String, data: Data }

@MainActor private let pictures: NSCache<NSString, UIImage> = { let c = NSCache<NSString, UIImage>(); c.totalCostLimit = 80 << 20; return c }()

/// A picture from the server or the web.
struct RemoteImage: View {
    let store: WorkspaceStore, url: String
    var fill = true, focusY: Double = 0.5
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                if fill { GeometryReader { area in place(image, area.size) } } else { Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: .infinity) }
            } else if failed { HStack(spacing: 12) { Glyph(.page, color: .text3); if !fill { T("This image couldn't be loaded", 15, .text2); Spacer() } }.padding(fill ? 4 : 14).frame(maxWidth: .infinity, maxHeight: fill ? .infinity : nil).background(Color.sidebar) } else { Color.sidebar.frame(minHeight: fill ? nil : 120) }
        }
        .task(id: url) {
            if let hit = pictures.object(forKey: url as NSString) { image = hit; return }
            failed = false
            guard let data = try? await store.bytes(url), let made = await Task.detached(operation: { UIImage(data: data)?.preparingForDisplay() }).value else { failed = !Task.isCancelled; return }
            pictures.setObject(made, forKey: url as NSString, cost: Int(made.size.width * made.size.height * made.scale * made.scale) * 4)
            image = made
        }
    }

    /// Fills the space; what is cut off depends on where the person put the middle.
    private func place(_ image: UIImage, _ area: CGSize) -> some View {
        let scale = max(area.width / max(image.size.width, 1), area.height / max(image.size.height, 1))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        return Image(uiImage: image).resizable().frame(width: size.width, height: size.height).offset(x: (area.width - size.width) / 2, y: (area.height - size.height) * focusY).frame(width: area.width, height: area.height, alignment: .topLeading).clipped()
    }
}

struct CoverView: View {
    let store: WorkspaceStore, cover: Cover
    var body: some View {
        switch cover {
        case .gallery(let id): GalleryCover(id: id)
        case .image(let fileId, let url, let focus): RemoteImage(store: store, url: fileId.map(store.fileUrl) ?? url ?? "", focusY: focus)
        }
    }
}

enum PickKind { case photo, file }

/// Lets the person choose a photo or a file while `kind` is set, and hands it over.
private struct Picker: ViewModifier {
    @Binding var kind: PickKind?
    let onPick: (Picked) -> Void
    @State private var photo: PhotosPickerItem?
    private func shows(_ k: PickKind) -> Binding<Bool> { Binding(get: { kind == k }, set: { if !$0, kind == k { kind = nil } }) }

    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: shows(.photo), selection: $photo, matching: .images)
            .onChange(of: photo) { item in
                guard let item else { return }
                photo = nil
                Task {
                    guard let data = try? await item.loadTransferable(type: Data.self) else { return }
                    // Browsers cannot show the camera's own format.
                    let type = item.supportedContentTypes.first { [.jpeg, .png, .gif, .webP].contains($0) }
                    if let type, let mime = type.preferredMIMEType { onPick(Picked(name: "photo.\(type.preferredFilenameExtension ?? "jpg")", mime: mime, data: data)) }
                    else if let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.9) { onPick(Picked(name: "photo.jpg", mime: "image/jpeg", data: jpeg)) }
                }
            }
            .fileImporter(isPresented: shows(.file), allowedContentTypes: [.item]) { result in
                guard case .success(let url) = result else { return }
                let open = url.startAccessingSecurityScopedResource()
                defer { if open { url.stopAccessingSecurityScopedResource() } }
                guard let data = try? Data(contentsOf: url) else { return }
                onPick(Picked(name: url.lastPathComponent, mime: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream", data: data))
            }
    }
}
extension View { func picking(_ kind: Binding<PickKind?>, _ onPick: @escaping (Picked) -> Void) -> some View { modifier(Picker(kind: kind, onPick: onPick)) } }

/// The files of one value of a row.
struct FilesSheet: View {
    @ObservedObject var store: WorkspaceStore
    let title: String, rowId: String
    let files: [FileItem]
    let onChange: (JSON?) -> Void
    @State private var picking: PickKind?
    @State private var preview: URL?
    @State private var busy = false

    private func save(_ next: [FileItem]) { onChange(next.isEmpty ? nil : .array(next.map(\.json))) }
    var body: some View {
        Sheet(title) {
            ForEach(files, id: \.self) { f in
                MenuRow(f.name, .paperclip) { Task { preview = await store.fetch(f.fileId.map(store.fileUrl) ?? f.url ?? "", f.name) } } trail: { IconButton(.close, "Remove \(f.name)", size: 15) { save(files.filter { $0 != f }) } }
            }
            if busy { MenuRow("Uploading…", .import, enabled: false) {} }
            MenuRow("Add a photo", .plus) { picking = .photo }
            MenuRow("Add a file", .paperclip) { picking = .file }
        }
        .quickLookPreview($preview)
        .picking($picking) { file in
            busy = true
            Task {
                if let made = await store.attempt({ try await store.upload(rowId, file) }) { save(files + [FileItem(fileId: made.id, url: nil, name: made.name, mime: made.mime)]) }
                busy = false
            }
        }
    }
}

/// Opens a link outside the app. Only links that belong on a page: web, mail and phone.
@MainActor func openWeb(_ link: String) {
    guard let url = URL(string: link), ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") else { return }
    UIApplication.shared.open(url)
}

import AppKit
import WebKit

// Finder owns a full-size window above the wallpaper. Only the transparent
// content panel sits above Finder. Keep empty space available for desktop clicks.
final class DesktopPanel: NSPanel, WKScriptMessageHandler {
    private var hud = NSRect.zero
    private var overHUD = false
    private var regions: [NSRect] = []
    private var globalMove: Any?
    private var localMove: Any?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    // The transparent desktop surface must keep rendering when it is behind
    // normal windows. Otherwise WebKit drops its backing store on occlusion.
    override var occlusionState: NSWindow.OcclusionState {
        isVisible ? [.visible] : super.occlusionState
    }

    init(frame: NSRect) {
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        title = "Voidfeed Desktop"
        level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) + 1)
        collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        isExcludedFromWindowsMenu = true
        hidesOnDeactivate = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        acceptsMouseMovedEvents = true
        ignoresMouseEvents = true

        // Mouse movement only. Never monitor other applications' clicks or keys.
        globalMove = NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved) { [weak self] _ in
            self?.updatePointer()
        }
        localMove = NSEvent.addLocalMonitorForEvents(matching: .mouseMoved) { [weak self] event in
            self?.updatePointer()
            return event
        }
    }

    deinit {
        if let globalMove { NSEvent.removeMonitor(globalMove) }
        if let localMove { NSEvent.removeMonitor(localMove) }
    }

    func showFeed() {
        regions = []
        hud = .zero
        overHUD = false
        ignoresMouseEvents = true
        contentView = FeedView(wallpaper: true, panel: self)
        orderFrontRegardless()
    }

    func hideFeed() {
        orderOut(nil)
        (contentView as? FeedView)?.configuration.userContentController.removeScriptMessageHandler(forName: "desktopRegions")
        contentView = nil
        regions = []
        hud = .zero
        overHUD = false
        ignoresMouseEvents = true
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === contentView, message.frameInfo.isMainFrame,
              let body = message.body as? [String:Any],
              let boxes = body["boxes"] as? [[CGFloat]],
              let controls = body["controls"] as? [CGFloat] else { return }
        func rect(_ box: [CGFloat]) -> NSRect? {
            guard box.count == 4 else { return nil }
            return NSRect(x: box[0], y: box[1], width: box[2], height: box[3])
        }
        hud = rect(controls) ?? .zero
        regions = boxes.compactMap(rect)
        updatePointer()
    }

    func updatePointer(at point: NSPoint = NSEvent.mouseLocation) {
        guard isVisible else { return }
        let local = NSPoint(x: point.x - frame.minX, y: frame.maxY - point.y)
        let hover = hud.contains(local)
        if overHUD != hover {
            overHUD = hover
            (contentView as? FeedView)?.evaluateJavaScript("document.body.classList.toggle('over-hud', \(hover))")
        }
        let passThrough = !hover && !regions.contains { $0.contains(local) }
        if ignoresMouseEvents != passThrough { ignoresMouseEvents = passThrough }
    }
}

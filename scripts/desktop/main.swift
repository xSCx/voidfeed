import AppKit
import WebKit

private let port = UInt16(ProcessInfo.processInfo.environment["VOIDFEED_PORT"] ?? "") ?? 4173
private let home = URL(string: "http://127.0.0.1:\(port)/")!

// Only the local UI lives in the app. Articles and archive links open in
// the user's browser, including WebKit target="_blank" navigations.
final class FeedView: WKWebView, WKNavigationDelegate {
    private let startURL: URL
    private let offline = NSTextField(labelWithString: "正在连接本机 Voidfeed 服务 · 127.0.0.1:\(port)")
    private var retry: DispatchWorkItem?

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    init(wallpaper: Bool, panel: DesktopPanel? = nil) {
        startURL = wallpaper ? home : URL(string: "?safeTop=28&safeLeft=32&safeRight=32&safeBottom=32", relativeTo: home)!.absoluteURL
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        if let panel {
            config.userContentController.add(panel, name: "desktopRegions")
        }
        super.init(frame: .zero, configuration: config)
        navigationDelegate = self
        underPageBackgroundColor = wallpaper ? .clear : .black
        // On macOS the page canvas can still draw opaque white over a clear
        // under-page color. Let Finder show through the wallpaper WebView.
        if wallpaper { setValue(false, forKey: "drawsBackground") }
        offline.textColor = .secondaryLabelColor
        offline.translatesAutoresizingMaskIntoConstraints = false
        addSubview(offline)
        NSLayoutConstraint.activate([
            offline.centerXAnchor.constraint(equalTo: centerXAnchor),
            offline.centerYAnchor.constraint(equalTo: centerYAnchor)
        ])
        connect()
    }
    required init?(coder: NSCoder) { fatalError() }

    func connect() {
        retry?.cancel()
        load(URLRequest(url: startURL, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, ["http", "https"].contains(url.scheme) else {
            decisionHandler(.cancel)
            return
        }
        if action.targetFrame?.isMainFrame == true, url == startURL {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated || action.targetFrame == nil {
                NSWorkspace.shared.open(url)
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        offline.isHidden = true
        retry?.cancel()
    }

    private func reconnect(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        offline.isHidden = false
        retry?.cancel()
        let task = DispatchWorkItem { [weak self] in self?.connect() }
        retry = task
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: task)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { reconnect(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { reconnect(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { connect() }
}

final class DesktopApp: NSObject, NSApplicationDelegate {
    private(set) var desktop: DesktopPanel!
    private var backdrop: NSWindow!
    private(set) var reader: NSWindow!
    private var toggle: NSMenuItem!
    private let displays = NSMenu(title: "显示器")
    private var selected = max(1, Int(ProcessInfo.processInfo.environment["VOIDFEED_DISPLAY"] ?? "") ?? 1)

    private func selectedScreen() -> NSScreen? {
        let screens = NSScreen.screens
        let index = selected <= screens.count ? selected : 1
        displays.removeAllItems()
        for (i, screen) in screens.enumerated() {
            let item = displays.addItem(withTitle: "\(i + 1) · \(screen.localizedName)",
                                        action: #selector(chooseDisplay(_:)), keyEquivalent: "")
            item.target = self
            item.tag = i + 1
            item.state = item.tag == index ? .on : .off
        }
        return screens.indices.contains(index - 1) ? screens[index - 1] : nil
    }

    @objc func chooseDisplay(_ sender: NSMenuItem) {
        selected = sender.tag
        updateFrames()
    }

    private func updateFrames() {
        guard let screen = selectedScreen() else { return }
        backdrop?.setFrame(screen.frame, display: true)
        desktop?.setFrame(screen.visibleFrame, display: true)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.appearance = NSAppearance(named: .darkAqua)
        installMenus()
        guard let screen = selectedScreen() else { NSApp.terminate(nil); return }
        backdrop = NSWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        backdrop.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)) + 1)
        backdrop.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        backdrop.isExcludedFromWindowsMenu = true
        backdrop.ignoresMouseEvents = true
        backdrop.hasShadow = false
        backdrop.backgroundColor = .black
        backdrop.orderFrontRegardless()
        desktop = DesktopPanel(frame: screen.visibleFrame)
        desktop.showFeed()
        toggle.state = .on

        let frame = screen.visibleFrame
        let size = NSSize(width: min(1260, frame.width - 48), height: min(826, frame.height - 72))
        reader = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        reader.title = "Voidfeed"
        reader.titlebarAppearsTransparent = true
        reader.backgroundColor = .black
        reader.isReleasedWhenClosed = false
        reader.isRestorable = false
        reader.contentMinSize = NSSize(width: 560, height: 420)
        reader.center()
        reader.setFrameAutosaveName("VoidfeedReader")
        if !CommandLine.arguments.contains("--wallpaper") { openReader() }
        #if SMOKE_TEST
        Task { await checkDesktop(self) }
        #endif
    }

    @objc func openReader() {
        if reader.contentView as? FeedView == nil { reader.contentView = FeedView(wallpaper: false) }
        if reader.isMiniaturized { reader.deminiaturize(nil) }
        reader.makeKeyAndOrderFront(nil)
        reader.makeFirstResponder(reader.contentView)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if reader != nil { openReader() }
        return true
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        updateFrames()
    }

    @objc func toggleDesktop() {
        if desktop.isVisible {
            desktop.hideFeed()
            backdrop.orderOut(nil)
            toggle.state = .off
        } else {
            backdrop.orderFrontRegardless()
            desktop.showFeed()
            toggle.state = .on
        }
    }

    @objc func refresh() {
        for window in [desktop, reader] { (window?.contentView as? FeedView)?.connect() }
    }

    private func installMenus() {
        let main = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let group = NSMenu(title: title)
            main.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = group
            return group
        }
        let app = menu("Voidfeed")
        app.addItem(withTitle: "隐藏 Voidfeed", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 Voidfeed", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = menu("窗口")
        file.addItem(withTitle: "打开信息流", action: #selector(openReader), keyEquivalent: "1").target = self
        file.addItem(withTitle: "关闭阅读窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        file.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        file.addItem(.separator())
        toggle = file.addItem(withTitle: "在桌面显示信息流", action: #selector(toggleDesktop), keyEquivalent: "2")
        toggle.target = self
        file.addItem(withTitle: "显示器", action: nil, keyEquivalent: "").submenu = displays
        file.addItem(withTitle: "重新载入", action: #selector(refresh), keyEquivalent: "r").target = self
        let edit = menu("编辑")
        for (name, command, key) in [("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"),
                                     ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: name, action: Selector(command), keyEquivalent: key)
        }
        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = DesktopApp()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()

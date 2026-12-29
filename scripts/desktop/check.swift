// Compile with main.swift, DesktopPanel.swift and -D SMOKE_TEST. This never sends a question.
import AppKit
import WebKit

@MainActor
func checkDesktop(_ app: DesktopApp) async {
    let board = app.desktop.contentView as! FeedView
    let reader = app.reader.contentView as! FeedView
    let output = URL(fileURLWithPath: CommandLine.arguments[1])
    func waitFor(_ view: FeedView, _ js: String) async throws {
        for _ in 0..<120 {
            if (try? await view.evaluateJavaScript("Boolean(" + js + ")")) as? Bool == true { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw NSError(domain: "Missing " + js, code: 1)
    }
    func snapshot(_ view: FeedView, _ name: String) async throws {
        try await Task.sleep(nanoseconds: 400_000_000)
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = NSNumber(value: Int(view.bounds.width / 2))
        let image = try await view.takeSnapshot(configuration: config)
        let bitmap = NSBitmapImageRep(data: image.tiffRepresentation!)!
        try bitmap.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(name + ".png"))
    }
    do {
        for view in [board, reader] {
            try await waitFor(view, "document.querySelector('#boardList [data-brief]') && (!document.body.classList.contains('has-usage') || document.querySelector('.provider-block'))")
            let metrics = try await view.evaluateJavaScript("""
              JSON.stringify({width:innerWidth, height:innerHeight, rows:document.querySelectorAll('#boardList [data-brief]').length,
                  usage:document.querySelector('.usage-zone').scrollHeight - document.querySelector('.usage-zone').clientHeight,
                  overflow:document.body.scrollWidth - innerWidth})
              """)
            print(metrics as? String ?? "no metrics")
        }
        // Exercise the native click-through decision without moving the user's
        // pointer or posting input to Finder or another app.
        try await waitFor(board, "document.visibilityState === 'visible'")
        let panel = app.desktop!
        let points = try await board.evaluateJavaScript("""
          ['#boardList .signal-title', '#btnNextBatch'].map(selector => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return [r.x + r.width/2, r.y + r.height/2];
          })
          """) as! [[CGFloat]]
        for point in points {
            panel.updatePointer(at: NSPoint(x: panel.frame.minX + point[0], y: panel.frame.maxY - point[1]))
            precondition(!panel.ignoresMouseEvents)
        }
        panel.updatePointer(at: NSPoint(x: panel.frame.minX + 8, y: panel.frame.midY))
        precondition(panel.ignoresMouseEvents)
        panel.updatePointer()
        try await snapshot(board, "mac-wallpaper")
        try await snapshot(reader, "mac-reader")
        _ = try await reader.evaluateJavaScript("document.querySelector('#boardList [data-brief]').click()")
        try await waitFor(reader, "document.querySelector('.brief-lead')")
        _ = try await reader.evaluateJavaScript("document.querySelector('.brief-query').focus()")
        reader.insertText("这篇文章有哪些判断值得进一步核实？")
        try await waitFor(reader, "document.querySelector('.brief-query').value.length && !document.querySelector('.brief-send').disabled")
        try await snapshot(reader, "mac-brief")
        _ = try await reader.evaluateJavaScript("document.querySelector('.brief-close').click()")
        try await waitFor(reader, "!document.querySelector('.brief-panel') && document.querySelector('#boardList [data-brief]')")
        app.reader.performClose(nil)
        precondition(app.desktop.isVisible && !app.reader.isVisible)
        app.openReader()
        precondition(app.reader.isVisible)
        app.toggleDesktop()
        precondition(!app.desktop.isVisible)
        app.toggleDesktop()
        precondition(app.desktop.isVisible)
        print("PASS desktop, reader, brief, draft, back, close / reopen, wallpaper toggle")
        NSApp.terminate(nil)
    } catch {
        print(error)
        exit(1)
    }
}

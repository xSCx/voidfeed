// Reports session availability only. No screen capture, input monitoring or power assertions.
import AppKit
import CoreGraphics

let workspace = NSWorkspace.shared.notificationCenter
let distributed = DistributedNotificationCenter.default()
var sleeping = false
var screenOff = false
var locked = false
var inactive = false
var previous = ""

func availability() -> String {
    if sleeping || screenOff { return "display-off" }
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return "unknown" }
    if inactive || session["kCGSSessionOnConsoleKey"] as? Bool != true ||
        session["kCGSessionLoginDoneKey"] as? Bool != true { return "inactive" }
    if locked || session["CGSSessionScreenIsLocked"] as? Bool == true { return "locked" }
    var displays = [CGDirectDisplayID](repeating: 0, count: 32)
    var count: UInt32 = 0
    guard CGGetOnlineDisplayList(UInt32(displays.count), &displays, &count) == .success else { return "unknown" }
    let on = displays.prefix(Int(count)).contains { CGDisplayIsActive($0) != 0 && CGDisplayIsAsleep($0) == 0 }
    return on ? "active" : "display-off"
}

func report() {
    let value = availability()
    if value != previous {
        previous = value
        print(value)
        fflush(stdout)
    }
}

func observe(_ center: NotificationCenter, _ name: Notification.Name, _ change: @escaping () -> Void) {
    _ = center.addObserver(forName: name, object: nil, queue: .main) { _ in
        change()
        report()
    }
}

observe(workspace, NSWorkspace.willSleepNotification) { sleeping = true }
observe(workspace, NSWorkspace.didWakeNotification) { sleeping = false }
observe(workspace, NSWorkspace.screensDidSleepNotification) { screenOff = true }
observe(workspace, NSWorkspace.screensDidWakeNotification) { screenOff = false }
observe(workspace, NSWorkspace.sessionDidResignActiveNotification) { inactive = true }
observe(workspace, NSWorkspace.sessionDidBecomeActiveNotification) { inactive = false }
observe(distributed, Notification.Name("com.apple.screenIsLocked")) { locked = true }
observe(distributed, Notification.Name("com.apple.screenIsUnlocked")) { locked = false }
report()
if CommandLine.arguments.contains("--once") { exit(0) }

// Recheck after session transitions, when the display can take a moment to become active.
let parent = getppid()
let timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { _ in
    if getppid() != parent || parent == 1 { exit(0) }
    report()
}
timer.tolerance = 1
RunLoop.main.run()

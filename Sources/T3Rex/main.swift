import AppKit

let app = NSApplication.shared
let studio = MainActor.assumeIsolated { Studio() }
app.setActivationPolicy(.regular)
app.delegate = studio
app.run()

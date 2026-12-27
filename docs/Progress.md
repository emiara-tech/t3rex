# T3Rex experimental implementation log

The v0.2 Mac prototype remains at [957d64c](https://github.com/emiara-tech/t3rex/tree/957d64cc3f84f752ef6ce2c4a4fe0b9ca442bdc5). Work on this branch uses a different bundle identifier and state directory.

## 2026-12-27 · Baseline

- Read the reference application, shell helper, layout and integration trials. Ran all seven Node unit tests and eleven isolated server checks on macOS with a local ACP fixture. No user threads received prompts.
- Inspected the current Exact CLI, module generator, macOS view interface, Linux linked provider, iframe admission and WebKitGTK message limits. Chose an app-owned native widget for the interactive workspace. Contract owns the desktop window controls. A separate Rust executable owns panes and processes. No browser server is necessary.
- Read T3’s orchestration v2 contract, launcher, provider code and Markdown changes. The reference adapter is the starting point. The server remains authoritative.
- Provisioned a disposable Ubuntu 24.04 ARM64 VM with no host directory mounts, agent forwarding or T3 login. Exact advertises an x86-64 Linux alpha. The ARM64 experiment is tracked separately from x86-64.

## First checkpoint · Exact host and workspace tree

- Built the pinned CLI from source, ran clean Exact checks for Linux and macOS, and compiled an ad hoc signed macOS development host. No running application claim yet. The native widgets expect a bundled document and helper.
- Ran seven Rust tests, including 600 edits, nested geometry, reopening after intervening changes, and refusing an ambiguous or cross-checkout draft handoff.
- Reproduced Linux iframe rejection with `cd upstream/repro/iframe && exact check linux`. The app uses the native widget API instead. An ARM64 Linux source build of the CLI refused the stock build plan with its x86-64 diagnostic. The proposed patch is an unvalidated experiment and is not applied by setup. No upstream submissions.
- The Ubuntu ARM64 npm T3 wrapper did not pass the original fixture's startup check. Verify child runtime identity in the isolated home when the installer spawns its own process. Continue on native x86-64 Linux.
- Next work covers the Rust PTY service and private state store, handoffs, the graphical workspace and chat, cross-platform running trials, packaging and end-user documentation. The original Swift app remains only as a reference during this transition.

## Second checkpoint · Workspace persistence and Linux host trial

- The Rust store supports a single writer, private atomic saves, validated backups, version checks, recovery of a damaged primary, and a file inbox for unsent agent drafts. Delivery is idempotent across a crash between saving a draft and removing its inbox file. The desktop service and CLI entry point still need wiring.
- Built the unmodified pinned Exact CLI, reconstructed its provider SDK and compiled the application on x86-64 Linux. A native trial found that the WebKitGTK 6 settings property cannot be read via GObject. Switched to the documented WebKit getters.
- Ran the Linux application with GTK 4.24.2 and WebKitGTK 2.54.3 under Xvfb using a fixture document and helper. Confirmed native toolbar commands, an actual WebKit message round trip, resize and keyboard input. The trial used locally extracted Arch packages and a private mount namespace for WebKit's compiled-in helper paths. WebKit's own sandbox remained enabled.
- To repeat on Linux with GTK 4.14+, WebKitGTK 6, Xvfb, xauth, xdotool and D-Bus installed, run `xvfb-run -a dbus-run-session -- test/host/linux.sh <exact-output-directory>` with the directory containing `app` and `app.exact`. It stages a copy in temporary storage. This checks the host boundary, not the finished terminal or chat.
- All ten Rust library tests and Clippy passed on x86-64 Linux. Continue with PTY ownership, desktop service, terminal and agent interfaces, isolated provider trials and distribution.

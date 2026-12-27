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
- To repeat on Linux with GTK 4.14+, WebKitGTK 6, Xvfb, xauth, xdotool and D-Bus installed, run `test/host/linux.sh <exact-output-directory>` with the directory containing `app` and `app.exact`. It stages a temporary copy to check the host boundary.
- All ten Rust library tests and Clippy passed on x86-64 Linux. Continue with PTY ownership, desktop service, terminal and agent interfaces, isolated provider trials and distribution.

## Third checkpoint · Running workspace

- Reconciled the transferred source with the published second checkpoint. Replaced the prototype build on this branch with the shared Rust service, detached PTY owners, the T3 adapter, an offline xterm.js and Markdown workspace, and native Exact hosts. Rebuilt the unmodified pinned compiler and Linux SDK from a fresh checkout.
- On macOS, an ad hoc signed Exact development bundle started a real shell and agent pane after fixing a blocking pipe read. The isolated desktop test reached its first streamed reply. It then exposed the selection bug also seen on Linux. The corrected Mac selection path still needs a native run.
- On x86-64 Linux, 12 Rust tests including real PTY and media checks, seven TypeScript tests, strict type checking, Clippy and 11 isolated T3 0.1.18 checks passed. The PTY trial changed directory, resized, reattached to the same running process and consumed 40,000 lines. Both Exact platform checks and the Mac release plan passed. A build plan is not an app launch.
- WebKit can expose collapsed document selection endpoints while text is selected inside a shadow root. The UI reads composed ranges and preserves selected blocks. In a private Xvfb display, the production desktop test passed a real mouse drag, pane swap while streaming, clipboard comparison, rich Markdown and local media, explicit permission approval, shell creation, closing, reopening and draft persistence. The Mac path uses a WebKit selection and keyboard events in a hidden test window.
- Remaining validation includes the clean Ubuntu and Mac jobs, package trials, reconnect and crash scenarios, permission boundaries, and remote use. No live provider prompts or external submissions.

## Fourth checkpoint · Delivery and process recovery

- The Ubuntu 24.04 x86-64 [desktop job](https://github.com/emiara-tech/t3rex/actions/runs/52157056609/job/161281055817) passed, including installation of the test-only AppArmor profile and a real WebKitGTK run. A separate clean Ubuntu KVM guest built the pinned compiler and SDK from source and passed the same desktop trial. The first Mac job passed the Rust tests, then exposed a different archive root in the verified T3 release. The fixture installer now handles both layouts.
- Added coalesced, acknowledged draft writes, review of interrupted delivery and an explicit save retry. On Linux the staged service survived loss of the adapter immediately after a real fixture turn, blocked a duplicate send, restored a live shell variable and the same PID after a service crash, and kept the previous draft through a forced storage error. All six service checks passed.
- The graphical Linux trial now holds a fixture stream open through selection and swap, verifies the formatted piped patch and clicks the composer using its measured position. Twelve Rust tests, twelve TypeScript tests, the eleven existing isolated server checks, Clippy, type checking and the full desktop trial passed on Omarchy.

## Fifth checkpoint · Provider transports and checkout boundaries

- The desktop and service tests now use local executable fixtures for the Codex app-server, Claude stream-json and Vibe ACP transports through the real T3 server. The Linux desktop trial selected a reasoning option, approved a request, killed the workspace service and reconnected to the same conversation, draft and two shells. It then sent an explicit message in each of two new provider tabs and returned to the first thread.
- Added per-checkout model refresh, permission and option checks, and a guard against a changed destination. A service test created a linked worktree unknown to T3 and confirmed that replacing the source directory blocked delivery. After reconnecting it opened the conversation and shell in that same worktree.
- Passed on Omarchy and an isolated Ubuntu 24.04 x86-64 guest with a release build. The runs covered 12 T3 server checks, 11 service checks and the graphical trial. The local Rust suite, Clippy, type check and 18 TypeScript tests passed. These runs exercise provider protocols without contacting a model account.

## Sixth checkpoint · Distribution and installation

- Added release assembly with a verified Node runtime, native app icon, third-party notices, SHA-256 sums and extraction checks. A home-path scan caught 715 build paths in the unmodified Linux host. Source remapping in a dedicated production build removed those references. The desktop and adapter use the release runtime without a global Node installation.
- Built the portable archive and Debian package on Ubuntu 24.04 x86-64 and ran the desktop trial against the release bundle. The installed launcher then passed a separate unmodified-app trial under Xvfb with a private project and home. Verified package upgrade, removal, unloading the AppArmor profile, fresh installation and a second launch. The [provider checkpoint's Ubuntu job](https://github.com/emiara-tech/t3rex/actions/runs/52161347875/job/161294771712) also passed.
- The Mac runner compiled the Swift module and passed the server tests, then Exact's offline native build needed a locked dependency missing from the CLI-only cache. Setup now fetches the complete Exact dependency lock and the Apple standard library dependencies. macOS package and launch results remain pending.

## Seventh checkpoint · SSH workspaces

- Added an OpenSSH transport with a fixed command, version handshake and explicit remote-folder selection. Remote PTYs, the workspace store and T3 access remain on the remote host. Reconnect restores the active session without replaying a stale folder request.
- A real interaction test exposed a Linux socket-to-pipe stall after the first snapshot. The relay now flushes each chunk. The Omarchy desktop then connected to the installed Ubuntu helper, accepted a piped draft, lost its SSH process, reconnected using the dialog and verified the original shell variable. The unsent draft remained visible. No private SSH configuration was edited.
- A repeatable Ubuntu test with an unprivileged OpenSSH server over stdio also verified the remote fixture conversation, single submission, unsent follow-up and PTY identity after a killed client. Both development and release helpers were exercised. The updated local desktop trial passed again on Omarchy and Ubuntu.

## Eighth checkpoint · Terminal input and pane movement

- [Ubuntu release CI](https://github.com/emiara-tech/t3rex/actions/runs/52162842092/job/161299578335) passed archive verification, package installation and a launch of the unmodified application. The native ARM64 provider experiment runs separately from app builds.
- Added a preview for terminal pastes containing line breaks or control characters. The request belongs to the focused, connected shell. Legacy mouse reports use their original bytes. A real PTY test verified non-UTF-8 bytes in raw mode.
- A Linux desktop trial cancelled a paste, accepted a bracketed paste, searched 31,000 lines and checked that OSC 52 output left the clipboard alone. It dragged a divider, moved the agent below the shell, lifted and rejoined it, copied Unicode text from the same terminal and added the selection to the draft. A rendering fix keeps this text visible after a folded Git diff. Passed on Omarchy and in three consecutive Ubuntu guest runs. All 13 Rust and 19 TypeScript tests passed locally.

## Ninth checkpoint · Host compatibility and untrusted content

- The [native ARM64 Ubuntu trial](https://github.com/emiara-tech/t3rex/actions/runs/52164774630/job/161305780348) passed the isolated Exact provider experiment. A separate Xcode 26.6 failure in the development trace converter was reproduced with Swift 6.3.3 on Linux. The [one-line annotation and conversion test](../upstream/README.md#swift-development-host) passed there. Verification of the full development host with the fix needs macOS.
- WebKitGTK on Omarchy and Ubuntu loaded a valid checkout image alongside blocked outside, linked and SVG files. The page reported no external resource requests. The same trial kept native selection and a single copy of the selected paragraph through a late change to Markdown block boundaries. Rust tests replaced a directory with a symlink between path validation and open. The service also refused an image after replacing the checkout at the same path.
- All 14 Rust tests, 19 TypeScript tests and 11 staged service checks passed on Omarchy. The isolated adapter suite passed all 12 checks with the installed T3 CLI 0.1.16 as well as the pinned fixture release. [Ubuntu CI](https://github.com/emiara-tech/t3rex/actions/runs/52164427219/job/161304641618) passed the SSH and package trials.

## Tenth checkpoint · Active turns and queue controls

- Followed the pinned T3 queue contracts through the real server. **Send now** promotes a queued user message to steering. **Start** can release a held message after a stop. A trial on Ubuntu exposed a gap between shell and detail events. Start waits for both views to agree the turn ended. Notifications and child wakeups have no user queue controls.
- The Linux desktop trial changed a tracked file during the reply, verified the checkpoint diff, rejected a stale edit from a second client and checked promotion, pause, resume, delegation and a fork. The original tab retained its unsent draft. Both Omarchy and an Ubuntu 24.04 guest passed. The server suite passed all 14 checks against the pinned release and the isolated installed CLI. The local Rust, Clippy, type check, 20 TypeScript tests and 11 staged service checks passed.

## Eleventh checkpoint · Delivery recovery and activity details

- A failed inbox write now retries in the running workspace. A storage fault test restored the pending text once and left the T3 turn count unchanged. Receipts survive failed file cleanup. Both native hosts allow a full draft edit including JSON expansion while the PTY framing limit is unchanged. The service tests edited a 512 KiB draft and verified that rejecting overflow left the prior version intact.
- A local app-server peer asked a multiple-choice question and a text question through T3. Both Linux desktops verified the answers, fetched the result of a specific command through T3 and displayed its literal HTML, final Unicode line and exit code. The adapter rejects detail requests for unrelated items. Activity previews also cover Unicode at a clipping boundary.
- All 15 Rust tests and 24 TypeScript tests passed on Omarchy. The 14 staged provider and service checks and the desktop trial passed on Ubuntu 24.04. These runs used no model account.

## Twelfth checkpoint · Streaming, input and recovery

- The adapter and desktop negotiate incremental transcript updates. A long fixture reply used about 243 kB across seven updates on Omarchy, compared with 897 kB for the same full states. A fresh snapshot matched the reconstructed conversation. The Ubuntu SSH trial discarded an update and recovered from a new snapshot.
- WebKitGTK reported a regular Return on keydown when committing λ. Only the following keypress identified the character. The Linux terminal and composer now wait for that event. Native keyboard trials on Omarchy and Ubuntu 24.04 produced `λé🌱λ` in both surfaces, leaving the draft unsent. The trial also jumped to a background request, recovered a saved draft after a renderer crash and typed into the original shell.
- All 16 Rust and 26 TypeScript tests passed on Omarchy. A client stalled through 800,000 output lines received a bounded replay and resumed the same process. Linux desktop tests used private X11 displays. These checks do not cover every input method or a native Wayland session.

## Thirteenth checkpoint · Native Wayland

- Installed the release in an Ubuntu 24.04 guest and verified upgrade, purge, profile removal and reinstallation. Both Xvfb and a headless Sway session passed three consecutive runs against the unmodified installed application. The Wayland trial disabled XWayland, edited a draft, pasted into both panes and verified the shell's output. It did not exercise compositor-specific bindings or hardware input devices on a physical desktop.
- Concurrent trials initially competed for T3's default port. Each fixture now selects a loopback port and checks the runtime's port and process group. Separate adapter runs with the pinned server and the system CLI each passed all 14 checks concurrently.

## Fourteenth checkpoint · Checkout history

- The History panel searches the full active T3 directory for a checkout in pages of 40. The two Linux desktop trials searched beyond 100 conversations, resumed the original pane and checked its draft. Directory tests cover pinned conversations, worktree boundaries and separate projects.
- The long reply trial now waits for the corresponding Git checkpoint. T3 can publish it after the provider stops. The final incremental transcript matched a fresh snapshot with both CLI versions. Ubuntu passed the 15 service and provider checks. Omarchy passed all 27 TypeScript tests.

## Fifteenth checkpoint · Arch Linux distribution

- Converted the verified Ubuntu-built x86-64 archive to a native Arch package twice. Both checksums matched. The builder rejected a damaged archive. An isolated Arch system installed, removed and reinstalled the package. Pacman verified all 30 entries, the desktop entry validated and the host's libraries resolved.
- Ran the installed files in a private mount namespace on Omarchy with WebKitGTK 6 and Xvfb. The unmodified application opened a project, accepted piped context, preserved the edited draft without submitting it and opened another shell from the keyboard. No host packages or user configuration changed.

## Sixteenth checkpoint · Shared project directory

- The picker uses T3's registered projects and active worktrees. Both Linux desktop trials reopened the existing session with its draft intact. The service test checked that a shell-only request issued and revoked a read-only grant. A later lookup used the open connection and reported separate locations and counts for the root and a linked Git checkout. Omarchy passed 28 TypeScript and 16 staged provider and service checks.

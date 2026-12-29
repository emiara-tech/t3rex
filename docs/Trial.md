# Running the trials

## During an edit

Install dependencies with `pnpm install --frozen-lockfile`. Run the smallest test that observes the change, then use [the development commands](../README.md#development) to widen coverage.

| Change | Focused command |
| --- | --- |
| Draft editing | `pnpm exec node --test test/draft.test.ts` |
| Terminal lifetime | `cargo test --locked --test pty` |
| Shell controls in Contract | `pnpm exact test --target linux --target macos` |
| Offline page or adapter | `pnpm assets` |

`pnpm exact` runs the pinned CLI in `desktop/`. For a fresh worktree, set `EXACT_BIN` to the absolute path of a trusted compiler at [the same revision](../upstream/versions.env) to reuse it for hostless checks. Otherwise the first check builds the CLI locally. A native build also needs the matching SDK.

When editing [the Contract app](../desktop/app.contract), keep control IDs stable and add a case to [app.test.contract](../desktop/app.test.contract). Use `emit` for workspace events and `answer call` for the native command boundary. Run `pnpm exact fmt --canonical` on the app, then `pnpm check:exact`. See [Exact's testing guide](https://exact.expo.dev/docs/learn/testing) for test steps. `exact verify` explores the app without a device. Its `native-calls` and `protocol-coverage` results leave the local module unproven. Exercise GTK or AppKit and WebKit with `pnpm test:native` for changes across that boundary.

## Full desktop trial

Start with the [source build](../README.md#build-from-source). Linux desktop tests also require Xvfb, xauth, xdotool, xclip, D-Bus and a monospace font. The Ubuntu packages are `xvfb xauth xdotool xclip dbus-x11 fonts-dejavu-core`.

```sh
pnpm check
pnpm check:exact
export T3REX_CLI="$(scripts/test-server.sh)"
pnpm run test:integration
pnpm run test:service
pnpm run test:desktop
```

The server script downloads and checks a pinned upstream release in `.research`. It does not install a service. Each integration trial creates its own home, repository, server process group and deterministic local peers. The client checks the server process and expected models before posting. No live account is needed.

- Rust tests run a real PTY, change its directory and window size, detach during a job, reconnect to the same shell PID and consume a Git diff. A second test leaves the client unread while the shell produces 800,000 lines. The shell must finish, deliver a bounded replay and retain a variable on reattachment.
- The agent suite starts the service and the real MCP server with shells of its own. The test plays the page and the person. It checks who may type where, answers that arrive after a call ended, cancelled calls, pausing, private panes, layouts and both protocol versions. Stand-in commands take the place of the agents' own when it checks `t3rex connect`.
- The adapter suite exercises streaming, checkpoint diffs, approvals, fork and history, queued messages, steering, delegation, project worktrees, folder-specific option discovery and read-only access.
- The provider trials run T3's Codex app-server, Claude stream-json and Vibe ACP transports against local executables. The fixture records method names to verify the route. Tests check the selected instance, model, permission mode and completed conversation for each. A provider asks a choice and free-text question. The desktop checks the response and opens a long command result containing literal HTML. An unrelated question cannot be fetched as tool output.
- A long ACP response checks incremental delivery against a fresh full transcript. The byte counts in test diagnostics compare the actual updates with equivalent expanded snapshots. A malformed character from the provider must leave the rest of the reply intact, including literal escape sequences and emoji. The desktop test also checks an unread reply in a background tab, reading position, clipboard text and keyboard navigation to an unanswered request.
- The service suite kills a temporary copy of the adapter after T3 accepts a turn. It verifies the delivery warning, rejects a duplicate, kills the workspace process and checks the restored shell PID, shell variable, thread, draft and message count. It also blocks an atomic rename to exercise write failure and retry.
- The desktop suite copies the built application and injects an observer into that temporary copy only. It exercises a shell, an unsent handoff, shortcuts, a streamed answer, selection during a pane swap, rich Markdown, an approval and the diff from a change made during the stream. A second T3 client edits a queued message while the first has its editor open. The stale edit must fail and preserve the other client's text. The trial also checks cancel, promotion, stop, restart, delegation and the child conversation.
- History starts with 105 empty local conversations created without initial messages. The trial checks the idle state before submitting, pages forward and back, searches for the oldest title and returns to a pane with an unsent draft.
- After opening and reopening a second shell, the trial kills the workspace service, reconnects through the dialog, checks the same shells and conversation, and switches between all three providers. A fork must inherit the history while leaving the unsent draft in its original tab. Linux uses a private X server with real keyboard, mouse and clipboard events. macOS uses Exact's background development mode and WebKit events.
- The Linux interaction test uses Bash with bracketed paste. It cancels and accepts a multi-line paste, checks clipboard isolation, searches scrollback, drags a splitter and a pane header, lifts and reattaches the agent, then adds a selection from the original terminal to the same draft.
- A [full-screen client](../test/fixtures/terminal-input.sh) puts the PTY in raw mode, checks the application cursor and control keys, reads the PTY size after the window shrinks and expands, and checks both SGR and legacy mouse press and release packets. It leaves the alternate screen and verifies the earlier prompt and Unicode output are still visible.
- The trial increases, decreases and resets text size. It checks the visible terminal row count and the composer font without replacing the draft. It types through GTK's Unicode and dead-key input methods. Return must commit the character without submitting the draft or executing a shell command. Paste, undo and redo must stay in the focused editor, including after switching tabs.
- The Linux trial kills the test window's WebKit renderer and checks for the saved draft, previous reply, scrollback and a live shell variable after the page reloads.
- After that recovery an agent shares the window. It reads the shell, suggests a command that a real Return runs, points at the output and gets its answer by keyboard. The question must sit beside its text and leave the keyboard alone.
- The Linux desktop suite first runs `test/host/linux.sh dist/T3RexExperimental`. This starts Xvfb and replaces the page and helper in a temporary copy. The observer checks which commands the Sessions, Shell and Agent buttons send, plus focus, input, resize and the pipe. Run it separately after changing the toolbar.

A passing fixture does not establish account-specific provider behavior. See [recorded runs](Progress.md).

## SSH

On Linux in a disposable guest with OpenSSH client and server binaries, run `pnpm run test:remote` as a regular user after building with `T3REX_CLI` set as above. Test keys and config files live in a private temporary directory. An unprivileged `sshd -i` speaks over standard input and output with a forced command. It opens no port and changes no installed configuration. The test uses a folder containing spaces and shell metacharacters, sends an explicit fixture message, saves a second draft, kills the local client and verifies the same shell PID, variable, draft and thread after reconnecting.

## Packages

`pnpm run package` rebuilds the product, verifies the pinned Node archive, collects licenses, extracts each package and checks the runtime, adapter, workspace script hash, and absence of build paths and test helpers. It also checks the Mac bundle signature after ZIP extraction. Linux builds on Ubuntu 24.04 produce a Debian package in addition to the portable archive.

Use a disposable Ubuntu guest for the installation trial. Verify the sums inside `dist/packages`, install the package and run `pnpm run test:package` from the checkout with the same `T3REX_CLI` as above. This test launches the installed entry point under Xvfb with a private home and only system directories on PATH. It verifies project opening, an actual shell-to-draft handoff, an adapter session, no submitted thread and a new shell tab. The Mac package test opens the extracted app on the ephemeral macOS runner. A release Mac window is visible, so this test is restricted to CI.

For a native Wayland trial in that guest, install `sway wtype wl-clipboard` and run `pnpm run test:wayland` as a regular user. The script starts a private headless compositor with XWayland disabled. It checks focus before sending keys, edits the draft, pastes from the private clipboard, opens a second shell with the prefix, and verifies typed and pasted Unicode through that shell. The fixture must finish with no T3 threads.

For the Arch package, run `pnpm run package:arch` after building the Linux archive. The builder verifies its checksum, runs makepkg without networking and compares the extracted application to the source archive. In a disposable Arch system, install the result, run `pacman -Qkk t3rex-experimental` and `desktop-file-validate /usr/share/applications/tech.emiara.t3rex.exact.desktop`, then repeat the installed application trials. Removing the package should remove both launchers and the application directory.

Ubuntu may restrict unprivileged user namespaces. In a disposable runner with that restriction, `sudo apparmor_parser -r test/host/fixture.apparmor` admits the temporary desktop copy's path. Keep this test-only policy off personal machines. The installed package has its own policy tied to the root-owned executable. Neither trial turns off WebKit sandboxing.

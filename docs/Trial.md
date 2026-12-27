# Running the trials

Start with the [source build](../README.md#build-from-source). Linux desktop tests also require Xvfb, xauth, xdotool, xclip, D-Bus and a monospace font. The Ubuntu packages are `xvfb xauth xdotool xclip dbus-x11 fonts-dejavu-core`.

```sh
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
pnpm run typecheck
pnpm test
export T3REX_CLI="$(scripts/test-server.sh)"
pnpm run test:integration
pnpm run test:service
pnpm run test:desktop
```

The server script downloads and checks a pinned upstream release in `.research`. It does not install a service. Each integration trial creates its own home, repository, server process group and deterministic ACP peer. The client checks the server PID and expected model before posting. No live account is needed.

- Rust tests run a real PTY, change its directory and window size, detach during a job, reconnect to the same shell PID, consume a Git diff and exercise long output. They also cover tree invariants and recovery.
- The adapter suite exercises streaming, checkpoint diffs, approvals, fork and history, queued messages, steering, delegation, project worktrees and read-only access.
- The service suite kills a temporary copy of the adapter after T3 accepts a turn. It verifies the delivery warning, rejects a duplicate, kills the workspace process and checks the restored shell PID, shell variable, thread, draft and message count. It also blocks an atomic rename to exercise write failure and retry.
- The desktop suite copies the built application and injects an observer into that temporary copy only. It exercises a shell, an unsent handoff, shortcuts, a streamed answer, selection during a pane swap, rich Markdown, an approval, a new shell, reopen and a saved draft. Linux uses a private X server with real keyboard, mouse and clipboard events. macOS uses Exact's background development mode and WebKit events.
- For an isolated Linux host check, run `xvfb-run -a dbus-run-session -- test/host/linux.sh dist/T3RexExperimental`. This replaces the page and helper only in a temporary directory to test the native toolbar, focus, input, resize and pipe independently.

A passing fixture does not establish account-specific provider behavior. See [recorded runs](Progress.md).

# How T3Rex fits together

## Window and panes

[Exact Contract](../desktop/app.contract) declares the desktop controls, the workspace view and the status bar. Its local module maps generated commands and events to [GTK](../desktop/modules/studio/linux/lib.rs) and [macOS](../desktop/modules/studio/macos/Studio.swift). A single persistent WebKit view draws the terminal and conversation surfaces so a change in layout only needs new rectangles. There is no local HTTP server for rendering.

[The Rust service](../core/studio.rs) serializes edits, saves a validated workspace, and emits a snapshot and geometry. A session has a project root and ordered tabs. A tab has a binary tree of pane IDs, a focus ID and a zoom flag. Each divider has an axis, a ratio and a stable ID. The UI positions existing surfaces by ID. It never moves a terminal process to make a visual change.

[Rex's public control interface](https://github.com/emiara-tech/t3rex/tree/957d64cc3f84f752ef6ce2c4a4fe0b9ca442bdc5/docs) informed the reference behavior for nested splits, focus, zoom and swap. No Rex executable, assets or service are required.

## Process lifetime

- [The store](../core/store.rs) has one writer per profile. Files are replaced atomically with a validated previous version. A broken primary is retained during recovery. A newer format is refused. Profiles live in `$XDG_STATE_HOME/t3rex-exact` (default `~/.local/state/t3rex-exact`) or `~/Library/Application Support/tech.emiara.t3rex.exact`. They are independent of the prototype.
- [Each PTY](../core/pty.rs) belongs to a detached Rust process. A private Unix socket identifies the live owner. Reattaching replays at most 8 MiB from memory before enabling input. xterm.js keeps 30,000 scrollback lines while mounted. A dead process requires an explicit restart. Detached processes still consume resources.
- The per-profile `agent` helper writes a private inbox entry with the originating pane ID and canonical working directory. Delivery persists the draft and handoff ID before removing the entry. Failed writes retry automatically. The store retains the last 128 receipts plus any older ones whose inbox files may still exist. An ambiguous destination or a different Git checkout gets a new pane. Input from a pipe has no path to the submit operation.
- [The composer](../src/draft.ts) keeps one write in flight per pane. A shell handoff that arrives during an edit is appended once. The composer retains later keystrokes and exposes the saved text if a write fails. Submission waits for a durable, matching draft. A delivery marker is saved before dispatch. An interrupted submission requires a History check and an explicit acknowledgement. Acknowledging the warning never sends a message.
- [The adapter](../src/bridge.ts) starts on demand. One Node process uses a short-lived CLI-issued session with orchestration read and operate scopes. The WebSocket accepts only a validated local loopback runtime. Credentials stay in the adapter. After disconnects the adapter obtains fresh snapshots. It never resends pending commands. If a connection fails during submission, verify the thread before trying again.

## SSH transport

[The SSH client](../core/remote.rs) opens one channel using `/usr/bin/ssh` and the fixed command `exec t3rex-core remote-v1`. Only a launch-time host or `user@host` alias can select its destination. Configure ports, identity files or a jump host in trusted OpenSSH configuration. `T3REX_SSH_CONFIG` accepts an absolute alternate config file path. Host key checking is required. The client turns off terminal allocation, password prompts, agent, port and X11 forwarding, and connection sharing.

The helper identifies its protocol and build version before the client sends any folder data. A JSON greeting carries the remote directory and the desktop platform used for keyboard shortcuts. The byte stream then carries the same commands and events as a local application. T3 authentication and the PTY sockets stay on the machine that owns the checkout. The view receives conversation content and terminal output, so only connect to a trusted host from a trusted desktop. Reattaching loads the saved active session without replaying the initial folder request.

## T3 boundary

The desktop opts into [revisioned transcript updates](../src/t3/frames.ts) after a full snapshot. The adapter reuses unchanged display rows, sends only the suffix of a growing reply and omits unchanged model and history lists. The pane retains its own selection, scroll position and draft. A missing base revision triggers a new snapshot. Reconnect and a renderer reload also reset the stream. Older peers continue to exchange full states.

[Orchestration v2](https://github.com/pingdotgg/t3code/blob/f7fb7a026de6a653dddcfd2c60531bda51281420/packages/contracts/src/orchestrationV2.ts) defines the data that [the client](../src/t3/client.ts) uses. Provider configuration comes from the server's configuration stream. The shell subscription supplies projects, worktrees and thread status. A bounded timeline and history pages serve each open conversation. The server controls run state, queued messages, steering, delegated work, permission requests and checkpoints. Delegation uses the active checkout.

[Checkout resolution](../src/t3/checkout.ts) distinguishes the project root from an existing linked Git worktree, including a worktree the server has never used. An explicit request from a shell selects that checkout even if the project normally creates new worktrees. The adapter captures the directory and Git identities when binding the pane and checks them again before sending, permitting work or changing the model. If the checkout changes, reconnect and review the new location.

[Provider policy](../src/t3/policy.ts) uses each project's enabled instances and the server's model snapshot for the current directory. **Options → Refresh models for this checkout** asks T3 to probe that instance in the displayed folder. An unavailable saved choice stays visible. Select another model explicitly. Only live or resumable requests matching a pending item in that thread can receive a response. The client does not request settings write access. Project-wide approval rules and private requests stay in T3 Code.

[Markdown](../ui/markdown.js) uses T3's stream segmentation, fence labels and its Words WebAssembly build. The UI sanitizes rendered output, strips resource attributes before adding nodes to the document and uses highlight.js for code. Syntax arriving late in the stream can change earlier block boundaries. The UI preserves the selected prefix and reconciles the full answer after selection ends. A hash-restricted script and CSP keep the document offline.

Only a connected conversation with a loaded timeline can request local media. The adapter supplies the canonical checkout and directory identity to [the Rust reader](../core/media.rs). The reader validates that identity again and opens each canonical component relative to its parent descriptor without following symlinks. Raster images are limited to 8 MiB and 32 million pixels. File links reveal a folder. External images become links. External navigation needs confirmation. The renderer does not receive a general command or filesystem interface.

## Upstream maintenance

Use the exact revisions in [versions.env](../upstream/versions.env). Treat a dependency change as a compatibility change.

1. For [Expo Exact](https://github.com/expo/exact), read the [Linux](https://github.com/expo/exact/blob/25b7044267bb328f00a2c549099932e9b4f1d7da/docs/site/pages/platforms/linux.md) and [Mac](https://github.com/expo/exact/blob/25b7044267bb328f00a2c549099932e9b4f1d7da/docs/site/pages/platforms/macos.md) guides, module generators, SDK construction, [repository guidelines](https://github.com/expo/exact/blob/25b7044267bb328f00a2c549099932e9b4f1d7da/AGENTS.md) and license. Update the pin, move the prior ignored source checkout aside, rerun setup and compare both build plans. A Linux app with native modules needs the provider SDK next to the CLI. The setup script reconstructs it from source and resolves the provider subset of Exact's lockfile.
2. For [T3 Code](https://github.com/pingdotgg/t3code), compare the wire schema, shell and detail events, launch strategies, model options, runtime requests, history and version checks. Update the tested release and archive hashes independently of the source pin. Run `scripts/update-renderer.sh /path/to/t3code` with a checkout containing the pinned commit. It verifies the Words archive and copies the upstream stream parser, fence helpers, question answer logic and licenses. Review the diff including the binary and read [the contribution guidelines](https://github.com/pingdotgg/t3code/blob/f7fb7a026de6a653dddcfd2c60531bda51281420/CONTRIBUTING.md).
3. Review the [isolated fixes and reproductions](../upstream/README.md), including the temporary development host workaround. Run the [native tests](Trial.md) on both hosts. No setup step submits feedback or a patch.

## Distribution and notices

[Package assembly](../scripts/package.sh) runs the platform compiler and adds the Rust service, offline document, adapter and the official Node executable. Update both archive hashes from the corresponding Node release when changing the pin. The package omits npm and never runs a model installer. On macOS executable helpers live in `Contents/Helpers` and the document and adapter live in `Contents/Resources/Studio`.

The optional [Arch package step](../scripts/arch.sh) converts the Linux x86-64 archive in a digest-pinned Arch base-devel container. The isolated builder's package database and build path appear in `.BUILDINFO`. Only its temporary staging directory is mounted. When updating `ARCH_PACKAGER`, verify extraction, installation and removal, and build twice from the same archive to compare checksums.

[The notice collector](../scripts/notices.mjs) reads the locked dependency versions of the Rust service and Exact host, including source links for unmodified MPL components. It uses the published crate files, the QR library's source header and the upstream licenses for [AccessKit](https://github.com/AccessKit/accesskit/blob/f3026222559c7f5f46d8f25cb7404de68eb149f0/LICENSE-MIT) and [oxc](https://github.com/oxc-project/oxc/blob/74e5e665ab8227c3d43abf3ce0e4383830e80c12/LICENSE) where the crates omit the license text. The release also includes Node's full notices and Rust's standard library copyright file. Review the resolved native module features and these upstream revisions on each upgrade.

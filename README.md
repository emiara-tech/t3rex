# T3Rex · Expo Exact

**Experimental desktop software for Apple silicon and x86-64 Linux.** Unofficial and independent of Expo, T3 Tools and Rex. The [v0.2 Mac prototype](https://github.com/emiara-tech/t3rex/tree/957d64cc3f84f752ef6ce2c4a4fe0b9ca442bdc5) stays available separately.

Put a shell and a graphical agent in the same split tree. Move either one into a tab or another split while it runs. T3Rex owns the layout, terminals and unsent drafts. Your local T3 Code server owns the conversations, providers and permission decisions. Rex is optional.

## Start your first project

1. **Install T3Rex.** Unpack a trusted [desktop build](#try-a-package) for your system. In the directory containing `install.sh` and `SHA256SUMS`, run `bash install.sh --check` to see what will be installed, then `bash install.sh`. You can also [build from source](#build-from-source).
2. **Open T3Rex Experimental** without a folder and choose **Set up T3Rex**. The guide checks the shell, Git, Node and the local T3 Code command. Choose **Use shell only** to start without an account. Return any time from **Commands → Set up T3Rex**.
3. **Connect an agent.** Follow the guide to [install the T3 command](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md) if needed. Connect to the local server or choose to start it. In **Provider settings**, enable a provider and complete sign-in. Select **Check again**, then choose a provider and model. Keep credentials out of drafts. Sharing the window with agents is [a separate choice](#share-the-window-with-an-agent).
4. **Choose a location.** Create a new directory, optionally initialize Git, or open an existing folder. Write an optional first message. Review the checkout, model and permissions in the agent pane. **Add folder to T3** registers a new project. **Send** starts the conversation.

For help from a terminal, run `t3rex doctor` inside T3Rex or `t3rex-core doctor` from an installed Linux package. Add `--json` for a script. An agent sharing the window can use the **doctor** tool. These checks can request temporary read access to a running local server. They leave a stopped server alone.

![T3Rex on Linux showing a terminal with a Git diff and a T3 conversation reviewing the same change](docs/Workspace.png)

*The packaged Linux app reviewing a sample checkout. A local fixture supplied the reply through T3 Code.*

## From a shell to a conversation

In the **T3Rex terminal**, try this even in a brand-new folder.

```sh
agent --here "Help me plan my first step"
```

This appends to the only agent in the tab if its checkout matches. Otherwise a draft opens beside your shell. Review the text, folder, model and permissions before pressing **Send**.

Once you have unstaged changes in Git, you can include them in a new draft.

```sh
git diff | agent --split "Review these changes"
```

Piping never submits a message. Use `--below` for a vertical split or `--tab` for a new tab. A draft can hold up to 512 KiB of UTF-8 text.

Select terminal text and press **Ctrl+B**, then **A**, to add the selection to a draft. In a conversation, **Shell** opens a terminal in the thread's checkout. **History** resumes another conversation without replacing the current draft.

In **History**, search by title or model, use the arrow keys to choose a row and press Return. Pinned conversations come first. Results include active and completed conversations in the same checkout. Use **Previous** and **Next** to page through them. Archived conversations stay in T3 Code.

Configure Codex, Claude or Mistral Vibe in T3 Code. Vibe uses T3's ACP Registry integration. T3Rex reads available models and options from that server. An agent pane can connect to a running local server or start one with your confirmation. A new project needs explicit registration. An ordinary shell works without T3.

Choose **T3 projects** on the welcome screen or press **Ctrl+B**, then **D**, to search registered projects and their active worktrees by name or path. **Resume** returns to an existing session. **Open** starts a fresh agent draft in the selected folder. Browsing from a shell-only workspace requests temporary read access to the running server.

Use **Options** to refresh the model list in the current checkout. The permission picker shows the modes supported by the selected provider. Review permission requests in the conversation. Project-wide approval rules and private requests require the original T3 Code client.

During a turn, **Return** queues the next message. **Steer** sends the draft to the running turn. **Delegate** gives the draft to a child agent in the same checkout. Open the child's status button to follow its conversation. The parent stays open.

Expand an activity row to see its input and output. **View details** requests the saved result from T3 when the preview is incomplete. Use **Wrap lines** to inspect long lines. Results over a million characters show their beginning and end. The viewer marks any omission and copies only the displayed text.

Edit or cancel your queued messages in the pane. **Send now** asks T3 to steer with that queued message and can interrupt active work. **Stop** also stops delegated work. Use **Start** to release a paused message after the turn ends. **Changes** opens the conversation's checkpoint diff. **Fork** opens a new thread with the original history and a fresh composer.

## Share the window with an agent

An agent in T3Rex can see the window and work in it beside you, through an MCP server that comes with the app. Run this once in a T3Rex shell, or choose **Connect agents to this window…** in **Commands**.

```sh
t3rex connect
```

It registers the server with Claude Code, Codex and Vibe through their own commands. `t3rex disconnect` undoes that. Any other MCP client can start `t3rex mcp`. New agent panes have the tools, and so do agents you start in a T3Rex shell. Outside T3Rex the tools tell the agent to carry on without them.

- **Say "this".** The agent sees which pane you are in or just came from, what you have selected and the text on screen. Ask "What's wrong with this?" without pasting anything.
- **Your shells stay yours.** An agent can put a command at your prompt. **Return** runs it. You can edit it first, or clear it with **Ctrl+C**.
- **Watch and step in.** Servers, tests and builds run in shells the agent opens beside you. A label says who is working there, and you can type there too.
- **Answer with one key.** An agent can highlight a line, leave a note beside it or ask a question with a few choices. Press **Ctrl+B**, then **I**, to visit a question and its number to answer.
- **Your attention stays yours.** Agents cannot move your focus while you type. They cannot send a message, answer an approval or type a password.

Press **Ctrl+B**, then **.**, to pause all agents. The pane menu hides a pane from agents or lets them run commands in one of your shells. Agents see only the project they are in. They cannot read an unsent draft, but they can read the other panes there until you hide them, and what they read goes to their provider.

A command an agent runs in a T3Rex shell has your permissions, even if the agent itself works in a sandbox. Its provider's own permission settings decide whether it asks you before using a tool.

## Try a package

Download an artifact from a trusted manual [Desktop workflow](https://github.com/emiara-tech/t3rex/actions/workflows/desktop.yml) run or build your own with `pnpm run package` after setup. Each archive includes the app, a private Node runtime for the T3 adapter and third-party notices. A checksum can catch a corrupt download. Verify the source before running any script.

The included installer chooses a matching Ubuntu or Arch package when available. It uses your system package manager for dependencies. With a portable Linux archive it checks the libraries and installs into `~/.local/opt/T3RexExperimental`. Run `~/.local/opt/T3RexExperimental/t3rex-experimental` to launch or add `--check` to repeat the library check. On macOS it verifies the signature and copies the app to `~/Applications`. Per-user installs stop if a copy already exists.

For manual installation, keep these platform requirements in mind.

- **Ubuntu 24.04 amd64** · In the directory with the checksums and packages, run `sha256sum -c SHA256SUMS` and install the matching `.deb` with `sudo apt install ./T3Rex-*-ubuntu-24.04-amd64.deb`. Open T3Rex Experimental from the menu or run `t3rex-experimental "$PWD"`. The package supplies an AppArmor profile for the installed WebKit host. The sandbox stays enabled.
- **Arch Linux and Omarchy x86-64** · In the Arch package directory, run `sha256sum -c SHA256SUMS` and install the verified package with `sudo pacman -U ./t3rex-experimental-*.pkg.tar.zst`. Pacman resolves the GTK and WebKitGTK dependencies. The launcher and SSH helper are on PATH.
- **Other x86-64 Linux systems** · Check the sums, extract the tarball and run `T3RexExperimental/t3rex-experimental`. Keep the directory together. This needs compatible glibc, GTK 4.14+, WebKitGTK 6, and permission for WebKit to create its sandbox. On systems restricting unprivileged user namespaces, use a system package with a path-specific policy.
- **Apple silicon** · For a local build, run `shasum -a 256 -c SHA256SUMS` in `dist/packages` and open the unzipped application. The experimental app is ad hoc signed. Downloaded archives lack Developer ID signing and notarization, so Gatekeeper can block them. Build locally to try it.

## Development

Start with one observable change and a test that would catch a regression. Install the pinned dependencies with `pnpm install --frozen-lockfile`. The [test guide](docs/Trial.md) lists focused commands and the prerequisites for native trials.

| When | Command | What runs |
| --- | --- | --- |
| Editing the app | `pnpm dev` | After [native setup](#build-from-source), launch the assembled app and relaunch on successful edits. |
| Editing the toolbar or status bar | `pnpm check:exact` | Format check, platform checks, Contract tests and hostless verification. The first run builds the pinned CLI if needed. |
| Checking shared behavior | `pnpm check` | Run the web and Rust suites in parallel without a desktop SDK. |
| Testing agents or the service | `pnpm test:backend` | Build fresh helpers and run the isolated server, driver and recovery suites without a window. |
| Testing the native window | `pnpm test:native` | Build and exercise the desktop with private fixtures after native setup. |
| Preparing for review | `pnpm review` | Run shared checks, check the diff and add Exact or backend tests according to the files changed. |

`pnpm dev` uses [Exact's development compiler](https://exact.expo.dev/docs/reference/cli/set-up-and-develop#dev) for the host. Edits under `ui/`, `src/`, `vendor/` or `core/` reuse that host. Build errors leave the previous window open. Closing the window or pressing Ctrl+C stops the watcher. The development app uses `dist/dev` and a separate workspace in `.tmp/dev-profile` per checkout. Shells can outlive the window. Agent connections still use your configured T3 server.

`pnpm check` and `pnpm review` reuse matching local results for 24 hours across linked worktrees. Run `pnpm verify web` for TypeScript, Node tests and the offline bundle, or `pnpm verify rust` for formatting, Clippy and Rust tests. Use `pnpm verify --force` to rerun both suites. Run `pnpm assets` when you need fresh output in this checkout.

`pnpm review` compares the working tree, including new files, with the common ancestor of HEAD and `origin/main`. Pass another base with `pnpm review <ref>`. The summary lists checks and their durations. Pull requests run the same selection against the proposed merge. Review the diff while checks run, record any relevant native evidence and resolve findings on the latest revision before merging. Packaging stays in the manual Desktop workflow.

## Build from source

Use Git, Rust via rustup (the checkout pins the toolchain), Node 24 LTS or 26, pnpm, and rsync. Keep the project-local `.research` directory while building. Exact's native builds use its source tree. The first build compiles several hundred crates.

- **macOS 14+ on Apple silicon** needs Xcode with its macOS SDK selected. The development build uses a [temporary Swift compatibility fix](upstream/README.md#swift-development-host). The app is ad hoc signed.
- **Linux x86-64** needs GTK 4.14 or newer, WebKitGTK 6.0 and a C toolchain. On Ubuntu 24.04 use `build-essential pkg-config libgtk-4-dev libwebkitgtk-6.0-dev rsync`. Use `xdg-utils` to open links and folders.
- **Agent panes** need a compatible T3 CLI. Set `T3REX_CLI` to its absolute path when needed. Development builds also need Node on PATH. The reference integration uses T3 0.1.18 and orchestration protocol 2.

```sh
pnpm install --frozen-lockfile
scripts/setup-exact.sh
pnpm build
```

Launch the result for your platform. A fresh profile opens the welcome screen. Later launches restore the last workspace. Prefix the command with `T3REX_OPEN="$PWD"` to jump straight into the current folder.

```sh
# Linux
dist/T3RexExperimental/app

# macOS
dist/T3RexExperimental.app/Contents/MacOS/T3RexExperimental
```

Run `pnpm run package` to rebuild in release mode and write the installer, archives and SHA-256 checksums to `dist/packages`. Linux release builds need `dpkg-deb` (from `dpkg`) and `xz` even for a portable archive. The intermediate host built by Exact alone omits the workspace service and assets. Distribute only the assembled packages.

On x86-64 Linux, `pnpm run package:arch` converts the verified portable archive into a pacman package in `dist/packages/arch`. It requires Docker for the pinned Arch builder. To use a release from another build machine, pass the directory containing its tarball and checksums as the last argument. Build from a matching checkout and a trusted archive.

## Working in a session

Drag a divider to resize. Double-click it to balance the split. Drag a pane's title to another pane's edge to move it, or to the center to swap. The pane menu and **Commands** expose the same operations.

Use **Ctrl** on Linux or **⌘** on macOS with **+**, **−** or **0** to increase, decrease or reset text size. The workspace remembers this setting for terminals and conversations. Undo and redo apply to the field you are editing. Returning to a different draft leaves its edits intact.

A ring on a tab indicates active work. A filled dot marks a reply that finished while hidden. Approval requests and questions have a text badge. Click the request count or press **Ctrl+B**, then **I**, to visit the next request across open sessions. This moves focus without choosing an answer.

In a terminal, use **Ctrl+Shift+C**, **Ctrl+Shift+V** and **Ctrl+Shift+F** on Linux or **⌘C**, **⌘V** and **⌘F** on macOS to copy, paste and search the scrollback. T3Rex previews pastes containing control characters or line breaks. If your shell supports bracketed paste, it may still wait for Return after you confirm. Output from a command cannot change the clipboard through OSC 52.

| Action | After Ctrl+B |
| --- | --- |
| Shell or agent tab | E or T |
| Agent split or selected text to draft | A |
| Shell right or below | Shift+minus or minus |
| Focus left, down, up, right | H, J, K, L |
| Resize | Shift with H, J, K, L |
| Zoom and restore | Z |
| Swap sides or rotate | S or O |
| Lift to a tab or join the previous tab | M or G |
| Previous or next tab | B or N |
| Next agent request | I |
| Pause agents or let them back in | . |
| T3 projects and worktrees | D |
| Close or reopen pane | X or U |
| Sessions, command palette or help | W, P or ? |
| Repeat until Escape | R |
| Send Ctrl+B to the shell | Ctrl+B |

**Closing a pane keeps it recoverable.** Shells continue running after closing the window or a pane. Use **Closed panes** to reopen one or explicitly end a shell. A restart of the machine ends running processes. Drafts and workspace metadata are private local files, stored in plaintext. Use `T3REX_HOME` with an absolute, private directory to isolate experiments.

## Work over SSH

Install the same T3Rex build on the remote host. Its noninteractive SSH shell must find `t3rex-core` on PATH. The Debian package includes that command. For a portable build, keep the bundle together and put its `bin` directory on the remote PATH, or add a symlink to its `t3rex-core` executable. On macOS the helper is in `Contents/Helpers`. Set up T3 and the provider tools on that host.

Use a trusted OpenSSH alias with a verified host key and noninteractive authentication. Launch the client with the remote folder's absolute path, or omit the folder to restore the last session.

```sh
# Linux
t3rex-experimental --ssh devbox /work/project

# macOS
T3REX_SSH=devbox T3REX_OPEN=/work/project \
  dist/T3RexExperimental.app/Contents/MacOS/T3RexExperimental
```

The **SSH** badge identifies the host. The whole window belongs to it, including shells, agent conversations, files, drafts and workspace state. **Open** takes a remote path. Links can be copied to the local clipboard. If the connection drops, choose **Reconnect**. A single writer owns a profile, so close a connected window before opening that same profile elsewhere. Remote processes can survive a disconnect if the host keeps user processes running after logout.

## Verify and contribute

Run the [test guide](docs/Trial.md) before relying on a checkout. See the [architecture and update procedure](docs/Architecture.md), [platform results and limitations](docs/Progress.md), [upstream pins](upstream/versions.env) and [Exact reproductions and contribution log](upstream/README.md).

Original code is [MIT licensed](LICENSE). Third-party notices include [Exact](docs/Exact-LICENSE.txt), [T3 Code](docs/T3-LICENSE.txt), and the [Words license](vendor/words/LICENSE.md) and [notices](vendor/words/NOTICE.md).

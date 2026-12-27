# T3Rex

A macOS prototype for working with shells and graphical agents in the same session. Each tab can contain one terminal, one agent, or any arrangement of both. T3 Code runs the agents and keeps their threads. The host, session switcher, tab strip and pane layout are native AppKit.

## Try it

Keep T3 Code and its local server running. Open T3Rex and press ⌘O to select a project. From Rex, use Ctrl+B then G with the optional action in `integration/rex.lua`. That opens the project in the separate T3Rex app with an agent tab selected.

In a **T3Rex shell**, try the following.

```sh
git status --short | agent --split "What should I review first?"
git diff --stat | agent --here
```

The first command opens an agent beside the shell. The second adds more context to the unsent draft in the same tab. Inspect the prompt, provider, permissions and checkout before sending. `agent` opens its own tab. `--below` splits vertically. `--here` uses the sole neighboring agent in this tab or creates a new split when there is no unambiguous destination. The helper accepts up to 64 KiB of piped text. Only pipe output you intend to share.

Select text in the terminal and press ⇧⌘A to put it into a draft. Hold Shift while dragging if the application in the terminal captures mouse events. In an agent, click **Shell** to get a terminal in that thread's checkout. Use **History** to resume a thread without losing your current draft.

| Action | Mac | Ctrl+B, then |
| --- | --- | --- |
| Terminal tab | ⌘T | E |
| Agent tab | ⇧⌘T | T |
| Split with an agent | Pane menu | A |
| Terminal right or below | ⌘D or ⇧⌘D | Shift+minus or minus |
| Directional focus | ⌘[ or ⌘] cycles panes | H J K L |
| Resize | Drag the divider | Shift+H J K L |
| Zoom or restore | ⌘Return | Z |
| Lift a pane into a tab | ⇧⌘M | M |
| Open session | ⌘O | Ctrl+C |
| Switch session | ⌘S | W |

The Pane menu also swaps sides and moves a pane into the previous tab. ⌘1 through ⌘9 select tabs. Ctrl+B then R enters repeat mode. Escape exits. Close a pane with ⌘W. Closing the Mac window hides it. Quit with ⌘Q.

## Build

Use macOS 14 or later with Xcode, Swift 6.2+, Node 22.18+ in a Homebrew prefix and T3's installed CLI. Install tmux for process persistence. The prototype starts it under its own socket and config. If tmux is absent, terminal processes end on quit.

```sh
npm ci
integration/package.sh
ditto dist/T3Rex.app "$HOME/Applications/T3Rex.app"
open -a "$HOME/Applications/T3Rex.app" "$PWD"
```

To add the optional launcher, append `integration/rex.lua` once to `~/.config/rex/init.lua` after checking for key conflicts. Validate and reload with `rex config check` and `rex config reload`. To remove the launcher, delete only the marked agent sessions block and reload.

## Prototype boundaries

- The frontend implements local sessions. It does not attach to a live Rex PTY or load Rex code. Remote hosts, full Lua compatibility and floating layers are outside this prototype.
- The new agent uses the current T3 project or known worktree, even if desktop settings normally create a fresh worktree. A new project requires explicit registration. T3 controls model availability and agent permissions. Check the visible runtime mode before submitting.
- Session metadata, including tab titles, paths, and thread IDs, is kept in `~/Library/Application Support/T3Rex`. Unsent drafts live in memory after the local handoff file is consumed. Quit discards drafts after confirmation. T3 owns sent messages. A detached terminal can survive app quit, but not a machine restart.
- A project link reveals a local file in Finder. Markdown images inside the checkout are supported for PNG, JPEG, GIF and WebP up to 8 MiB. External pictures are links. Full desktop media previews, Mermaid, attachments and private provider forms still require T3 Code.

See [architecture and upstream notes](docs/Architecture.md) and [trial results](docs/Trial.md). This is an unofficial prototype. Original code is MIT licensed. Third-party licenses are preserved separately.

# T3Rex · macOS prototypes

Two ways to work in a local project with the graphical T3 Code client. Keep T3 Code open and start from a local Rex terminal in a project T3 knows.

| In Rex | Experience |
| --- | --- |
| Ctrl+B, then Shift+T | **Workspace** opens a native window with a local SwiftTerm shell on the left and T3 Code on the right. Drag the divider. |
| Ctrl+B, then T | **Companion** opens T3 Code in a separate window. Tile it alongside Rex and keep using Rex for shells and splits. |

Both actions are also in Rex's command palette. Launching directly from Finder prompts for a folder. The Companion action that creates a Rex tab needs a source pane, so launch it from Rex to try that feature.

## Try the same task in both

1. Open an existing T3 project from a shell. Check the selected thread and path before sending anything. Use the clock menu to pick another recent thread for the folder. If nothing matches, choose the project in T3.
2. Ask for a short explanation of a change, then inspect `git diff` yourself. Compare how often you have to move your attention, switch windows or resize a pane.
3. Select another thread in T3. Press ⌘K to open a shell in its folder. Your original shell stays put. In Workspace, try `cd` and ⌘D to split at the new location.
4. Try a long Markdown reply. Press ⌘J in Workspace to give it the whole window, then press it again to return. Compare with a tiled Companion window.

⌘1 focuses the shell or returns to Rex. ⌘2 focuses T3. ⌘D and ⇧⌘D split the active Workspace shell right and below. ⌘T opens a tab. ⌘O picks another folder. ⌘R reconnects after a backend restart. Closing Workspace ends its local shells. T3 owns thread persistence.

## Scope and dependencies

Both apps use AppKit and WKWebView. The UI comes from your running T3 server. We reviewed [T3 Code source at the tested revision](https://github.com/pingdotgg/t3code/tree/fcd16695803e5bb7db445c473d8d0c1bb737a81e). Folder matching and session pairing rely on its local runtime file, CLI, browser session API, thread URLs and orchestration protocol v2. Upstream changes can break these assumptions. Rex is accessed through its Lua actions and CLI. Neither upstream app is patched.

The apps request T3 session permissions for viewing and operating orchestration and terminals, and reading files. They store the session in WebKit. Agents use the permissions and providers configured in T3. Use trusted projects. Provider availability, native desktop integrations and remote workflows may differ from T3 desktop. Workspace has local shells only. It does not reproduce Rex session persistence or every Rex key binding.

## Build and remove

With Xcode and Swift 6.2 or newer, run `swift test -c release` and `integration/package.sh`. Copy the two ad hoc signed apps from `dist` to `~/Applications`. Install the T3 CLI from T3 Code. For Rex, append `integration/rex.lua` once to `~/.config/rex/init.lua` after checking for binding conflicts, then use `rex config check` and `rex config reload`.

To remove, quit the apps, delete their bundles and remove just the marked t3rex prototype section from the Rex configuration. Reload Rex and revoke the prototype sessions in T3.

MIT for this project's original code. See LICENSE and docs for third-party notices. SwiftTerm is MIT licensed. Rex is separately installed and its code and assets are not distributed here. Unofficial project.

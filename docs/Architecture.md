# Architecture and upstream notes

## Rex behavior

I used Rex 1.0.1 control API revision 31 as the reference. The CLI's `block_creator.list` exposed terminal, tunnel, onboarding and filesystem blocks. There was no supported arbitrary web-view block. I studied `session.new_split`, `session.view` and the results of nested splits, focus, zoom and swap in a temporary session. No part of the Rex executable or its assets is bundled.

[Layout.swift](../Sources/T3Rex/Layout.swift) represents a session as ordered tabs. A tab retains its focused block ID and optional zoom. Each split stores its axis, ratio and two children. [Studio.swift](../Sources/T3Rex/Studio.swift) maps those IDs to live AppKit views. Moving a leaf does not restart its PTY or recreate its web view. A new tab does not need a terminal. The shell process and chat subscription have independent lifetimes.

SwiftTerm supplies native PTYs. A separately installed tmux holds one private backing session per terminal under `-L t3rex-studio`. It does not manage the visible split tree, tab strip or navigation. The per-terminal `agent` command stages a file in a private inbox with the source block ID and current folder. AppKit consumes the file, opens or focuses an agent and inserts the text for review. The command has no send operation.

## T3 Code

Reviewed [upstream revision fcd1669](https://github.com/pingdotgg/t3code/tree/fcd16695803e5bb7db445c473d8d0c1bb737a81e), corresponding to the installed nightly. The [wire contract](https://github.com/pingdotgg/t3code/blob/fcd16695803e5bb7db445c473d8d0c1bb737a81e/packages/contracts/src/orchestrationV2.ts) and [launch service](https://github.com/pingdotgg/t3code/blob/fcd16695803e5bb7db445c473d8d0c1bb737a81e/apps/server/src/orchestration-v2/ThreadLaunchService.ts) define the boundary.

The app bundles a Node helper, launched on the first agent pane. It requests a temporary session with orchestration read and operate scopes through the T3 CLI. One authenticated loopback WebSocket shares the provider directory and shell snapshot. Each pane gets its own timeline subscription. Reconnection refreshes snapshots without replaying writes. The nonpersistent WKWebView loads a bundled chat UI, receives selected data through AppKit, and never receives the T3 credential. The backend handles providers and orchestration. The client handles Markdown, drafts, approval buttons, queueing, steering, stopping and opening delegated threads. Delegate uses the active run's checkout.

## Markdown provenance

- The unmodified core and WebAssembly module in `vendor/words` are extracted from [T3's pinned Words fork](https://github.com/pingdotgg/t3code/blob/fcd16695803e5bb7db445c473d8d0c1bb737a81e/apps/web/deps/pierre-words-0.2.2-t3.8-5c62bf54.tgz). Apache 2.0 license, third-party notices and fork metadata are beside them.
- `vendor/t3` contains [stream segmentation](https://github.com/pingdotgg/t3code/blob/fcd16695803e5bb7db445c473d8d0c1bb737a81e/apps/web/src/components/chat/markdownStreamBlocks.ts), its Markdown fragment module and the standalone fence language and title helpers from `MarkdownCodeBlock.logic.ts`. See [T3 license](T3-LICENSE.txt).
- [The pane renderer](../ui/markdown.js) uses these modules directly, DOMPurify, and highlight.js. It keeps identical DOM nodes across stream updates. It implements a subset of T3's React display components. The rendered source has no unrestricted network or shell interface.

## Updates

Rex and T3 can update in place. After a T3 upgrade, rerun the integration and native trials before relying on this build. Recheck protocol version 2, provider metadata, workspace strategies, run lifecycle and permission forms. The vendored renderer is pinned separately. After a Rex update, recheck the launcher against the terminal process method and Lua action API. The layout model will need deliberate work to follow new Rex behavior.

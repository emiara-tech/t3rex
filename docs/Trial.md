# Prototype trial

**Recommendation to try first — Workspace.** It kept my command output and the graphical thread visible together while I changed directories, split the shell and sent a message. Companion is the control for judging how much Rex's own terminal and session handling matter.

## What ran

On an Apple silicon Mac I ran both AppKit windows against an isolated T3 Code nightly server with a deterministic local ACP provider. It used a real Git folder with a space in the name. I opened a thread from the folder, checked that WebKit rendered the Markdown table and code block, entered text through the native window and submitted it in T3's composer. The initial response count went from one to two in Workspace. Companion opened the same conversation with both replies and received the third. No external model was needed.

In Workspace I ran Git and arithmetic in the shell and read the result from its terminal buffer. A split followed a directory change into `.git`. Opening a shell from the thread returned to the project root. After fixing a resizing issue I verified that hiding the terminal grew the web view from 947 to 1,580 points in a 1,580-point window.

In Companion I created a shell through Rex and checked its foreground working directory with Rex's process API. It matched the test thread. The separate window still needs macOS tiling to keep the terminal visible alongside it.

Finally I checked the signed app bundles, reloaded the two actions in Rex and launched each from a local project. Both connected to the installed T3 server. The Workspace shell opened in the source pane's folder.

## Things to judge before implementation

- Does switching projects feel natural when the T3 sidebar, terminal folder and active tab can move independently?
- How much horizontal space does T3's sidebar take on the screen you normally use? Try collapsing it.
- Are persistent Rex shells important enough to keep the second window?

The trial did not measure interactive use with real Claude, Codex or Vibe accounts, long-running orchestration, remote machines, shell recovery, or compatibility with future upstream releases.

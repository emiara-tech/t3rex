# Trial notes for the agent-pane prototype

The previous comparison used a fixed shell and the entire T3 client, or a second Mac window beside Rex. Its source is preserved in local commit `eff4b06`. The new prototype replaces both layouts with independently movable shell and agent panes.

## What to try

From the agent tab, press ⌘D. In the new terminal, run `git status --short | agent --here`. The output should appear in the neighboring draft. Add your question and choose a provider. Send only when ready. While a response streams, press Ctrl+B then Z in the agent to zoom it. Repeat to restore the layout. Use ⇧⌘M to move it into its own tab and the Pane menu to join it back into the previous tab.

The main design question is whether you can stay in one session through the whole loop of investigating a change, having an agent work on it, then checking the result yourself. The best next test is a real change in a familiar project with two providers active at once.

## What ran locally

- **Rex behavior.** In a temporary Rex session I created a 40/60 split, split the first pane again, zoomed the second and swapped pane positions. I checked the returned geometry, block identifiers and focus. The temporary session was then removed.
- **Native application.** A test-only Swift entry point opened AppKit, a live terminal and a WebKit agent panel. The test piped shell text into a draft, submitted it to an isolated T3 server, moved the live chat between split and tab layouts, followed a directory change, reused an existing draft, declined a provider permission request, resumed another thread and detached and reattached a shell with a live environment variable. It exercised the prefix shortcuts from both kinds of pane.
- **Markdown.** The test checked the live document for a table, highlighted code, TeX, task checkboxes, a file link, a local inline image and a highlighted diff. Text selected in a code block remained selected when the next chunk appended a list.
- **T3 adapter.** Tests used deterministic ACP peers and the installed T3 server. They covered streaming, history, approvals, stopping, model changes, forking, steering, queueing, delegated work, worktree preparation and read-only access.
- **Real installation.** The installed Rex action launched the signed local app and passed the correct checkout. A read-only query confirmed the configured providers. I did not submit test prompts to real accounts.

## Reproduce

With the prerequisites in the README, run the following from this checkout. The native test opens a temporary Mac window. The integration tests create isolated T3 homes and do not require paid provider credentials.

```sh
npm ci
npm run typecheck
npm test
npm run test:integration
swift test -c release
integration/package.sh
npm run test:native
```

The trial does not establish parity with Rex or T3 Code. Long-lived multi-provider use, remote sessions, model-specific permission forms, and restoration across an OS restart remain unverified.

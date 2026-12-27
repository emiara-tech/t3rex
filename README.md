# T3Rex · Expo Exact experiment

A desktop workspace for macOS and Linux where a pane can hold either an interactive terminal or a graphical T3 Code conversation. This branch is under active development. It is unofficial and independent of Expo, T3 Tools and Rex.

**Development checkpoint.** The Rust workspace model, private state store, Exact window and native widget interfaces are in place. The new window still needs its complete runtime and bundled assets. For the working v0.2 Mac prototype use [main at 957d64c](https://github.com/emiara-tech/t3rex/tree/957d64cc3f84f752ef6ce2c4a4fe0b9ca442bdc5). The [prototype guide](docs/Prototype.md) describes that version.

## Development

Use Rust 1.100.1, Bun, Git, Node 22.18 or later, rsync, and either Xcode on Apple silicon or GTK 4.14 and WebKitGTK 6 development libraries on x86-64 Linux. The setup script builds Exact from the revision in [versions.env](upstream/versions.env) into an ignored, project-local directory.

```sh
npm ci
cargo test --locked
npm run typecheck
npm test
scripts/setup-exact.sh
(cd desktop && ../.research/bin/exact check linux && ../.research/bin/exact check macos)
```

The server integration tests require a compatible local T3 CLI. They create an isolated home and a deterministic ACP provider. See the [progress log](docs/Progress.md) for platform results and remaining work.

MIT licensed. See [Expo Exact](docs/Exact-LICENSE.txt), [T3 Code](docs/T3-LICENSE.txt) and the [Words license](vendor/words/LICENSE.md) and [notices](vendor/words/NOTICE.md).

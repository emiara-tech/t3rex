# Exact integration and contribution log

Product builds use the Expo Exact revision in [versions.env](versions.env). Release builds use its unmodified sources. The Mac development build temporarily annotates one Swift closure. The Linux ARM64 experiment uses a disposable source tree. No issue or patch has been sent to maintainers.

## Swift development host

The [Xcode 26.6 build](https://github.com/emiara-tech/t3rex/actions/runs/52162842092/job/161299578552) failed to choose an overload of `Data.withUnsafeMutableBytes` in the development host's window trace converter. [The proposed fix](0002-macos-trace-buffer.patch) explicitly names the raw buffer type. This preserves the pixel conversion and does not change a public API. The source line also exists at [ced7bbc](https://github.com/expo/exact/blob/ced7bbc00196ee1ccab8c24da6366597962e31cd/host/macos/swift/ControlTrace.swift#L100).

After setup, run `upstream/check-trace.sh` with Swift and Foundation. The [reproduction](repro/trace.swift) extracts the actual function from the pinned Git object, supplies a small in-memory bitmap and checks the bytes for padded rows and absent storage. Swift 6.3.3 on x86-64 Linux reproduced the ambiguity in Swift 5 language mode and passed the conversion checks with the annotation. That trial does not exercise AppKit.

On macOS, `pnpm build` uses [a wrapper](with-macos-trace.sh) around the project-local compiler for the development build. It checks the pinned file before applying the change and restores it on exit. An interrupted build can leave the one-line diff behind. Review it before reversing it. A custom `EXACT_BIN` outside the project manages its own SDK. The release host omits the trace converter. Remove the wrapper when the pin no longer needs the change.

## Linux web content and local modules

Run this against the pinned CLI.

```sh
(cd upstream/repro/iframe && ../../../.research/bin/exact check linux)
```

[The minimal Contract](repro/iframe/app.contract) places one local GTK field beside one sandboxed iframe. The compiler refuses the combination with `This Linux window has no iframe`. Removing the iframe leaves a working GTK view. The restriction is documented in the Linux compiler and presenter selection. Removing the admission check alone would leave an unsupported runtime.

T3Rex implements an Exact native module on each platform. A single WebKit surface contains the movable panes. It uses WebKitGTK 6 through the GTK provider on Linux and WKWebView on macOS. Streaming uses process pipes and bounded reads. Exact carries the small toolbar and status events. The application packages its helper, WebKit dependency and Ubuntu policy itself. No change to general iframe admission is proposed here.

The [Linux host trial](../test/host/linux.sh) stages a test copy, drives the native toolbar, resizes the app and types into the WebKit surface. The [desktop trial](../test/desktop.integration.ts) drives the full application. WebKit must be queried through its API for settings that are unreadable through GObject. On macOS an open pipe needs reads that return available bytes promptly. Both fixes live in the application module.

## Building a local GTK provider on ARM64

The [platform guide](https://github.com/expo/exact/blob/25b7044267bb328f00a2c549099932e9b4f1d7da/docs/site/pages/platforms/linux.md) describes an x86-64 alpha. On native ARM64 Linux the stock CLI checks Contract source but refuses a Linux build plan before distinguishing a local Cargo link from a prebuilt presenter.

[The proposed patch](0001-linux-arm64-provider.patch) admits a locally linked GTK provider on ARM64 through `exact build linux`, identifies the resulting presenter protocol and sets the Debian architecture and filename. The existing restrictions on prebuilt presenters, signed updates and `exact dev linux` stay in place. This experiment does not declare ARM64 product support.

Run `upstream/check-linux.sh` with Rust via rustup, patch, Git, rsync, jq, GTK 4.14 development files, dpkg-deb, Xvfb, D-Bus, xauth, xdotool and xclip. It builds a stock CLI, reproduces the refusal, applies the patch only in a disposable tree, checks formatting, runs the Linux CLI tests and builds a provider-only release. On ARM64 it also checks that a plain app using a prebuilt presenter is still refused. A private X server runs the unpacked package and checks the native field through keyboard and clipboard input.

- The original Ubuntu ARM64 trial reproduced the stock refusal.
- On x86-64 Linux and a [native ARM64 runner](https://github.com/emiara-tech/t3rex/actions/runs/52164774630/job/161305780348), the patched CLI passed all 26 Linux operation tests, linked with the matching presenter protocol, built an amd64 or arm64 Debian package and passed the GTK interaction trial. The patched ARM64 CLI continued to refuse a plain app using a prebuilt presenter.
- Before submitting anything, refresh the patch against upstream, read its current `AGENTS.md` and scoped rules, review the relevant Linux release matrix and run the upstream gate. Include the actual architecture, receipts and remaining limitations with any proposed change.

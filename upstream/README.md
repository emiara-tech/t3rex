# Exact integration and contribution log

The normal application build uses unmodified Expo Exact at the revision in [versions.env](versions.env). Proposed changes stay outside the compiler checkout and product setup. No issue or patch has been sent to the maintainers.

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
- On Linux x86-64 the patched CLI passed all 26 Linux operation tests, linked the field with the x86-64 presenter protocol, built an amd64 Debian package and passed the GTK interaction trial. A [separate native ARM64 job](../.github/workflows/exact-provider.yml) exercises the same script.
- Before submitting anything, refresh the patch against upstream, read its current `AGENTS.md` and scoped rules, review the relevant Linux release matrix and run the upstream gate. Include the actual architecture, receipts and remaining limitations with any proposed change.

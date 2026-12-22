<p align="center">
  <img src="src-tauri/icons/128x128.png" width="88" height="88" alt="MyMacPulse app icon">
</p>

<h1 align="center">MyMacPulse</h1>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  System monitoring and developer tools for Apple Silicon and Intel Macs<br>
  <strong>macOS · Tauri 2 · Rust · React 19</strong> · <a href="LICENSE">MIT License</a>
</p>

Choose a live metric to display in the macOS menu bar with MyMacPulse—network speed, CPU, memory, GPU usage, or chip temperature—and click the icon to open a compact popover with hardware readings, AI quotas, and quick service controls. Open the main window to explore hardware trends and disk benchmarks, inspect processes, test network speed, manage Homebrew and Docker, and track your Codex and Antigravity quotas and token usage.

<p align="center">
  <a href="docs/screenshots/en/hardware.png"><img src="docs/screenshots/en/hardware.png" width="69%" alt="Hardware overview with per-core CPU load, memory pressure, GPU usage and disk activity"></a>
  <a href="docs/screenshots/en/menu-bar.png"><img src="docs/screenshots/en/menu-bar.png" width="29%" alt="Menu bar panel with live hardware readings, network speeds and service status"></a>
</p>

## Installation & running from source

Download the latest Universal 2 DMG from [GitHub Releases](https://github.com/iwanlebron/my-mac-pulse/releases), or build from source on your Mac with Xcode Command Line Tools, stable Rust (with Cargo), and Bun. The project includes the Tauri CLI; the first launch compiles Rust dependencies. Some hardware metrics require Apple Silicon.

```bash
git clone https://github.com/iwanlebron/my-mac-pulse.git
cd my-mac-pulse
bun install --frozen-lockfile
bun run tauri dev
```

MyMacPulse uses Simplified Chinese when the primary macOS language is Chinese and English otherwise. Open **Settings** (`⌘,`) to configure:

- **Language**: switch between **System default**, **English**, and **简体中文** (takes effect immediately).
- **Menu bar display**: show **Icon only** or pair it with live network speed, CPU, memory, GPU, or chip temperature. When set to **Icon only** and all windows are hidden, background hardware sampling pauses automatically.
- **When closing the main window**: choose **Keep in menu bar** or **Quit the app**.
- **Launch at login**: start quietly in the menu bar when you log in to macOS.
- **Software Update**: check GitHub Releases manually from Settings or the app menu (**Check for Updates…**) and install updates in place with SHA-256 verification.

Homebrew, Docker, and the AI command-line tools are optional. You can monitor hardware and processes without installing them.

## Features

| View | What you can do |
| --- | --- |
| Hardware Overview | Track per-core CPU load, GPU usage, memory pressure, disk space and live I/O, plus temperature, fan speed, battery health, and power readings where supported. Includes a built-in sequential disk read/write benchmark. |
| Processes | Monitor active processes grouped by app (expandable to inspect child processes) or in a flat list, sorted by CPU, memory, disk I/O, or network traffic. Filter user processes, search by app, name, PID, or command line, inspect executable paths, and gracefully quit (`SIGTERM`) or force quit (`SIGKILL`) non-protected processes or app groups. |
| Network & Speed Test | Watch live upload and download rates and measure bandwidth, idle latency, and responsiveness (RPM) with the built-in macOS `networkQuality` tool. |
| Homebrew | Search and install formulae and casks, review and apply upgrades, pin versions, clear download cache, start or stop services, export a Brewfile, and follow live console output. |
| Docker | Start and stop the container engine (OrbStack / Docker Desktop), containers, and Compose projects; stream live logs; open a shell in a container; manage image tags and volumes; and analyze or reclaim Docker disk space. Requires the Docker CLI and a running engine. |
| AI Quotas & Usage | Check live quotas through signed-in `codex` and `agy` clients with local cache fallback. View local token totals for today, the last 7 or 30 days, or all time, along with per-model usage rankings. |

<p align="center">
  <a href="docs/screenshots/en/network.png"><img src="docs/screenshots/en/network.png" width="49%" alt="Live upload and download rates with the macOS speed test ready to start"></a>
  <a href="docs/screenshots/en/homebrew.png"><img src="docs/screenshots/en/homebrew.png" width="49%" alt="Homebrew package list with installed versions, filters and update controls"></a>
</p>

## Data sources and usage notes

- **Network speed tests** run only when you click **Start test**. The app saves the last 5 results locally.
- **Disk benchmarks** run only when you click **Run disk test**, writing and reading a temporary file (up to 1 GB) in the system temp directory that is automatically deleted afterward. The last 5 results are saved locally.
- **AI quotas and usage** refresh periodically in the menu bar and cache the latest successful snapshot locally so it restores immediately across restarts. Historical usage comes from local Antigravity session logs and a read-only connection to `~/.codex/state_5.sqlite`. MyMacPulse counts each Codex session's full token total on the date it was last updated, even if it spanned several days. Check screenshots for session titles, project paths, and IP addresses before sharing.
- **Processes & Docker cleanup**: critical system processes and MyMacPulse itself are protected from termination. Docker deep clean removes stopped containers, unused images, and build cache while keeping volumes; back up any data you need before manually deleting Docker volumes.
- **In-app updates** fetch release metadata from GitHub Releases, verify the downloaded DMG against `SHA256SUMS.txt` when available, and replace the installed `.app` automatically if writable (otherwise the DMG is opened for manual installation).
- **Brewfile export** currently uses a fixed path in the app. To export on another Mac, open the destination directory in Terminal and run `brew bundle dump --file=./Brewfile`.

## Build and test

The Universal 2 release uses one DMG for both Apple Silicon and Intel Macs. Before your first universal build, run `rustup target add aarch64-apple-darwin x86_64-apple-darwin`.

| Command | Purpose |
| --- | --- |
| `bun run build:universal` | Build the universal DMG in `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`. |
| `bun run build:release` | Build, sign, and notarize a release DMG using `scripts/build-signed-release.sh` (verify prerequisites with `bun run build:release:check`). |
| `bun run tauri build` | Build for the host architecture in `src-tauri/target/release/bundle/`. |
| `bun run build` | Type-check and build the frontend. |
| `bun test` | Run the language, formatting, and utility tests. |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | Run the Rust tests. Some tests require local hardware and existing AI session data. The live bandwidth test is skipped by default. |

`bun run dev` starts the Vite frontend alone. Use `bun run tauri dev` for hardware monitoring, menu bar integration, and local commands.

## License

[MIT License](LICENSE) · Copyright © 2026 iwanlebron

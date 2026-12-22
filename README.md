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

Choose one metric to display in the macOS menu bar with MyMacPulse. Track network speed, chip temperature, or how much CPU, memory, or GPU capacity you're using. Open the main window to explore hardware trends, test network speed, manage Homebrew and Docker, and check your Codex and Antigravity quotas and usage.

<p align="center">
  <a href="docs/screenshots/en/hardware.png"><img src="docs/screenshots/en/hardware.png" width="69%" alt="Hardware overview with per-core CPU load, memory pressure, GPU usage and disk activity"></a>
  <a href="docs/screenshots/en/menu-bar.png"><img src="docs/screenshots/en/menu-bar.png" width="29%" alt="Menu bar panel with live hardware readings, network speeds and service status"></a>
</p>

## Run from source

On your Mac, install Xcode Command Line Tools, stable Rust with Cargo, and Bun. The project includes the Tauri CLI. The first launch compiles the Rust dependencies. Some hardware metrics require Apple Silicon.

```bash
git clone https://github.com/iwanlebron/my-mac-pulse.git
cd my-mac-pulse
bun install --frozen-lockfile
bun run tauri dev
```

MyMacPulse uses Simplified Chinese when the primary macOS language is Chinese and English otherwise. Open **Settings → Language** (设置 → 语言) to choose **English**, **简体中文**, or **System default**. The change takes effect immediately and is saved for future launches.

Choose a metric under **Menu bar display**. To keep monitoring after you close the window, set **When closing the main window** to **Keep in menu bar**.

Homebrew, Docker, and the AI command-line tools are optional. You can monitor hardware without installing them.

## Features

| View | What you can do |
| --- | --- |
| Hardware | Track per-core CPU load, GPU usage, memory pressure, and disk space. Temperature, fan speed, and power readings depend on your Mac model. |
| Network | Watch live upload and download rates and measure bandwidth and responsiveness with the built-in macOS `networkQuality` tool. |
| Homebrew | Find and install formulae and casks, review available upgrades, start or stop services, and follow command output. |
| Docker | Start and stop containers and Compose projects, stream logs, open a shell in a container, and manage images and volumes. Requires the Docker CLI and a running Docker engine. |
| Disk cleanup | Scan developer caches and project directories such as `target`, `node_modules`, and `.next`. Review their sizes and choose what to remove. |
| AI quotas and usage | Check quotas through signed-in `codex` and `agy` clients. View local token totals for today, the last 7 or 30 days, or all time. |

<p align="center">
  <a href="docs/screenshots/en/network.png"><img src="docs/screenshots/en/network.png" width="49%" alt="Live upload and download rates with the macOS speed test ready to start"></a>
  <a href="docs/screenshots/en/homebrew.png"><img src="docs/screenshots/en/homebrew.png" width="49%" alt="Homebrew package list with installed versions, filters and update controls"></a>
</p>

## Data sources and usage notes

- **Network speed tests** run only when you click **Start test**. The app saves the last 5 results locally.
- **AI quotas** refresh periodically in the menu bar. Usage statistics come from local Antigravity session logs and a read-only connection to `~/.codex/state_5.sqlite`. MyMacPulse counts each Codex session's full token total on the date it was last updated, even if it spanned several days. Check screenshots for session titles, project paths, and IP addresses before sharing.
- **Disk cleanup** deletes the selected project directories directly. You may need to reinstall dependencies or rebuild afterward. Back up any data you need before deleting Docker volumes.
- **Brewfile export** currently uses a fixed path in the app. To export on another Mac, open the destination directory in Terminal and run `brew bundle dump --file=./Brewfile`.

## Build and test

The Universal 2 release uses one DMG for both Apple Silicon and Intel Macs. Before your first universal build, run `rustup target add aarch64-apple-darwin x86_64-apple-darwin`.

| Command | Purpose |
| --- | --- |
| `bun run build:universal` | Build the universal DMG in `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`. |
| `bun run tauri build` | Build for the host architecture in `src-tauri/target/release/bundle/`. |
| `bun run build` | Type-check and build the frontend. |
| `bun test` | Run the language and formatting tests. |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | Run the Rust tests. Some tests require local hardware and existing AI session data. The live bandwidth test is skipped by default. |

`bun run dev` starts the Vite frontend alone. Use `bun run tauri dev` for hardware monitoring, menu bar integration, and local commands.

## License

[MIT License](LICENSE) · Copyright © 2026 iwanlebron

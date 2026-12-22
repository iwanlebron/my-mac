<p align="center">
  <img src="src-tauri/icons/128x128.png" width="88" height="88" alt="MyMacPulse 应用图标">
</p>

<h1 align="center">MyMacPulse</h1>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  适用于 Apple Silicon 和 Intel Mac 的菜单栏监控与开发工具管理应用<br>
  <strong>macOS · Tauri 2 · Rust · React 19</strong> · <a href="LICENSE">MIT License</a>
</p>

MyMacPulse 可以把实时网速、CPU、内存、GPU 占用或芯片温度显示在 macOS 顶部菜单栏，点击图标即可在轻量面板中查看硬件读数、AI 配额并快捷启停服务。打开主窗口，可以查看硬件负载曲线与磁盘测速、监控进程、测试网速、管理 Homebrew 和 Docker，以及查看 Codex 与 Antigravity 的配额和 Token 用量。

<p align="center">
  <a href="docs/screenshots/zh-CN/hardware.png"><img src="docs/screenshots/zh-CN/hardware.png" width="69%" alt="硬件概览中的 CPU 各核心负载、内存压力、GPU 占用和磁盘读写曲线"></a>
  <a href="docs/screenshots/zh-CN/menu-bar.png"><img src="docs/screenshots/zh-CN/menu-bar.png" width="29%" alt="菜单栏面板中的硬件读数、实时网速和服务状态"></a>
</p>

## 安装与从源码运行

可在 [GitHub Releases](https://github.com/iwanlebron/my-mac-pulse/releases) 直接下载 Universal 2 DMG 安装包，或从源码运行。从源码运行需在 Mac 上准备好 Xcode Command Line Tools、Rust 稳定版（含 Cargo）和 Bun。项目已包含 Tauri CLI，首次启动会编译 Rust 依赖；部分硬件指标仅适用于 Apple Silicon。

```bash
git clone https://github.com/iwanlebron/my-mac-pulse.git
cd my-mac-pulse
bun install --frozen-lockfile
bun run tauri dev
```

默认跟随 macOS 的首选语言（中文系统显示简体中文，其他系统显示英文）。打开「设置」（`⌘,`）可以配置：

- **语言**：在「跟随系统」「简体中文」「English」之间切换，立即生效并自动保存。
- **顶部菜单栏显示**：选择「仅图标」或搭配实时网速、CPU、内存、GPU、芯片温度显示；在仅图标且窗口隐藏时，后台硬件采样会自动暂停以降低功耗。
- **关闭主窗口时**：选择「退居菜单栏常驻」或「直接退出应用」。
- **开机自动启动**：登录 macOS 时静默常驻顶部菜单栏。
- **软件更新**：在设置窗口或应用菜单的「检查更新…」中手动检查 GitHub Releases 新版本，支持校验 SHA-256 并在应用内完成更新。

Homebrew、Docker 和 AI 命令行工具按需安装。只看硬件指标和进程监控时可以跳过这些工具。

## 功能

| 模块 | 可以做什么 |
| --- | --- |
| 硬件概览 | 查看 CPU 各核心负载、GPU 占用、内存压力、磁盘空间与实时 I/O，以及机型支持的温度、风扇、电池健康和功耗读数；内置顺序读写磁盘测速与历史记录。 |
| 进程监控 | 支持「按应用聚合」与「按进程」双视图，按 CPU、内存、磁盘 I/O 或网络流量排序查看活跃进程，展开应用可查看各子进程详情；支持筛选用户进程、按应用/名称/PID/命令行搜索，并对非受保护进程或应用组执行优雅退出（`SIGTERM`）或强制退出（`SIGKILL`）。 |
| 网络与测速 | 查看当前网卡的上下行流量，调用 macOS 自带的 `networkQuality` 测量带宽、空闲延迟和响应能力（RPM）。 |
| Homebrew | 搜索和安装 Formula 或 Cask，查看和升级待更新软件，锁定版本、清理缓存、启停后台服务、导出 Brewfile，并实时跟踪命令输出。 |
| Docker | 启停容器引擎（OrbStack / Docker Desktop）、容器和 Compose 项目，查看实时日志，进入容器终端，管理镜像标签与数据卷，分析并清理 Docker 磁盘占用。需要可用的 Docker CLI 和运行中的引擎。 |
| AI 配额与用量 | 通过已登录的 `codex` 和 `agy` 查询实时配额并支持本地缓存回退，按今日、近 7 天、近 30 天或全部历史查看本机 Token 用量与各模型消耗排行。 |

<p align="center">
  <a href="docs/screenshots/zh-CN/network.png"><img src="docs/screenshots/zh-CN/network.png" width="49%" alt="网络与测速页面中的实时上下行流量曲线和测速入口"></a>
  <a href="docs/screenshots/zh-CN/homebrew.png"><img src="docs/screenshots/zh-CN/homebrew.png" width="49%" alt="Homebrew 已安装软件列表、版本信息、筛选和升级操作"></a>
</p>

## 数据来源与使用注意事项

- **网络测速**　点击「开始测速」才会产生带宽测试流量。应用在本地保存最近 5 次测速结果。
- **磁盘测速**　点击「开始磁盘测速」会在系统临时目录写入并读取临时测试文件（上限 1 GB），测试完成后自动删除，并在本地保存最近 5 次结果。
- **AI 配额与用量**　菜单栏会定期刷新配额并将最近一次成功快照缓存到本地，重启后可立即展示。历史用量来自本机的 Antigravity 会话日志和以只读方式打开的 `~/.codex/state_5.sqlite`。Codex 按会话最后更新时间归入统计窗口，跨天会话的累计用量可能集中在最后一天。分享截图前请留意会话标题、项目路径和 IP 地址。
- **进程与 Docker 清理**　系统关键进程及应用自身受保护，无法在界面中终止。Docker 深度清理会删除停用容器、未使用镜像和构建缓存，但保留数据卷；手动删除 Docker 数据卷前请确认其中没有需要保留的数据。
- **应用内更新**　手动从 GitHub Releases 检查版本，下载 DMG 后在提供校验文件时核对 SHA-256；若当前 `.app` 安装路径可写会自动替换并重启，否则打开 DMG 供手动安装。
- **Brewfile 导出**　当前界面使用固定的本机路径。在其他 Mac 上可先进入目标目录，运行 `brew bundle dump --file=./Brewfile` 导出。

## 构建与测试

正式版使用 Universal 2，同一个 DMG 可用于 Apple Silicon 和 Intel Mac。首次打包前运行 `rustup target add aarch64-apple-darwin x86_64-apple-darwin`。

| 命令 | 用途 |
| --- | --- |
| `bun run build:universal` | 生成通用安装包，输出到 `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`。 |
| `bun run build:release` | 使用 `scripts/build-signed-release.sh` 执行本地签名与公证打包（可先用 `bun run build:release:check` 检查环境）。 |
| `bun run tauri build` | 按本机架构打包，默认输出到 `src-tauri/target/release/bundle/`。 |
| `bun run build` | 运行 TypeScript 检查并构建前端。 |
| `bun test` | 运行中英文文案、格式化和工具函数测试。 |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 运行 Rust 测试。部分测试依赖本机硬件和已有的 AI 会话记录，真实带宽测试默认跳过。 |

只运行 `bun run dev` 会启动 Vite 页面。硬件采集、菜单栏和本机命令需要通过 `bun run tauri dev` 启动桌面应用。

## 许可证

本项目采用 [MIT 许可证](LICENSE)，版权归 iwanlebron 所有。

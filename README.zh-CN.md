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

MyMacPulse 可以把网速、CPU、内存、GPU 占用或芯片温度放在 macOS 菜单栏。打开主窗口，可以查看硬件负载曲线、测试网速、管理 Homebrew 和 Docker，也可以查看 Codex 与 Antigravity 的配额和用量。

<p align="center">
  <a href="docs/screenshots/zh-CN/hardware.png"><img src="docs/screenshots/zh-CN/hardware.png" width="69%" alt="硬件概览中的 CPU 各核心负载、内存压力、GPU 占用和磁盘读写曲线"></a>
  <a href="docs/screenshots/zh-CN/menu-bar.png"><img src="docs/screenshots/zh-CN/menu-bar.png" width="29%" alt="菜单栏面板中的硬件读数、实时网速和服务状态"></a>
</p>

## 从源码运行

在 Mac 上准备好 Xcode Command Line Tools、Rust 稳定版（含 Cargo）和 Bun。项目已包含 Tauri CLI，首次运行会编译 Rust 依赖。部分硬件指标仅适用于 Apple Silicon。

```bash
git clone https://github.com/iwanlebron/my-mac-pulse.git
cd my-mac-pulse
bun install --frozen-lockfile
bun run tauri dev
```

默认跟随 macOS 的首选语言。中文系统显示简体中文，其他系统显示英文。在「设置 → 语言」（Settings → Language）中可选择「简体中文」「English」或「跟随系统」，切换后立即生效并自动保存。

打开「设置」，在「顶部菜单栏显示」中选择一个指标。想在关闭窗口后继续查看数据，可以把「关闭主窗口时」设为「退居菜单栏常驻」。

Homebrew、Docker 和 AI 命令行工具按需安装。只看硬件指标时可以跳过这些工具。

## 功能

| 模块 | 可以做什么 |
| --- | --- |
| 硬件概览 | 查看 CPU 各核心负载、GPU 占用、内存压力、磁盘空间，以及机型支持的温度、风扇和功耗读数。 |
| 网络与测速 | 查看当前网卡的上下行流量，调用 macOS 自带的 `networkQuality` 测量带宽和响应能力。 |
| Homebrew | 搜索和安装 Formula 或 Cask，查看待升级软件，启停后台服务，跟踪命令输出。 |
| Docker | 启停容器和 Compose 项目，查看实时日志，进入容器终端，管理镜像和数据卷。需要可用的 Docker CLI 和运行中的引擎。 |
| 空间清理 | 扫描开发工具缓存和项目中的 `target`、`node_modules`、`.next` 目录，按占用空间选择清理项。 |
| AI 配额与用量 | 通过已登录的 `codex` 和 `agy` 查询配额，按今天、近 7 天、近 30 天或全部时间查看本机 Token 用量。 |

<p align="center">
  <a href="docs/screenshots/zh-CN/network.png"><img src="docs/screenshots/zh-CN/network.png" width="49%" alt="网络与测速页面中的实时上下行流量曲线和测速入口"></a>
  <a href="docs/screenshots/zh-CN/homebrew.png"><img src="docs/screenshots/zh-CN/homebrew.png" width="49%" alt="Homebrew 已安装软件列表、版本信息、筛选和升级操作"></a>
</p>

## 数据来源与使用注意事项

- **网络测速**　点击「开始测速」才会产生带宽测试流量。应用在本地保存最近 5 次测速结果。
- **AI 用量**　菜单栏会定期刷新配额。历史用量来自本机的 Antigravity 会话日志和以只读方式打开的 `~/.codex/state_5.sqlite`。Codex 按会话最后更新时间归入统计窗口，跨天会话的累计用量可能集中在最后一天。分享截图前请留意会话标题、项目路径和 IP 地址。
- **清理与删除**　清理项目产物会直接删除所选目录，之后可能需要重新安装依赖或编译。删除 Docker 数据卷前，请确认其中没有需要保留的数据。
- **Brewfile 导出**　当前界面使用固定的本机路径。在其他 Mac 上可先进入目标目录，运行 `brew bundle dump --file=./Brewfile` 导出。

## 构建与测试

正式版使用 Universal 2，同一个 DMG 可用于 Apple Silicon 和 Intel Mac。首次打包前运行 `rustup target add aarch64-apple-darwin x86_64-apple-darwin`。

| 命令 | 用途 |
| --- | --- |
| `bun run build:universal` | 生成通用安装包，输出到 `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`。 |
| `bun run tauri build` | 按本机架构打包，默认输出到 `src-tauri/target/release/bundle/`。 |
| `bun run build` | 运行 TypeScript 检查并构建前端。 |
| `bun test` | 运行中英文文案和格式化测试。 |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 运行 Rust 测试。部分测试依赖本机硬件和已有的 AI 会话记录，真实带宽测试默认跳过。 |

只运行 `bun run dev` 会启动 Vite 页面。硬件采集、菜单栏和本机命令需要通过 `bun run tauri dev` 启动桌面应用。

## 许可证

本项目采用 [MIT 许可证](LICENSE)，版权归 iwanlebron 所有。

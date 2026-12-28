# voidfeed

**专为 macOS [Plash](https://sindresorhus.com/plash) 设计的纯黑极简 AI & X（推特）信息流动态桌面。**

[English](./README.md) · [简体中文](./README.zh-CN.md)

`voidfeed` 把你的 Mac 桌面变成一块安静克制的纯黑（`#000000`）信息流画布：自动聚合高信噪比 AI 推特精华、前沿论文、Hacker News 硬核讨论与新锐 AI 开源项目，无卡片边框、无头像、无点赞噪音，余光扫过不打扰，切回桌面即刻吸收高密度信号。

| Stream 模式（单栏匀速缓升） | Spotlight 模式（大留白呼吸单条） |
| --- | --- |
| ![voidfeed stream 预览](./docs/preview-stream.png) | ![voidfeed spotlight 预览](./docs/preview-spotlight.png) |

---

## 核心特性

- **纯黑克制美学（Quiet Tech）**：严格 `#000000` 纯黑背景、柔和灰白排版、上下虚空渐隐遮罩；仅当多源共振或超高热度重磅出现时，在左侧亮起一颗微弱琥珀光点（`●`）。
- **直击高信噪比源头，不硬刚 X 反爬**：
  - 内置拆解 Latent Space 每日 `[AINews]` 中的 **AI Twitter Recap**，把推特 AI 圈精华拆成带 `@handle` 与原推 `x.com` 链接的独立信号；
  - 混合 Hacker News 高分 AI 帖（识别 `x.com` 爆款推文自动标记 `X · HN`）、Hugging Face Daily Papers、TLDR AI、Simon Willison 与 GitHub 新锐 AI 仓库增速雷达；
  - 支持零代码通过 YAML 扩展任意 **RSS / 自建 RSSHub 推特 List / 第三方 X 或 AI 聚合 JSON API**。
- **双模式动效 & 零耗电**：
  - `stream`（默认）：单栏匀速缓升，纯 CSS GPU 合成层动画，CPU 占用近乎为 0；
  - `spotlight`：全屏大留白单条呼吸轮播，偏装置艺术感。
- **零 Key 开箱即用 + 可选中文提炼**：不配任何付费 API 也能离线缓存稳跑；需要中文扫读时，配置任意 OpenAI-compatible 模型即可在后台异步提炼极简中文并自动过滤水帖。
- **配套 `/archive` 历史回溯页**：防止“刚飘过去一条好内容没看清”，随时在浏览器里按关键词和来源回翻过去 7 天的全部信号。

---

## 快速上手

环境要求：**Node.js >= 20**，以及从 Mac App Store 免费安装的 **[Plash](https://sindresorhus.com/plash)**。

```bash
git clone https://github.com/xSCx/voidfeed.git
cd voidfeed
npm install
npm run build
npm start
```

打开 **Plash → Add Website…** 填入：

```text
http://127.0.0.1:4173/
```

浏览器随时查看 7 天历史与源状态诊断：

```text
http://127.0.0.1:4173/archive
```

### 搭配 Plash 的实用技巧

- 建议勾选 **Deactivate while on battery**（用电池时停用）保续航。
- 为 **Browsing Mode（浏览模式）** 绑一个快捷键：看到感兴趣的信号时开启浏览模式，鼠标悬停即自动暂停滚动，点击直接跳转原推或原文。

---

## URL 参数（无需改配置，多壁纸随心切）

可以直接在 Plash 里添加多条不同风格的 URL：

```text
# 居左避开桌面右侧图标，流速更慢
http://127.0.0.1:4173/?mode=stream&align=left&speed=0.8

# 大留白单条呼吸浮现模式
http://127.0.0.1:4173/?mode=spotlight&theme=editorial

# 极客全等宽终端风，隐藏右下角状态微标
http://127.0.0.1:4173/?mode=stream&theme=terminal&status=0
```

支持参数：`mode=stream|spotlight`、`theme=editorial|terminal`、`lang=zh|bilingual|original`、`images=1|0`、`align=center|left|right`、`speed=0.5..2.0`、`seconds=14`、`status=1|0`；在浏览器或 Plash 浏览模式下也可直接按键盘 `M` 切模式、`L` 切中文/双语/原文、`I` 开关配图、`T` 切主题、`Space` 暂停。

---

## 自定义配置与扩展信息源

生成个人配置文件 `~/.voidfeed/config.yaml`：

```bash
node dist/cli.js init
```

参考 [`voidfeed.example.yaml`](./voidfeed.example.yaml)，可自由增删数据源、调整 macOS 菜单栏/Dock 安全边距、接入自建 RSSHub X List 或第三方 JSON 接口，以及开启可选 LLM 中文提炼（环境变量 `VOIDFEED_LLM_API_KEY`）。

> **代理支持**：自动遵循当前终端的 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`。

---

## 常用 CLI 与 macOS 开机自启

```bash
node dist/cli.js doctor    # 逐个测试所有数据源连通性与耗时
node dist/cli.js fetch     # 单次抓取并写入本地缓存
node dist/cli.js start     # 启动本地服务与后台定时刷新
```

一键注册为 macOS `LaunchAgent` 开机静默自启（自动继承当前终端代理配置）：

```bash
chmod +x scripts/install-launchd.sh
./scripts/install-launchd.sh
# 卸载：./scripts/install-launchd.sh --uninstall
```

---

## License

[MIT](./LICENSE) © 2026 xSCx

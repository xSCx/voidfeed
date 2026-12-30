# Voidfeed

[English](./README.md) · [给安装助手的配置指南](./AGENTS.md)

Voidfeed 把 AI 研究、产品更新和开源项目放在 Mac 桌面上。默认每 15 分钟刷新 27 个公开信息源。点开标题可以看摘录、跳转原文，也可以把问题和链接一起复制给常用的 AI 助手。**只看公开内容，不需要登录、配置模型或安装 Plash。**

## 交给 AI 助手安装

把这段话发给能操作你这台 Mac 的 AI 助手。

> 请帮我安装 https://github.com/xSCx/voidfeed。先读仓库里的 AGENTS.md，运行只读检测。根据我的显示器和已安装的 Agent，问我想用哪块屏幕、哪种语言、是否开启 AI 摘要、用量统计、同步歌词、X 同步和登录自启。先展示配置，按我的选择安装并验证。保留已有配置。

助手可以先运行 `node scripts/setup.mjs --json`，检查显示器、命令行工具、已有配置和端口占用。检测不会读取会话内容或登录账号。**默认关闭模型调用、用量统计、同步歌词、个人 X 同步和登录自启。**

![使用公开信息源的桌面预览，已关闭配图](./docs/preview-board.png)

## 自己安装

原生桌面需要 macOS 13 或更新版本、Node.js 22.12 及以上版本、npm 和 Apple 命令行工具。缺少命令行工具时，先执行 `xcode-select --install`。应用会按这台 Mac 的处理器架构编译。

```sh
git clone https://github.com/xSCx/voidfeed.git
cd voidfeed
npm ci
npm run desktop
```

启动后保持终端运行。关闭阅读窗口，桌面仍会显示信息流。按 ⌘1 重新打开阅读窗口，⌘2 切换桌面显示，⌘Q 退出。通过「窗口 → 显示器」切换屏幕。桌面会避开菜单栏和 Dock。

- 只想先看桌面，可以运行 `npm run desktop -- --wallpaper`。已经编译过，后续可以用 `node scripts/desktop.mjs` 直接启动。
- 只用浏览器或 [Plash](https://sindresorhus.com/plash)，运行 `npm run build && npm start`，再打开[信息流](http://127.0.0.1:4173/)或[归档](http://127.0.0.1:4173/archive)。
- 本机已经运行 Voidfeed 服务时，用 `npm run desktop -- --attach` 连接。退出桌面应用后，原来的服务会继续运行。

## 选择摘要、提问和用量统计

**可以用一个 Agent 做摘要，只看另一个 Agent 的用量。** 例如，用 Claude Code 生成中文摘要，保留原文标题，只统计 Codex 用量，并在阅读区提问。

先运行这条命令预览配置。

```sh
npm run -s configure -- --agent claude --lang bilingual --usage codex --ask inline
```

确认后，首次安装可以加上 `--write` 写入 `~/.voidfeed/config.yaml`。已有配置时，命令会停止写入。项目目录下的 `voidfeed.yaml`、`voidfeed.yml` 优先于用户目录配置。修改后重启服务。只使用可信的配置文件。

| 想做什么 | 配置方式 |
| --- | --- |
| 固定在第二块屏幕 | `--screen 2`。可用 `npm run setup` 查看屏幕编号和可用尺寸。桌面图标多时调大 `display.safeMargin.right`，使用台前调度时调大 `left`。 |
| 只看原文 | `--agent off`。桌面默认显示最多 100 条未读内容，最长 7 天。 |
| 生成中文标题和简报 | 先在终端登录，再选 `--agent codex`、`--agent claude` 或 `--agent agy --model 模型名`。搭配 `--lang zh` 或 `--lang bilingual`。 |
| 使用其他命令行助手 | 用 `--agent command --binary 绝对路径` 指定可信程序。程序从标准输入读提示词，向标准输出返回要求的 JSON。固定参数写入 `llm.args` 数组。 |
| 使用兼容 Chat Completions 的接口 | `--agent openai-compatible --base-url https://api.openai.com/v1 --model 模型名`。接口需支持 JSON 对象回复。密钥通过服务环境变量 `VOIDFEED_LLM_API_KEY` 提供。 |
| 对文章提问 | 默认 `--ask copy` 复制问题和原文链接。`--ask inline` 把问题、标题和摘录交给当前模型。`--ask ghostty-agy` 在 Ghostty 中新开 agy 会话，附上问题和链接。 |
| 查看用量 | `--usage codex,claude,agy`，按需选一个或多个。Codex 和 agy 可查询额度，Claude Code 只显示本地 token 统计。金额按 API 价格估算，实际费用以账单为准。 |
| 看歌词、控制播放 | `--music`。需要本机已安装兼容的 YouTube Music 桥接服务，可以单独开启。 |
| 个人 X 首页 | `--x` 开启本机接收，之后还需要在 Chrome 里单独开启同步。 |

开启 AI 后，定时刷新会将标题和摘录发给所选模型，点开简报时会发送文章内容。模型可能消耗订阅额度或产生费用，命令行工具也可能保存会话。不同版本支持的命令参数可能不同，调用失败时不会自动切换供应商。外部文章可能包含恶意指令，请限制自定义助手的工具权限。

用量统计会读取所选 Agent 的本机会话文件，页面只展示汇总数据。Codex 和 agy 还会通过各自的命令行工具查询额度。公开源和配图会访问相应网站。配置、缓存和已读记录默认保存在 `~/.voidfeed/`。服务只监听本机地址，同一台电脑上的其他进程也可以读取，请勿公开转发端口。

### 在侧栏显示歌词和播放控件

**默认关闭。** 已有配置时，把下面这段加入配置文件并重启服务。端口和凭证文件路径按本机桥接服务的设置填写。只填文件路径，保留凭证原件在本机。

```yaml
music:
  enabled: true
  port: 26538
  tokenFile: ~/youtube-music-bridge/.auth-token
```

只开音乐时，侧栏直接显示播放器。同时开启用量统计后，可以在「用量」和「歌词」之间切换。按 U 隐藏或显示侧栏。仅在播放器可见时，Voidfeed 才会定时向本机 Pear Desktop 桥接服务查询播放状态。封面可能从外部图片服务加载。同步歌词和译文由桥接服务提供，旧版接口可能只支持播放控制。关闭后，Voidfeed 不读取音乐凭证，也不接受播放指令。

### 公开信息源

默认每 15 分钟更新 27 个公开源。打开 [归档页](http://127.0.0.1:4173/archive)，展开「公开源」即可查看各源本轮抓取量、当前入选量和最新内容时间。一个源可以正常更新，但最近没有符合条件的内容。

- 官方发布与产品更新覆盖 OpenAI、Anthropic、DeepMind、DeepSeek、Claude、Hugging Face、Codex、Claude Code、Cursor、Gemini CLI、OpenCode、Ollama、GitHub Copilot、Vercel 和 Cloudflare。
- 个人文章和分析包括 Simon Willison、Andrej Karpathy、Armin Ronacher、Sebastian Raschka 和 Interconnects。
- 社区、论文和媒体包括 HN、GitHub Trending、Hugging Face Papers、AINews、TLDR AI、量子位和 TechCrunch AI。

同一事件优先展示官方原文。系统会核对原文链接、引用关系、产品版本和时间。开启 AI 筛选后还会比较中英文标题和摘要，将同一事件的不同报道合在一起。简报下方保留其他报道和讨论链接。新版本、后续降价、独立实测等进展单独展示。单纯增加转载量不会推翻模型的非重磅判断。

### 调整推荐和查看历史

- 在[归档页](http://127.0.0.1:4173/archive)展开「阅读偏好」，可以调整七个主题。打开简报、查看原文会小幅提高相关主题的优先级。「减少类似内容」可撤销。反馈的影响在 30 天内逐渐减弱。翻页和自动轮播不会把内容标成已读。
- 点 × 后，这条内容和已关联的报道会从信息流移除，直到你在归档页手动恢复。桌面优先补上没展示过的内容，其次补上看过但没点 × 的内容。断线时，浏览器会暂存已读记录，下次同步时补交。没有未读内容时，点「继续捕获」可以刷新公开来源，付费 X 查询仍按原计划执行。
- 新闻重点看影响范围和可用性，开源项目看用途和成熟度，论文看实验结果和限制，文章看一手经验。普通内容按内容价值 45%、兴趣匹配 25%、时效 15%、来源 10%、热度 5% 排序，再适当错开来源，穿插其他主题的高分内容。启用模型后，部分新条目会补读公开原文、README、论文摘要或 HN 讨论，摘录随筛选请求交给已配置的模型。个人 X 首页单独筛选。
- 「近 90 天公开记录」从启用时的缓存开始积累，支持搜索标题、摘要和相关报道。简报会参考关联的历史摘要并附原文链接。公开记录和偏好保存在缓存旁的 `.history.sqlite` 文件中。缺少内置 SQLite 的 Node.js 使用 `.history.json`。个人 X 首页不进入长期历史库。
- 每天首次使用 Mac 或离开 90 分钟以上再回来时，分页模式会优先排列最多 3 条重点，保留正常信息流和翻页操作。可在[今日回顾](http://127.0.0.1:4173/?recap=1)手动查看近 24 小时的重点。设置 `recap.enabled: false` 可关闭自动回顾。

日报超过 72 小时不再展示。GitHub Trending 显示首次收录时间。自定义的 `sources` 列表会替换默认列表，更新旧配置时请对照示例。

### 锁屏时暂停用量采集和 X API 查询

在 macOS 上，分别将 `usage.onlyWhenActive` 和 `xWatch.onlyWhenActive` 设为 `true`，即可在锁屏、熄屏、切换用户或无法判断状态时暂停对应的任务。运行 `npm run build` 时需要安装 macOS 命令行工具，才能编译屏幕状态检测程序。检测程序只读取会话和显示器状态。

启用后，默认每 30 分钟采集一次。解锁时如果已到采集时间，只补采一次。X 在亮屏且解锁时尝试补查一批，保留预算和同一账号 15 分钟的查询间隔。刚查过一分钟内不重复触发，频繁解锁最多每 15 分钟提前补查一次。公开信息源仍按原周期刷新。

### 可选的 X 官方账号跟踪

默认关闭，使用前请先核对 [X API 单价及支出上限](https://docs.x.com/x-api/getting-started/pricing)。在个人配置中加入以下独立设置，不需要改动 `sources`。

```yaml
xWatch:
  enabled: false
  handles: [OpenAI, AnthropicAI, GoogleDeepMind, deepseek_ai, karpathy, bcherny, simonw, steipete]
  accountsPerRefresh: 2
  aiOnlyHandles: []
  verbatimHandles: []
  dailyReads: 30
  totalReads: 2000
```

`handles` 最多可填 50 个账号。想看哪些账号的原帖全文，就把它们同时填入 `verbatimHandles`。例如设为 `[OpenAI]` 后，分页模式的普通条目会直接展示 OpenAI 的原帖全文。开启 AI 后，所选模型会收到原帖全文并生成中文翻译。即使翻译失败或模型建议过滤，原帖仍会保留。其他账号沿用新闻筛选和摘要模式。

启用需把 `enabled` 改为 `true`。服务优先读取环境变量 `VOIDFEED_X_BEARER_TOKEN`，macOS 上未设置时从登录钥匙串读取服务名 `com.voidfeed.x-api.read`、账户名 `voidfeed` 对应的凭证。密钥不要写入仓库。服务启动和定时刷新时会查询 X，默认每 15 分钟一批，每批 1 到 6 个。每天额度按 UTC 重置后，先查一轮 `verbatimHandles` 中的账号，再按上次查询时间从早到晚轮询。示例每批 2 个，8 个账号约需一小时。混合话题账号可同时列入 `aiOnlyHandles`，让 X 在返回帖子前按 AI 关键词过滤。首次只查最近 48 小时，之后按每个账号上次的帖子 ID 增量读取，排除回复和转帖。单次最多取最新 10 条，发帖密集时可能漏掉更早的内容。

服务在缓存目录的 `x-watch-reads.json` 记录预算，每次请求前先预留 10 条，成功后按返回数结算。网络异常保留预留量。剩余额度不足 10 条时不发请求。日限额按 UTC 重置，总限额不自动重置。删除或更换账本会重置本地计数，请同时设置平台支出上限。页面刷新和 doctor 不调用付费接口。设置 `x.enabled: false` 可以停用个人首页采集，改在归档页查看 X API 查询状态和本地预算。

如需临时增加原帖查询额度，可在 `xWatch.verbatimCatchUp` 中设置截止时间 `until` 和当天的读取上限 `dailyLimit`。这项配置默认关闭，只在指定的 UTC 日期内生效。例如日限额为 30 条，临时上限为 50 条，超出原限额的 20 条只能用于原帖账号。总限额 `totalReads` 不变。

### 用日常 Chrome 里的 X 账号同步

自动访问可能触发平台限制，存在账号风险。确认接受后，将个人配置中的 `x.enabled` 设为 `true` 并重启服务。

1. 打开 [管理页](http://127.0.0.1:4173/archive#x)，复制扩展文件夹路径。
2. 在 Chrome 地址栏输入 `chrome://extensions`，开启「开发者模式」，点「加载已解压的扩展程序」，选择项目里的 `chrome-extension` 文件夹。Mac 上可按 ⌘ ⇧ G 粘贴路径。
3. 在自动打开的管理页点「开启自动同步」。扩展会立即读取一次 X 首页，此后每 15 分钟自动更新。点「暂停同步」可停止接收新帖，已保留的内容会随缓存过期。

扩展只连接本机的 4173 端口，不读取密码、Cookie 和私信。保留一个普通 Chrome 窗口即可，无需打开 X。扩展每次新建一个后台标签页，最多滚动 4 次、选取 12 条候选，然后自动关闭。切到这个标签页会中止本轮采集并保留页面。电脑休眠或退出 Chrome 时暂停。默认跳过广告、回复、过短和互动少的帖子，最多保留 16 条。未开启 AI 时只做本地筛选。开启后，初筛通过的文字片段会交给配置的模型，只有模型明确保留并生成中文摘要的帖子才会显示。模型超时或出错时可在管理页点「立即同步」重试。

## 阅读和切换

默认静置分页，每 45 秒换一批。按 N 换一批，← 回到上一批，X 标记本批已读，M 切换模式，Esc 退出阅读。可在浏览器试用[手动翻页](http://127.0.0.1:4173/?mode=board&rotate=0)、[单条轮播](http://127.0.0.1:4173/?mode=spotlight)或[连续滚动](http://127.0.0.1:4173/?mode=stream)。

点开文章后，阅读区会暂停轮播。开启 AI 后可生成中文简报，材料不足时会说明依据。完整简报在本机缓存 24 小时，摘录和讨论简报缓存 30 分钟。

## 登录自启与卸载

先退出手动启动的服务，再选一种方式。以下命令会替换当前用户已有的 `com.voidfeed.agent` 登录项。

```sh
scripts/install-launchd.sh --desktop   # 登录时启动桌面和服务
scripts/install-launchd.sh             # 只启动后台服务
scripts/install-launchd.sh --uninstall # 移除登录项，保留配置和数据
```

登录项不会复制终端里的密钥和代理设置。服务日志在 `~/.voidfeed/logs/`。遇到空白页时，先查看[服务状态](http://127.0.0.1:4173/api/health)和归档页。运行 `node dist/cli.js doctor` 会刷新信息源，已开启模型时可能消耗额度。

开发者可运行 `npm run typecheck && npm test` 做离线检查，运行 `npm run build:desktop` 构建应用。`dist/Voidfeed.app` 需要配合本机 Node 服务使用。完整配置和自定义信息源请看[示例文件](./voidfeed.example.yaml)。

[MIT](./LICENSE) © 2026 xSCx

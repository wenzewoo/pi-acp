# pi-acp

[Pi](https://pi.dev) 的独立适配器，以 `pi-acp` 命令在 stdio 上提供 **Agent Client
Protocol**（ACP），让编辑器和 ACP 客户端驱动 Pi coding agent。

直接用 `pi-acp` 运行。它不是独立的 agent：适配器从你已安装的 Pi 中加载 Pi SDK，复用 Pi
配置目录下的模型、凭据、会话、扩展、技能、Prompt 模板和 MCP 服务器。编辑器里创建的会话可以
在终端用 `pi --resume` 继续，反之亦然。

[English](README.md)

<p align="center">
  <img src="docs/images/zed.webp" alt="在 Zed 中使用的 pi-acp" width="520">
</p>

Zed agent 面板里的会话：流式回复、计划、编辑 diff、审批和 `ask` 表单都原生渲染。

## 安装

> **过渡阶段的安装方式。** `@wenzewoo/pi-acp` 尚未发布，所以既没有 npm 一行安装，也没有预构建
> 包。`install-dev.sh` 会下载源码，安装构建工具链，并在本机构建 `dist/`。包发布之后，
> `npm install -g @wenzewoo/pi-acp` 会成为常规安装方式。

```bash
git clone --depth 1 https://github.com/wenzewoo/pi-acp.git ~/.pi/agent/extensions/pi-acp
~/.pi/agent/extensions/pi-acp/install-dev.sh
```

安装脚本只处理它所在的这份代码目录：校验 Node、安装依赖（含构建工具链）、构建 `dist/`，并把
`pi-acp` 放到 `~/.local/bin`。它不会克隆或更新任何东西，也不会包装或替换 `pi` 命令。找不到 Pi
时会调用官方安装脚本 `https://pi.dev/install.sh`（无需 TTY，它会按默认动作继续）；加 `--no-pi`
可跳过这一步自己装。代码目录位于 `extensions/` 下，但 pi-acp 不是 Pi 扩展：Pi 不会加载它。

`pi-acp` 需要 Node >= 22.19 和一个 Pi 安装。官方安装脚本装的 Pi
（`~/.local/bin/pi` → `~/.pi/agent/install/releases/<version>/`）会被自动识别，项目
`node_modules` 里的、或 `PATH` 上的也一样。`--pi-package-dir`（或 `PI_ACP_PI_PACKAGE_DIR`）
可指定其他安装位置。

`install-dev.sh --uninstall` 只移除启动器，代码目录原样保留；它和其他任何步骤都不会删除 Pi
本身。`--prefix <path>` 可把启动器移出 `~/.local/bin`，`--agent-dir <path>` 可指定其他 Pi 配置
目录。更新方式是 `git pull` 后重新运行脚本。

安装脚本还会**询问**是否帮你注册 agent：找到 Zed 的 `settings.json`
（`~/.config/zed/settings.json`，或 `--zed-settings <path>` 指定）时先问一句，同意后才写入指向
启动器的 `Pi Agent` 条目；注释、格式和行尾逗号原样保留，写入前先做带时间戳的备份。默认答案是
否，没有终端时干脆不问。已存在 `Pi Agent` 条目则不动，重复执行安全。`--configure-zed` 预先回答
"是"，`--no-configure` 跳过询问，其他 ACP 客户端则打印配置片段。

### Windows

`install-dev.sh` 是面向 **macOS 与 Linux** 的 POSIX shell 脚本；在 Windows 上（含 Git Bash、
MSYS、Cygwin）会打印手动步骤后退出。任何平台都可以用 `./install-dev.sh --windows-steps`
查看这份说明。Windows 上请用 PowerShell：

```powershell
winget install OpenJS.NodeJS.LTS                                  # Node >= 22.19
npm install -g @earendil-works/pi-coding-agent@^1                  # Pi（pi.dev 的安装脚本是 POSIX）
git clone --depth 1 https://github.com/wenzewoo/pi-acp.git "$env:USERPROFILE\.pi\agent\extensions\pi-acp"
cd "$env:USERPROFILE\.pi\agent\extensions\pi-acp"
npm install
npm run build
```

然后在 `%USERPROFILE%\.config\zed\settings.json` 中注册。`pi-acp` 启动器是 shell 脚本，所以让
Zed 直接用 `node` 跑构建产物：

```json
{
  "agent_servers": {
    "Pi Agent": {
      "type": "custom",
      "command": "node",
      "args": ["C:\\Users\\<you>\\.pi\\agent\\extensions\\pi-acp\\dist\\bin.js"],
      "env": {}
    }
  }
}
```

登录一次：`node "$env:USERPROFILE\.pi\agent\extensions\pi-acp\dist\bin.js" --terminal-login`。更新即 `git pull` 后
重跑 `npm install` 和 `npm run build`；卸载则是删掉检出目录与 `Pi Agent` 条目。若用 WSL，改在
WSL 内运行本脚本，并把 Zed 的 `command` 设为 `wsl`、args 设为 `["-e", "pi-acp"]`。

## 快速开始

```bash
pi-acp --version
pi                        # 执行一次 /login，或者：
pi-acp --terminal-login   # 在终端里走 Pi 登录流程
```

然后在 ACP 客户端里注册。以 Zed（`settings.json`）为例：

```json
{
  "agent_servers": {
    "Pi Agent": {
      "type": "custom",
      "command": "pi-acp",
      "args": [],
      "env": {}
    }
  }
}
```

其他客户端使用同样的命令，不带额外参数。工作目录由客户端的 `session/new` 或
`session/load` 的 `cwd` 决定，不使用启动进程时的目录。

## 运行方式

`bin/pi-acp` 是一个很小的 shell 启动器。它定位你的 Pi 安装（agent 目录旁的托管安装、项目
依赖、`PATH` 上 `pi` 背后的包，或 npm 全局根目录），导出 `PI_ACP_PI_PACKAGE_DIR`，然后用
Node 启动适配器。适配器加载这份确切的 `@earendil-works/pi-coding-agent`，在 stdin/stdout 上
提供 ACP。

整个过程不经过 `pi` 命令，因此适配器可以独立于 Pi 升级，Pi 自更新也不会覆盖启动器。

## 命令行

```bash
pi-acp                     # 在 stdio 上启动 ACP 服务端
pi-acp --help
pi-acp --version
pi-acp --terminal-login    # 打开 Pi 的登录流程
```

每个选项也有对应的环境变量：

| 选项 | 环境变量 | 说明 |
| --- | --- | --- |
| `--agent-dir <path>` | `PI_CODING_AGENT_DIR` | Pi 配置目录，默认 `~/.pi/agent` |
| `--model <provider/id>` | `PI_ACP_MODEL` | 新会话的模型 |
| `--pi-package-dir <path>` | `PI_ACP_PI_PACKAGE_DIR` | 指定要加载的 Pi 安装 |
| `--session-dir <path>` | `PI_ACP_SESSION_DIR` | 会话存储目录 |
| `--trust-projects` | `PI_ACP_TRUST_PROJECTS=1` | 加载项目 `.pi/` 资源 |
| `--no-delegation` | `PI_ACP_DELEGATION=0` | 不使用客户端的文件系统/终端能力 |
| `--no-subagents` | `PI_ACP_SUBAGENTS=0` | 不注册 `subagent` 工具 |

`PI_ACP_DEBUG=1` 会把详细诊断写到 stderr。stdout 始终只用于 ACP 协议。

## 支持的功能

- 初始化与能力协商，协议版本 1
- 认证：API key、OAuth、终端登录、gateway，`authenticate` / `logout`
- 会话：`session/new`、`session/load`、`session/resume`、`session/fork`、
  `session/list`、`session/delete`、`session/close`
- 完整的 prompt 生命周期、流式文本和思考、`session/cancel`
- 轮次统计：每轮结束在 assistant 消息末尾追加一行斜体文本
  —— ` 5.3s ·  164 tok/s ·  132→301  54.3k ·  5% ·  $0.0021`，各个数字之前是时钟、闪电、
  exchange、刷新、数据库、美元六个 Nerd Font 字形，缓存用量不再写文字。整行是斜体，
  客户端字体列表里需要有 Nerd Font 才显示这些字形，适配器不在启动时探测字体。
  速度只按 assistant 流式时长计算，工具执行时间不计入。思考用量与结束原因不进这一行，
  只放在 `_meta.pi` 里（`durationMs`、`generationMs`、`tokensPerSecond`、
  `tokens{input,output,cachedRead,cachedWrite,thought,total}`、`costUsd`、`stopReason`），
  并在每轮结束时用 `usage_update` 刷新客户端自己的上下文/花费指示器。以上都不写入会话文件、
  不发给模型，`session/load` 也不会重放
- 工具调用：ACP 类型、标题、文件 location、结构化 diff、图片结果、执行输出；卡片标题会去掉开头的
  `cd <会话 cwd> &&`（PowerShell 还有 `;` 分隔的写法），项目内的文件显示为相对路径，搜索类卡片标出
  搜索目录，MCP 与扩展工具标出 path 参数；`rawInput` 与 `locations` 保留原值
- 客户端文件系统委托：`fs/read_text_file`、`fs/write_text_file`
- 客户端终端委托：`terminal/create`、`terminal/output`、`terminal/wait_for_exit`、
  `terminal/kill`、`terminal/release`
- 权限与 elicitation：`session/request_permission`、`elicitation/create`
  - 审批：默认在 `bash`/`write`/`edit`/`powershell` 执行前发 `session/request_permission`，
    客户端渲染成原生允许/拒绝；`write`/`edit` 的询问带上该调用将要写入的 diff；
    `--no-approvals` 或 `PI_ACP_APPROVALS=0` 关闭
  - `ask` 工具：模型可向用户提问，有选项走 elicitation 表单，表单另带一个自由填写字段
    （填写内容优先于选中项）；客户端不支持表单则退到 `request_permission`，按钮末尾追加
    「Other (type your own answer)」，选中后模型会改问无选项的自由文本；无选项要求自由文本
- 会话配置：模型、thinking、审批策略
- 计划：`plan` 工具默认注册；ACP `plan` update 默认发送，被客户端拒绝后自动停发；
  `session/load` 会恢复计划
- 会话标题：首条用户消息先给出截断后的占位标题，首轮结束后再用会话模型发一次小请求，
  改写成 3-6 个词的摘要；两者都通过 `session_info_update` 发出并写入 Pi 会话名，`session/load`
  会重放。期间若客户端或 pi 自己改了名字则以它为准，摘要失败则保留占位标题
- 标准 ACP `systemPrompt`（`append` / `override`），同时兼容旧的 `_meta.systemPrompt`
- Slash commands：适配器自己的命令 —— `/status`、`/compact`、`/session`、`/export`、`/command`
  —— 加上你自己写的 Prompt 模板（`<agent dir>/prompts/*.md`、`<project>/.pi/prompts/*.md`）以及
  每个技能一条扁平命令 `/skills:<name> [instructions]`，最后是每个 subagent 一条
  `/subagent:<name> <task>`；命令面板本身就是技能菜单。扩展注入的
  命令、包自带的资源、Pi 其他原生命令仍由 Pi 处理、不再发布（直接输入 `/skill:<name>` 依然
  可用）
- 子代理：`subagent` 工具把任务交给有独立上下文、工具集和系统提示词的 agent 执行，`tasks: [...]`
  可并行跑多个。声明 `clientCapabilities.subagents` 的客户端（Zed 已声明）会为每个子会话显示
  独立卡片、`subagent_update` 状态和标题，审批期间为 `requires_action`，结束时为带 usage 的
  `idle`；不支持该能力的客户端则直接拿到工具结果。agent 是带 frontmatter 的 markdown 文件，
  放在 `<agent dir>/agents/*.md`，受信任项目还可读 `.pi/agents/*.md`；`--no-subagents` 移除该工具。
  ACP 没有工具栏入口，所以每个 agent 同时发布成斜杠命令 `/subagent:<name> <task>`，直接跑该
  子会话、不经父会话模型，就是命令面板里的手动入口
- MCP：stdio 和 Streamable HTTP，客户端的 `mcpServers` 注册到 Pi 的 MCP 扩展
- 用量：每轮 `usage_update` 和 prompt 响应中的 usage
- 压缩、重试通知、session info、available commands、config option 更新
- 额外工作区根目录 `additionalDirectories`
- `_pi/*` 和 `_session/steering` 扩展方法

## 审批与提问

审批不依赖 Pi 内核：Pi 没有内置审批策略，`acp-approvals` 内联扩展在 `tool_call`
阶段按策略决定放行、询问还是拒绝，询问时用 `session/request_permission` 让客户端
弹原生按钮。选项为 "Allow once"、"Always allow this session"、"Reject"，后两者分别写入
会话级 allowlist 和阻断调用。`edit`/`write` 的询问里附上该调用将要写入的 diff：在工具执行前
用输入和当前文件预先推演算出，按钮还在屏幕上时就能看到改动；无法精确推演的改动只显示路径。

### 审批模式（config option `Approvals`）

| 模式 | 行为 |
| --- | --- |
| `Policy`（默认） | 完全按 `approvals.json` 判定 |
| `YOLO` | 全部直接执行，不询问、不拒绝，`approvals.json` 被忽略 |
| `Read-only` | `bash`/`powershell`/`write`/`edit` 和 `mcp__*` 一律拒绝，其余工具放行；`approvals.json` 的 `deny` 仍然生效 |

- 审批模式保存在 Pi 会话的自定义 entry 中，`session/load` 会恢复。
- `--no-approvals` / `PI_ACP_APPROVALS=0` 整体关闭审批，此时不提供该下拉。

### `approvals.json`

策略文件为 `<agent dir>/approvals.json`（默认 `~/.pi/agent/approvals.json`）：

```json
{
  "version": 1,
  "default": "ask",
  "rules": [
    { "tool": "bash", "command": "\\brm\\s+-rf?\\b", "action": "deny", "reason": "recursive delete" },
    { "tool": "write|edit", "path": "**/.env*", "action": "deny", "reason": "secrets file" },
    { "tool": "bash", "command": "^\\s*git (status|diff|log)\\b", "action": "allow" },
    { "tool": "write|edit", "path": "src/**", "action": "allow" },
    { "tool": "read|grep|find|ls", "action": "allow" },
    { "tool": "mcp__github__*", "action": "ask" },
    { "tool": "bash", "action": "ask" }
  ]
}
```

规则字段：

| 字段 | 说明 |
| --- | --- |
| `tool` | 工具名，`*`/`?` glob，`\|` 表示或（也可用数组）；缺省匹配所有工具 |
| `command` | 正则，只对 `bash`/`powershell` 生效，匹配原始命令串 |
| `path` | glob（`*` 不跨目录，`**` 跨目录），同时匹配绝对路径与 cwd 相对路径 |
| `input` | 正则，匹配 `JSON.stringify(input)`，用于上面覆盖不到的参数 |
| `action` | `allow` 直接执行、`ask` 弹审批、`deny` 阻断 |
| `reason` | `deny` 时回给模型的原因 |

- **按文件顺序匹配，第一条命中生效**，所以 `deny` 写在前面。
- 规则都不命中时看 `default`；`default` 缺省时保持旧行为（`bash`/`write`/`edit`/`powershell` 询问，其余放行）。
- `"default": "deny"` 即白名单模式。
- 会话内选过 "Always allow this session" 的工具，判定为 `ask` 时不再询问；`deny` 始终生效。
- 文件按 mtime 缓存读取，改完即时生效，不用重启会话。
- JSON 或规则非法时整份文件忽略（不采信部分规则），退回“询问”并在会话诊断中标出原因。
- `--no-approvals` / `PI_ACP_APPROVALS=0` 整体关闭审批，策略文件被忽略。
- 插件不会写这个文件；"Always allow" 只存在于当前会话内存。

`ask` 工具让模型提问：带 `options` 时优先用 form elicitation 的单选，客户端不支持
时退回 `request_permission`（按钮即选项）；不带 `options` 时只能用 elicitation 的
自由文本，客户端不支持就直接返回说明，不会挂起等待。用户取消（关闭或拒绝）不是回答：
本轮直接以 `stopReason: "cancelled"` 结束，不再把结果交回模型让它继续猜或重问。

## 计划如何工作

Pi 核心没有内置计划状态。本插件注册一个 `plan` 工具，模型可以一次提交完整步骤列表和状态，
插件把状态持久化到 Pi 会话中。

工具默认注册，与客户端能力无关；客户端显式声明 `plan: false` 才关闭。ACP `plan` session
update 只在客户端声明 `plan` 能力时发送，避免不认识该更新的客户端报错后中断整条
`session/update` 通道。

## 限制

- 只实现 ACP 稳定版 v1；ACP v2 目前仍是 preview。
- 不支持音频 prompt（初始化时 `audio: false`）。
- 不声明 MCP SSE 传输（已由 MCP 规范废弃）；stdio 和 Streamable HTTP 可用。
- Pi 核心不创建 ACP 子会话，因此不发送 `subagent_update`。如果第三方 subagent
  扩展通过 Pi event bus 发出事件，它们会以 `_meta` 扩展事件转发，供客户端自行适配。
- 审批的 `readonly` 模式是工具级限制，不是操作系统沙箱；仍应只打开可信项目。

## 开发

```bash
npm install
npm run typecheck
npm run build
./install-dev.sh --help
```

调试时直接运行启动器：

```bash
./bin/pi-acp --version
./bin/pi-acp
```

`npm test` 会跑类型检查、格式检查和构建；CI 在 Linux 与 macOS 上做同样的事。

## 来源

ACP 引擎基于 Apache-2.0 的 [@openma/pi-acp](https://github.com/openma-ai/pi-acp)
适配，并改造成 Pi 适配器，增加计划、标准 systemPrompt、通知/压缩能力门控和独立的
`pi-acp` 启动器。见 `NOTICE` 和 `LICENSE`。

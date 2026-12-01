# pi-acp

[Pi](https://pi.dev) 插件，以 `pi acp` 在 stdio 上提供 **Agent Client Protocol**（ACP），
让编辑器和 ACP 客户端驱动 Pi coding agent。

这不是独立的 agent 进程：插件通过 Pi SDK 在当前 Pi 进程内创建会话，复用 Pi 配置目录下的
模型、凭据、会话、扩展、技能、Prompt 模板和 MCP 服务器。编辑器里创建的会话可以在终端用
`pi --resume` 继续，反之亦然。

[English](README.md)

## 安装

```bash
curl -fsSL https://raw.githubusercontent.com/wenzewoo/pi-acp/main/install.sh | sh
```

安装脚本会校验 Node 与 Pi、安装插件，并把一个很小的 `pi` 包装脚本放到 `PATH` 最前面：
`pi acp` 启动 ACP 服务端，其余 `pi` 调用原样转发给真正的 Pi 可执行文件。已存在的包装脚本
会被备份，`--uninstall` 会恢复。

其他安装方式：

```bash
# npm（只装插件）
npm install -g @wenzewoo/pi-acp

# Pi 包管理器
pi install npm:@wenzewoo/pi-acp
pi install git:github.com/wenzewoo/pi-acp@v0.1.0
```

只执行 `pi install` 会得到插件但不会有 `pi acp` 子命令：Pi 的扩展 API 不能注册 CLI 子命令，
子命令依赖包装脚本。已有安装想补包装脚本，运行 `install.sh --wrapper-only`。

插件放在 `~/.pi/agent/extensions/pi-acp` 时会被自动发现；换位置用 `install.sh --dir <path>`，
并把该路径加入 Pi 的 `extensions` 配置。

## 快速开始

```bash
pi                       # 执行一次 /login，或者：
pi acp --terminal-login  # 在终端里走 Pi 登录流程
```

然后在 ACP 客户端里注册。以 Zed（`settings.json`）为例：

```json
{
  "agent_servers": {
    "pi": {
      "type": "custom",
      "command": "pi",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

其他客户端使用同样的 command/args。工作目录由客户端的 `session/new` 或 `session/load`
的 `cwd` 决定，不使用启动进程时的目录。

## 为什么有一个启动器脚本

Pi 的扩展 API 可以注册工具、`/` 命令、CLI flag 和事件，但不能注册 CLI 子命令。因此插件
包含一个很小的启动器 `bin/pi-acp-launch.sh`：它让普通 `pi` 以 RPC 模式启动，只加载本插件，
插件在 Pi 进入 TUI 或 RPC 循环之前接管 stdio。

`acp` 就是这个启动器的别名。插件同时注册了 `--acp` flag，所以不用包装脚本也能启动同一服务端：

```bash
PI_ACP_SERVER=1 pi --mode rpc --no-session --no-extensions \
  -e ~/.pi/agent/extensions/pi-acp/src/extension.ts --acp
```

## 命令行

```bash
pi acp                     # 在 stdio 上启动 ACP 服务端
pi acp --help
pi acp --version
pi acp --terminal-login    # 打开 Pi 的登录流程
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

`PI_ACP_DEBUG=1` 会把详细诊断写到 stderr。stdout 始终只用于 ACP 协议。

## 支持的功能

- 初始化与能力协商，协议版本 1
- 认证：API key、OAuth、终端登录、gateway，`authenticate` / `logout`
- 会话：`session/new`、`session/load`、`session/resume`、`session/fork`、
  `session/list`、`session/delete`、`session/close`
- 完整的 prompt 生命周期、流式文本和思考、`session/cancel`
- 工具调用：ACP 类型、标题、文件 location、结构化 diff、图片结果、执行输出
- 客户端文件系统委托：`fs/read_text_file`、`fs/write_text_file`
- 客户端终端委托：`terminal/create`、`terminal/output`、`terminal/wait_for_exit`、
  `terminal/kill`、`terminal/release`
- 权限与 elicitation：`session/request_permission`、`elicitation/create`
  - 审批：默认在 `bash`/`write`/`edit`/`powershell` 执行前发 `session/request_permission`，
    客户端渲染成原生允许/拒绝；`--no-approvals` 或 `PI_ACP_APPROVALS=0` 关闭
  - `ask` 工具：模型可向用户提问，有选项走 elicitation 表单（客户端不支持则退到
    `request_permission`），无选项要求自由文本
- 会话配置：模型、thinking、自动压缩、审批策略
- 计划：`plan` 工具默认注册；ACP `plan` update 默认发送，被客户端拒绝后自动停发；
  `session/load` 会恢复计划
- 会话标题：首条用户消息自动命名（截断 60 字符）并发 `session_info_update`，同时写入
  Pi 会话名；`/name` 可覆盖，`session/load` 会重放标题
- 标准 ACP `systemPrompt`（`append` / `override`），同时兼容旧的 `_meta.systemPrompt`
- Slash commands：适配器内置命令、Prompt 模板、技能命令、扩展命令
- MCP：stdio 和 Streamable HTTP，客户端的 `mcpServers` 注册到 Pi 的 MCP 扩展
- 用量：每轮 `usage_update` 和 prompt 响应中的 usage
- 压缩、重试通知、session info、available commands、config option 更新
- 额外工作区根目录 `additionalDirectories`
- `_pi/*` 和 `_session/steering` 扩展方法

## 审批与提问

审批不依赖 Pi 内核：Pi 没有内置审批策略，`acp-approvals` 内联扩展在 `tool_call`
阶段按策略决定放行、询问还是拒绝，询问时用 `session/request_permission` 让客户端
弹原生按钮。选项为 "Allow once"、"Always allow this session"、"Reject"，后两者分别写入
会话级 allowlist 和阻断调用。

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
自由文本，客户端不支持就直接返回说明，不会挂起等待。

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
./install.sh --help
```

调试时直接运行独立入口：

```bash
PI_ACP_PI_PACKAGE_DIR="$HOME/.pi/agent/install/releases/$(cat "$HOME/.pi/agent/install/current-version")/node_modules/@earendil-works/pi-coding-agent" \
  node dist/bin.js
```

`npm test` 会跑类型检查、格式检查和构建；CI 在 Linux 与 macOS 上做同样的事。

## 来源

ACP 引擎基于 Apache-2.0 的 [@openma/pi-acp](https://github.com/openma-ai/pi-acp)
适配，并改造成 Pi 插件，增加计划、标准 systemPrompt、通知/压缩能力门控和
`pi acp` 集成。见 `NOTICE` 和 `LICENSE`。

# pi-acp

[Pi](https://pi.dev) 的独立适配器，以 `pi-acp` 命令在 stdio 上提供 **Agent Client
Protocol**（ACP），让编辑器和 ACP 客户端驱动 Pi coding agent。

它不是独立的 agent：从你已安装的 Pi 中加载 Pi SDK，复用其模型、凭据、会话、扩展、技能、Prompt
模板和 MCP 服务器。编辑器里创建的会话可以在终端用 `pi --resume` 继续，反之亦然。

[English](README.md)

<p align="center">
  <img src="docs/images/zed.webp" alt="在 Zed 中使用的 pi-acp" width="520">
</p>

Zed agent 面板里的会话：流式回复、计划、编辑 diff、审批和 `ask` 表单都原生渲染。

## 安装

**1. 安装 Pi**

```bash
curl -fsSL https://pi.dev/install.sh | sh
```

**2. 安装 pi-acp**

```bash
npm install -g @wenzewoo/pi-acp
```

需要 Node >= 22.19。包内不带第二份 Pi，它加载你已经在跑的那份；`--pi-package-dir`（或
`PI_ACP_PI_PACKAGE_DIR`）可指定其他安装位置。

**3. 在 Zed 中注册**

`~/.config/zed/settings.json`：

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

登录一次，然后在 agent 面板里选 **Pi Agent**：

```bash
pi-acp --terminal-login
```

其他 ACP 客户端用同一个条目。更新是 `npm install -g @wenzewoo/pi-acp@latest`，卸载是
`npm uninstall -g @wenzewoo/pi-acp`。

### Windows

```powershell
powershell -c "irm https://pi.dev/install.ps1 | iex"
npm install -g @wenzewoo/pi-acp
```

Zed 里用同样的 `Pi Agent` 条目。若从 `PATH` 里找不到 `pi-acp`，把 `command` 写成
`%APPDATA%\npm\pi-acp.cmd`。若用 WSL，改在 WSL 内安装，并把 `command` 设为 `wsl`、args 设为
`["-e", "pi-acp"]`。

## 功能

**会话** —— 新建、加载、恢复、分叉、列表、删除、关闭。文本和思考流式输出，`session/cancel`
可中断本轮。

**每轮统计** —— 每轮结束时追加一行斜体：`◷ 5m02s · ↯ 293tok/s · ⇡ 377k (377k cached) ⇣ 4.2k`。
用的是普通 Unicode 符号，不需要 Nerd Font。`⇡` 是本轮最后一次模型请求的 prompt，也就是本轮结束时的
上下文输入，括号内是其中的缓存 token；一轮里多次工具调用不再累加。`⇣` 是本轮生成的输出总量。
速度是输出 token 除以 assistant 消息的流式时间。计费总量、最后一次请求的缓存拆分、上下文窗口占用和
费用走 `_meta.pi`。

**工具调用** —— ACP 类型、标题、文件位置、结构化 diff、图片结果、执行输出。卡片标题会去掉开头
的 `cd <cwd> &&`，路径按会话相对显示，搜索类工具会标明覆盖的目录。

**审批** —— `bash`、`write`、`edit`、`powershell` 执行前通过 `session/request_permission`
询问，渲染成原生允许/拒绝按钮；`write`/`edit` 的提示里带着将要应用的 diff。规则写在
`approvals.json`，见[审批](#审批)。

**`ask` 工具** —— 模型可以向你提问。客户端支持 elicitation 时给单选表单加一个"自己填"输入框，
否则退化成按钮。直接关掉表单等于取消本轮，而不是交回一个模型能猜过去的结果。

**计划** —— `plan` 工具默认注册；客户端声明了该 capability 就发 ACP `plan` 更新，
`session/load` 会恢复清单。

**会话标题** —— 第一条用户消息立即给会话命名，第一轮结束后再用一次小补全改写成 3-6 词摘要。

**斜杠命令** —— 适配器自带的 `/status`、`/compact`、`/session`、`/export`、`/command`，加上你的
Prompt 模板、每个技能一条（`/skills:<name> [instructions]`）、每个 subagent 一条
（`/subagent:<name> <task>`）。命令菜单同时就是技能菜单。

**Subagent** —— `subagent` 工具在拥有独立上下文窗口、工具集和系统提示词的 agent 里跑任务，
`tasks: [...]` 可并行。声明了 `clientCapabilities.subagents` 的客户端（Zed 已支持）会把每个子
agent 显示成独立会话，带标题、状态和用量。Agent 是 `<agent dir>/agents/*.md` 和
`.pi/agents/*.md` 里的 markdown 文件。

**委托** —— 使用客户端的文件系统（`fs/read_text_file`、`fs/write_text_file`）和终端
（`terminal/create`、`output`、`wait_for_exit`、`kill`、`release`）。`--no-delegation` 全部走本地。

**MCP** —— stdio 和 Streamable HTTP；客户端传入的 `mcpServers` 会注册到 Pi 的 MCP 扩展。

**用量** —— 轮内和结束时的 `usage_update`，以及 prompt 响应里的用量。

**其他** —— 标准 ACP `systemPrompt`（`append` / `override`）、API key / OAuth / 终端登录 / 网关
四种认证、压缩与重试通知、`additionalDirectories` 追加工作区根目录、`_pi/*` 扩展方法。

## 命令行

```bash
pi-acp                     # 在 stdio 上提供 ACP
pi-acp --version
pi-acp --terminal-login    # Pi 登录流程
pi-acp --help
```

每个选项都有对应的环境变量：

| 选项 | 环境变量 | 含义 |
| --- | --- | --- |
| `--agent-dir <path>` | `PI_CODING_AGENT_DIR` | Pi 配置目录，默认 `~/.pi/agent` |
| `--model <provider/id>` | `PI_ACP_MODEL` | 新会话使用的模型 |
| `--pi-package-dir <path>` | `PI_ACP_PI_PACKAGE_DIR` | 要加载的 Pi 安装 |
| `--session-dir <path>` | `PI_ACP_SESSION_DIR` | 会话存储目录 |
| `--trust-projects` | `PI_ACP_TRUST_PROJECTS=1` | 加载项目 `.pi/` 资源 |
| `--no-delegation` | `PI_ACP_DELEGATION=0` | 不使用客户端的文件/终端能力 |
| `--no-subagents` | `PI_ACP_SUBAGENTS=0` | 不注册 `subagent` 工具 |
| `--no-approvals` | `PI_ACP_APPROVALS=0` | 关闭审批 |

`PI_ACP_DEBUG=1` 把详细诊断写到 stderr。stdout 只承载 ACP。

## 审批

会话配置项 `Approvals` 选模式：

| 模式 | 行为 |
| --- | --- |
| `Policy`（默认） | 按 `approvals.json` 判断 |
| `YOLO` | 全部直接执行，不询问也不拒绝 |
| `Read-only` | 拒绝 `bash`/`powershell`/`write`/`edit` 和 `mcp__*`，其余放行；`deny` 规则照旧生效 |

策略文件是 `<agent dir>/approvals.json`（默认 `~/.pi/agent/approvals.json`）。规则按文件顺序求值、
首个匹配生效，所以把 `deny` 写在前面：

```json
{
  "version": 1,
  "default": "ask",
  "rules": [
    { "tool": "bash", "command": "\\brm\\s+-rf?\\b", "action": "deny", "reason": "递归删除" },
    { "tool": "write|edit", "path": "**/.env*", "action": "deny", "reason": "密钥文件" },
    { "tool": "read|grep|find|ls", "action": "allow" },
    { "tool": "bash", "action": "ask" }
  ]
}
```

| 字段 | 含义 |
| --- | --- |
| `tool` | 工具名，支持 `*`/`?` 通配，`\|` 表示或；省略则匹配所有工具 |
| `command` | `bash`/`powershell` 的正则，匹配原始命令字符串 |
| `path` | 路径 glob（`*` 不跨目录，`**` 跨），匹配绝对路径和 cwd 相对路径 |
| `input` | 对 `JSON.stringify(input)` 匹配的正则 |
| `action` | `allow`、`ask`、`deny` |
| `reason` | `deny` 时回给模型的说明 |

改动按 mtime 缓存生效，不必重启会话。JSON 或规则非法时整份文件作废并退回询问。
`"default": "deny"` 即白名单模式。没有匹配又没有 `default` 时，`bash`/`write`/`edit`/`powershell`
询问、其余放行。

## 限制

- 只支持 ACP stable v1，ACP v2 仍是预览。
- 不支持音频 prompt。
- 不支持 MCP SSE 传输（规范已废弃），只有 stdio 和 Streamable HTTP。
- Pi core 不创建 ACP 子会话，所以不会发 `subagent_update`。通过 Pi 事件总线发布状态的第三方
  subagent 扩展会以 `_meta` 扩展事件转发。
- `Read-only` 是工具级限制，不是操作系统沙箱。只打开你信任的项目。

## 致谢

ACP 引擎改编自 Apache-2.0 许可的 [@openma/pi-acp](https://github.com/openma-ai/pi-acp)，详见
`NOTICE` 和 `LICENSE`。

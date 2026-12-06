# dsh-efm-integration

[English](README.md) | 简体中文

`dsh-efm-integration` 是一个 DeepSeek Harness（DSH）插件包，为同一个底层模型补上编码纪律、
技能路由以及归档会话维护能力。它不会替换模型、分叉 DSH，也不会修改上游的
DeepSeek Harness 代码。

## 增加了什么

| 模块 | 行为 |
| --- | --- |
| `prompt` | 在 system prompt 中加入"先行动"的编码契约。 |
| `skill-router` | 发布 `whenToUse` 路由提示，注入 `always-load` 或常驻技能正文，并对未变化的内容去重。 |
| `skill-guard` | 在所需技能加载完成之前拒绝被配置的工具。 |
| `command-guard` | 在执行前拒绝长时间前台 sleep 与文件系统根目录扫描。 |
| `bundled-skill` | 随包提供 `powershell-usage` 技能，无需复制到用户目录。 |
| `archive-cleaner` | 增加侧栏页面，可安全或强制删除归档根及其 subagent 子会话；live 会话在重启后完成删除。 |
| `lsp-servers` | 接管 DSH 的 LSP 栈，并提供无需重启即可启停语言服务器的侧栏页面。 |

所有宿主插件都由 `cordis.patch.yml` 挂载，`client.js` 提供 Web 侧栏页面。包内的
`dsh.bundle.patch` 与 `dsh.client` 字段告诉 DSH 如何加载这两半。

## 运行要求

- DSH `>=0.2.2-rc.5 <0.3.0`
- Node.js `>=24.9.0`
- 从源码构建时需要 pnpm `10.18.3`

## 安装

从 npm 安装已发布的包（无需本地构建）：

```sh
dsh plugin --profile web add dsh-efm-integration
```

`dsh plugin add` 底层运行的是 pnpm，因此会按 profile 所用 pnpm 的源解析。刚发布的版本可能
需要等待 npmmirror 镜像同步；可用 `pnpm view dsh-efm-integration version` 检查，或将 profile
临时指向官方源。

从本地检出目录安装：

```sh
dsh plugin --profile web add /absolute/path/to/dsh-efm-integration
```

从 Git 仓库安装：

```sh
dsh plugin --profile web add github:eyeofflame/dsh-efm-integration
```

从源码检出目录安装时可能执行包自身的 `prepare` 脚本，它会用 TypeScript 构建 `lib/`。
在允许包执行构建脚本之前请先审阅源码。

重启 DSH，然后检查合成后的 profile：

```sh
dsh --profile web --dump-config
```

profile 中应包含 `dsh-efm-integration-client-anchor` 行，以及 `cordis.patch.yml` 里的
其它 `dsh-efm-integration-*` 插件行。

## 系统提示词

默认情况下，`prompt` 模块会在 DSH 组装的 system prompt 之后追加一节——编码 agent 执行契约。如果想
改为发送你自己的完整 system prompt，请在该插件行上设置 `prompt`（内联文本）或 `promptFile`
（UTF-8 文件路径）中的**恰好一个**：

```yaml
- id: dsh-efm-integration-prompt
  name: 'dsh-efm-integration/prompt'
  config:
    promptFile: 'D:/prompts/system.md'
```

配置后，这段文本会**替换掉所有 system prompt 小节**：DSH 的第一方指引、harness 身份开场白，以及
本包的执行契约全部不再发送。以下三项刻意不受影响：

- **工具 schema** 仍会正常组装并发送，模型依旧拥有工具。
- **运行时上下文**（例如当前目录快照）以 user 角色上下文的形式投递，不属于被替换的文本。
- **文本不做插值。** `{{…}}` 保持字面量，因此提示词里即使写了模板语法示例也不会导致组装失败。

同时设置两个键、`prompt` 为空、`promptFile` 不存在或文件为空，都会在插件加载时失败。来自其他插件的
小节（技能、MCP 说明、LSP 指引等）同样会被丢弃，因此替换后的提示词需要自行承担模型仍需的指引。

### 自定义提示词侧边栏与纯净模式

**系统提示词** 侧边栏页面可以在运行时保存替换文本。它写入
`$DSH_HOME/plugins/dsh-efm-integration/system-prompt.json`，从下一个模型步骤开始生效，无需重启
DSH。**恢复默认**会删除该文件并恢复本包的执行契约。文本上限为 128 KiB（UTF-8）。

页面还提供 **agent 预设**选择器。保存的文本可以只针对某个 DSH 预设（`standard`、`minimal` 等），
也可以选择 **全部预设**（保持原有的全局行为）。只有使用该预设的会话会收到替换文本和纯净模式的
效果；其他预设保留各自的提示词、运行时上下文、工具和插件注入。选择器只列出 DSH 当前声明的可用
预设，故障预设会被隐藏。若已保存的目标预设后来消失，页面会提示它已失效，而不会悄悄变成全局生效。
旧版单段提示词会自动迁移为「全部预设」。

保存提示词后，目标会话进入**纯净模式**：

- 该文本成为唯一发送给模型的 system prompt；harness 身份、技能路由、MCP 说明、工具指引以及其他
  插件的小节全部不发送。
- 这些会话中 `skill-router` 停止注入 user 角色消息。
- 运行时上下文快照被整体剥离——包括普通抑制拦不住的各类必需上下文（工作目录快照、subagent 身份，
  以及其他插件注册的必需条目）；time-context 插件每一步追加的时间戳消息也会从进入消息中过滤掉。
  已经保留过快照的会话，在纯净模式开始生效时会记录一条「运行时上下文：无」的提醒；已提交进历史的
  快照不会被改写。
- persona 本身是完整提示词的预设（例如内置的 `minimal`）同样会被覆盖：该 persona 段会在会话
  作用域内被遮蔽，保存的替换文本仍是唯一的 system prompt。
- 使用目标预设的 agent 的工具会被拒绝（选择「全部预设」时则对所有 agent 生效），因此模型看不到
  工具 schema，也无法执行工具。

配置优先：如果插件行设置了 `prompt`/`promptFile`，页面只读，配置替换仍保持原有的全局语义（工具和
运行时上下文仍然存在）。管理路由要求 owner 身份、同源请求，以及
`x-dsh-efm-integration-confirm: SYSTEM_PROMPT_CHANGE` 请求头。

纯净模式有三点限制：DSH 会把提示词变更记录为 Session 里的 `system/message` 事件；直接在 agent
自身作用域注册的工具不受全局拒绝影响，因此无法保证绝对零工具；已进行中的步骤可能已经解析过工具集。
不要在保存的文本里写入密钥——它是模型可见内容且会进入日志。

## 技能路由

DSH 自带的技能目录只暴露技能的 `name` 与 `description`。本包额外注入了包含
`whenToUse` 的路由补充信息，它通常比短描述更具体。

用 frontmatter 让某个技能在整个会话中保持生效：

```yaml
metadata:
  always-load: true
```

或显式配置常驻技能：

```yaml
- id: dsh-efm-integration-skill-router
  config:
    residentSkills:
      - engineer-style
      - project-conventions
    maxTriggerChars: 500
```

常驻内容与路由补充信息都会按摘要与会话可见历史比对去重，因此未变化的指令不会在下一
步被重复注入。

## 内置 PowerShell 技能

`powershell-usage` 位于包内的 `skills/powershell-usage/`，包含语法与版本差异参考。它被
标记为 `always-load`，因此在第一次工具决策之前就已完成注入。

## 技能门禁

`skill-guard` 在 `tools/pre-execute` 处校验前置条件。默认配置要求在使用 `pwsh` 工具之前
先加载 `powershell-usage`：

```yaml
requiredSkillsByTool:
  pwsh:
    - powershell-usage
```

被拒绝的调用会收到确切的技能名，并必须在加载后重试。成功的 `skill` 调用、用户显式调用
技能、常驻技能注入，或恢复的历史会话中匹配的事件，都能满足门禁要求。可以在同一个配置
键下追加更多"工具/技能"组合。

## 修复旧版本写入的会话

更早的版本曾包含 `execution-budget` 与 `reasoning-budget` 两个模块，二者已在 0.4.0 中移除。
其中推理模块曾写入 `dsh-efm-integration/reasoning-replay` 事件，而 DSH 只接受其静态事件
目录中的类型；仓库外的事件若没有 `ignorable: true`，会让会话在重启后无法加载。

如果 DSH 报告该事件"未被标记为可忽略"，请先停止 DSH，然后针对受影响的会话文件或整个
sessions 目录运行修复脚本：

```powershell
node scripts/repair-reasoning-replay.mjs "$env:USERPROFILE\.dsh\sessions" --dry-run
node scripts/repair-reasoning-replay.mjs "$env:USERPROFILE\.dsh\sessions"
```

该脚本为遗留的推理回放事件补上 `ignorable: true`，创建带时间戳的 `.bak-*` 备份，并且不会
重编号事件。当 `DSH_HOME` 被自定义时，请改用 `$DSH_HOME/sessions` 路径。

## 命令门禁

`command-guard` 会在执行前拒绝前台 shell 调用中等待时长达到 `maxSleepSeconds` 的
`sleep`/`Start-Sleep`，以及扫描文件系统根目录的行为。标记了 `run_in_background: true` 的调用
默认允许。

```yaml
- id: dsh-efm-integration-command-guard
  config:
    maxSleepSeconds: 30
    denyRootScans: true
    allowBackground: true
    extraDenyPatterns: []
```

拒绝理由会给出受支持的替代做法：用 `job_output` 读取的后台任务、显式的 `timeoutMs`，或
更窄的路径。

## 清空归档会话

Web 侧栏包含 **清空全部存档会话**。它按归档根分组显示会话及其 subagent 子会话。普通 fork
是独立会话，不会被算进某个根的删除组。

页面提供两个操作：

- **永久删除可删除的会话**：请求头为
  `x-dsh-efm-integration-confirm: DELETE_ALL_ARCHIVED`。只删除没有 live Agent、也没有
  运行中的 turn、subagent、后台任务或计划的组。一个忙碌组不会阻塞其他组。
- **强制删除全部存档会话**：请求头为
  `x-dsh-efm-integration-confirm: FORCE_DELETE_ARCHIVED`。先对所有未阻止的组请求停止；
  静默下来的组立即删除。仍有 live Agent 的组会排入
  `$DSH_HOME/plugins/dsh-efm-integration/pending-deletions.json`，在下次启动 DSH、Agent
  及其写句柄释放后完成删除。

删除内容包括：

- 归档根及其 subagent 子会话的 JSONL 会话日志目录；
- 这些会话的 Workspace 记账；
- 它们在全局归档集合中的条目。

两种操作都需要 DSH 认证和同源 POST；强制删除不要求 owner principal。两种操作都会拒绝非
JSONL 持久化、未知会话根，或目录名与 Session id 的 DSH 路径编码不一致的路径；强制删除不会
绕过这些检查。Workspace 源码文件与共享附件会被保留。安全删除成功后页面会重新
加载；如果强制删除有排队中的 live 会话，页面会显示需要重启 DSH。

路由默认使用 `dshHomePath('sessions')`；JSONL 后端使用其他根目录时可通过插件配置覆盖：

```yaml
- id: dsh-efm-integration-archive-cleaner
  name: 'dsh-efm-integration/archive-cleaner'
  config:
    sessionsRoot: 'D:/dsh-home/sessions'
    forceStopTimeoutMs: 5000
```

## 语言服务器（LSP）

DSH 自带 LSP 栈（`@deepseek-ai/dsh-lsp`、`@deepseek-ai/dsh-lsp-stdio`、
`@deepseek-ai/dsh-tool-lsp`），但默认一个都不挂载：部署方必须自己提供语言服务器并配置。
本包接管了这套栈。`lsp-servers` 模块会挂载 `ctx.lsp` 能力层、每个已启用服务器对应的 stdio
provider，以及面向模型的 `lsp` 工具。

能力层只提供四个只读操作：`goToDefinition`、`findReferences`、`goToImplementation`、`hover`。
DSH 刻意不包含诊断、符号列表、重命名与格式化，本包也不额外提供。正确性校验请直接跑编译器。

### 侧栏页面

Web 侧栏包含 **语言服务器**。它列出每个内置预设、是否在本机找到了可执行文件、将使用哪条
启动命令行，并允许你启停任意预设。改动会写入
`$DSH_HOME/plugins/dsh-efm-integration/lsp-servers.json`，并在后续查询中立即生效，无需重启
DSH。

| 预设 | 扩展名 | 安装方式 |
| --- | --- | --- |
| `typescript` | `.ts .tsx .mts .cts .js .jsx .mjs .cjs` | `npm install -g typescript-language-server typescript` |
| `python` | `.py .pyi` | `pip install pyright`、`npm install -g pyright` 或 `pip install python-lsp-server` |
| `cpp` | `.c .h .cpp .cc .cxx .hpp .hh .hxx` | 把 `clangd` 放进 `PATH` |
| `java` | `.java` | Eclipse JDT LS（设置 `JDTLS_HOME`，必要时 `JAVA_HOME`），或把 `jdtls` 放进 `PATH` |
| `rust` | `.rs` | `rustup component add rust-analyzer` |
| `go` | `.go` | `go install golang.org/x/tools/gopls@latest` |

默认没有任何预设被启用。语言服务器进程会在 DSH 退出时被回收；页面只给出重启提示而不会
强杀进程，因为进程池归 `dsh-lsp-stdio` 所有，硬杀会让它们继续存活。

### 配置

```yaml
- id: dsh-efm-integration-lsp-servers
  config:
    # 存储中尚无对应条目时，启动即启用的预设。
    presets: []
    # `lazy` 在首个 provider 就绪前不把 lsp 工具放进模型工具表；`always` 常驻挂载。
    toolMount: lazy
    # 拒绝侧栏提交任意可执行文件。
    allowCustomServers: false
    # 固定启动命令行，而不是探测 PATH。
    launchOverrides:
      typescript:
        command: node
        args: ['C:/Users/you/AppData/Roaming/npm/node_modules/typescript-language-server/lib/cli.mjs', '--stdio']
    tool:
      maxLocations: 100
      maxResultChars: 16000
      timeoutMs: 60000
```

### 安全边界

管理路由要求 DSH 认证、**owner** 身份（API token 会被拒绝）、同源请求，以及请求头
`x-dsh-efm-integration-confirm: LSP_SERVER_CHANGE`。

语言服务器以所挂载执行世界的文件与进程权限运行，因此除非在插件配置中打开
`allowCustomServers`，页面不能提交自定义命令行。即便打开，指向 shell 或脚本宿主
（`cmd`、`powershell`、`pwsh`、`sh`、`bash`、`wscript`、`mshta`、`rundll32`）、包含 shell
元字符、或跨多行的条目同样会被拒绝。预设条目永远不能携带 command：它只能引用内置预设 id。

### Windows 说明

harness 启动子进程时不经过 shell，因此无法直接启动 npm 生成的 `.cmd`/`.ps1` 垫片，PATH
查找也只接受 `.exe`/`.com`。基于此，预设会读取已安装 package 自身的 `package.json#bin`
找到 JavaScript 入口，并用 harness 自身的 Node 可执行文件运行它；搜索范围包括每个 PATH
目录，以及 `bin` 目录同级的 `lib/node_modules`。当服务器不在这些位置时，请使用
`launchOverrides` 显式指定。

## MCP 工具加载

DSH 的 MCP 客户端支持按需加载工具，但本包不会改写不属于自己的 MCP server 行。要减少 MCP
占用的上下文，请在每个体积大或使用频率低的 server 上设置 `toolLoading: on-demand`：

```yaml
- id: mcp
  config:
    servers:
      github:
        transport: stdio
        command: npx
        args: ['-y', '@modelcontextprotocol/server-github']
        toolLoading: on-demand
```

未被显式覆盖的已有条目保持 DSH 默认行为。凭据请放在 DSH 的凭据提供器里，不要放进本包或
本包的文件中。

## 开发

```powershell
pnpm install            # 会执行 prepare 并构建 lib/
pnpm run build          # src/ -> lib/
```

`lib/` 是生成产物且不提交。`client.js` 手工维护。打包前请先构建，再检查 tarball：

```powershell
pnpm pack --pack-destination .pack
tar -tzf .pack/dsh-efm-integration-<version>.tgz
```

包内应包含 `lib/`、`client.js`、`cordis.patch.yml`、`skills/`、`scripts/`、`README.md`、
`README.zh.md` 与 `package.json`。

## 许可证

MIT

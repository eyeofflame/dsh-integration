# dsh-efm-integration

[English](README.md) | 简体中文

`dsh-efm-integration` 是一个 DeepSeek Harness（DSH）插件包，为同一个底层模型补上编码纪律、
技能路由、执行上限以及归档会话维护能力。它不会替换模型、分叉 DSH，也不会修改上游的
DeepSeek Harness 代码。

## 增加了什么

| 模块 | 行为 |
| --- | --- |
| `prompt` | 在 system prompt 中加入"先行动"的编码契约。 |
| `skill-router` | 发布 `whenToUse` 路由提示，注入 `always-load` 或常驻技能正文，并对未变化的内容去重。 |
| `skill-guard` | 在所需技能加载完成之前拒绝被配置的工具。 |
| `verification` | 当一轮改动文件却没有执行可识别的验证命令时，发出一次纠正提示。 |
| `execution-budget` | 对单个 agent 轮次施加软/硬步数与时间上限。 |
| `reasoning-budget` | 取消失控的推理流，并在累计推理过大时给出告警。 |
| `command-guard` | 在执行前拒绝长时间前台 sleep 与文件系统根目录扫描。 |
| `bundled-skill` | 随包提供 `powershell-usage` 技能，无需复制到用户目录。 |
| `archive-cleaner` | 增加一个可永久删除归档会话及其子会话的侧栏页面。 |
| `lsp-servers` | 接管 DSH 的 LSP 栈，并提供无需重启即可启停语言服务器的侧栏页面。 |

所有宿主插件都由 `cordis.patch.yml` 挂载，`client.js` 提供 Web 侧栏页面。包内的
`dsh.bundle.patch` 与 `dsh.client` 字段告诉 DSH 如何加载这两半。

## 运行要求

- DSH `>=0.2.2-rc.5 <0.3.0`
- Node.js `>=24.9.0`
- 从源码构建时需要 pnpm `10.18.3`

## 安装

从本地检出目录安装：

```sh
dsh plugin --profile web add /absolute/path/to/dsh-efm-integration
```

从 Git 仓库安装：

```sh
dsh plugin --profile web add github:<owner>/dsh-efm-integration
```

从源码检出目录安装时可能执行包自身的 `prepare` 脚本，它会用 TypeScript 构建 `lib/`。
在允许包执行构建脚本之前请先审阅源码。

重启 DSH，然后检查合成后的 profile：

```sh
dsh --profile web --dump-config
```

profile 中应包含 `dsh-efm-integration-client-anchor` 行，以及 `cordis.patch.yml` 里的
其它 `dsh-efm-integration-*` 插件行。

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

## 验证门

该门禁会识别成功的 `write`、`edit`、`apply_patch` 与 `str_replace_editor` 调用。如果一轮
在产生改动后停止，却没有执行可识别的成功验证命令，它会发出一次纠正提示。

默认命令模式覆盖 npm/pnpm/yarn/bun 的 `test`、`typecheck`、`lint`、`build`，以及 pytest、
vitest、jest、Cargo test、Go test、.NET test、Maven test 与 Gradle test。项目自定义命令可以
覆盖该模式：

```yaml
- id: dsh-efm-integration-verification
  config:
    mutationTools:
      - write
      - edit
      - apply_patch
    verificationCommandPattern: '(?:^|\s)(?:just\s+test|make\s+check)\b'
    maxRemindersPerTurn: 1
```

该提醒只是建议，默认每轮最多触发一次续跑。

## 执行预算

`execution-budget` 只在步边界上约束单轮，因此不会打断正在运行的工具。软上限追加一条收敛
消息；最后一步会自我声明；硬上限拒绝下一步。

```yaml
- id: dsh-efm-integration-execution-budget
  config:
    softStepLimit: 25
    hardStepLimit: 50
    softTurnMinutes: 10
    hardTurnMinutes: 25
```

把 `softStepLimit` 或 `softTurnMinutes` 设为 `0` 可以只保留硬上限。`hardStepLimit` 必须大于
`softStepLimit`，`hardTurnMinutes` 必须大于 `softTurnMinutes`（软值为 `0` 时除外）。非法取值
会在插件加载时直接失败。

DSH 会在 `agent/pre-step` 之前取走该步的 inbox 批次，并且拒绝时不再归还，因此当硬停会丢弃
待处理输入时，本模块改为放行**恰好一步**：该步收到"最后一步"指令，操作者的消息得以送达，
随后一步被拒绝。被拒那一步已经取走的输入会被放回 inbox，作为下一轮的开头，而不是消失。
之后轮次以 `blocked` 结束，用户需要重新发消息继续。

耗时来自单调时钟，因此系统时间调整不会影响预算。时间上限同样只在步边界判定：一个很长的
工具调用可以跑过 `hardTurnMinutes`，它结束后下一步才会被拒绝。

## 推理预算

`reasoning-budget` 监听 assistant 流。如果一次模型尝试产生超过 `maxStepReasoningChars` 的
推理内容，该尝试会被取消。如果累计推理历史超过 `maxSessionReasoningChars`，插件每轮追加
一条建议，且只有在总量再增长阈值的二十分之一时才会重复。

```yaml
- id: dsh-efm-integration-reasoning-budget
  config:
    maxStepReasoningChars: 32000
    maxSessionReasoningChars: 80000
```

把任一字符上限设为 `0` 即可关闭对应检查。该插件从不改变所选模型或推理强度。

上限统计的是字符而非 token，因此中文会话到达上限时的 token 成本与英文不同。会话级建议
累加持久化的 `reasoning` 块；如果某个 provider 适配器会丢弃 thinking 内容，该建议会变得
不可靠。

DSH 没有"单次尝试级"的中止 API，所以该上限会以 `hook` 原因取消整个进行中的轮次：被中断的
推理会以 interrupted 形式落盘，未完成的工具调用被丢弃而不是留下无结果调用，队列中的工作
因为保留了 inbox 而存活。该上限同样作用于子 agent 轮次（它们共享此进程），目前没有按
agent 豁免的机制。

该插件不会改写历史推理内容。DSH 的持久化读取路径只接受其静态目录中的事件类型；仓库外的
新事件类型若没有 `ignorable: true`，会让会话在重启后无法加载。早期版本可能写入过
`dsh-efm-integration/reasoning-replay` 事件。当前版本不再写入，并在加载时拒绝已被移除的
`historyReplay` / `historyKeepRecent` 选项。

### 修复早期版本写入的会话

如果 DSH 报告某个会话包含 `dsh-efm-integration/reasoning-replay` 且提示该事件"未被标记为
可忽略"，说明该会话由早期版本写入。请先停止 DSH，然后针对受影响的会话文件或整个 sessions
目录运行修复脚本：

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

Web 侧栏包含 **清空全部存档会话**。它会统计归档根会话及其全部子会话。删除需要浏览器
确认，以及服务端要求的请求头
`x-dsh-efm-integration-confirm: DELETE_ALL_ARCHIVED`。

删除内容包括：

- 归档根及其子会话的 JSONL 会话日志目录；
- 这些会话的 Workspace 记账；
- 它们在全局归档集合中的条目。

只要批次中有任一目标是运行中的会话、仍有可用 Agent 的会话、非 JSONL 持久化，或存储路径
不符合每会话 `session-*` 目录约定，整个操作就会被拒绝。Workspace 源码文件与共享附件会被
保留。成功后页面会重新加载，使侧栏反映新的会话目录。

## 语言服务器（LSP）

DSH 自带 LSP 栈（`@deepseek-ai/dsh-lsp`、`@deepseek-ai/dsh-lsp-stdio`、
`@deepseek-ai/dsh-tool-lsp`），但默认一个都不挂载：部署方必须自己提供语言服务器并配置。
本包接管了这套栈。`lsp-servers` 模块会挂载 `ctx.lsp` 能力层、每个已启用服务器对应的 stdio
provider，以及面向模型的 `lsp` 工具。

能力层只提供四个只读操作：`goToDefinition`、`findReferences`、`goToImplementation`、`hover`。
DSH 刻意不包含诊断、符号列表、重命名与格式化，本包也不额外提供。要做正确性校验请使用
`verification`（或直接跑编译器）。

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
pnpm test               # 全部测试
pnpm run typecheck      # 覆盖 src/ 与 tests/
pnpm run build          # src/ -> lib/
```

只跑一个测试文件：

```powershell
pnpm exec vitest run tests/skill-guard.test.ts
```

`lib/` 是生成产物且不提交。`client.js` 手工维护，客户端测试会直接在 VM 中执行它。打包前
请先构建，再检查 tarball：

```powershell
pnpm pack --pack-destination .pack
tar -tzf .pack/dsh-efm-integration-<version>.tgz
```

包内应包含 `lib/`、`client.js`、`cordis.patch.yml`、`skills/`、`scripts/`、`README.md`、
`README.zh.md` 与 `package.json`。

## 许可证

MIT

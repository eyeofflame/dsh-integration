# AGENTS.md

本文件适用于 `dsh-efm-integration` 仓库的整个目录树。开始操作前先阅读本文件；
若当前目录链上还有上级 `AGENTS.md`，其规则同样适用。

## 项目目标

`dsh-efm-integration` 是一个 DeepSeek Harness（DSH）Web 插件组合包。它不替换
模型、不 fork DSH，也不修改上游 DSH 源码，只通过 DSH 提供的插件和 Client
扩展点补强以下能力：

- 编码行为与验证纪律；
- Skill 触发路由和常驻 Skill；
- 工具执行前的 Skill 强制守卫；
- 内置 PowerShell Skill；
- 编辑后的 Verification Gate；
- 单轮执行预算（Execution Budget）；
- 单步推理预算（Reasoning Budget）；
- 阻塞命令守卫（Command Guard）；
- LSP 语言服务器的可视化管理与动态 provider；
- 归档 Session 的永久清理界面。

优先实现窄、可验证、可卸载的插件扩展。不要用全局 monkey patch、隐藏的
`window`/`globalThis` 单例或对 DSH 内部私有状态的直接修改来绕过扩展点。

## 执行预算与防过度思考

DSH 在 high effort 下会把 reasoning 回灌到后续请求。本仓库默认启用
`execution-budget`、`reasoning-budget` 和 `command-guard`，目标是让代理在
证据足够时停止，而不是无限自证。

- 单轮软预算 25 步 / 10 分钟，硬预算 50 步 / 25 分钟；到软限先收敛并总结，
  到硬限拒绝下一步。
- 单步 reasoning 超过 32k 字符会被中止。
- 会话 reasoning 超过 80k 字符时，最近 2 条 assistant 之外的 reasoning 会被
  替换为占位符；设置 `historyReplay: off` 可停止产生新的投影事件。
- `historyReplay: omit` 写入持久 Session 事件；使用过该事件的 Session 需要本
  插件注册的 projection 才能继续派生历史，卸载插件前必须确认这些 Session 不再
  需要恢复。
- 不自动修改模型或 reasoning effort；推理档位始终由用户选择。
- 简单任务直接动手，不要先写多阶段计划；证据足够立即停止。
- 同一命令失败最多重试 2 次；不要重复验证已经通过的检查。
- 长命令使用 `run_in_background` 或明确的 `timeoutMs`；不要用 `sleep` 等待。
- 不要扫描文件系统根目录；先缩小到仓库或子目录。
- 修改这些阈值或规则时，同步更新测试、README 和本文件。

## 硬性前置条件：先准备 DSH 源码

在准备或编写任何会实际影响插件运行行为的代码之前，必须先确认仓库根目录存在
`.dsh_src/`，并让其中的 DSH 源码与本仓库依赖版本一致。代码包括但不限于
`src/`、`client.js`、`cordis.patch.yml`、运行时相关的 `package.json` 字段、
内置 Skill 和插件配置。

- 如果 `.dsh_src/` 不存在，先完成下文的源码 clone，再编辑运行时代码。
- 不得只依赖 `node_modules/@deepseek-ai/dsh` 中的发布包推断 DSH 行为。
- 完整测试必须由 `.dsh_src/` 中的 DSH 源码执行，不得用根目录的
  `pnpm exec dsh` 代替。
- `.dsh_src/` 是本地只读上游参考。不要为了通过本插件测试而修改上游源码。
- 如果确实需要研究上游变更，应使用单独分支或临时 worktree，并遵守
  `.dsh_src/AGENTS.md` 及其子目录规则。
- 升级 DSH 依赖时，同时更新 `package.json` 中相关版本、锁文件、本文固定的
  DSH 标签和提交，并重新执行源码 DSH 集成验证。

当前基准：

```text
DSH repository: https://github.com/deepseek-ai/deepseek-harness.git
Tag:            dsh-v0.2.3-alpha.2
Commit:         4b399c39a6d1479cd84ca591b4d7c88e24d38a96
```

文档-only 修改可以暂时不启动源码 DSH，但不得把文档验证描述成运行时验证。

## 干净 clone 的初始状态

从 GitHub clone 后只会得到 Git 跟踪的文件。以下内容默认不存在，不能假设它们
已经可用：

| 路径 | 来源 | 是否应提交 |
|---|---|---|
| `node_modules/` | `pnpm install --ignore-scripts` | 否 |
| `lib/` | `pnpm run build` | 否 |
| `.pack/` | `pnpm pack --pack-destination .pack` | 否 |
| `.dsh_src/` | clone 指定标签的官方 DSH 源码 | 否 |
| `.pnpm-home/`、`.pnpm-store/`、`.pnpm-cache/` | pnpm 本地环境与缓存 | 否 |
| `.npm-cache/` | npm/pnpm 下载缓存 | 否 |
| `.test-tmp/` | 测试临时目录 | 否 |
| `.dsh-test-home/` | 隔离的 DSH 测试 HOME | 否 |
| `.corepack/` | Corepack 本地缓存 | 否 |

`client.js`、`src/`、`tests/`、`skills/`、`cordis.patch.yml`、
`package.json`、`pnpm-lock.yaml`、README 和文档会随 clone 出现。`lib/` 不是
源码入口，不能手工修改。

## 首次初始化

所有依赖、缓存、临时数据和测试 HOME 保持在仓库内，不写入用户的真实
`~/.dsh`、全局 pnpm store 或项目源码。

PowerShell 初始化顺序如下。先创建 `.test-tmp`，再设置 `TEMP`/`TMP`；否则某些
pnpm 启动路径会因为目标临时目录尚不存在而失败。

```powershell
$repoRoot = (Get-Location).Path
$env:PNPM_HOME = Join-Path $repoRoot '.pnpm-home'
$env:PNPM_STORE_DIR = Join-Path $repoRoot '.pnpm-store'
$env:PNPM_CACHE_DIR = Join-Path $repoRoot '.pnpm-cache'
$env:npm_config_cache = Join-Path $repoRoot '.npm-cache'
$env:TEMP = Join-Path $repoRoot '.test-tmp'
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null

pnpm install --ignore-scripts
```

不要让 `prepare` 在未经审查时自动执行。首次验证至少运行：

```powershell
pnpm test
pnpm run typecheck
pnpm run build
```

若 `pnpm install` 在 Windows 上因符号链接出现 `EBUSY`，先原样重试，让 pnpm
复用已下载内容。不要通过删除全局缓存、修改系统权限或手工编辑
`node_modules` 来绕过。若普通安装错误地认为依赖完整但实际缺少锁文件中的包，
可以使用 `pnpm install --force --ignore-scripts` 从锁文件重建，并在完成后重新
执行全部验证。

## 获取固定版本的 DSH 源码

```powershell
git clone --depth 1 --branch dsh-v0.2.3-alpha.2 `
  https://github.com/deepseek-ai/deepseek-harness.git .dsh_src
git -C .dsh_src rev-parse HEAD
git -C .dsh_src describe --tags --exact-match
```

需要确认输出分别为本文记录的提交和标签。`.dsh_src/` 已被 `.gitignore` 忽略，
不得加入本包 tarball，也不得提交。

安装源码 DSH 依赖时，使用 `.dsh_src/package.json` 声明的包管理器版本，并遵循
其 Node 引擎要求。不要用本仓库的 pnpm 版本强行改写上游锁文件。

```powershell
$repoRoot = (Get-Location).Path
$env:PNPM_HOME = Join-Path $repoRoot '.pnpm-home'
$env:PNPM_STORE_DIR = Join-Path $repoRoot '.pnpm-store'
$env:PNPM_CACHE_DIR = Join-Path $repoRoot '.pnpm-cache'
$env:npm_config_cache = Join-Path $repoRoot '.npm-cache'
$env:TEMP = Join-Path $repoRoot '.test-tmp'
$env:TMP = $env:TEMP
$env:COREPACK_HOME = Join-Path $repoRoot '.corepack'

Push-Location (Join-Path $repoRoot '.dsh_src')
try {
  corepack pnpm install --frozen-lockfile
}
finally {
  Pop-Location
}
```

如果上游依赖安装失败，先报告具体失败阶段；此时不能把基于发布包 `dsh` 的结果
描述为“源码 DSH 全量测试通过”。

## 仓库结构

```text
src/
  index.ts              DSH 裸包根入口；负责挂载浏览器端
  prompt/               编码提示契约
  skill-router/         Skill 路由增强
  skill-guard/          tools/pre-execute 强制守卫
  verification/         编辑后的验证提示
  execution-budget/     单轮步数与墙钟预算
  reasoning-budget/     单步 reasoning 中止与会话提醒
  command-guard/        tools/pre-execute 阻塞命令守卫
  lsp-servers/          侧栏 LSP 服务器管理与动态 provider
  bundled-skill/        内置 Skill 注册
  archive-cleaner/      归档 Session 检查、删除和 HTTP 路由
client.js               DSH Module Loader 浏览器端
cordis.patch.yml        DSH profile 插件行
skills/                 随包发布的 Skill
tests/                  单元、端点、配置和客户端契约测试
```

Host 代码使用 TypeScript 构建到 `lib/`。`client.js` 是手工维护的浏览器入口，
不由 `tsc` 生成；修改后必须检查其语法、模块注册和源码 DSH 中的实际 boot 图。

## 插件 ID 与加载契约

以下规则属于插件能否生效的硬约束：

1. npm 包名、Client Loader ID 和根插件裸包名必须保持为
   `dsh-efm-integration`。
2. 所有 Cordis 行 ID 使用 `dsh-efm-integration-*` 前缀；Host 子插件模块名使用
   `dsh-efm-integration/<subpath>`。
3. `package.json#dsh.client` 必须与 `exports["./client"]` 成对存在。
4. DSH 只把浏览器端挂到裸包名对应的 Loader 行。`cordis.patch.yml` 必须保留：

   ```yaml
   - id: dsh-efm-integration-client-anchor
     name: 'dsh-efm-integration'
   ```

   删除该行后，子路径插件仍可能加载，但侧栏按钮和其他 Client 贡献不会出现。
5. 不要让 Host 子路径行承担浏览器挂载职责。
6. `client.js` 必须调用 `window.__ModuleLoader__.load({ id, factory })`，Loader
   ID 与裸包名一致，并且只能 `require` DSH 提供的平台模块。
7. Client 贡献必须同时更新浏览器入口、所需注入声明、自动测试和源码 DSH boot
   验证。
8. 所有 Cordis 注册必须通过 `ctx.effect()`、`ctx.on()` 或注册返回的 disposer
   管理生命周期；禁止模块级副作用。

修改 ID、路由、确认头、Context `source.kind`、模型可见标签或 Provider 名称时，
必须同步检查 Host、Client、测试、README、设计文档和打包结果。旧 ID 不得在运行
时代码中残留。

## Host/Client 边界

- Host 负责认证后的 HTTP 路由、Session/Workspace 服务访问和持久化操作。
- Client 只负责界面、用户确认和调用 Host 路由，不直接操作文件系统。
- 浏览器端不得导入 Node.js 模块。
- 新 Host 服务依赖必须在 `inject` 中实际声明；不要假设未注入的
  `ctx.<service>` 一定存在。
- Client slot 注册必须等待 slot 声明出现；使用 `ctx.slots.inject(...)`，不要
  假定插件 apply 顺序。
- 同一个事实只在 Host 或 Client 的一侧拥有权威来源，另一侧通过明确接口读取。

## 模型可见行为

Prompt、Skill 名称和描述、工具错误、确认文案及验证提醒都属于模型或用户可见
输入。修改时必须增加或更新行为测试。

- Skill Guard 必须在 `tools/pre-execute` 实际拒绝调用，不能只靠提示词提醒。
- Skill Router 的常驻信息应短、明确、可触发；不要把完整 Skill body 复制进
  常驻路由表。
- 内置 Skill 必须放在 `skills/` 并包含在 `package.json#files` 中。
- Verification Gate 是提醒机制，不得伪造验证结果，不得把未执行的测试或构建
  写成通过。
- 无法执行验证时必须明确写出原因和剩余未验证项。
- Execution Budget 必须在 `agent/pre-step` 到达硬限时实际拒绝下一步，不能只
  靠提示词；软限提示每轮最多一次。
- Reasoning Budget 必须在 `agent/assistant-stream` 实际取消超限的模型尝试；
  不得自动修改用户选择的模型或 reasoning effort。
- Reasoning Budget 的历史投影必须保留消息身份、block 顺序、tool call 和
  tool result；不得删除消息，并且必须去掉与改写文本不再匹配的 replay
  signature。
- Command Guard 必须在 `tools/pre-execute` 拒绝阻塞命令，并在拒绝原因中给出
  `run_in_background`、`timeoutMs` 或缩小路径的可行替代。
- 挂载 `dsh-tool-lsp` 后，`lsp` 工具和它的系统提示会进入模型上下文；没有
  匹配 provider 时必须以 `LSP_UNAVAILABLE` 失败，不能伪造导航结果。
- MCP 优化默认只写文档或给出显式配置示例；未经用户要求，不自动改写真实
  profile、凭据或 MCP 配置。

## LSP 服务器管理的安全边界

LSP 页面会让 DSH 启动用户指定的可执行文件，属于代码执行能力。任何修改都必须
维持以下不变量：

- `GET /plugins/dsh-efm-integration/lsp-servers` 只读；`POST` 必须要求 owner
  权限、同源请求和 `x-dsh-efm-integration-confirm: LSP_SERVER_CHANGE`。
- 浏览器在添加和删除前都必须显示“命令会以 DSH 进程权限执行”的确认。
- 命令通过 `dsh-lsp-stdio` 直接 spawn，不经过 shell；不要接受或转发用户凭据、
  `DSH_*` 环境变量或 secret。
- 配置持久化在 `$DSH_HOME/plugins/dsh-efm-integration/lsp-servers.json`，写入
  权限为 0600；不要在 UI 或错误信息中回显完整敏感路径。
- 每个服务器挂载一个独立 `dsh-lsp-stdio` 子插件；删除时必须 dispose 对应
  provider，不得清空其他 provider。
- 同一扩展名只能由一个服务器声明；冲突必须在保存前拒绝。
- 不得自动安装语言服务器，也不得在测试中启动真实语言服务器进程。
- 测试必须覆盖配置校验、扩展名冲突、持久化往返，以及源码 DSH 中的
  add/list/remove 动态 provider 行为。

## 归档 Session 清理的安全边界

这是不可恢复功能，任何修改都必须维持以下不变量：

- `GET /plugins/dsh-efm-integration/archived-sessions` 只读，返回目标数、归档根数
  和阻断原因。
- `POST` 必须要求 DSH 认证、同源请求和明确的确认头。
- 浏览器必须无条件显示“删除后无法恢复”的二次确认。
- 任一目标 Session 正在运行、仍有可用 Agent、使用非 JSONL 持久化或路径不
  符合 DSH Session 目录约定时，整批拒绝。
- 删除范围仅限 JSONL Session 目录、对应 Workspace accounting 和归档集合。
- 必须保留 Workspace 源文件、共享附件以及不属于目标的 Session。
- 不得在用户真实 DSH profile 上执行破坏性 POST 测试。
- 真实 profile 的只读检查必须明确标明；未经用户明确授权，不得删除真实会话。

测试必须覆盖成功删除、活动 Session 阻断、不支持的持久化阻断、不安全路径
阻断、端点确认和未归档 Session 保留。

## 修改流程

1. 阅读相关 Host 源码、`client.js`、测试和 README。
2. 对实际生效的功能代码，先确认 `.dsh_src` 存在且版本正确。
3. 在 `.dsh_src` 中检查对应扩展点、类型和生命周期语义。
4. 先写失败测试，确认失败原因，再做最小实现。
5. 同步更新模型可见文案、README、JSDoc 和配置示例。
6. 从窄测试逐步升级到完整验证；不要用源码字符串搜索代替运行行为。

修复 bug 时不得先改实现再补测试。窄范围迭代可以运行：

```powershell
pnpm exec vitest run tests/<name>.test.ts
```

`package.json#scripts.test` 和 `vitest.config.ts` 必须保留 `.dsh_src`、
`.test-tmp`、`.pnpm-*`、`.npm-cache` 与 `.pack` 排除项，避免本项目的
`pnpm test` 递归运行完整上游测试套件或依赖/打包临时副本。

## 完整测试

完整测试分为本包验证和源码 DSH 集成验证，两者都通过才算完成。

### 本包验证

```powershell
pnpm test
pnpm run typecheck
pnpm run build
```

改动 Client、Loader、配置或发布入口时，还必须：

```powershell
New-Item -ItemType Directory -Force -Path '.pack' | Out-Null
pnpm pack --pack-destination .pack
Get-FileHash -Algorithm SHA256 .pack/dsh-efm-integration-<version>.tgz
```

检查 tarball 至少包含：

- `client.js`
- `cordis.patch.yml`
- `lib/`
- `skills/`
- `README.md`
- `package.json`

### 源码 DSH 集成验证

完整测试必须使用 `.dsh_src` 中的源码 CLI。先建立隔离 `DSH_HOME`，绝不使用
用户真实 profile：

```powershell
$repoRoot = (Get-Location).Path
$env:DSH_HOME = Join-Path $repoRoot '.dsh-test-home'
$env:PNPM_HOME = Join-Path $repoRoot '.pnpm-home'
$env:PNPM_STORE_DIR = Join-Path $repoRoot '.pnpm-store'
$env:PNPM_CACHE_DIR = Join-Path $repoRoot '.pnpm-cache'
$env:npm_config_cache = Join-Path $repoRoot '.npm-cache'
$env:TEMP = Join-Path $repoRoot '.test-tmp'
$env:TMP = $env:TEMP
$env:COREPACK_HOME = Join-Path $repoRoot '.corepack'

Push-Location (Join-Path $repoRoot '.dsh_src')
try {
  corepack pnpm dsh plugin --profile web add $repoRoot
  corepack pnpm dsh --profile web --dump-config
  corepack pnpm dsh web
}
finally {
  Pop-Location
}
```

`dsh web` 会持续运行。启动后从终端输出的 URL 获取 HTML，确认 boot 图包含
`dsh-efm-integration/client.js`，并请求该 Client URL 确认响应成功。然后验证：

- `--dump-config` 中存在根 Loader 行和全部 `dsh-efm-integration-*` 子插件行。
- 侧栏出现清理入口。
- API 的加载、空状态、阻断原因、按钮禁用和错误展示可见。
- 二次确认存在，且不实际删除真实数据。
- 端点认证、同源检查、确认头和 Session 安全阻断仍有效。

如果源码 DSH 无法安装、无法启动或无法加载插件，必须把它报告为阻塞项。不得用
根目录发布包 `dsh` 或仅通过单元测试来替代源码 DSH 全量验证。

## 干净 clone 验证

在提交对外可安装版本前，使用当前 Git 跟踪内容创建隔离 clone，确认没有依赖
`.dsh_src`、`node_modules`、`lib` 或 `.pack` 中的未跟踪文件：

```powershell
$repoRoot = (Get-Location).Path
New-Item -ItemType Directory -Force (Join-Path $repoRoot '.test-tmp') | Out-Null
$cleanClone = Join-Path $repoRoot '.test-tmp\clean-clone'
git clone --no-hardlinks $repoRoot $cleanClone
```

在 clone 中重新执行初始化、测试、类型检查、构建和打包。若未提交的改动也需要
验证，应先提交到临时分支或用 `git archive` 生成完整快照，不能把工作树中的
ignored 文件复制进去冒充干净 clone。

## Windows 与故障处理

- PowerShell 任务先检查 `$PSVersionTable.PSVersion` 和 `PSEdition`。
- 默认按 Windows PowerShell 5.1 兼容语法编写；只有任务明确依赖 PowerShell 7+
  时才使用 Core 语法。
- pnpm 符号链接出现短暂 `EBUSY` 时先从锁文件重试，不要盲目删除整个工作区。
- 缺少锁文件中的间接依赖时，先检查安装是否被中断；必要时使用
  `pnpm install --force --ignore-scripts` 重建依赖目录。
- 清理隔离 profile 前确认目标是仓库内绝对路径。不要删除 `.git`、工作树根目录
  或用户真实 DSH HOME。
- 如果 Git 仅报告 CRLF/LF 噪声，先用
  `git diff --ignore-space-at-eol` 确认内容，再用 `git add --renormalize`
  规范化暂存区。不要把整仓库换行变化带进提交。

## 代码与文档风格

- ESM、TypeScript `strict`、`NodeNext` 和 `exactOptionalPropertyTypes` 保持启用。
- 不新增 `any`、无依据的 `as unknown` 或静默 `catch`。
- 对磁盘、HTTP、工具参数和持久化数据做运行时校验；同进程类型化边界交给
  TypeScript。
- 对外函数和复杂分支保持简洁 JSDoc，说明行为、失败和所有权，不复述代码。
- 代码注释使用英文并保持局部；README 默认英文，必要的用户说明可以双语。
- 错误信息必须具体、可操作，并避免泄露凭据或完整敏感路径。
- 行为变化必须在同一提交中更新 README、JSDoc 和测试。

## Git、发布与完成标准

- 开始和结束都运行 `git status --short`，区分自己的改动与已有用户改动。
- 不回滚无关文件，不使用 `git reset --hard` 或强制覆盖用户修改。
- 提交信息使用 Conventional Commit，例如
  `refactor: rename plugin to dsh-efm-integration`。
- `lib/`、`.pack/`、`.dsh_src/`、测试 HOME、依赖和缓存不手工提交。
- 未经用户明确要求，不推送、不创建 PR、不修改真实 DSH profile。
- 发布补丁版时同步更新版本、README、锁文件、tarball 和 SHA-256。
- 用户要求推送时，推送前确认远端没有新提交；推送后核对本地 `HEAD` 与
  `origin/main` 完全一致。

完成交付前逐项确认：

- [ ] 实际代码修改开始前 `.dsh_src` 已存在并固定在正确标签。
- [ ] 相关失败测试先出现，修复后通过。
- [ ] Execution、Reasoning、Command Guard 的阻断行为和模型可见文案都有测试
      覆盖，且没有自动修改 reasoning effort。
- [ ] LSP 页面的配置校验、扩展名冲突、持久化和动态 provider add/remove 都已
      验证，且没有自动安装或启动真实语言服务器。
- [ ] `pnpm test`、`pnpm run typecheck` 和 `pnpm run build` 全部通过。
- [ ] 源码 DSH 的 `--dump-config`、Web boot、Client URL 和 UI 行为已验证。
- [ ] tarball 内容和 SHA-256 已检查。
- [ ] 工作树没有非预期换行噪声、依赖目录或测试产物。
- [ ] 未修改真实 DSH profile，未删除用户 Session、附件或工作区文件。

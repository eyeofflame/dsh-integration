# AGENTS.md

本文件适用于 `dsh-efm-integration` 仓库。开始修改前先阅读本文件；若当前目录链上还有上级 `AGENTS.md`，其规则同样适用。

## 项目目标

`dsh-efm-integration` 是一个 DeepSeek Harness（DSH）Web 插件组合包，用于在不替换模型、不 fork DSH 的前提下补强以下能力：

- 编码行为与验证纪律；
- Skill 触发路由和常驻 Skill；
- 工具执行前的 Skill 强制守卫；
- 内置 PowerShell Skill；
- Verification Gate；
- 归档 Session 的永久清理界面。

优先做窄而可验证的插件扩展。不要通过修改上游 DSH 源码、全局 monkey patch 或隐藏的 `window`/`globalThis` 单例来实现功能。

## 权威来源

- `package.json`、`cordis.patch.yml`、`src/`、`client.js` 和 `tests/` 是当前实现。
- `README.md` 是面向使用者的公开行为说明。
- `.dsh_src/` 是可选的 DSH 官方源码只读参考，固定到与当前依赖一致的
  `dsh-v0.2.3-alpha.2` 标签和提交
  `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`。该目录只用于查上游实现、
  接口契约和运行隔离集成验证，不属于本插件仓库的发布源码。
## 仓库结构

```text
src/
  index.ts              DSH 裸包根入口；负责挂载浏览器端
  prompt/               编码提示契约
  skill-router/         Skill 路由增强
  skill-guard/          tools/pre-execute 强制守卫
  verification/         编辑后的验证提示
  bundled-skill/        内置 Skill 注册
  archive-cleaner/      归档 Session 检查、删除和 HTTP 路由
client.js               DSH Module Loader 浏览器端
cordis.patch.yml        DSH profile 插件行
skills/                 随包发布的 Skill
tests/                  单元、端点、配置和客户端契约测试
```

Host 代码使用 TypeScript 构建到 `lib/`。`client.js` 是手工维护的浏览器入口，不经 `tsc` 生成；修改后必须检查其语法、模块注册和实际 DSH boot 图。

## DSH 加载契约

以下规则属于插件能否生效的硬约束：

1. 函数式 Host 插件必须命名导出 `name`、`apply`，按需导出 `inject` 和 `Config`；不要同时添加默认导出。
2. `package.json#dsh.client` 必须与 `exports["./client"]` 成对存在。
3. DSH 只把浏览器端挂到 Loader 中“裸包名”那一行。根入口继续导出 `lib/index.js`，`cordis.patch.yml` 必须保留：

   ```yaml
   - id: dsh-efm-integration-client-anchor
     name: 'dsh-efm-integration'
   ```

   删除该根行后，子路径插件仍可能工作，但侧栏按钮和其他 Client 贡献不会出现在页面中。
4. 各 Host 子插件继续使用 `dsh-efm-integration/<subpath>` 行；不要让子路径行承担浏览器挂载职责。
5. `client.js` 必须调用 `window.__ModuleLoader__.load({ id, factory })`，包 ID 与裸包名一致，并且只 `require` DSH 提供的平台模块。
6. 新增 Client 贡献时，同时更新浏览器入口、所需注入提示、自动测试和真实 boot 验证。
7. 所有 Cordis 注册都必须通过 `ctx.effect()`、`ctx.on()` 或相应注册返回的 disposer 管理生命周期；禁止模块级副作用。

## Host/Client 边界

- Host 负责认证后的 HTTP 路由、Session/Workspace 服务访问和持久化操作。
- Client 只负责界面、用户确认和调用 Host 路由，不直接操作文件系统。
- 浏览器端不得导入 Node.js 模块。
- 新 Host 服务依赖必须是实际注入；不要通过未声明的 `ctx.<service>` 假设服务存在。
- Client 的 slot 注册应等待 slot 声明出现；使用 `ctx.slots.inject(...)`，不要假定 apply 顺序。

## 插件的模型可见行为

- Prompt、Skill 名称/描述、工具错误和验证提醒都属于模型可见输入。修改时必须增加或更新行为测试。
- Skill Guard 必须在工具执行点拒绝调用，而不是只在提示词中建议模型先加载 Skill。
- Skill Router 的增强信息应短、明确、可触发；不要复制整段 Skill body 到常驻路由表。
- 内置 Skill 必须放在 `skills/` 并包含在 `package.json#files` 中。
- Verification Gate 是提醒机制，不得伪造验证结果，也不要把未执行的命令写成通过。
- MCP 优化默认只写文档或给出显式配置示例；未经用户要求，不自动改写其真实 profile、凭据或 MCP 配置。

## 归档 Session 清理的安全边界

这是不可恢复功能，修改时必须维持以下不变量：

- `GET /plugins/dsh-efm-integration/archived-sessions` 只读，返回目标数、归档根数和阻断原因。
- `POST` 必须要求 DSH 认证、同源请求和明确的确认头；修改端点时不要弱化这些检查。
- 浏览器必须无条件显示“删除后无法恢复”的二次确认。
- 只要任一目标 Session 正在运行、仍有可用 Agent、使用非 JSONL 持久化或路径不符合 DSH Session 目录约定，就整批拒绝。
- 删除范围仅限 JSONL Session 目录、对应 Workspace accounting 和归档集合。
- 必须保留 Workspace 源文件、共享附件以及不属于目标的 Session。
- 不能在用户真实 DSH profile 上执行破坏性 POST 测试。使用仓库内隔离的 `DSH_HOME` 和生成数据。
- 真实 profile 的只读检查必须明确标明；未经用户明确授权，不得删除真实会话。

相关测试必须覆盖成功删除、活动 Session 阻断、不支持的持久化阻断、不安全路径阻断、端点确认和未归档 Session 保留。

## 开发环境

- Node.js `>=22.13`，DSH `>=0.2.3-alpha.2 <0.3.0`。
- 使用 `pnpm`；仓库声明 `packageManager: pnpm@10.18.3`。
- ESM、`strict`、`NodeNext` 和 `exactOptionalPropertyTypes` 始终启用。
- PowerShell 任务先检查 `PSVersion` 和 `PSEdition`；除非明确依赖 PowerShell 7，脚本按 Windows PowerShell 5.1 语法编写。
- 依赖、缓存、临时数据和测试 HOME 保持在仓库内，不要默认写入 `C:\Users\<user>\.dsh` 或其他用户目录。
- 不提交密钥、token、凭据、Session 日志或本地 profile。

需要本地 DSH 源码时，在仓库根目录执行：

```powershell
git clone --depth 1 --branch dsh-v0.2.3-alpha.2 `
  https://github.com/deepseek-ai/deepseek-harness.git .dsh_src
```

`.dsh_src/` 必须保持忽略且不进入本包 tarball，也不手工提交。默认不要修改
上游源码；如确需验证上游变更，使用独立分支或临时 worktree，并在完成后清理。
`.dsh_src/` 中存在自己的 `AGENTS.md` 时，在进入该目录工作前必须同时阅读其规则。
仓库测试命令必须继续排除 `.dsh_src/`，避免本项目的 `pnpm test` 意外运行完整
上游测试套件。

推荐环境：

```powershell
$env:PNPM_HOME = Join-Path (Get-Location) '.pnpm-home'
$env:PNPM_STORE_DIR = Join-Path (Get-Location) '.pnpm-store'
$env:PNPM_CACHE_DIR = Join-Path (Get-Location) '.pnpm-cache'
$env:npm_config_cache = Join-Path (Get-Location) '.npm-cache'
$env:TEMP = Join-Path (Get-Location) '.test-tmp'
$env:TMP = $env:TEMP
```

## 开发命令

```powershell
pnpm install --ignore-scripts
pnpm test
pnpm run typecheck
pnpm run build
pnpm pack --pack-destination .pack
```

修复 bug 时先写失败测试并确认失败原因，再做最小实现。窄范围迭代可先运行单个测试文件：

```powershell
pnpm exec vitest run tests/<name>.test.ts
```

交付前至少运行完整 `pnpm test`、`pnpm run typecheck` 和 `pnpm run build`。

## 验证要求

- Host 行为：测试真实依赖边界、状态变化和失败路径，不仅断言 mock 被调用。
- Client 配置：`tests/client-anchor.test.ts` 必须通过，确保根导出和裸包 Loader 行同时存在。
- `client.js`：至少验证其可被 Module Loader 解析，并注册预期的 `main`/`sidebar.panellist` 贡献。
- 真实 DSH 验证：检查 `dsh --dump-config`，启动隔离 Web profile，确认 HTML boot 图包含 `dsh-efm-integration/client.js`，并确认该 URL 返回成功。
- UI 行为：确认加载、空状态、禁用条件、阻断原因、二次确认和错误展示。
- 发布包：检查 tarball 包含 `client.js`、`cordis.patch.yml`、`lib/` 和 `skills/`，并记录 SHA-256。
- 不要用源码字符串搜索代替运行时验证；配置关键字串测试仅用于守护 DSH 明确的加载契约。

## 代码与文档风格

- 对外函数和复杂分支保持简洁 JSDoc，说明行为、失败和所有权，不复述代码。
- 代码注释使用英文并保持局部；README 默认使用英文，必要的用户说明可以 bilingual。
- TypeScript 不应新增 `any` 或无依据的 `as unknown`。
- 对磁盘、HTTP、工具参数和持久化数据做运行时校验；对同进程类型化边界依赖 TypeScript。
- 错误信息必须具体、可操作，并避免泄露凭据或完整敏感路径。
- 行为变化应同 commit 更新 README、JSDoc 和测试。

## Git 与发布

- 使用 `git status` 区分自己的改动和已有用户改动，不回滚无关文件。
- 提交信息使用清晰的 Conventional Commit 风格，例如 `fix: load sidebar client from bundle root`。
- 发布补丁版时同步更新 `package.json` 版本、README 行为说明、tarball 和哈希。
- `lib/`、`.pack/`、测试 HOME 与缓存不手工提交。
- 推送前确认工作树只剩预期改动，并在推送后核对 `HEAD` 与 `origin/main` 一致。

## 用户目录约束

- 默认只在仓库内开发、构建、安装隔离测试 profile 和保存测试输出。
- 安装到真实 DSH profile 属于显式集成操作，只在用户要求时执行，并只修改该 profile 所需的包清单。
- 不修改用户的 `.agents`、Workspace 源文件、Session 日志或附件，除非任务明确要求且操作范围经过确认。
- 删除测试数据前解析并验证绝对路径；优先移动或移入回收站，保留恢复机会。

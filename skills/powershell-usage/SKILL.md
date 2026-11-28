---
name: powershell-usage
description: 在运行 PowerShell 命令或编写 PowerShell 脚本前使用。先检查 PSVersion 与 PSEdition，默认按 Windows PowerShell 5.1 (Desktop) 语法编写，并覆盖变量、运算符、管道、对象、引号、控制流、函数与 splatting 等语法。仅当任务明确需要 PowerShell 7+ 特性时才使用 Core 语法。
whenToUse: 在准备运行 pwsh/PowerShell、列出项目文件、执行 Git/Gradle/构建命令，或用户明确要求 pwsh 时使用；先加载本技能再调用 pwsh。
metadata:
  always-load: true
---

# PowerShell 使用规范

本技能用于任何要执行 PowerShell 命令、写 `.ps1` 脚本，或解释/修正 PowerShell 代码的任务。它约束的是「用哪个版本、按什么语法写」，不适用于纯 Bash/cmd 或其他 shell 的任务。

## 执行前必做：先检查版本

运行任何 PowerShell 命令前，先检测目标版本，不要想当然。检测命令：

```powershell
$PSVersionTable.PSVersion   # 如 5.1.19041.6456 或 7.6.10
$PSVersionTable.PSEdition   # Desktop = Windows PowerShell 5.1；Core = PowerShell 6+
```

判断规则：

- `PSEdition` 为 `Desktop`，或主版本为 5 → Windows PowerShell 5.1。
- `PSEdition` 为 `Core`，或主版本 ≥ 6 → PowerShell 7+（Core）。

注意：`powershell` 这个命令在部分环境可能被重定向到 pwsh（本机就如此：`powershell` 实际是 7.6.10）。要明确指定版本，直接调用可执行文件：

- `powershell.exe` → Windows PowerShell 5.1 (Desktop)
- `pwsh.exe` → PowerShell 7+ (Core)

在 Windows 上需要 5.1 行为时，用 `powershell.exe -NoProfile -Command "..."`。

## 默认使用 Windows PowerShell 5.1 语法

除非满足下面的例外条件，一律按 5.1（Desktop）的语法和可用命令来写，确保产出的命令/脚本能在 5.1 上直接运行。

避免使用仅 PowerShell 6/7+ 才有的特性：

- 三元运算符 `?:`、null 合并 `??` / `??=`、null 条件 `?.` / `?[]`
- 管道链运算符 `&&` / `||`
- `ForEach-Object -Parallel`
- 字符范围 `'a'..'z'`（5.1 只支持整数范围，字符范围从 6.0 开始）
- `clean` 块（7.3+）
- 把管道符 `|` 放在行首的续行写法（7+ 才支持；5.1 要求 `|` 在行尾）

对应的 5.1 兼容写法：

- 用 `if/else` 代替 `?:`；用 `if ($null -eq $x) {...}` 代替 `??`
- 用 `if ($?) {...}` 或分步执行代替 `&&` / `||`
- 用普通 `ForEach-Object` 代替 `-Parallel`

只有满足以下任一条件时，才可以使用 7+ 语法，并在回复中说明偏离 5.1 的原因：

1. 用户明确要求 PowerShell 7+ / pwsh；
2. 任务确实依赖某个 7+ 独有特性，且已确认在 pwsh 中运行；
3. 目标环境只有 pwsh（如 Linux/macOS）。

## 需要语法或差异细节时

- 常用语法（变量、运算符、管道、对象、引号、控制流、函数、splatting）：读 [references/syntax.md](references/syntax.md)。
- 5.1 与 7+ 的详细差异、编码差异与兼容性检查：读 [references/edition-differences.md](references/edition-differences.md)。

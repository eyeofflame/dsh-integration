# Windows PowerShell 5.1 与 PowerShell 7+ 差异

本文件用于在「默认 5.1」和「何时允许 7+」之间做判断。核心结论：**5.1（Desktop）运行在 .NET Framework，7+（Core）运行在 .NET (.NET Core)，语言本身大体一致，差异主要在语法糖、cmdlet 参数、模块兼容和默认编码。**

## 版本判定

```powershell
$PSVersionTable.PSVersion   # 主版本 5 => 5.1；≥6 => 7+
$PSVersionTable.PSEdition   # Desktop => 5.1；Core => 6+
```

可执行文件：`powershell.exe` = 5.1 (Desktop)，`pwsh.exe` = 7+ (Core)。Linux/macOS 只有 pwsh。

## 仅 7+ 可用的语法（5.1 必须避免）

| 特性 | 说明 | 5.1 替代写法 |
| --- | --- | --- |
| 三元 `? :` | 7.0+ | `if/else` |
| null 合并 `??`、`??=` | 7.0+ | `if ($null -eq $x) { $x = $default }` |
| null 条件 `?.`、`?[]` | 7.1+ | 先判空再访问成员 |
| 管道链 `&&`、`\|\|` | 7.0+ | `if ($?) { ... }` 或分步执行 |
| `ForEach-Object -Parallel` | 7.0+ | 普通 `ForEach-Object` / 工作流 / `Start-Job` |
| 字符范围 `'a'..'z'` | 6.0+ | 整数范围或枚举数组 |
| 管道续行把 `\|` 放行首 | 7.0+ | `\|` 放行尾续行 |
| `clean` 函数块 | 7.3+ | 用 `try/finally` |
| 尾部 `&` 后台运算符 | 7.0+ | `Start-Job` |
| `$PSStyle` | 7.2+ | 无（不用 ANSI 着色） |

## 常用 cmdlet / 参数差异

- `Invoke-WebRequest` / `Invoke-RestMethod`：5.1 默认走 IE 引擎，需 `-UseBasicParsing` 才能稳定使用；7+ 无此问题。
- `ConvertFrom-Json`：6+ 才支持 `-AsHashtable`；`ConvertTo-Json` 的 `-Depth` 默认值与行为有差异。
- 字节读写：5.1 用 `-Encoding Byte`；7+ 移除该值，改用 `-AsByteStream`（如 `Get-Content` / `Set-Content`）。
- `Out-File` / `>` 重定向默认编码：5.1 是 UTF-16LE；6+ 是 UTF-8（无 BOM）。写脚本文件时优先显式 `-Encoding UTF8`。
- `Get-WinEvent`、`Get-EventLog` 等 Windows 专属 cmdlet 只在 Windows 的 5.1 和 7+ 有，但依赖的模块可能只在 5.1 提供。
- `Import-Module` 对 Windows 自带模块（`%windir%\System32\WindowsPowerShell\v1.0\Modules`）会做版本兼容检查；不兼容时 7+ 会报错，可 `-SkipEditionCheck`（但不保证运行正常）。

## 模块与 .NET API 兼容

- 版本决定 .NET 运行时：5.1 用 .NET Framework，7+ 用 .NET。依赖 .NET Framework 专属 API 的脚本/模块在 7+ 可能不可用，反之亦然。
- 模块清单可用 `CompatiblePSEditions = @('Desktop','Core')` 声明兼容版本；对自带模块，6.1+ 会据此过滤 `Get-Module -ListAvailable` 和 `Import-Module`。
- 静态检查：PSScriptAnalyzer 的 `PSUseCompatibleCommands`、`PSUseCompatibleTypes` 规则可检测脚本里用了不兼容的命令或类型。

## 选择版本的建议

- 默认按 5.1 写，能覆盖最多 Windows 环境。
- 若用户明确要 pwsh / 跨平台 / 7+ 特性，或脚本只在 Linux/macOS 运行，改用 7+ 并在回复中说明。
- 不确定时，先用 5.1 兼容写法；需要 7+ 特性时再升级，不要无谓引入 7+ 语法。

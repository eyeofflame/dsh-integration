# PowerShell 常用语法（默认 5.1）

本文总结自 Microsoft Learn 官方文档（about_* 主题）与 PowerShell 常识，作为写命令和脚本时的语法参考。所有示例都兼容 Windows PowerShell 5.1，除非单独标注。

## 1. 命令与参数

- cmdlet 用「动词-名词」命名，参数用 `-Name` 形式：`Get-Process -Name notepad`。
- 参数值含空格时必须加引号：`Write-Output "hello world"`。
- 每个命令可通过管道把对象交给下一个命令，而不是把文本交给下一个命令。

## 2. 变量与类型

- 变量以 `$` 开头，大小写不敏感，无需声明即可赋值，默认值为 `$null`。

```powershell
$a = 1
$text = "hello"
$items = Get-ChildItem C:\Windows
```

- 变量是弱类型的，一个变量可先后存放不同类型；可以用类型属性限制类型。

```powershell
[int]$n = 8        # 只能存整数，可自动转换
[string]$s = "hi"  # 只能存字符串
[datetime]$d = "2024-01-02"
```

- 多重赋值：`$a = $b = $c = 0`；或 `$i, $j = 10, "red"`。
- 特殊字符变量名用 `{}`：`${save-items} = "a"`；环境变量用 `$env:Name`。
- 删除变量：`Remove-Variable Name` 或 `Remove-Item Variable:\Name`；清空用 `Clear-Variable` 或赋值 `$null`。
- 查看类型与成员：`$a.GetType()`、`$a | Get-Member`。
- 常用自动变量：`$_` / `$PSItem`（当前管道对象）、`$args`（未声明参数数组）、`$PSVersionTable`、`$PROFILE`、`$PSCmdlet`、`$LASTEXITCODE`、`$?`（上一条命令是否成功）。

## 3. 字符串与引号

- 单引号是字面字符串，不做任何替换：

```powershell
'The value is $a'   # 输出 The value is $a
```

- 双引号是可展开字符串，`$变量` 和 `$(表达式)` 会被求值：

```powershell
$a = 5
"value is $a"              # value is 5
"sum is $(2 + 3)"          # sum is 5
"version $($PSVersionTable.PSVersion)"
```

- 双引号内基本变量引用可直接展开；带索引或成员访问的引用要用 `$(...)` 包起来。
- 在双引号内用反引号 `` ` `` 转义：`` "cost is `$5" `` 输出 `cost is $5`。
- 转义字符（仅双引号内有效）：`` `n `` 换行、`` `t `` 制表、`` `" `` 双引号、`` `` `` 反引号本身。
- 引号套用：单引号内可含双引号，双引号内可含单引号；要包含同种引号需双写或转义。

```powershell
"say 'hi'"      # say 'hi'
'say "hi"'      # say "hi"
"say ""hi"""    # say "hi"
'don''t'        # don't
```

- 跨多行的 here-string（`@"` ... `"@` 或 `@'` ... `'@`），用于大段文本、HTML/XML；双引号版会展开变量，单引号版不展开。

## 4. 运算符

### 算术与赋值

```powershell
1 + 2 - 3 * 4 / 5 % 2     # + - * / % 取模
$a += 1                    # 赋值运算符 = += -= *= /= %=
$a++, $a--                 # 自增自减
```

- `+` 对数组/字符串有拼接语义，`*` 可重复：`"ab" * 3` → `ababab`。

### 比较与逻辑

比较运算符是单词形式（`-` 开头），大小写不敏感；加 `c` 前缀可大小写敏感（如 `-ceq`）。

```powershell
-eq -ne -gt -lt -ge -le            # 等于/不等于/大于/小于/大于等于/小于等于
-like -notlike                     # 通配符匹配（* ?）
-match -notmatch                   # 正则匹配
-replace                           # 正则替换
-contains -notcontains -in -notin  # 包含/属于
-is -isnot -as                     # 类型判断/转换
-and -or -xor -not !               # 逻辑
```

```powershell
if ($age -ge 18 -and $age -lt 60) { "adult" }
"Name*" -like "Name123"          # True
"abc" -replace "b", "X"          # aXc
1,2,3 -contains 2                # True
2 -in 1,2,3                      # True
```

### 重定向

- `>` `>>` 重定向成功流，`2>` `2>>` 错误流，`2>&1` 合并错误到成功流，`*>` 全部流（3.0+）。
- 注意 5.1 中 `>` 与 `Out-File` 默认 UTF-16LE，7+ 默认 UTF-8（见 edition-differences）。

### 拆分/连接与格式化

```powershell
"a,b,c" -split ","       # a b c
"a","b","c" -join "-"    # a-b-c
"{0} {1,-10} {2:N2}" -f 1, "hi", 3.14159   # 复合格式化
```

### 特殊运算符

- `()` 分组，且能把命令输出嵌入表达式：`(Get-Process).Count`。
- `$()` 子表达式，把结果嵌入字符串或表达式；`@()` 数组子表达式，始终返回数组。
- `@{}` 哈希表字面量。
- `&` 调用运算符：执行存为字符串/脚本块的命令；`& ".\script name.ps1"`。
- `.` 点源运算符：在当前作用域运行脚本，`. .\sample.ps1`（点后要有空格）。
- `[ ]` 索引（数组从 0 开始，支持负数），`[type]` 类型转换，`::` 静态成员访问。
- `,` 逗号创建数组；`..` 范围运算符（仅整数，如 `1..10`）。
- `|` 管道。

## 5. 数组与哈希表

```powershell
$arr = 1, 2, 3                 # 数组
$arr = @(1, 2, 3)              # 同样；@() 保证得到数组
$single = ,1                   # 只有一个元素的数组
$arr[0], $arr[-1]              # 索引；负数从末尾取

$h = @{ Name = "PowerShell"; Version = "5.1" }
$h["Name"]                     # PowerShell
$h.Keys, $h.Values, $h.Count
```

- 数组 `+=` 会整体复制，频繁追加性能差；要累积结果用 `foreach` 收集到变量或用 `List[T]`。
- 哈希表可顺序无关地按 key 取值，也是 splatting 的基础。

## 6. 管道与对象

管道把前一个命令输出的**对象**（而非文本）逐个传给下一个命令：

```powershell
Get-ChildItem *.txt |
  Where-Object { $_.Length -gt 10000 } |
    Sort-Object Length |
      Select-Object Name, Length
```

- `Where-Object` 过滤，`Sort-Object` 排序，`Select-Object` 选列，`Group-Object` 分组，`Measure-Object` 统计，`Get-Member` 查看类型成员。
- 接收方参数的管道绑定有两种方式：ByValue（按值/可转换类型）和 ByPropertyName（按同名属性）。可用 `Get-Help <cmdlet> -Parameter *` 查看哪些参数接受管道输入。
- 管道一次传一个对象，除非用 `-InputObject` 传整个数组。
- 换行续行：5.1 要求 `|` 在行尾；把 `|` 放行首的写法是 7+ 才支持。

## 7. 控制流

### if / elseif / else

```powershell
if ($a -gt 10) {
    "big"
} elseif ($a -gt 5) {
    "medium"
} else {
    "small"
}
```

### switch

```powershell
switch ($day) {
    1       { "Monday" }
    2       { "Tuesday" }
    default { "Other" }
}
```

### foreach / for / while / do

```powershell
foreach ($f in Get-ChildItem *.txt) {
    $f.Name
}

for ($i = 0; $i -lt 10; $i++) { $i }

while ($cond) { ... }          # 先判断后执行
do { ... } while ($cond)       # 先执行后判断
do { ... } until ($cond)       # 执行到条件为真为止
```

管道版 `ForEach-Object`（对管道每个对象执行）：

```powershell
1,2,3 | ForEach-Object { $_ * 2 }
```

- `break` 跳出整个循环，`continue` 跳到下一次迭代；`return` 从函数返回（并输出）。

## 8. 函数与参数

```powershell
function Get-SmallFiles {
    param(
        [Parameter(Mandatory = $false)]
        [int]$Size = 100
    )
    Get-ChildItem $HOME | Where-Object {
        $_.Length -lt $Size -and -not $_.PSIsContainer
    }
}
```

- 简化写法也可把参数写在括号里：`function Add-Numbers([int]$One, [int]$Two) { $One + $Two }`。
- 参数类型：`[switch]` 不需要值（`-On` 或 `-On:$true`）；命名参数、位置参数、默认值。
- 处理管道输入用 `begin` / `process` / `end` 块；`process` 块对每个管道对象执行一次，`$_` 是当前对象。未写任何块时代码等同放在 `end`。
- 函数遵守 Approved Verbs 命名（Get/Set/New/Remove/Start/Stop 等），脚本文件里必须先定义后调用。
- 输出：函数内所有未捕获的输出都会作为函数输出；`return` 提前返回但不会抑制其它输出。

## 9. Splatting

把参数集中到哈希表（命名参数）或数组（位置参数），用 `@变量` 传给命令：

```powershell
$params = @{
    Path        = "test.txt"
    Destination = "test2.txt"
    WhatIf      = $true
}
Copy-Item @params

$pos = "test.txt", "test2.txt"
Copy-Item @pos
```

- 哈希表形式对所有参数类型都可用（位置参数也按名称赋值），数组形式按位置顺序传值，也适用于外部程序。
- 转发参数用 `$PSBoundParameters`；未声明参数可用 `@args` 透传。

## 10. 错误处理与常用模式

```powershell
$ErrorActionPreference = "Stop"        # 出错即停：SilentlyContinue/Continue/Stop/Inquire

try {
    Get-Item -Path C:\missing -ErrorAction Stop
} catch {
    "failed: $($_.Exception.Message)"
} finally {
    "cleanup"
}
```

- 用 `-ErrorAction Stop` 或 `$ErrorActionPreference="Stop"` 让非终止错误变成可捕获的终止错误。
- 外部命令退出码在 `$LASTEXITCODE`；`$?` 表示上一条命令是否成功。
- 常用命令：`Get-Command`（找命令）、`Get-Help`（帮助）、`Get-Member`（成员）、`Get-Content` / `Set-Content` / `Add-Content`、`Test-Path`、`New-Item`、`Copy-Item` / `Move-Item` / `Remove-Item`、`Invoke-WebRequest` / `Invoke-RestMethod`。

## 来源

- Microsoft Learn `about_*`：about_Variables、about_Operators、about_Pipelines、about_Objects、about_Quoting_Rules、about_Functions、about_Splatting、about_PowerShell_Editions（https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/）

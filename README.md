<div align="center">
  <img src="assets/logo.svg" width="72" height="72" alt="Marq"/>

<h1>Marq</h1>

<h3>并行运行智能体，保留完整记录</h3>

[![上游 CI](https://github.com/harehare/marq/actions/workflows/ci.yml/badge.svg)](https://github.com/harehare/marq/actions/workflows/ci.yml)

**把 Markdown 知识库和面向编程智能体的集成开发环境放在同一个应用里。**

本仓库是 [Marq](https://github.com/harehare/marq) 的简体中文版本。

<img src="site/assets/demo.gif" width="860" alt="Marq 演示：请求进入收件箱并启动，智能体在独立工作树中执行，随后由三个智能体分工并审阅任务"/>

</div>

Marq 可以让多个编程智能体在各自的 Git 工作树中并行运行。提示词、会话、结果、任务和文档都以纯 Markdown 文件保存在笔记库里。你可以用 [mq](https://github.com/harehare/mq) 搜索和查询这些记录，再把选中的内容交给下一个智能体。

> [!WARNING]
> Marq 仍在开发中，功能、文件格式和快捷键可能调整。上游主要在 macOS 上开发，Linux 和 Windows 也可编译。本仓库的中文版已在 Windows x64 上验证启动、笔记预览和旧标签页恢复。

## 功能

### 编程工作台

- **在 Git 工作树中并行处理任务。** 每个任务可以使用独立的工作树和分支，让多个智能体同时在同一个仓库中工作。
- **工作区。** 一个任务可以使用多个目录，并为选中的仓库创建工作树。将这些目录保存为工作区后，下次可以直接选择。
- **在应用中审阅。** 「变更」面板显示相对基准提交的差异。你可以对具体行发表评论并把意见交回智能体，然后提交、推送和创建拉取请求。
- **从笔记启动智能体。** 将鼠标移到标题上并选择「询问」。会话会关联到该标题，结果以卡片的形式回到对应小节。
- **会话之间协作。** 你可以把文本发给另一个会话，并把回复带回当前会话。智能体也能发起这类转发，每条消息都需要你批准。
- **看板。** 看板同样保存在 Markdown 中。你可以从卡片启动会话或加入队列，智能体会更新卡片进度。
- **检查、阶段和规格说明。** 请求可以在每轮结束后执行检查命令，把失败结果交回当前智能体或新会话，并通过独立会话核对未向执行方公开的验收标准。任务可以按阶段运行，每个阶段使用新的上下文，例如调研、规划、实现。你也可以在笔记里定义复现、诊断、修复这样的流程模板，或使用 Claude Code 的沙盒。规格说明可拆成看板卡片。
- **对比智能体和模型。** 用 Claude 的不同模型或 Codex 等其他智能体，对同一个任务发起 2 到 4 次运行。每次运行使用独立工作树，可以并排查看差异并保留更合适的结果。
- **收件箱和队列。** 待批准事项、错误、计划任务、请求和已排队的看板卡片都集中在收件箱，重启后仍然保留。任务按顺序启动，并发数量可以设置。失败记录会保留到你将其关闭。
- **后续跟进和记忆。** 智能体可以为自己设置跟进事项，例如「30 分钟后检查 CI」，到时带着自己的记录继续。长期指令（`instructions.md`）和智能体的进度笔记会在后续运行中继续使用。
- **通知。** 会话完成、报错停止或需要批准时，应用会发送系统通知，并在侧栏标记未读。macOS 的 Dock 也会显示角标，短时间内的多条通知会合并。
- **权限批准和恢复会话。** 需要权限的工具调用会显示批准卡片。中断的会话可以继续，智能体运行时也可以补充消息。
- **终端标签页。** 可以在会话旁打开终端，用于运行开发服务器或构建。
- **Claude、Ollama 和 ACP 智能体。** 可以使用你自己的 `claude` 登录、本机 Ollama 模型，或支持 ACP 的 Gemini CLI、Codex、OpenCode、Qwen Code、Goose 等智能体。

### 知识库

- **笔记库使用 Markdown。** 笔记、请求、会话日志、看板和智能体写入的文档都是笔记库里的 `.md` 文件。你可以用任意编辑器编辑这些文件。Marq 的自动改写范围限定在它管理的标记之间。
- **使用 mq 查询。** `mq` 代码块可以在预览中运行，并在代码块下方显示结果。待办列表、跨会话经验汇总和「查询」标签页也使用同一套查询能力。
- **选择智能体能看到的内容。** 可以用 mq 提取某个小节、选中笔记或会话中的文本，或为请求设置 `context:` 查询。所选内容会作为上下文发送给智能体。
- **让会话沉淀为笔记。** 会话中的经验会写入会话笔记，智能体也可以搜索你的笔记并将文档保存到笔记库。

## 用 Markdown 提出请求和保存结果

请求本身也是一篇笔记。正文是提示词，`context:` 可用 mq 从其他笔记中提取要附带的片段。

```markdown
---
type: request
status: todo
project: ~/dev/git/mq
context:
  - query: 'import "section" | nodes | section::find("Design") | section::body()'
    from: notes/design.md
---
# 悬停时显示类型

请按设计笔记实现这个功能。
```

会话结束后，Marq 将结果写回请求的 `## Result` 小节，并在 `sessions/` 中保存完整的 Markdown 会话记录。因此，也可以用 mq 查询会话。

```sh
# 提取各个会话的经验
mq -A 'import "section" | section::find("Learnings") | section::body()' sessions/*.md

# 查看智能体执行过的命令
mq 'select(.code.lang == "tool:Bash") | .code.value' sessions/*.md
```

## 快速开始

- 从源码运行需要稳定版 Rust、Node.js 和 pnpm。发布打包还需要 Bun 来编译随包附带的智能体后台组件，运行打包版无需安装 Node.js。
- 使用 Claude 时，请安装 `claude` CLI 并完成登录。Marq 通过 `sidecar/` 中的 Node 后台进程和 Claude Agent SDK 使用你的登录。Ollama 的用法见[智能体与模型](docs/src/agents.md)。

```sh
pnpm install     # 同时安装 sidecar/ 的依赖
pnpm tauri dev
pnpm check       # 运行类型检查、Clippy 和 Rust 测试
```

构建和维护命令写在 [`justfile`](justfile) 中。运行 `just` 可查看完整列表。

| 命令 | 用途 |
| --- | --- |
| `just dev` | 从源码运行应用 |
| `just check` | 运行类型检查、Clippy 和 Rust 测试 |
| `just ci` | 运行 CI 中的全部检查，包括文档构建 |
| `just build` | 打包当前系统的应用和后台组件 |
| `just build-windows` | 在 Windows 上生成 EXE 和 MSI 安装包 |
| `just dist` | 构建并汇总安装包，将安装包和 `SHA256SUMS` 写入 `dist-app/` |
| `just bump 0.2.0` | 更新 `package.json`、`Cargo.toml` 和 `tauri.conf.json` 的版本 |
| `just docs-serve` / `just site-serve` | 预览文档或包含文档的项目首页 |

各系统的构建依赖、CI 和发布流程见[构建与分发](docs/src/building.md)。

打开任意存放 Markdown 文件的文件夹作为笔记库。打开一篇笔记，将鼠标移到标题上并选择「询问」，也可以直接点「新建任务」。

## 文档

| 页面 | 内容 |
| --- | --- |
| [入门指南](docs/src/getting-started.md) | 安装、打开笔记库、启动第一个会话、使用侧栏 |
| [笔记库与文件格式](docs/src/vault.md) | 目录结构、文件头元数据、锚点、结果块和会话文件 |
| [会话](docs/src/sessions.md) | 章节提问、任务与请求、工作树与审阅、权限批准、恢复会话和消息转发 |
| [收件箱与后续跟进](docs/src/inbox.md) | 待处理事项、任务队列、智能体跟进、长期指令和通知 |
| [mq 查询](docs/src/mq.md) | `mq` 代码块、固定查询、内置查询和上下文选取 |
| [看板](docs/src/boards.md) | Markdown 看板格式与从卡片启动会话 |
| [工作流程](docs/src/workflows.md) | 每轮检查、验收标准、任务阶段、沙盒、规格说明和技能 |
| [智能体与模型](docs/src/agents.md) | Claude、Ollama、ACP 智能体、权限模式和会话运行方式 |
| [供智能体使用的笔记库工具](docs/src/tools.md) | 用于读取和整理笔记库的 MCP 工具 |
| [设置与快捷键](docs/src/settings.md) | `~/.marq/config.toml`、快捷键和 Shell 环境 |
| [构建与分发](docs/src/building.md) | 各系统的依赖、`just` 命令、CI、发布流程和项目网站 |

## 兼容性

| 智能体 | 支持情况 |
| --- | --- |
| Claude（通过你安装的 `claude` CLI） | 支持 |
| Ollama（`ollama:<model>`） | 支持 |
| Gemini CLI、Codex、OpenCode、Qwen Code、Goose（通过 [ACP](https://agentclientprotocol.com)） | 支持会话。模型选择和沙盒功能暂不可用 |
| 其他 ACP 智能体 | 可在 `config.toml` 的 `[agents.<id>]` 下添加 |

更多信息见[智能体与模型](docs/src/agents.md)。

应用内置 [mq-lang](https://github.com/harehare/mq) 0.10.1，用于执行 mq 查询。

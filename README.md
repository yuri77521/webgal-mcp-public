# webgal-mcp

webgal-mcp 让你在 AI 对话里读取和编辑 WebGAL 视觉小说工程。例如，你可以让 AI 读出已经保存的开场对白，检查场景引用的图片是否缺失，或给一句对白拟一处修改，先看草案再决定是否应用。

| 组件 | 负责什么 |
| --- | --- |
| **AI 客户端**（Codex、DeepSeek Harness 或 Antigravity） | 接收你的指令，启动 webgal-mcp，并通过 MCP 调用工具。 |
| **webgal-mcp** | 在本机读取你登记的工程文件，检查场景和素材引用，并按你批准的计划修改文件。它也可以连接本机 Terre，核对工程对应关系。 |
| **WebGAL / Terre** | WebGAL 负责播放视觉小说。Terre 是你打开、编辑、保存、预览和导出工程的地方。 |

## 快速上手

### 1. 准备一个测试工程

- 准备 Windows 或 Linux、Git、**Node.js 24.x**（含 npm）和一个 AI 客户端。Antigravity App / CLI 的接入指南和实测范围为 Windows。
- 在 WebGAL Terre 打开一个专用测试工程，在开场保存一句对白。记下包含 `game/` 的工程目录、Terre 的本机端口，以及 Terre 中实际的工程目录名。[获取 Terre](https://github.com/OpenWebGAL/WebGAL_Terre/releases)
- 基本的只读试用无须 Python。用 Librarian 整理或搜索素材（含 Creator / Editor 借用 Librarian 搜索）需要 **Python 3.10+**。Linux 上导入 Live2D 模型目录另需可调用的 `python3` 和支持 `renameat2(RENAME_NOREPLACE)` 的内核与文件系统。Windows 上的同一操作需要安装在标准位置的 PowerShell 7。[环境与版本](docs/tool-reference.md#环境要求与验证版本) · [Live2D 导入与演出](docs/tool-reference.md#live2d-模型与演出)

### 2. 下载并构建 MCP

```sh
git clone https://github.com/yuri77521/webgal-mcp-public.git
cd webgal-mcp-public
npm ci
npm run build
```

构建成功后，启动入口是 `dist/cli.js`。AI 客户端会通过标准输入输出（stdio）启动并连接它。

### 3. 登记要访问的工程

在仓库目录新建 `webgal-mcp.local.json`，用自己的工程路径、端口和目录名替换下例。接下来用 `my-game` 指代这个工程。

```json
{
  "version": 1,
  "projects": [
    {
      "id": "my-game",
      "root": "C:/Games/Terre/my-game",
      "terreUrl": "http://127.0.0.1:3001",
      "terreGameDir": "my-game"
    }
  ],
  "sources": []
}
```

Terre 启动后，工具可核对连接和工程对应关系。若只想读取磁盘上已保存的文件，可以省略 `terreUrl` 和 `terreGameDir`。预览链接与受控写入需要正确配置 Terre。[本机配置](docs/tool-reference.md#本机配置)

### 4. 让 AI 客户端启动 MCP

使用 **Codex CLI** 时，在刚才的仓库目录用 PowerShell 注册。

```powershell
$repoPath = (Get-Location).Path
codex mcp add webgal -- node "$repoPath/dist/cli.js" --config "$repoPath/webgal-mcp.local.json"
codex mcp list
```

列表中应看到 `webgal`。然后重开客户端。在 Linux 上也可用 Codex 的 `config.toml` 手动登记。用其他客户端时，按对应指南登记同一入口和配置路径。[Codex 手动配置](docs/tool-reference.md#本机配置) · [DeepSeek Harness](docs/deepseek-harness.md#接入方式) · [Antigravity App / CLI](docs/antigravity-app.md)

### 5. 读取第一句对白

在客户端对话中发送下面这段话。若你的配置使用了不同的工程 ID，请替换 `my-game`。

> 请用 `webgal_status` 检查 `my-game`。如果工程文件可读，请用 `scene_read` 读出 `start.txt` 的第一句对白。若没有这个文件，请用 `scene_list` 列出场景供我选择。全程只读。

客户端能返回 `projectFiles.readable: true`，并读出刚保存的对白，就完成了只读试用。若已配置 Terre，另看 `terre.connectionStatus: responded` 和 `terre.mappingStatus: verified`；首次只读配置的 `writeToolsEnabled` 应为 `false`。有问题时先看 `nextSteps`。[连接与试改排查](docs/tool-reference.md#连接与试改排查)

## 开始创作和编辑

按需安装对应的 Skill，可让客户端按工作流程完成较长任务。[Skill 安装](docs/tool-reference.md#手动安装) · [受控写入](docs/tool-reference.md#启用受控写入)

### 用 Creator Skill 把文章做成短篇

> 请用 webgal-creator 把这篇文章改成视觉小说。先给我看可编辑的剧本，我确认后再选背景、立绘和音乐。

从零制作时，可以在审核剧本和范围后使用独立新工程模式。[Creator 隔离首版](docs/tool-reference.md#creator-隔离首版)

### 用 Editor 修改已有工程

> 请找到车站场景里小澪第二次说「没事」的位置，拟一份草案改成「再陪我一下」，其余对白照旧。

正式写入时，按指南配置 `--state-root`。先审阅草案，再在 Terre 保存并关闭该工程的全部编辑页，明确交接，最后单独批准正式计划。[启用受控写入](docs/tool-reference.md#启用受控写入)

### 用 Librarian 管理共享素材库

> 请用 webgal-librarian 给我的素材文件夹建索引，保持目录原样。帮我找一首适合「放学后在车站告别」的 BGM。

只整理图片和音频时，可单独安装 Librarian。也可在素材库里自定义头像等类别，先预览已有条目的迁移。[单独安装 Librarian](docs/tool-reference.md#单独安装-librarian) · [类别配置](https://github.com/yuri77521/webgal-mcp-public/blob/main/skills/webgal-librarian/references/index-format.md#自定义一级类别)

## 授权与贡献 FAQ

**v1.0 授权迁移候选，尚未生效。** 迁移确认后，纳入范围的 webgal-mcp 原创代码拟按 GNU Affero General Public License 第 3 版或（由你选择）任何后续版本发布，SPDX 标识为 **AGPL-3.0-or-later**。历史版本按当时的 PolyForm Noncommercial 1.0.0 授权使用。[迁移记录](docs/license-migration.md)

Upon approval of the migration, the webgal-mcp code covered by it is licensed under the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

- **我能在商业项目里使用工具吗？** AGPL 生效后，遵守其条款可以商用。下载、运行和使用工具无需签 CLA。旧版本的许可范围请看对应版本。
- **我可以修改或提供工具吗？** AGPL 允许修改和分发。分发时按条款保留许可和声明，并在适用时提供对应源码。若你修改了工具，并让用户通过网络与修改版交互，§13 要求向这些用户明确提供免费获取对应源码的方式。[AGPL v3 §§4–6、13 与免担保及责任限制 §§15–16](LICENSE)
- **谁需要签 CLA？** 正式启用后，希望将个人贡献合并进项目的贡献者按指南私下签署。贡献者保留著作权。Option Five 允许维护者将纳入项目的贡献另行授权，包括闭源商业授权，同时承诺按各笔贡献实际提交当天适用的许可证提供这笔贡献。[贡献指南及中文摘要](CONTRIBUTING.md) · [CLA 正文候选](CLA.md)
- **我做出来的游戏也要用 AGPL 吗？** 用这个工具制作作品本身并不会让作品自动适用 AGPL。你的剧本、素材及随游戏分发的 WebGAL 引擎、Live2D 模型或运行库分别适用各自的权利与条款。[第三方许可、署名与素材说明](THIRD_PARTY_NOTICES.md)

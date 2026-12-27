# webgal-mcp

**简体中文** | [繁體中文](README.zh-TW.md) | [English](README.en.md) | [日本語](README.ja.md)

**让 AI 助手直接帮你读剧本、查漏图、改对白、理素材的 WebGAL 创作小助手。**

平时做视觉小说，你可能需要一边开着 WebGAL Terre 写剧本，一边把文字复制给 AI 润色，改完再手动贴回去。装上 `webgal-mcp` 后，AI 就能在你的电脑上直接“看到”你的游戏工程：

- 帮你读出已经写好的剧情对白，量测立绘尺寸与语音时长，并找出未被引用的冗余素材
- 自动排查场景里的漏图、坏音档、错拼参数，以及分支断链、死胡同、死循环和未定义变量
- 把一整篇文章整理成视觉小说剧本（支持隔离首版与 Live2D 导入），先给你看草案再决定要不要用
- 帮你给杂乱的图片、立绘和背景音乐建目录，按气氛搜索素材
- 支持同步跳转本机 Terre 实时预览，并用本机 Chrome 自动跑通多分支、直跳行号、BGM 与语音实机验收

整个过程只需要三个角色配合，分工很简单：

| 角色 | 它负责什么 |
| --- | --- |
| **你的 AI 工具**<br>（Antigravity、Codex 或 DeepSeek Harness） | 和你聊天、听懂你的需求，并指挥下面的小助手干活。 |
| **webgal-mcp（本工具）** | AI读写游戏工程的通道。负责安全地读取你的游戏文件、检查素材，并在**你点头同意后**帮忙修改。 |
| **WebGAL Terre** | 你平时用来打开、编辑、预览和导出游戏本体的制作引擎。 |

---

## 开始前，只需要准备 2 样东西

不用懂写代码，也不用背命令。开始前，先确认电脑上有这两样东西就行：

1. **一个专门用来试手的 WebGAL 测试工程**
   - 如果还没装 WebGAL Terre，可以先去 [这里下载 Terre](https://github.com/OpenWebGAL/WebGAL_Terre/releases)。
   - 在 Terre 里新建一个空白测试工程，在开场随便写一句对白并保存。
   - **安全提示**：第一次试用请用**测试工程**，不要直接拿辛辛苦苦写好的正式作品来试手。
2. **一个支持自动操作的 AI 工具**
   - 目前已测试支持：**Codex**、**DeepSeek Harness（`dsh`）**，以及 Windows 上的 **Antigravity App / CLI**。
   - 理论上其他AI工具也可以使用。

> 小提示：电脑需要安装 Git 和 **Node.js 24**；如果以后要用“素材管理员”整理图片和音乐，还需要 **Python 3.10 或以上**。**不知道怎么装也没关系**，下面会让 AI 帮你检查并一步步指导你。

---

## 傻瓜式安装：让 AI 自己帮你装（推荐）

你不需要自己敲黑框命令，也不需要手动改配置文件。直接按下面 3 步操作，让 AI 自己搞定：

### 第 1 步：把下面这段话复制发给你的 AI

打开你的 AI 工具（Antigravity、Codex 或 DeepSeek Harness），新建一个对话，把下面整段话原样发给它：

```text
请帮我自动安装并配置 webgal-mcp，全程请用通俗易懂的中文向我解释，不要堆砌技术术语。

请你按下面的步骤替我完成：
1. 检查我的电脑环境：确认有没有安装 Git 和 Node.js 24（如果我要整理素材库，再顺便检查 Python 3.10+）。如果有缺的，请直接告诉我最简单的安装方法，等我装好后再继续。
2. 下载并构建项目：从 https://github.com/yuri77521/webgal-mcp-public.git 下载仓库，进入目录运行 npm ci 和 npm run build。
3. 阅读仓库里的官方接入指南：先读 docs/tool-reference.md，再根据我现在用的客户端（Antigravity 请读 docs/antigravity-app.md，DeepSeek Harness 请读 docs/deepseek-harness.md）严格按照文档步骤配置。
4. 用简单的话问我这几个问题（我回答完你再继续写配置）：
   - 我的 WebGAL 测试工程文件夹在哪里？（包含 game 文件夹的那个目录）
   - 我现在有没有打开 WebGAL Terre？（如果有，帮我确认 Terre 的本机端口和工程文件夹名；如果只想先看看磁盘文件，也可以先跳过 Terre）
   - 我想不想顺便安装额外的小助手？（创作助手 webgal-creator、改稿助手 webgal-editor、素材管理员 webgal-librarian、自动试玩验收助手 webgal-tester，以及可选的演出参考 webgal-staging / Live2D 助手 webgal-live2d）
5. 替我生成配置文件 webgal-mcp.local.json，并把 webgal-mcp 登记到我现在用的 AI 工具里。
   - 安全要求：第一次安装请先配置成「只读模式」（不要加 --state-root），等测试成功后再说。
   - 如果我选择了小助手，也请帮我把对应的 skills 文件夹完整复制到正确位置。
6. 全部配好后，告诉我是否需要重启 AI 软件，以及下一步怎么测试。
```

### 第 2 步：跟着 AI 回答问题，并重开 AI 软件

AI 会自己检查环境、下载工具，并向你询问测试工程的文件夹位置。把文件夹路径发给它，等它提示“配置好了”，按提示**关掉并重新打开一次 AI 软件**，让新配置生效。

### 第 3 步：发一句话，确认已经连上

重开 AI 软件后，把下面这句话发给它（如果你的测试工程取了别的名字，把 `my-game` 换成你的工程代号）：

```text
请用 webgal-mcp 的 webgal_status 检查测试工程 my-game。如果工程可读，请用 scene_read 读出 start.txt 的第一句对白。如果文件不存在，请用 scene_list 列出场景让我选。请报告 MCP 的实际结果，全程只读，不修改文件。
```

如果 `webgal_status` 报告工程可读，且 `scene_read` 返回刚才在 Terre 保存的对白，就说明 **MCP 连接成功**。

> 默认的**只读模式**下，`webgal-mcp` 不提供任何写入磁盘文件的工具（`preview_sync` 仅用于同步本机 Terre 预览画面，不改文件）。AI 客户端的终端、文件编辑器等其他工具各有自己的权限。

### 以后想让 AI 真正帮你改文件？（开启写入模式）

等你熟悉只读模式、准备让 AI 帮忙改剧本或导入素材时，再把下面这段话发给 AI 即可：

```text
我现在想为 webgal-mcp 开启「受控写入模式」。请你按 docs/tool-reference.md（以及我当前客户端对应的接入指南）帮我配置一个独立的备份/状态文件夹（放在游戏工程和素材文件夹外面），把 --state-root 加进启动配置里，然后告诉我需要怎么重启并确认写入功能已经开启。
```

<details>
<summary>想自己动手安装，或查看详细排错文档？点这里展开</summary>

如果你习惯自己敲命令，可以直接执行：

```sh
git clone https://github.com/yuri77521/webgal-mcp-public.git
cd webgal-mcp-public
npm ci
npm run build
```

建好本机配置后，运行 `node dist/cli.js doctor --config ./webgal-mcp.local.json`。即使 MCP 无法启动，也能检查目录和 Terre 连接。缺失工程会使连接降为只读，修复后请重启。

用本机 Chrome 自动翻页、按指定选项（`--choices`）走多分支路线、直跳指定场景行号（`--scene --line [--vars]`，本机 WS 快照上限 512 KiB，受 WebGAL 4.6.7 约 500 毫秒快速预览超时限制）、批量跑多条路线（`--routes`），核对对白、姓名、立绘演出、BGM 与语音（基于 `#currentVocal` `play` 事件与 `media` 请求精准判定沿用）并保存截图，见 [WebGAL Tester](docs/tool-reference.md#本机播放验收)。

常用新能力速查（详见 [工具参考](docs/tool-reference.md)）：`branch_analyze`（分支/结局/变量流分析）、`asset_inspect`（图片尺寸/透明边距/音档时长）、`asset_unused` / `replace_asset` / `delete_asset`（孤儿素材清理与安全替换）、`preview_sync`（WebGAL 4.6.7 预览跳转）。

详细的配置格式、各客户端接入方法、Live2D 导入说明和常见报错排查，请查阅对应文档：

- [工具参考与手动安装（含 Codex 接入、受控写入、Live2D）](docs/tool-reference.md)
- [Antigravity App / CLI 接入指南（Windows）](docs/antigravity-app.md)
- [DeepSeek Harness (`dsh`) 接入指南](docs/deepseek-harness.md)

</details>

---

## 装好之后，你可以这样让 AI 帮忙

你可以按需要让 AI 装上不同的“小助手”，直接用平常说话的方式下指令：

### 1. 把一篇文章变成短篇视觉小说（创作助手 Creator）

> 「请用 webgal-creator 把这篇文章改成视觉小说。先给我看可以修改的剧本大纲和对白，我确认满意后再一起挑背景图、立绘和音乐。」

想从零开始做新作品时，还可以让它使用独立的新工程模式，避免影响到你原来的老工程。详见 [Creator 隔离首版说明](docs/tool-reference.md#creator-隔离首版)。

### 2. 给已有工程改稿、查漏图、理素材（编辑助手 Editor）

> 「帮我找一下车站场景里，小澪第二次说『没事』的地方，先拟个修改草案改成『再陪我一下』，其他对白都不要动。」

> 「帮我检查一下整个工程，看看有没有漏图、空音档、未被引用的旧素材，再帮我量一下几张新立绘的尺寸和非透明高度比例。」

改完保存后，还可以让 AI 通过 `preview_sync` 把本机 Terre 预览跳到对应场景和行号附近核对效果。

### 3. 给杂乱的素材库建目录、找配乐（素材管理员 Librarian）

> 「请用 webgal-librarian 给我的素材文件夹建个目录索引，不要改动原来的文件夹结构。建好后帮我找一首适合『放学后在车站告别』的背景音乐。」

只整理图片和音频时，也可以单独使用素材管理员，还能自定义头像等分类。详见 [单独安装 Librarian](docs/tool-reference.md#单独安装-librarian) 与 [分类配置说明](https://github.com/yuri77521/webgal-mcp-public/blob/main/skills/webgal-librarian/references/index-format.md)。

### 4. 检查多分支剧情与自动实机试玩（分支分析 + 测试助手 Tester）

> 「帮我用 branch_analyze 检查整个工程的分支剧情，看看有没有走不到的场景、死胡同、死循环或拼错的变量名。」

> 「请用 webgal-tester 在本机 Chrome 里按选项 1,2 试玩一下当前预览，检查对白、姓名框、立绘演出和 BGM 有没有异常，并把截图和报告给我。」

### webgal-mcp 如何保护工程文件

`webgal-mcp` 内置了一套“先看再改、改前交接”的保护机制：

1. **默认只读。** 未配置 `--state-root` 时，`webgal-mcp` 不提供写入工具。
2. **先出预览草案**：开启写入模式后，AI 每次动手前都会先给你看打算改哪里。
3. **你先保存并关掉 Terre 编辑页**：防止你在 Terre 里写到一半的内容被覆盖，确认保存并关掉页面后，再告诉 AI “可以改了”。
4. **再次确认并自动留备份**：正式写入前还会让你单独点头一次，动手前会自动把原文件备份到独立的状态文件夹里。

---

## 新手常见问题

- **我完全不会写代码，也能用吗？**
  可以。你只需要会用 WebGAL Terre 和 AI 聊天，安装和配置都可以直接照上面的“傻瓜式安装”交给 AI 完成。
- **平时只读剧本、改台词，需要装 Python 吗？**
  不需要。只有用“素材管理员”整理或搜索素材（以及 Linux 下导入 Live2D 模型包）时才需要 Python 3.10+。Windows 下导入 Live2D 模型包另需安装在标准位置的 PowerShell 7。
- **AI 帮我检查说没问题，游戏就一定不会出错吗？**
  不一定。工具只能检查硬盘上已保存的静态文件（例如图片是否存在、语法有没有明显错误），无法代替实际运行游戏。正式导出和发布前，请务必在 WebGAL Terre 里自己点开预览测一遍。

---

## 版权与授权声明

### 1. 项目授权

- 自正式发布的 `v1.0.0` 起，纳入迁移范围的 `webgal-mcp` 原创代码采用 **GNU Affero General Public License 第 3 版或（由你选择）任何后续版本**（SPDX：**AGPL-3.0-or-later**）。
- `v1.0.0` 之前的历史源码继续按当时所附的 **PolyForm Noncommercial 1.0.0** 许可使用。[v1.0 授权迁移记录](docs/license-migration.md)

The original webgal-mcp code in the v1.0.0 release is licensed under the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

### 2. 白话看懂版权与使用规则

- **版权归属**：`webgal-mcp` 原创代码的著作权归项目维护者（`yuri77521`）及对应贡献者所有。
- **你做出来的游戏版权归你自己**：用本工具辅助创作视觉小说，**不会**让你的作品自动变成开源软件或受到 AGPL 约束。你的剧本、原创美术和音频仍按你自己的版权条款处理。
- **能不能免费用 / 商用？** 遵守 AGPL 条款即可使用 `v1.0.0`，包括用于商业游戏开发。下载和使用本工具无需签署 CLA。历史版本的商用范围以各自的许可证为准。
- **能不能修改或二次分发本工具？** AGPL 允许修改和分享本工具。但如果你把本工具（或你的修改版）分发给别人，或者把修改版部署成网络服务让他人通过网络交互使用，需按 AGPL 条款保留版权与许可声明，并在适用时免费提供对应的源代码。具体条款请以 [LICENSE](LICENSE) 原文为准（特别是第 4–6 条与第 13 条）。
- **想给本项目贡献代码或文档？** 自 `v1.0.0` 正式发布起，个人贡献者按指南通过私人邮件签署 `webgal-mcp CLA 1.0`。协议基于 Harmony HA-CLA-I，采用 Option Five。贡献者保留著作权。维护者可为纳入项目的贡献另行授权，包括闭源商业授权，并承诺同时按各笔贡献实际提交当天适用的许可证提供该贡献。[贡献指南及中文摘要](CONTRIBUTING.md) · [CLA 正文](CLA.md)

### 3. 第三方软件、开源库与素材声明

- 本仓库与本工具的打包产物**不包含** WebGAL / Terre 软件本体，也**不包含**任何 Live2D 模型样本（如 Haru、Mao）或 Live2D Cubism 运行库，这些组件均需用户按各自官方指引自行获取。
- 你在游戏里引入的 WebGAL 引擎、Live2D 模型/运行库、背景、立绘、音乐、字体，以及本工具依赖的第三方开源组件（如 MCP TypeScript SDK、`webgal-parser`、`zod` 等），均各自适用原权利人的许可证与条款。对外发布包含这些内容的游戏、截图或录像前，请务必自行核对署名与分发权限。
- 完整的第三方开源依赖及来源说明，请参阅 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

## 免责声明

使用 `webgal-mcp` 前，请先阅读并理解以下声明：

1. **按现状提供，不作担保与责任限制**
   本工具按「现状（AS IS）」提供，不附带任何明示或暗示的担保，包括但不限于适销性、特定用途适用性、不侵权或持续无故障运行。在适用法律允许的最大范围内，项目维护者及贡献者均不对因使用或无法使用本工具所引起的任何直接、间接、偶然、特殊或衍生损失（包括但不限于数据丢失、游戏工程损坏、进度延误或利润损失）承担任何责任。详见 [LICENSE](LICENSE) 第 15–16 条。
2. **AI 行为与数据安全提醒**
   AI 可能会误解你的意图、生成不符合预期的内容，或提出错误的改动建议。请务必先在**独立测试工程**中试用，并定期手动备份你的重要游戏工程。启用写入功能后，请始终核对修改草案，并严格按照「先在 Terre 保存并关闭编辑页 → 确认计划 → 写入后回读检查」的流程操作。
3. **检查结果不构成发布保证**
   工具的剧本校验、素材扫描和导入规划仅针对本机磁盘上的静态文件，无法涵盖动态变量、外部链接、编辑器未保存内容或实际播放环境差异。游戏的实际运行、渲染与导出效果请以 WebGAL Terre 内的真实预览和测试为准。
4. **本地运行与隐私边界**
   `webgal-mcp` 仅在你的本机运行，不会主动向本项目维护者发送遥测数据或上传你的工程文件。但当你让 AI 读取剧本或工程信息时，相关文本内容会被发送给你所使用的 AI 客户端及其背后的模型服务商，请自行留意对应服务商的隐私政策，切勿把敏感隐私信息、密钥或未授权文件暴露给 AI。
5. **内容合规与版权责任**
   使用本工具创作、修改或导出的任何游戏内容，以及用户自行导入的文本、图片、音频、字体、Live2D 模型等素材，其合法性、合规性与版权授权均由使用者自行负责。

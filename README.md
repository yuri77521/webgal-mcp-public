# webgal-mcp

通过 Codex、DeepSeek Harness（DSH）或 Antigravity（App / CLI）的对话制作和编辑 WebGAL 视觉小说。

- **Creator** 把文章改成可编辑的剧本和可玩的短篇。
- **Editor** 修改已有 Terre 工程的对白、音乐和演出。
- **Librarian** 帮你整理素材库，找到合适的背景、立绘和音乐。

## 快速上手

准备 Git、Node.js **24.x** 和 WebGAL Terre，再选一个专用测试工程。使用 Antigravity 时，先打开测试工作区。完整环境要求和各客户端的配置见下方指南。

把这段贴进 Codex、DSH、Antigravity App 或 Antigravity CLI 的对话。

```text
请从 https://github.com/yuri77521/webgal-mcp-public 安装 webgal-mcp，
并安装 webgal-creator、webgal-editor 和 webgal-librarian。
请按当前客户端的接入指南配置，复用已有安装并保留现有配置。
仅以只读方式连接我指定的 Terre 测试工程，读出开场第一句。
如果还缺工程信息，请先问我。
```

[Codex 手动安装](docs/tool-reference.md#手动安装) · [DSH 接入](docs/deepseek-harness.md) · [Antigravity App / CLI 接入与实测](docs/antigravity-app.md)

## 用 Creator Skill 把文章做成短篇

> 请用 webgal-creator Skill 把这篇文章改成一部短篇视觉小说。先给我看剧本，我确认后再选背景、立绘和音乐。

从零制作首版时，也可在审核剧本和范围后，授权 Creator 在独立新工程中完成各批制作并提供试玩。[配置隔离首版](docs/tool-reference.md#creator-隔离首版)

## 用 Editor 修改已有工程

> 请用 webgal-editor Skill 把车站场景里，小澪第二次说的「没事」改成「再陪我一下」，并在这句之前播放工程里已有的那首 BGM。

写入前先看草案，再在 Terre 保存并关闭该工程的全部编辑页。明确交接后，再单独批准正式计划。[受控写入](docs/tool-reference.md#启用受控写入)

## 用 Librarian 管理共享素材库

> 请用 webgal-librarian Skill 扫描我的素材文件夹，保持目录原样，只建索引。帮我找一首适合「放学后在车站告别」的 BGM。

只整理图片和音频时，可以单独安装 Librarian。[单独安装](docs/tool-reference.md#单独安装-librarian)

可以在素材库根目录的 `.webgal-categories.json` 自定义头像、武器贴图等一级类别。已有条目可以先预览再迁移，沿用素材路径和手写标签。[配置和迁移方法](https://github.com/yuri77521/webgal-mcp-public/blob/main/skills/webgal-librarian/references/index-format.md#自定义一级类别)

[环境与版本](docs/tool-reference.md#环境要求与验证版本) · [工具参考](docs/tool-reference.md) · [Live2D 模型与演出](docs/tool-reference.md#live2d-模型与演出)

## 许可与贡献

**v1.0 授权迁移候选，暂未生效。** 迁移确认后，纳入迁移范围的 webgal-mcp 原创代码将按 GNU Affero General Public License 第 3 版或（由你选择）任何后续版本发布，SPDX 标识为 **AGPL-3.0-or-later**。

Upon approval of the migration, the webgal-mcp code covered by it is licensed under the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

历史版本的原许可和待确认范围见[迁移记录](docs/license-migration.md)。第三方内容适用各自的条款。一般下载和使用本工具无需签署贡献者协议。

[AGPL v3 正文](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md) · [贡献指南](CONTRIBUTING.md) · [贡献者协议草案](CLA.md)

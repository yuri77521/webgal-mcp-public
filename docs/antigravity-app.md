# Antigravity 接入指南（Windows）

本指南介绍 Windows 上 Antigravity App 和 CLI 的工作区级 MCP 与 Skills 配置。App 验收范围见[实测结果](#实测结果)。终端用法和补验记录见 [Antigravity CLI 接入](#antigravity-cli-接入)。

## 1. 准备 MCP 和 Terre 工程

准备 Git、Node.js **24.x**、Antigravity App 和 WebGAL Terre。首次接入请用专门的 Terre 测试工程。需要验证写入或导出时，可用独立的 Terre 实例、数据目录和端口。Windows 上导入 Live2D 模型包需要安装在标准位置的 PowerShell 7。使用 Librarian 时还需要 Python **3.10+**。

用下面的 PowerShell 命令构建 MCP。

```powershell
git clone https://github.com/yuri77521/webgal-mcp-public.git
cd webgal-mcp-public
npm ci
npm run build
```

新建一个专用工作区。在 Antigravity App 中新建项目，只添加这个文件夹。在工作区保存下面的示例为 `webgal-mcp.local.json`，将路径、端口和目录名换成测试环境的实际值。`root` 应指向含 `game/` 的工程目录，`terreUrl` 是本机回环地址的根 URL，`terreGameDir` 是 Terre 中实际的工程目录名。

```json
{
  "version": 1,
  "projects": [
    {
      "id": "my-test-game",
      "root": "C:/WebGAL-Lab/Terre/data/games/my-test-game",
      "terreUrl": "http://127.0.0.1:16475",
      "terreGameDir": "my-test-game"
    }
  ],
  "sources": []
}
```

如果目前只读磁盘文件，可以同时省略 `terreUrl` 和 `terreGameDir`。连接 Terre、取得预览地址和受控写入时需要正确配置这两个字段。

## 2. 注册工作区 MCP 和 Skills

在测试工作区创建 `.agents/mcp_config.json`。将 `command`、构建后的 `dist/cli.js` 和本机配置替换为实际绝对路径。这个方式沿用 App 当前登录，配置作用于该工作区。[Antigravity 工作区配置](https://antigravity.google/docs/customization-discovery/)

```json
{
  "mcpServers": {
    "webgal": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": [
        "C:/WebGAL-Lab/webgal-mcp-public/dist/cli.js",
        "--config",
        "C:/WebGAL-Lab/workspace/webgal-mcp.local.json"
      ],
      "tools": {
        "webgal_status": { "eager": true },
        "scene_read": { "eager": true }
      }
    }
  }
}
```

把需要的 [Skill 目录](https://github.com/yuri77521/webgal-mcp-public/tree/main/skills) 整个复制到工作区的 `.agents/skills/`，保留 `SKILL.md`、随附脚本和参考文件。Creator、Editor 和 Librarian 的目录分别为 `webgal-creator`、`webgal-editor`、`webgal-librarian`。若要编排模型演出或检查分镜，再把 `webgal-live2d`、`webgal-staging` 放在同一层。

在该项目的 App 对话里粘贴这条只读检查指令。

> 请用 `webgal_status` 检查 `my-test-game`。如果工程可读，再用 `scene_read` 读取 `start.txt` 的第一句对白。请按实际工具回执报告，全程只读。

Terre 正常时，`connectionStatus` 应为 `responded`，`mappingStatus` 为 `verified`。这个配置下 `writeToolsEnabled` 为 `false`。

- App 能读到 Skill，但模型说找不到 MCP 工具时，先确认对话属于这个项目。示例用 `eager` 把两个入口工具直接注册为 `mcp_webgal_webgal_status` 和 `mcp_webgal_scene_read`。实测默认按需加载时，App 已连接 server，模型第一轮仍报告工具不可用。也可让支持按需调用的模型使用 `call_mcp_tool`，服务器名填 `webgal`。[Antigravity 工具加载](https://antigravity.google/docs/mcp/#tool-loading-lazy-vs-eager)
- 修改启动参数或素材源后，须让 MCP 以新配置重连。App 若仍返回旧配置或在重连首轮报告 `unknown tool`，等连接就绪后先复测 `webgal_status`。若没有重连，可在方便时重开 App，再打开测试项目。已有写会话也要重新交接和审阅。
- App 的工具调用权限与每批 WebGAL 工程写入的人工批准分别生效。按需允许本次工具调用，仍按下节完成 Terre 交接和正式计划批准。

## 3. 启用受控写入和 Live2D 导入

在工作区 MCP 配置的 `args` 末尾追加 `"--state-root", "C:/WebGAL-Lab/private-write-state"`，重连后确认 `writeToolsEnabled: true`。状态目录应与所有工程和素材源互不包含。写入前先看只读草案。在 Terre 保存并关闭该工程的全部编辑页，明确交接精确目标。待 App 展示正式计划，单独批准后再应用、回读和结束写会话。[受控写入工具参考](tool-reference.md#启用受控写入)

导入模型时，将允许读取的素材目录登记到 `sources`，例如 `{"id":"models","root":"C:/WebGAL-Lab/live2d-samples"}`。先用 `live2d_model_inspect` 检查依赖和可用动作、表情，再用 `live2d_import_plan` 生成草案。导入批次完成后重新检查工程中的模型入口，再为场景另做改动计划。若 App 找不到关键工具，可为本次所需的 `live2d_model_inspect`、`live2d_import_plan`、`change_plan` 或 `change_apply` 分别设置 `eager: true`。[模型导入和演出工具参考](tool-reference.md#live2d-模型与演出)

## 4. 检查 Web 导出里的 Live2D

按 [WebGAL 的 Live2D 指引](https://docs.openwebgal.com/live2D.html) 准备运行库。Terre 内预览时，实测将两份脚本放在测试工程根目录的 `lib/` 即可。Terre 4.6.7.0 原样导出的 Web 成品漏带了这两份文件，Chrome 能读对白，但 Haru 不会渲染。

保留 Terre 原样导出的目录。将以下两份运行库复制到导出副本中与 `index.html` 同级的 `lib/`。

- `lib/live2d.min.js`
- `lib/live2dcubismcore.min.js`

用本机 HTTP 服务打开导出副本，确认两个 URL 都返回 HTTP 200，再实际翻到有动作和表情切换的对白。此次测试保留了原样导出，另用修补副本复现完整播放。[WebGAL 部署与发布说明](https://docs.openwebgal.com/publish/)

## 实测结果

验收于 2026-11-28 在 **Windows 11 25H2（64 位）** 完成。使用 Antigravity App **2.36.0**、Node.js **24.9.0**、WebGAL Terre **4.6.7.0**、Chrome **158.0.8127.38**，MCP 基线为 `f850f83`。试验使用独立 Terre 工程、工作区级配置和本机回环端口。

| 项目 | 实机结果 |
| --- | --- |
| MCP 连接与读取 | 通过。只读模式发现 13 个工具，`webgal_status` 和 `scene_read` 在 App 中实际调用，场景 revision 与磁盘 SHA-256 一致。连接独立 Terre 后确认映射为 `verified`。 |
| 受控对白编辑 | 通过。启用写入后发现 23 个工具。真实 App 对话走完草案、Terre 人工交接、单独批准、应用、回读和结束会话。MCP 批次只修改指定场景，Chrome 播放了修改后的对白和下一句原对白。 |
| Haru Live2D 导入和演出 | 通过。26 个模型包文件在素材源、工程磁盘和 Terre HTTP 响应中的哈希一致。另一个受控批次写入两个演出指令，Chrome 中验证同一立绘从 `Idle / F01` 切换到 `TapBody / F02`。 |
| Terre 原样 Web 导出 | 导出完成，79 个 `game/` 文件与源工程一致。两份 Live2D 运行库返回 404，人物渲染未通过。 |
| 补库后的 Web 导出副本 | 通过。只新增两份运行库，Chrome 从副本播放两句对白，并显示 Haru 的动作和表情变化，无未捕获的页面异常。 |

### 尚未验收

- Creator 从审阅剧本到完整制作、Librarian 的共享库检索与跨 Skill 交接、Staging 独立工作流、Editor 选择性撤销，以及完整工程扫描。
- Live2D 增量导入、其它模型或 Cubism 版本和多立绘场景。
- 主动结束会话后使用旧会话写入、写入中断线后旧计划失效、回执丢失后的批次查找、选择性恢复及跨客户端并发写入。本次确认了配置更新后的重连和正常会话结束。
- Antigravity IDE、Windows 之外的 Antigravity App 环境，以及公开部署或桌面、Android 导出。CLI 的补验记录见 [CLI 实测结果](#cli-实测结果)。

## Antigravity CLI 接入

安装并登录 Antigravity CLI 后，在 PowerShell 检查 `agy --version`。按本指南准备 MCP 和专用 Terre 工程，在测试工作区放置同样的 `.agents/mcp_config.json` 和 `.agents/skills/`。从这个目录启动 `agy` 即可，无需打开 Antigravity App。先保留只读配置，仅传 `--config`。[Antigravity MCP 工作区配置](https://antigravity.google/docs/mcp/#global-and-workspace-server-configs)

```powershell
Set-Location 'C:/WebGAL-Lab/workspace'
agy --version
agy
```

在 CLI 对话中用 `webgal_status` 核对 `my-test-game`，再用 `scene_read` 读取 `start.txt`。实际回执应显示工程可读，即 `projectFiles.readable: true`。配置了 Terre 的情况下，连接和映射应分别返回 `responded`、`verified`。本次 CLI 实测中，`agy mcp list` 曾显示没有服务，而工作区里的实际对话仍能调用 WebGAL 工具。以工具回执确认连接。模型找不到工具时，可沿用上面的 `eager` 配置。

也可以用 `-p` 发一次只读请求，并用 `--output-format stream-json` 查看工具调用。若需要预先允许这两个只读调用，在测试工作区保存 `agy-read-settings.json`，并只对本次命令传入 `--settings`。[Antigravity Headless 模式](https://antigravity.google/docs/cli/headless/)

```json
{
  "permissions": {
    "allow": ["mcp(webgal/webgal_status)", "mcp(webgal/scene_read)"]
  }
}
```

```powershell
agy --settings './agy-read-settings.json' --output-format stream-json -p '用 webgal_status 检查 my-test-game，再用 scene_read 读 start.txt 的第一句。全程只读。'
```

写入遵循前面的 Terre 交接和单独批准流程。加 `--state-root` 后重连，并确认 `writeToolsEnabled: true`。草案、正式计划和批准可以在交互式 `agy` 里完成。需要自动化记录时，可用 `agy --input-format stream-json --output-format stream-json`，在同一个进程逐轮提交输入。每次运行 `agy -p` 都会启动新进程，即使使用 `--continue` 恢复对话，也需要在新 MCP 连接重新交接和生成正式计划。

### CLI 实测结果

2026-11-28 在 **Windows 11 25H2（64 位）** 的独立 Terre 工程验收，使用 Antigravity CLI **1.5.18**、Node.js **24.9.0**、Terre **4.6.7.0** 和 Chrome **158.0.8127.38**。MCP 基线为 `f850f83`。测试操作者经授权代做该工程的交接和计划审批。

| 项目 | 实机结果 |
| --- | --- |
| 连接、只读工具与扫描 | 实际调用 `webgal_status`、`scene_read` 和 `project_scan`，确认 Terre 映射正确，完整扫描了测试工程当时唯一的场景。 |
| Creator | 从审阅 Markdown 到受控写入，Chrome 播完三页并返回标题。 |
| Librarian 和 Staging | Editor 实际调用 Librarian 找到背景和 BGM，并通过 MCP 导入，Chrome 预览验证了素材加载、立绘构图及对白翻页。 |
| Editor 选择性撤销 | 只还原指定对白，保留后来独立修改的旁白。 |
| Haru 按需导入和增量导入 | 先导入 `Idle` 和 `F01`，再新增 `TapBody_2`、绑定的 WAV 和 `F02`。既有依赖哈希保持一致，Chrome 显示了动作和表情切换。人声的验收条件见下节。 |
| 会话与恢复 | 同一 CLI 连接结束写会话后，旧会话返回 `HANDOFF_REQUIRED`。新 CLI 进程能用 `planId` 找回已完成批次。交接后断线的旧计划失效以及指定文件备份恢复，由独立 MCP 客户端另行验证。 |

上述结果适用于 Windows CLI。Antigravity App 的实测范围仍以上面的表格为准。CLI 本轮未重复 Web 导出，写入途中断线后的部分批次恢复、跨客户端并发写入、Antigravity IDE 和非 Windows CLI 仍未验收。

### Haru 动作人声的验收边界

在原样 Terre 4.6.7.0 预览中，Haru 能完成 `TapBody_2` 动作，绑定人声未通过试听。实测发现两个独立问题。

1. Live2D 插件等待音频就绪再启动动作时，自动 `Idle` 可能先接管并调用 `pause()`，使 `play()` 在音频位置仍为 0 秒时中断。
2. 此版本的 WebGAL 在挂载 Live2D 模型时把 `SoundManager.volume` 设为 `0`。只绕过第一项等待时，浏览器虽记录到 `ended`，人工试听仍只听到 BGM。

**Haru 人声只在同时套用两项修正的独立浏览器预览中通过。** 当次预览让动作直接启动，不等待音频就绪，并将 Live2D 音量恢复到 `0.75`。Chrome 记录人声以非静音状态从 `playing` 播到 `ended`，约 3.04 秒，实际听测也确认成功。两项修正只注入测试页，未写入 Terre 共享运行库、源工程或原样导出。

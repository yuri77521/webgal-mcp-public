# webgal-mcp 工具参考

第一次使用请先看 [README 快速上手](../README.md#傻瓜式安装让-ai-自己帮你装推荐)。如果你想从文章开始创作，见 [Creator Skill 用法](../README.md#1-把一篇文章变成短篇视觉小说创作助手-creator)。本页说明工具、路径和写入限制。

## 环境要求与验证版本

- Creator 和 Editor 需要 Windows 或 Linux、Git、Node.js **24.x** 和 WebGAL Terre。
- 在 Linux 上导入 Live2D 模型包还需要 Python 3，以及支持 `renameat2(RENAME_NOREPLACE)` 的内核和文件系统。
- Librarian 需要 Python **3.10+**。Creator 或 Editor 通过 Librarian 查找素材时也需要 Python。

下表列出 Windows 验收使用过的版本。Antigravity 的平台范围、尚未验收项目及 Web 导出的 Live2D 限制见接入指南。

| 工具 | 本机版本 |
| --- | --- |
| Windows | Windows 11 25H2（64 位） |
| Codex | `0.167.0-alpha.4.1` |
| DeepSeek Harness（`dsh`） | `0.2.1-rc.5` |
| Antigravity App（Windows） | `2.36.0` |
| Antigravity CLI（Windows） | `1.5.18` |
| Git for Windows | `2.54.0.windows.1` |
| Node.js / npm | `24.9.0` / `11.6.0` |
| WebGAL Terre | `4.6.7.0` |
| Python | `3.12.10` |

[DSH 验收范围](deepseek-harness.md#验证范围与真机验收清单) · [Antigravity App 与 CLI 验收](antigravity-app.md#实测结果)

## 手动安装

准备 Windows、Git、Node.js 24、Codex CLI 和 [WebGAL Terre](https://github.com/OpenWebGAL/WebGAL_Terre/releases)。启动 Terre，在测试工程里保存一句开场对白。在 PowerShell 中下载并构建 MCP：

```powershell
git clone https://github.com/yuri77521/webgal-mcp-public.git
cd webgal-mcp-public
npm ci
npm run build
```

按下方[本机配置](#本机配置)登记工程和 MCP。要使用 Creator Skill，把 [`skills/webgal-creator`](https://github.com/yuri77521/webgal-mcp-public/tree/main/skills/webgal-creator) 整个目录复制到 `~/.agents/skills/webgal-creator`，在 Codex 中调用 `$webgal-creator`。如果找不到 Skill，重启 Codex。[Codex Skill 安装说明](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

编辑已有工程时，将 [webgal-editor](https://github.com/yuri77521/webgal-mcp-public/tree/main/skills/webgal-editor) 整个目录复制到同一 skills 目录。需要在场景里编排 Live2D 角色时，再把 [webgal-live2d](https://github.com/yuri77521/webgal-mcp-public/tree/main/skills/webgal-live2d) 整个目录复制到所用 Creator 或 Editor 旁边，保留原目录名。两者会在处理模型演出时读取它。普通工程和 Librarian 单独建库均可跳过这一步。

需要共用演出参考时，将整个 [webgal-staging](https://github.com/yuri77521/webgal-mcp-public/tree/main/skills/webgal-staging) 目录复制到所用 Creator 或 Editor 旁边，保留 `references/`。两端通过同级路径读取对应主题。单独咨询构图与时序时也可以直接调用 `$webgal-staging`。

### 单独安装 Librarian

普通素材管理与离线查询需要 Python 3.10 或更高版本。首次为 Live2D 建档或刷新模型信息，另需安装 MCP 并登记模型素材目录。

1. 从仓库中把整个 [`skills/webgal-librarian`](https://github.com/yuri77521/webgal-mcp-public/tree/main/skills/webgal-librarian) 目录复制到 `~/.agents/skills/webgal-librarian`，保留其中的 `scripts/`、`references/` 和 `agents/`。
2. 在 PowerShell 运行 `python --version` 确认版本。在新 Codex 对话中调用 `$webgal-librarian`，并提供素材库路径。可直接复制 [README 的接管示例](../README.md#3-给杂乱的素材库建目录找配乐素材管理员-librarian)。

根 `INDEX.md` 链接到可手动编辑的 Markdown 分册。Creator 和 Editor 使用 Librarian 的有界搜索与本机项目选材记录，可直接从故事初选延续到表情替换。换一个对话也可以复用该项目的选材记录，例如沿用原服装和姿态，只换表情。字段、标签分隔符和相对路径写法见[索引格式](https://github.com/yuri77521/webgal-mcp-public/blob/main/skills/webgal-librarian/references/index-format.md)。

## 本机配置

在仓库目录创建本机配置 `webgal-mcp.local.json`，用实际工程路径和 Terre 端口替换示例值。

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

### 启动前检查

在仓库目录执行以下命令。第一条检查 Node.js、MCP 版本和本机 Skills，第二条还会检查你指定的配置文件。

```powershell
node dist/cli.js doctor
node dist/cli.js doctor --config ./webgal-mcp.local.json
```

如果已安装命令行程序，也可以运行 `webgal-mcp doctor`。默认对照用户目录下的 `.codex/skills`，其他客户端请加 `--skills-dir <目录>`。Skills 没有独立版本号，`matches` 表示随附文件的内容一致（忽略行尾差异）。可选 Skill 缺失或不同只提示，不自动覆盖。

Doctor 输出 JSON，不修改配置或工程。未指定配置时不会自动查找客户端设置。指定配置后，它检查已保存的工程文件、已配置的本机 Terre API 和工程映射、素材来源目录能否打开，以及可选首版模板的入口文件。它不验证素材索引内容、写入权限或游戏播放。未配置 Terre 或首版功能不算故障。退出码 0 表示已检查项目通过，1 表示有故障，2 表示命令参数有误。

每次运行最多并行检查 4 个工程。同一次检查中，同一 Terre 地址共用 API 健康检查，每个工程仍单独核对场景目录映射，结果按配置顺序返回。

`config.firstBuildStatus` 的值为 `not_configured`（未配置）、`invalid`（配置失效或无法完成隔离检查）或 `ready`（已通过本次预检）。预检要求模板包含 `index.html`、`game/config.txt`、`game/scene/start.txt`，首版工作区与模板、工程、素材源和 Terre 工程库不得相同或互相包含。要检查普通写入状态目录，请同时传入启动 MCP 时使用的 `--state-root <目录>`，并核对 `config.stateRootChecked`。模板的文件名及各级目录名必须与上述大小写完全一致。状态目录会同时检查指定路径与解析链接后的实际位置，未创建的子目录按最近的现有父目录判断，检查不会创建目录。预检不会启用工具，实际创建前仍会检查完整模板和写入授权。

若看到 `projects[1].root`，请核对第二个工程的目录（从 0 开始编号）。单个工程目录不存在时，服务器跳过该工程，所有写入和首版工具暂停。用不带参数的 `webgal_status` 查看 `issues`。修正路径或移除失效登记并重启连接，再检查 `writeToolsEnabled`。重复 ID、非法 Terre 映射、指向普通文件的工程路径或失效的素材及首版目录仍会阻止启动。

### 本机播放验收

`playtest` 是独立 CLI，适用于受信任的本机 WebGAL 4.6.7 默认模板。需要已安装的 Google Chrome，安装依赖不会下载浏览器。可选的 [webgal-tester](../skills/webgal-tester/SKILL.md) 会配合现有 MCP 工具检查素材、定位场景和查看异常截图。无需开启写入工具。

先用 `webgal_status` 核实映射，再从 `preview_get_url` 取得工程地址。也可使用 `first_build_preview` 返回的临时地址，保持该连接开启。下面的端口和工程名仅供示例。

```powershell
node dist/cli.js playtest --url "http://127.0.0.1:3001/games/my-game/" --pages 3 --screenshots
node dist/cli.js playtest --url "http://127.0.0.1:3001/games/my-game/" --expect ./pages.local.json --choices 1,2
node dist/cli.js playtest --url "http://127.0.0.1:3001/games/my-game/" --scene ch2.txt --line 4 --vars ./vars.local.json --expect ./pages.local.json
node dist/cli.js playtest --url "http://127.0.0.1:3001/games/my-game/" --routes ./routes.local.json --screenshots
```

只选一种运行模式：单路线模式可从新游戏观察 1–50 页（`--pages`），或逐页核对 UTF-8 JSON 数组（`--expect`），也可配合 `--scene <路径> --line <1..1000000>`（及可选 `--vars <json>`，仅可与 `--scene`/`--line` 同用）通过本机内存中的 WebGAL 4.6.7 `preview-sync` 宿主直跳目标行并跳过标题界面；多路线批量模式 `--routes <json>` 与 `--pages`/`--expect`/`--recheck`/`--choices`/`--scene`/`--line`/`--vars` 互斥，最多 16 条路线，共享同一个 Chrome 浏览器进程并按路线使用全新上下文顺序执行（汇总输出 `{ ok, summary: { total, passed, failed }, routes }`）。`--vars` 与 `--routes` 文件上限分别为 64 KiB 与 256 KiB。`--expect` 数组示例如下。

```json
[
  { "speaker": "林", "text": "下雨了。" },
  { "speaker": "", "text": "街上空无一人。" }
]
```

每次 1–50 页。省略 `speaker` 跳过姓名核对，空字符串要求旁白。比较文字框中的可见文本，去掉首尾空白。忽略隐藏、完全透明、无显示面积或被边界完全裁掉的字形。透明占位字可由可见的描边或渐变子层绘制。全透明渐变不计入正文，无法辨识的填充效果需人工复核。相同姓名层只读一次，多种姓名同时可见或无法判断复杂裁切时不确认该页。此检查不能识别所有覆盖在文字上方的图层。选择简体中文菜单并从头播放，不使用个人浏览器资料。只支持 HTTP 回环地址的根目录或 `/games/<单个目录>/`。浏览器限制请求路径、阻止跨域和重定向、禁用 Service Worker、静音。仅运行可信模板。游戏脚本会在浏览器中执行，这些限制不能代替安全审查。

输出 JSON 包含实测页序、姓名、正文、文字框溢出提示及请求异常。加载事件按请求发起页记录。每页对白稳定后，最多再用约 5 秒等待请求完成和画面稳定。检查 WebGAL 的舞台动画、浏览器的有限时长动画及能与开场顺序对齐的剧本转场时长。采样窗口至少 450 毫秒，持续对照窗口起点的画面、黑屏判断及立绘边界。1280 × 720 测试视口下，静态立绘位置和尺寸各允许半个像素的误差，Live2D 立绘允许小幅待机呼吸边界抖动（位置 1%、宽高 2%），且 ID、素材、类别、加载状态及绘制顺序仍须一致；背景像素稳定性检查会遮罩已渲染 Live2D 包围框。超时以 `stage_unverified` 停止，剩余请求标为 `LOAD_UNVERIFIED`，返回非零退出码。长转场或持续动画也可能导致无法确认。采样不能证明未来不会再有变化。事件 `page: 0` 属于启动阶段，预加载可能早于素材实际使用。相同事件合并计数，超过 100 项的部分记入 `dropped`。纯静态场景下未安装的可选 Live2D SDK 返回 404 时忽略；若当前页确认使用 Live2D 模型（舞台对象、预期或已对齐开场剧本），则会回溯上报 `LIVE2D_SDK_MISSING`。截图保存在输出的临时目录 `folder` 中，按页码命名。不要将报告或截图提交到仓库。

退出码 0 表示达到本次目标页数且未检测到问题，1 表示发现问题或未完成，2 表示参数错误。`stop: limit` 表示达到页数上限，仍须核对 `ok`。遇到选项、无法识别的界面或长时间没有新的可辨识对话时停下。连续完全相同的台词可能无法区分。自定义模板、自动翻页、复杂排版、音频、角色遮挡和动态转场需要另行核实。运行真实 Chrome 回归测试时将环境变量 `WEBGAL_TEST_CHROME` 设为 `1` 后运行 `npm test`。

#### 演出预期和修正复验

可在每页中添加演出预期。以下示例要求第一张立绘出现在画面左侧，第二个角色已经退场，背景不能接近全黑。

```json
[
  {
    "speaker": "林",
    "text": "下雨了。",
    "black": false,
    "figures": [
      { "id": "lin", "asset": "school/normal.png", "x": 0.2 },
      { "id": "mei", "visible": false }
    ]
  }
]
```

- `id` 是引擎中的立绘对象 ID，姓名另行比对。默认要求在场，`visible: false` 要求退场。素材相对 `game/figure/`，`x` 是包围框中心相对画面宽度的位置，允许正负 0.05 偏差；可选指定 `kind`（如 `"live2d"`，不匹配时报 `KIND_MISMATCH`）。Live2D 容器未渲染出模型时报 `LIVE2D_NOT_RENDERED`，且在 `--recheck` 中不会把原有立绘问题误判为已修复。无法取得立绘数据时，有立绘断言的页面会失败。WebGAL 4.6.7 未通过 `window.PIXIapp` 暴露当前 Live2D `motion`/`expression`，动作与表情仍须结合 `scene_validate` 与截图人工确认。
- 每页在内存里采样截图上方 68% 的画面。RGB 三通道均不超过 12 的采样点占比达到 98% 时视为近黑。仅在指定 `--screenshots` 时保存图片。
- `stage.review` 记录未明确预期的退场、素材切换、立绘中心跨页位移超过画面宽或高的 25%、疑似黑屏、越界或遮挡风险，以及 Live2D 遮罩覆盖超过 90% 上半舞台时的 `LIVE2D_BG_UNVERIFIED`。包围框超过 35% 位于画面外，或两框在画面内的交集大于较小可见框的 65%，会提示复核。透明留白、运镜、表情差分和有意转场都可能触发提示。提示不改变退出码，`ok` 只表示自动断言与本次请求检查通过。
- `pages[].source` 按完整正文匹配浏览器加载的场景（最多 64 份，每份 1 MiB，总共 4 MiB）。从 `start.txt` 出发的纯线性静态对白标为 `unique` + `linear-prefix`；经确定性 `changeScene`、`callScene`/`return`、`jumpLabel` 或显式 `--choices` 路线追踪对齐的跨场景对白标为 `unique` + `traced-route`（`choicesTaken` 记录实际点击项；遇 `--choices` 越界或禁用分别停为 `choice_out_of_range` / `choice_disabled`）；经 `--scene` + `--line`（及可选 `--vars`）直跳对齐的对白标为 `unique` + `direct-jump`（报告附加 `jump` 实测信息与 `warnings`，明确直跳会重置前置场景 `GameVar`，除非通过 `--vars` 提供，且不证明从 `start.txt` 完整可达；本机 `preview-sync` 宿主单条 WebSocket 快照消息上限 512 KiB，且受 WebGAL 4.6.7 内置约 500 毫秒快速预览超时限制；宿主仅在收到命令 ACK 后接受 `stage.snapshot.updated`，收到 `kind: "error"`、未就绪、超时或未到达目标行分别停为 `sync_incomplete` / `sync_unsupported` / `sync_timeout` / `sync_incomplete`）。它不是引擎指令跟踪；遇到动态对白、`-when=` 条件、条件选项或预加载候选时，`unverified` 仅供手工查找。输出文件、原始字节 SHA-256、从 1 开始的行号和最近的演出指令候选。重复句、动态文本、预加载和版本变化可能导致 `ambiguous`、`unmatched` 或 `incomplete`。这些状态需人工核对。
- 每页可附加 `bgm` 预期（相对 `game/bgm/` 路径，空字符串 `""` 要求静音，省略跳过）。实测取自 `<audio id="currentBgm">` 的 `src` 属性：同源 `http(s)` URL 及 `/game/bgm/...`、`/games/<dir>/game/bgm/...`、`./game/bgm/...`、`game/bgm/...` 路径都会解析并 URI 解码为相对 `game/bgm/` 的路径；空或纯空白 `src` 归一化为 `""`；不符时报 `BGM_MISMATCH`，元素缺失、跨域 URL 或存在播放错误（`el.error !== null`）时返回 `null` 并报 `BGM_UNVERIFIED`。
- 每页可附加 `vocal` 预期（相对 `game/vocal/` 路径，空字符串 `""` 要求无新配音，省略跳过断言）。实测取自 `#currentVocal` 的原始 `src` 属性（页面存在 `#currentVocal` 或设置 `vocal` 预期时会写入 `stage.vocal`）。WebGAL 4.6.7 在翻到静音句时可能保留上一句的 `#currentVocal.src`：验收器监听 `#currentVocal` 的 `play` 事件（可捕获浏览器缓存内的同文件重播）并仅按 `resourceType === "media"` 记录精确匹配的 `game/vocal/` 资源请求（排除 `playEffect` 其他音档与 `<link rel="prefetch">`）。当未在本页触发 `#currentVocal` 播放或同文件 `media` 请求且 `src` 与上一页一致时，标记 `stage.vocalCarriedOver: true`，此时 `vocal: ""` 视为通过；若本页重新播放或发起了匹配的新语音请求但预期静音或曲目不符，则报 `VOCAL_MISMATCH`；元素缺失、跨域 URL 或播放错误（先于错误检查空 `src`）时报 `VOCAL_UNVERIFIED`。
- 将第一次 `--expect` 输出的 JSON 保存在工程外。修改后用新预览地址、相同的预期（以及相同的 `--choices`、`--scene`/`--line` 与 `--vars`）和 `--recheck` 复验。报告中的 `resolved`、`remaining`、`added`、`unverified` 分别是已消失、仍存在、新出现和无法复核的页面断言。跨报告先核对两次定位证据（`linear-prefix`、`traced-route` 或 `direct-jump` 须同种匹配，不得混用）、场景与行号，再比对页码、问题码和立绘 ID。`BGM_MISMATCH` / `VOCAL_MISMATCH` 复验时若新报告变为 `BGM_UNVERIFIED` / `VOCAL_UNVERIFIED`，则保持 `unverified`。演出复验还需正文和姓名一致。插页、定位不明或旧报告缺少顺序证据时，原问题列为 `unverified`，复验不通过。网络错误、复核提示和未覆盖页面另查。预期相同不能证明两个预览属于同一工程，请先核对工程身份和路线。

```powershell
node dist/cli.js playtest --url "http://127.0.0.1:3001/games/my-game/" --expect ./pages.local.json --recheck ./before.local.json --screenshots
```

### 登记到 Codex

在仓库目录登记到 Codex：

```powershell
$repoPath = (Get-Location).Path
codex mcp add webgal -- node "$repoPath/dist/cli.js" --config "$repoPath/webgal-mcp.local.json"
codex mcp list
```

重新打开 Codex，让它用 `webgal_status` 检查 `my-game`，并用 `scene_read` 读 `start.txt` 的开场对白。遇到问题可查[连接与试改排查](#连接与试改排查)。

也可以手动填写 Codex 的 `config.toml`：

```toml
[mcp_servers.webgal]
command = "node"
args = ["<absolute-repository-path>/dist/cli.js", "--config", "<absolute-local-config-path>"]
```

配置文件 `webgal-mcp.local.json` 可列出多个项目；每个项目有独立 `id`。工程的 `root` 是包含 `game/` 的目录；`terreGameDir` 是 Terre 的工程目录名。省略 Terre 地址和目录名时，仍可只读查看获准的文件。提交写入和取得预览链接需要配置对应的 Terre 工程。文件内相对路径以配置文件所在目录为准。

导入素材前，在配置文件的 `sources` 登记来源目录，例如 `{"id":"assets","root":"./my-assets"}`。导入工具只接受已登记的来源 ID 和目录内相对路径。

CLI 通过 stdio（标准输入输出）与客户端通信。直接在终端启动会等待 MCP 消息。若 Codex 找不到 `node`，可使用 Node.js 可执行文件的绝对路径。客户端仍按自身配置处理工具审批。

若通过 DeepSeek Harness（`dsh`）接入，请参见 [DeepSeek Harness 接入指南](deepseek-harness.md)（含 `Settings → MCP` 与 `cordis.patch.yml` 配置、`mcp__webgal__*` 工具命名及专属排查）。

## 读取工具

| 工具 | 用途 |
| --- | --- |
| `webgal_status` | 传入 `projectId` 检查本机工程、Terre 连接和工程映射，并给出下一步操作 |
| `project_list` | 只列本地配置登记的工程 |
| `project_inspect` | 工程类型、入口、配置摘要、Terre 映射核对 |
| `project_scan` | 检查已保存场景中的本机引用与静态警告（未知参数、异常音档、`changeFigureDiff` 变换重置风险），报告缺失项、未验证项和扫描范围；可选 `includeInfo: true` 显示 `REFERENCE_NONE` |
| `branch_analyze` | 静态分析全工程分支控制流、可达性、多结局（`end` 与最小选择深度）、死路、无条件死循环、缺失场景/标签目标，以及变量读写流（`VAR_UNDEFINED` 拼写建议与 `VAR_UNUSED`）；只读有界，可选 `includeGraph: true` 与 `includeRoutes: true`（输出 `routes` 与 `routesTruncated`，生成通往结局/死路的确定性选择路线） |
| `scene_list` | 递归列出场景并分页；返回路径相对于 `game/scene` |
| `scene_read` | UTF-8 原文、原始字节 SHA-256、BOM 和换行信息 |
| `scene_validate` | 解析磁盘或候选文本，检查静态引用、未知选项参数（`UNKNOWN_OPTION_FLAG`）、音档标头/体积极小异常（`INVALID_AUDIO_HEADER` / `SUSPICIOUSLY_SMALL_AUDIO`）与 `changeFigureDiff` 风险（`FIGURE_DIFF_TRANSFORM_RESET_RISK`）；默认省略 `REFERENCE_NONE`，传 `includeInfo: true` 可查看 |
| `asset_list` | 列出背景、立绘、BGM、语音、视频、动画目录的既有文件元数据；每项同时返回 `relativePath` |
| `asset_inspect` | 只读查询最多 32 个本机工程（`projectId` + `kind`）或素材源（`sourceId`）文件元数据（支持传入 `relativePath` 或自动规范化 `game/<kind>/` 前缀）：大小、SHA-256、PNG/JPEG/WebP 尺寸、PNG 非透明 `contentBBox`/`heightRatio`（可选 `computeAlphaBBox`，默认 `true`），以及 OGG(Vorbis/Opus)/WAV/FLAC/MP3 时长 `durationSec` |
| `asset_unused` | 跨已保存场景、`game/config.txt` 及已引用 Live2D 模型包检查未被引用的本机媒体素材（只读、有界：`maxItems: 100`、`maxHashedBytes: 128 MiB`、`maxSingleFileBytes: 100 MiB`、`timeMs: 5000`）；每项含 `relativePath`，支持 `cursor`/`limit` 分页；删除前先核对 `coverage` |
| `live2d_model_discover` | 在登记的素材目录内查找模型入口，比较候选及缺失的基础文件 |
| `live2d_model_inspect` | 按入口内容检查 Cubism 2 或标准 `.model3.json` 的依赖，区分动作组、组内成员和表情 |
| `live2d_model_entries` | 按动作、表情或依赖分页，返回原名、登记状态、播放文件和内容指纹 |
| `game_config_read` | `game/config.txt` 原文、版本及解析摘要 |
| `preview_get_url` | 返回配置对应的官方预览 URL；不打开浏览器、不遥控、不证明游戏已运行 |

## 实时预览同步工具（不写入磁盘，readOnlyHint: false）

| 工具 | 用途 |
| --- | --- |
| `preview_sync` | 向已核验映射的本机回环 Terre 发送 WebGAL 4.6.7 `preview.command.sync-scene` 跳行指令（`scene` + 1-based `line`）；不修改磁盘文件，仅尽力触发实时预览跳转，明确标注 `deliveryConfirmed: false` 与无 `gameId` 隔离限制 |

排查连接时，先运行 `webgal_status` 并查看 `nextSteps`。省略 `projectId` 可查看全局状态和如何选择工程。

- `projectFiles.readable` 表示 `game/scene` 目录检查和 `game/config.txt` 读取都通过。失败时有 `errorCode`，仍可查看 Terre 结果。
- `terre.connectionStatus` 区分 `not_configured`（未配置）、`no_response`（未收到 HTTP 响应）和 `responded`（收到响应）。收到响应后还需看 `capabilities` 是否核对通过。未收到响应时，需核对 Terre 是否在运行及配置端口是否正确。
- `terre.mappingStatus` 区分 `not_configured`（未配置）、`unverified`（证据不足）、`mismatch`（确认目录不匹配）和 `verified`（已核对一致）。实际预览、运行和导出由用户在 Terre 检查。
- `writeToolsEnabled` 表示是否启用了写入工具。`handoffRequired` 表示每批写入都需要人工交接。检查不查询当前会话，编辑器的未保存状态仍为 `unknown`。

分页参数是 `limit`（1–100）和 `cursor`。文件列表变化或 cursor 不匹配时重新开始列表。工具业务错误使用 `isError=true` 与错误码；参数 schema 错误由 SDK 报告。

`asset_list` 汇总时用 `missingKinds` 明确列出不存在的可选素材目录；指定不存在的 kind 会报错，不把缺失目录当作空目录。

## 连接与试改排查

| 看到什么 | 检查哪里 | 怎么重试 |
| --- | --- | --- |
| Codex 看不到 `webgal`，或 MCP 启动报错 | 用 `codex mcp list` 核对登记，确认 `npm run build` 成功且 `--config` 指向有效 JSON。工程 `root` 要存在，`terreUrl` 和 `terreGameDir` 如使用须一起配置，地址须为本机 HTTP loopback 根地址。 | 修正后重启 Codex，再运行 `webgal_status`。 |
| `projectFiles.readable: false` | 看 `projectFiles.errorCode` 和 `nextSteps`。检查 `root` 下是否有 `game/scene` 与可读的 UTF-8 `game/config.txt`。 | 改过本机配置时先重启 MCP，再检查该工程。 |
| `connectionStatus: no_response`，或有响应但 API 检查失败 | 核对 Terre 是否在运行、`terreUrl` 的端口是否正确，以及该端口返回的是否为 Terre API。 | 地址更改后重启 MCP，再运行 `webgal_status`。如果本机文件可读，也可以先继续只读练习。 |
| `mappingStatus: mismatch` 或 `unverified` | 核对 `root` 和 `terreGameDir` 是否对应同一个工程，并确认 Terre 和 MCP 均可访问。目录名使用实际文件夹名。 | 改过配置后重启 MCP，再检查。试改前等映射为 `verified`，并确认 `apiTest`、`openApi` 和 `readGameAssets` 均为 `available`。 |
| `writeToolsEnabled: false` | 检查 MCP 启动参数是否有 `--state-root` 和独立状态目录。 | 更新参数后重启 MCP，再确认 `writeToolsEnabled` 为 `true`。 |
| `HANDOFF_REQUIRED` 或 `SESSION_EXPIRED` | 确认本批已经在 Terre 保存、关闭该工程的编辑页，并由用户明确交接。 | 重新交接，生成新计划并再次确认后再应用。 |
| 生成计划时出现 `REVISION_CONFLICT` | 重新读取目标文件，核对后来保存的内容。 | 按当前内容重新交接和生成计划，核对改动后再应用。 |
| 应用失败、部分完成、结果不确定或回执丢失 | 保留 `planId` 并保持编辑页关闭。先用 `recovery_inspect` 核对磁盘和批次状态，并处理相关锁警告。 | 确认可继续编辑后再重开 Terre。若需重试，重新交接并生成新计划。 |

## 限制与数据边界

- 只读取已登记工程；路径和真实路径均检查，拒绝越界、Windows 特殊路径和 junction 逃逸。列表跳过链接，不递归跟随链接。
- 场景路径相对于 `game/scene`，不是任意文件读取接口。素材只返回元数据，不向模型传输二进制文件。
- 原文读取上限 1 MiB，整份工具结果上限 2 MiB，单次目录遍历最多 10,000 项，分页最多 100 项。本机 Terre 请求超时 3 秒/请求；输出超限会明确报错，不静默截断原文。
- 当前支持 UTF-8/UTF-8 BOM，拒绝 UTF-16、非法 UTF-8 和二进制。读取的是磁盘内容，不能表示 Terre 未保存 buffer。
- 解析成功不等于脚本完全有效；变量、URL、复杂模型的关联文件等可能无法静态验证。诊断保留这些限制，不把它们当作缺失本机文件。
- Terre 仅允许显式配置的 HTTP loopback 根地址，不跟随重定向，不通过系统代理请求远端。只调用已核对的 test、OpenAPI 与目录读取接口，不调用可能创建目录的用户状态/工程列表或任何写接口。
- 为保证路径边界、原始文件版本和有界分页，递归清单来自授权工程磁盘；官方 REST 用于连接、契约和逻辑路径映射交叉核对。不会使用静态服务的引擎回退来伪装工程文件存在。
- 不发送遥测或上传文件；工具返回内容交给 MCP Client，后续模型处理由客户端配置决定。
- 路径和读取期间的变化会尽量拒绝；不承诺对恶意本地进程提供文件系统沙箱。读取不代表获得工程写入权限。

### 素材导入限制

- 背景图、立绘、BGM、语音和视频超过 1 MiB 时走流式导入，单文件最多 **100 MiB**，流式部分每批合计最多 **128 MiB**。
- 不超过 1 MiB 的普通素材与场景、配置共用每批 **4 MiB** 的缓冲写入额度。场景、配置和普通导入的立绘 JSON 均限 **1 MiB/文件**。混合批次每批最多 **32** 项操作；纯素材批次（`import_asset` / `replace_asset` / `delete_asset`）每批最多 **128** 项操作，普通流式素材在纯素材批次内统一走流式复制。
- Live2D 模型入口 JSON 最多 **1 MiB**。完整模型包和按动作、表情分批导入的规则见 [Live2D 模型与演出](#live2d-模型与演出)。

## 导出前检查工程

让 Codex 运行 `project_scan`，只需传入 `projectId`。它递归检查 `game/scene` 下已保存的 `.txt`，按场景相对路径排序，跳过文件或目录链接。它从磁盘检查工程内的素材和跳转目标，外部 URL、编辑器缓冲区和游戏运行状态留给人工预览核对。

- 每个场景列出检测结果。问题包含行号、可安全显示的目标和原因。`missing` 表示确定缺失的本机文件，`unverified` 表示动态引用、外部 URL 或其他无法确认的项。`target` 仅显示可安全表达的工程相对路径。
- `scope` 列出总场景数、已检查数、未完成数及剩余范围。清单读取失败时总数为 `null`，错误码在 `inventoryError`。`complete` 表示本次已检查整个清单，缺失和待人工验证的项目仍需处理。
- 单次最多检查 100 个场景，清单最多处理 10,000 项，单个场景最多 128 KiB，场景与问题详情合计最多 128 KiB。5 秒预算在目录处理、读取和分析阶段之间检查，已经开始的单次文件系统或解析操作可以超出预算。`stopReason` 标出触发的上限。
- 还剩场景时，将 `scope.nextStartAfter` 作为下一次调用的 `startAfter`。可以用 `limit` 指定每批 1–100 个场景。遇到个别未完成的场景，可按原因处理后用 `scene_validate` 复查。工程在分批检查之间发生变化时，从头重新检查。

在 Terre 中预览关键场景并自行导出。

## 启用受控写入

```powershell
node dist/cli.js --config webgal-mcp.local.json --state-root "<absolute-private-state-directory>"
```

将同样的 `--state-root` 参数加入客户端启动 args，再重启 MCP 连接。状态目录必须在所有工程和素材来源之外，且不能包含它们；不使用游戏目录存放备份/日志。状态目录包含原始剧情和备份，不加密、不自动清理。相对 state-root 基于启动目录，建议使用绝对路径。

新增工具：

| 工具 | 用途 |
| --- | --- |
| `asset_source_list` | 列出已登记来源 ID，不暴露物理根目录 |
| `asset_source_inspect` | 来源文件原始 SHA-256 与大小，不向模型发送二进制 |
| `write_session_begin` | 记录本次用户保存/离开声明、工程以及精确路径 `paths` 或纯素材目录前缀 `pathPrefixes`（如 `game/vocal/*`，禁止 `game/scene/*` 与 `game/config.txt`）；未准备好时拒绝并撤销该工程先前交接 |
| `change_plan` | 创建/编辑场景、修改配置及导入/替换/删除素材的有界方案（纯素材批次最多 128 项，混合批次最多 32 项）；支持 `responseMode: "compact"`；无会话只生成不可提交草案 |
| `live2d_import_plan` | 审阅 Live2D 模型包及目标文件；交接后生成供 `change_apply` 使用的计划 |
| `change_apply` | 版本及来源复核、全部备份后提交；同计划同键幂等重放 |
| `write_session_end` | 结束写入会话并返回批次摘要。部分完成或结果不确定时，先核对恢复状态，再重开 Terre |
| `recovery_inspect` | 检查批次、当前磁盘、备份、锁；支持 planId 查询和历史分页 |
| `recovery_restore` | 仅恢复用户选定且当前版本匹配的旧文件，先备份恢复前内容 |
| `recovery_reclaim_lock` | 使用检查得到的 token 显式回收已确认死亡的 MCP 锁；活/未知 owner、维护残留均拒绝 |

先读取工程并形成草案。写入前，客户端必须通过正常用户交互取得**本次明确答复**：同工程所有编辑页已经成功保存并离开。然后以 `decision=saved-and-editors-closed` 和用户原始答复建立会话；未答复、尚未保存或保存失败时不能代填确认。`userAttested` 只是声明记录，不能证明所有 buffer 已保存；Server 无法验证声明确实来自人类。旧答复不能用于重启后的新会话。

会话默认 5 分钟，绑定连接、工程和精确目标范围。交接后重新生成方案，确认改动后应用并回读，最后结束会话。遇到部分完成或结果不确定时，先用 `recovery_inspect` 核对磁盘并处理相关锁警告。确认可继续编辑后，用户再重新打开 Terre 编辑页预览或打包。`webgal_status.writable=false` 表示没有不带会话的全局写权限。是否启用写入工具见 `writeToolsEnabled`。

路径和操作约定：

- 会话/恢复的 `paths` 为工程相对路径，例如 `game/scene/start.txt`、`game/config.txt`；`write_session_begin` 也可传入纯素材目录前缀 `pathPrefixes`（例如 `game/vocal/*`），单会话内可顺序提交多批 `change_plan` → `change_apply`，`write_session_end` 会汇总全部批次。
- `create_scene` / `edit_scene` 的 path 相对于 `game/scene`；创建内容由 text 提供，编辑支持三种互斥模式之一：UTF-16 半开范围 `edits`（`{start,end,text}`，不计文件头 BOM，按原文排序不重叠且不切断 emoji）、唯一文本替换 `replaceEdits`（`{target,replacement,occurrence?}`，其中 `occurrence` 仅接受 `"unique"`；目标不存在报 `EDIT_TARGET_NOT_FOUND`、多重匹配报 `EDIT_TARGET_AMBIGUOUS`）或行号范围替换 `lineEdits`（`{startLine,endLine,text}`，1-indexed，保留既有行尾，故 `text` 不要自带结尾换行以避免双换行，空 `text` 整行删除不留空行）。`EDIT_OVERLAP` 同时适用于 `replaceEdits` 与 `lineEdits`；上述三类编辑定位错误均以 `committable: false`、`planId: null` 和 error 诊断返回，不会抛弃草案或修改磁盘。所有模式均保留原文件 CRLF/LF 行尾与 BOM。
- `import_asset`（仅新建）、`replace_asset`（替换既有文件，须提供 `expectedTargetRevision`；内容相同时返回 `NOOP_IDENTICAL_CONTENT` 且不调度冗余写入）和 `delete_asset`（删除既有文件，须提供 `expectedRevision`）的 path 相对于对应 kind 目录；执行顺序为素材导入/替换 → 创建场景 → 编辑场景 → 编辑配置 → 删除素材。删除前会按批次后虚拟场景与配置检查引用：仍被引用时报 `ASSET_STILL_REFERENCED` 并阻断提交，覆盖不完整（或同批替换了 `game/figure/**/*.json` 清单）时报 `ASSET_REFERENCE_CHECK_INCOMPLETE`，存在同类动态引用时报 `ASSET_DYNAMIC_REFERENCE_PRESENT` 警告。
- `change_plan` 支持 `responseMode: "full"`（默认）或 `"compact"`，以及 `includeInfo: false`（默认省略 `REFERENCE_NONE` 杂讯，传 `true` 可完整查看；不影响 `NOOP_IDENTICAL_CONTENT`）；紧凑模式返回 `summary`（按类型计数、总字节与诊断级别计数）、精简 `operations` 并过滤 `info` 级别诊断（因此 `NOOP_IDENTICAL_CONTENT` 会体现在 `summary.diagnosticCounts.info` 与 `operations[].noOp` 中），适合大批量素材导入。
- `edit_config` 使用 `game/config.txt` 的 `expectedRevision` 和 `{key,value}` 更新。可以修改已识别的字段（例如 `Game_name`、`Description`、`Title_img`）或在格式明确时追加这些字段；其他字段和注释原样保留。目标字段重复、格式不明确或值不受支持时会拒绝写入。
- 方案提供原始 hash、有界前后文本和实际修改处 diff，截断明确标记。静态诊断会考虑本批次新增与删除文件；它不证明游戏最终能运行。
- 流式计划只记录来源 ID、相对路径、大小和版本。应用时重新计算来源与暂存文件的 SHA-256，验证后发布。素材原样复制，不下载、不转码。文本编辑最多 256 个范围/操作。
- `recovery_restore` 支持纯素材批次最多 128 项；恢复已删除且当前磁盘不存在的素材时传 `expectedRevision: null`，若目标路径已存在新文件则拒绝覆盖。

冲突时不提供 force。failed、partial、uncertain 结果带 `isError=true` 和批次状态，必须检查实际磁盘后再决定，不能自动重试覆盖；complete 也可能带锁释放警告。多文件不具备原子性，hash 与外部写入之间仍有竞争窗口。

保留 planId：回执丢失或进程重启后，可用 `recovery_inspect` 的 projectId + planId 查到已完成或未完成批次，不需要旧会话；旧会话不能恢复写权限。无过滤时仅发现未完成批次，`includeCompleted=true` 可查历史，分页使用 offset/limit。恢复必须有新鲜交接及用户选择，拒绝后来的人工修改，不删除新建文件或备份。崩溃维护 guard 和 staging 残留需操作者核对处理，不自动清除；手动打包前先检查残留。

流式素材的恢复报告还列出 `sourceBytes`、`stagingBytes` 和 `stagingVerified`。计划内容是否已发布看 `diskState`，暂存是否残留看 `stagingPresent`。出现空间不足或中断时，先根据这两处确认磁盘状态再决定是否重做。

## Live2D 模型与演出

同一个角色的每套模型各用自己的入口。把动作和表情分开选，即使它们同名。以 WebGAL 4.6.7 为例，`-motion=Tap` 播放组内第一个成员；要选另一个成员，在游戏副本登记单独的动作组，并保留该成员的声音。磁盘上额外的表情文件也要先登记，随后才能用登记名调用。两类登记都应出现在可审阅的导入草案中。

1. **发现和检查模型。** 用 `live2d_model_discover` 提供 `location` 与可选的相对 `directory`，按 `modelPath` 排序分页。候选会区分 Cubism 2 `model.json`、Cubism 3 `.model3.json` 和无法确认的入口。再用返回的 `modelPath/rootPath` 调用 `live2d_model_inspect`。`rootPath` 是依赖解析边界，可保留素材包内跨目录引用，同时拒绝越界读取。返回依赖路径相对模型目录，`counts` 是完整计数，数组超过报告上限时用 `live2d_model_entries` 取全量。
2. **分页取可调用项。** `live2d_model_entries` 接受 `kind`（`motion`、`expression`、`dependency`）、`prefix`、`offset`、`limit` 和 `expectedRevision`。前页的 `revision` 可传给下一页防止入口清单变化。动作项含 `motionGroup/motionIndex/sound`，表情项区分 `registered/unregistered`。每个动作或表情文件都有 SHA-256 `fingerprint`，manifest 没变但动作文件被替换时仍能触发已登记播放结果的复核；依赖项指纹为 `null`。源码桥接可调用 `snapshotLive2dCatalog(config, location)` 一次取得 `{ report, items }`。
3. **审阅导入。** `live2d_import_plan({ projectId: "my-game", sourceId: "assets", modelPath: "hero/hero.model3.json", targetDirectory: "hero" })` 返回草案。核对 `paths`、文件大小和 SHA-256、`bundleRevision` 与 `blockingIssues`。可用 `extraPaths` 指定相对于模型目录的额外模型、图片或音频文件。完整模型包限一批；按动作或表情选取资源时可分批。每批最多 32 个文件、128 MiB，单个资源最多 100 MiB，模型入口 JSON 最多 1 MiB。目标在现有 `game/figure` 下。curated 草案把 `.chara`、`.mtn_exp` 等点号目录转换为 `_chara`、`_mtn_exp`，同步重写 Moc、贴图、动作、表情和 Sound 引用，并用 `gameEntry` 给出入口创建/更新的前后 revision、动作组成员、表情和资源引用变化。discover 识别出的自定义 JSON 入口会在同一相对目录归一为 `model.json`；标准 `model.json` 和 `.model3.json` 名称保持原样。正式计划内部保存来源路径到游戏副本路径的 `sourceMappings`。
4. **交接后应用。** 在 Terre 保存并关闭工程的全部编辑页，明确交接草案中的精确 `paths`。再次调用导入计划，补上 `sessionId` 和 `expectedBundleRevision`。审阅正式计划后另行确认应用，再调用 `change_apply` 和 `write_session_end`。应用模型包在 Windows 上需要安装在标准位置的 PowerShell 7，在 Linux 上需要 Python 3 与支持 `renameat2(RENAME_NOREPLACE)` 的内核/文件系统，用于以不覆盖方式发布目录并保留已占用的名称。模型入口最后发布。中断时用 `recovery_inspect` 查看 `modelBundle`、`directories`、各文件的 `diskState` 和暂存信息。若某个目录留下暂存，目录记录的 `stagingPath` 会列出它相对于工程根目录的路径。重试前先确认现场；依赖批次已部分写入时，用原 `bundleRevision`、原批次 `batchIndex` 和失败计划 `previousPlanId` 重新审阅并续跑。
5. **编排演出。** 用 `scene_read` 找到确切对白和立绘上下文，根据模型检查结果选动作组和表情。用 `scene_validate` 检查完整候选文本，再用 `change_plan` 审阅该段修改。动作和表情更新时保留原立绘 ID、站位和其他必要参数。用户交接、确认应用并交回后，在 Terre 重新打开场景并预览。

`scene_validate` 返回 `live2dIssues`，`project_scan` 在每个场景下列出同一组诊断，包含行号、模型入口和可安全显示的依赖或参数。静态分析使用 WebGAL 4.6.7 的动作组和表情名称规则。实际渲染、动作混合和导出由 Terre 验证。Cubism 运行库由使用者按 [WebGAL 文档](https://docs.openwebgal.com/live2D.html) 配置。

### 按剧情导入和补项

例如，素材源 `models` 下有 `haru/runtime/haru.model3.json`。下面的只读草案选择 Tap 的第二个成员，同时给已有文件 Smile 补登记。先用检查结果核对实际文件名；`memberIndex` 从 0 开始。

```json
{
  "projectId": "my-game",
  "sourceId": "models",
  "rootPath": "haru",
  "modelPath": "haru/runtime/haru.model3.json",
  "targetDirectory": "haru-stage",
  "mode": "curated",
  "motions": [{"name": "Tap", "memberIndex": 1, "outputName": "Tap_2"}],
  "expressions": [{"name": "Smile", "file": "expressions/Smile.exp3.json"}]
}
```

后续补动作沿用相同的 `targetDirectory`。审阅资源清单、游戏入口的新增登记以及返回的实际调用名。需要分批时，每批分别审阅、交接、应用并读回；最终入口发布成功后才把模型写进场景。例如需要边鞠躬边哭时，在同一个 `changeFigure` 上设置 `-motion` 和 `-expression`。表情单独变化时保留相同的模型路径、figure ID 和槽位，只指定这次要换的表情。


## Creator 隔离首版

在本机 JSON 配置中加入可选的 firstBuild，并用 --state-root 启动 MCP。下例中的目录应预先存在；templateRoot 指向含 index.html、game/config.txt 和 game/scene/start.txt 的可信本机空白 WebGAL 播放模板。root 专用于隔离首版，应与模板、所有素材源、普通写入状态目录和 Terre 工程目录分开。terreGamesRoots 列出本机 Terre 管理的工程库目录；没有 Terre 工程库的测试机可用空数组。

```json
{
  "version": 1,
  "projects": [],
  "sources": [],
  "firstBuild": {
    "root": "C:/WebGAL-FirstBuilds",
    "templateRoot": "C:/WebGAL/Templates/Blank",
    "terreGamesRoots": ["C:/WebGAL/TerreGames"]
  }
}
```

- first_build_begin 记录当次用户确认的原话、剧本 SHA‑256、必交场景清单（含 start.txt）、可设置的配置键、必交素材的精确源版本及目标，以及可选的必交 Live2D 模型包范围（`live2dModels`，含无项目 ID 的 `expectedModelRevision`）。服务为新工程分配 runId，普通项目工具无法对该 runId 建立 Terre 写入会话。
- first_build_apply 使用 runId、原剧本 SHA‑256、批次键与普通写入 operations。每批上限仍适用。服务器使用同一个授权范围逐批校验、备份、写入与读回。同一批键和内容可以查回已核对结果。当前授权最长四小时，随连接关闭、取消、暂停或交付结束。
- first_build_import_live2d 在同一隔离首版授权范围内按 `curated`（支持超过 32 档的多批次 `previousPlanId` 续传）或 `bundle`（单批）模式导入 Live2D 模型包，保留幂等回执并在交付前核对入口清单与全部依赖文件。
- first_build_inspect 显示当前制作状态、批次、交接记录和检查结果，亦可读取及验证单一场景。遇到 FIRST_BUILD_CONFIRMATION_REQUIRED，读取暂停原因及恢复信息，再向用户确认。MCP 重启后可用旧 runId 只读查询已核对、待核对的回执与历史交接记录。回执描述当时的结果，继续写入需要新的授权。
- first_build_preview 从独立快照提供本机 GET/HEAD 播放。完成必交场景、素材和 Live2D 模型后，配合 deliver: true 提交最后核对的 snapshotId。服务核对读回结果，返回同一快照及交付路径，并结束制作授权。播放服务随 MCP 连接关闭。first_build_cancel 撤销本次授权，保留工程、快照和回执。
- first_build_handoff 在首版已交付（`delivered`）后，凭新鲜的用户确认原话与对应 `snapshotId` 重验快照完整性与清洁度（禁止夹带内部元数据），通过同磁盘暂存与原子 create-only 发布将快照复制到已配置 `terreGamesRoots` 下的全新目录（绝不覆盖已有目录）。该工具不自动修改 MCP 配置文件，返回可直接粘贴的 `configSnippet`、预览地址提示与可选的 Terre 映射核验结果，并在构建目录保存交接回执。

隔离模式支持普通场景、配置、普通及流式素材、多批次 Live2D 模型包导入，以及受审批的 Terre 工程库交接。MCP 配置文件登记、恢复覆盖和发布仍由用户手动或按原有流程确认。

# OpenWebGAL 4.6.7 相容性

基线为 WebGAL 4.6.7 及同版 parser；分别核对 Terre 版本、具体游戏使用的引擎和模板。遇到新写法时，先查命令注册、处理函数及工程资产。「待实机」表示下列语义已核对，指定素材和模板下的画面仍需验证。

| 项目 | 状态与依据 |
| --- | --- |
| 静态图片差分 | **已变换的静态 PNG 禁用 `changeFigureDiff`；Ctrl 快进会重置变换。** 仅在确认静态 PNG 仍处于未修改的默认变换时使用 `changeFigureDiff`；已用 `setTransform` 的静态 PNG 改用 `changeFigure` + `setTransform -duration=0 -keep -next` 成对重申，见[静态图片差分与 Ctrl 快进](#静态图片差分与-ctrl-快进)。 |
| 位移、命名及临时动画 | **待实机。** 三类动画可选 current/default 基准；非并行命令会接管同目标。动画属性、帧格式、工程登记名都会影响结果。[变换参数](https://docs.openwebgal.com/script-reference/commands/setTransform.html) · [4.6.7 参数解析](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/util/getSentenceArg.ts) · [帧格式](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/Modules/animations.ts) |
| 进退场、硬切和清场 | **普通具名 PNG 随背景硬切已实测。** 版本、前置状态与首帧检查见[硬切配方](transitions-and-timing.md#普通-png-随背景硬切)。自定义进退场、粒子组合仍待实机。`setTransition` 记录设置，`pixiInit` 清除已登记的 Pixi 演出。[背景实现](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/gameScripts/changeBg/index.ts) · [转场设置](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/gameScripts/setTransition.ts) · [Pixi 清理](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/gameScripts/pixi/pixiInit.ts) |
| 整台取景、基础调色 | **待实机。** 原版有 `stage-main` 舞台容器和 `bg-main` 背景目标。变换字段包括 brightness、saturation。按目标轻调，观察人物肤色和背景边缘。[舞台](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/controller/stage/pixi/PixiController.ts) · [变换字段](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/Modules/stage/stageInterface.ts) |
| `setCamera`、`setLighting`、`setFilter` | **4.6.7 不适用作这些效果。** 前两项未注册，未知命令名可变成说话者并解析为 `say`。后一项有命令名，但处理函数返回空演出。[注册表](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/parser/src/config/scriptConfig.ts) · [parser 回退](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/parser/src/scriptParser/commandParser.ts) · [setFilter](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/gameScripts/setFilter.ts) |
| 交互正文分页 | **原版实机已验，范围为 4.6.7、默认 IMSS、1280×720、中文及中英混排样本。** 独立阅读页可手点，长段末字需在正常画面核对。其他字体与画幅待验。[文本框](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Stage/TextBox/IMSSTextbox.tsx) · [回想](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/UI/Backlog/Backlog.tsx) |

配方升为「原版实机已验」时，写明引擎、模板、前置状态和实际看到的变化。只有解析结果、素材清单或第三方环境截图时，保留待验。

## 静态图片差分与 Ctrl 快进

手点翻页曾在 4.6.7 默认 IMSS、1280×720 的同画布 PNG 中确认，具名人物移动后换表情时肩点连续，旁人留在原位。用户在 4.6.7 Terre 预览与导出、默认 IMSS、2560×1440 的场景实测，按住 Ctrl 经过 `changeFigureDiff` 时，先前 `setTransform` 设置的偏移和缩放可能回到 `position=(0,0)`、`scale=(1,1)`。

**已套用 `setTransform` 的普通 PNG 禁用 `changeFigureDiff`**——改用 `changeFigure` 带回原槽位和 ID（`-duration=0 -next`），紧接原有效变换的 `setTransform -duration=0 -keep -next`。仅在确认目标 PNG 仍处于未修改的默认变换时才可使用 `changeFigureDiff`。用户在该场景以两行换图替换差分后，手点和 Ctrl 快进均保持缩放与位置。[完整脚本示例](figure-and-composition.md#已变换的-png-换表情)

4.6.7 的 `changeFigure` 在换图时会为新图登记 `exitDuration`，省略时取默认的 160 ms。`changeFigure:none` 跳过登记，沿用当前立绘的退场时长。换表情时须带回原有的自定义时长，后续退场要硬切时才用 `0`。[换图实现](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/gameScripts/changeFigure.ts) · [4.6.7 默认值](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/constants.ts)

在 4.6.7 官方网页发行版中另用两组画布尺寸不同的合成 PNG 复核。默认模板、2560×1440 舞台、1280×720 浏览器视口中，Ctrl 快进经过原差分后，两张在场立绘的可见像素边界均改变。改用两行配方后，手点和 Ctrl 快进的换图前后边界均一致。

`changeFigureDiff` 仅限用于确认处于未修改默认变换的在场普通 PNG，通过 ID 或槽位找到图片；没有可替换对象或请求移除时，转用普通换图逻辑。Live2D、Spine 的动作与表情沿用模型流程。[差分实现](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/packages/webgal/src/Core/gameScripts/changeFigureDiff.ts)

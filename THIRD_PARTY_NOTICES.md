# 第三方许可与来源

webgal-mcp 的项目许可声明适用于其覆盖的项目内容。下列项目及素材各自适用原权利人的条款。依赖版本以 [仓库的 package-lock.json](https://github.com/yuri77521/webgal-mcp-public/blob/main/package-lock.json) 为准。

| 内容 | 适用条款和来源 |
| --- | --- |
| `@modelcontextprotocol/server` 和运行时依赖 `@modelcontextprotocol/core`，均为 2.4.0 | 包元数据为 Apache-2.0。仅在开发测试中使用的 `@modelcontextprotocol/client` 也来自同一 SDK。保留各包自带的 LICENSE，包括其中的 MIT 及文档 CC BY 4.0 声明。 [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) |
| `pngjs` 7.0.0，开发类型 `@types/pngjs` 6.0.5 | MIT。用于在本机读取播放截图像素，保留各包附带的许可。[pngjs](https://github.com/pngjs/pngjs) · [类型声明](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/pngjs) |
| `playwright-core` 1.66.1 | Apache-2.0。用于本机 Chrome 播放检查，浏览器由用户另行安装。[Playwright](https://github.com/microsoft/playwright) |
| `webgal-parser` 4.6.7 | MPL-2.0。该 npm 包标注 MPL-2.0，许可全文及对应源码可在 WebGAL 的 4.6.7 版本查阅。 [上游许可](https://github.com/OpenWebGAL/WebGAL/blob/4.6.7/LICENSE) · [解析器源码](https://github.com/OpenWebGAL/WebGAL/tree/4.6.7/packages/parser) |
| `zod` 4.6.7 | MIT。原署名为 Copyright (c) 2025 Colin McDonnell。完整许可随上游包提供。 [Zod](https://github.com/colinhacks/zod) |
| [CLA.md](CLA.md) | 改编自 Project Harmony 的 HA-CLA-I v1.0，沿用 CC BY 3.0 Unported。原模板、许可和修改记录见该文件。 [Harmony 原模板](https://www.harmonyagreements.org/docs/ha-cla-i-v1.pdf) |
| WebGAL、Terre、DeepSeek Harness、Antigravity | 用户按需另行获取。文档中的引用指向相关上游。隔离首版使用调用者指定的本地模板，模板中的引擎和素材仍适用各自条款。 [WebGAL 源码及许可](https://github.com/OpenWebGAL/WebGAL) · [Terre](https://github.com/OpenWebGAL/WebGAL_Terre) |
| Live2D Cubism SDK/Core、Haru 和 Mao 等样本 | GitHub 源码与项目单独打包的 npm 产物均未包含这些运行库或模型文件。文档有格式示例和验收描述。样本或运行库的权利须依各自许可取得。项目 CLA 只涵盖贡献者有权授予的部分。对外提供包含这些内容的游戏、截图、录像或 Trace 时，分别核对条款、署名与分发权限。 [Core 许可](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html) · [样本条款](https://www.live2d.com/en/learn/sample/model-terms/) |

源码与项目单独打包的 npm 产物均由调用方另行安装依赖。若以后把 `node_modules`、依赖代码、引擎或游戏附件一同分发，须按实际随附文件保留上游许可证、署名和声明，并满足对应的源码提供条款。

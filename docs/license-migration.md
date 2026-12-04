# v1.0 授权迁移审阅

**状态：本地审阅候选，迁移与 CLA 尚未正式启用。** 候选声明选择 `AGPL-3.0-or-later`。审阅基线为 [公开 main 的 2980bf1](https://github.com/yuri77521/webgal-mcp-public/commit/2980bf14fb55fa18d22c3fad0b6e60dd75a7ac55)，其中本项目采用 [PolyForm Noncommercial 1.0.0](https://github.com/yuri77521/webgal-mcp-public/blob/2980bf14fb55fa18d22c3fad0b6e60dd75a7ac55/LICENSE)。公开历史从 [8bb964d](https://github.com/yuri77521/webgal-mcp-public/commit/8bb964d8ce0b86a6b314c054c646d200fab3e095) 起采用该许可。已取得的历史版本按当时的许可证使用。

## 旧贡献核对

核对了基线可达提交、初始快照来源、GitHub 合并 PR 与提交作者记录，以及下表外部贡献的公开 PR 讨论和审查。Git 作者、PR 提交者、合并者及 GitHub 的提交签名状态提供来源线索。这些记录用于核对贡献来源。迁移前根据实际权属和授权证据确认覆盖范围。维护者已联系另一位贡献者 `kirishimarisano-rgb`，目前待回覆。

| 范围 | 来源与结果 | 发布前核对 |
| --- | --- | --- |
| 维护者有权授权的原创内容 | 本次迁移决定覆盖维护者有权授权的代码。公开历史中，除下列 PR #8、#12 外，#1–7、#9–11、#13–22 的 GitHub PR 提交账号均为 `yuri77521`。其中 [PR #22](https://github.com/yuri77521/webgal-mcp-public/pull/22) 的提交 [ac6f15d](https://github.com/yuri77521/webgal-mcp-public/commit/ac6f15d0be64175216024d3a8d5a9a828fc32279) 虽用不同的 Git 显示名，GitHub 将其映射到同一维护者账号。 | 可迁移范围限于实际持权或已获充分授权的部分。结合初始快照溯源，确认有无联名、受雇成果或外部引入。 |
| 初始源码快照 [8bb964d](https://github.com/yuri77521/webgal-mcp-public/commit/8bb964d8ce0b86a6b314c054c646d200fab3e095) | 公共提交没有关联 GitHub 账号。与交付前的源历史按路径比较，56 个文件中 50 个内容对象相同。另 5 个同路径文件的改动只涉及 `.gitattributes`、`.gitignore`、README 和两个 npm 元数据文件，新增文件为历史许可证。源历史含通用的项目贡献者署名。 | **待查。** 通用 Git 署名本身无法证明有另一位权利人。以原始贡献及权属资料核对范围。改写 Git 署名不能解决权属问题。 |
| [PR #8](https://github.com/yuri77521/webgal-mcp-public/pull/8) · DSH 接入 | 由 `kirishimarisano-rgb` 提交，合并提交 `95393ed`。初始实现 [9682dd1](https://github.com/yuri77521/webgal-mcp-public/commit/9682dd121b195a5baeb346d467aea482bce4463d) 在 GitHub 上关联 `web-flow`，实际作者及权利来源仍需向 PR 提交者核对。后续 [e02ad5b](https://github.com/yuri77521/webgal-mcp-public/commit/e02ad5b53c1ae101ad88077aaab6ed2159217bcc) 关联该外部账号。其余合并和文档提交 `716eab6`、`408c864`、`dffffea` 关联维护者账号。 | **已联络，待回覆。** 现有公开记录不足以确认重授权。收到回覆或签署件后，核对实际贡献人、旧提交范围、DSH 支持代码、文档、测试及后来保留的修改。 |
| [PR #12](https://github.com/yuri77521/webgal-mcp-public/pull/12) · Linux 与 Live2D 目录发布 | 由 `kirishimarisano-rgb` 提交，原实现 [e9e738c](https://github.com/yuri77521/webgal-mcp-public/commit/e9e738c755ec9d7be32ee5f6ebb010301a86feb3)，上游同步 `b06143d` 关联维护者账号。进入 `main` 的 squash 提交为 [8916b0a](https://github.com/yuri77521/webgal-mcp-public/commit/8916b0ada367ca7562d47c8562112ddfc716c4a1)。 | **已联络，待回覆。** 现有公开记录不足以确认重授权。收到回覆或签署件后，核对原始与 squash 提交、Linux 实现、CI、测试、文档及保留的衍生改动。 |
| 独立第三方内容 | 当前源码和项目单独打包的 npm 产物中，依赖按包引用。Live2D 样本与运行库用于独立验收，文档中有引用和示例。 | 对第三方内容继续使用原许可与声明。查看[第三方许可与来源](../THIRD_PARTY_NOTICES.md)。 |

如已有有效签署件，先核对真实签署人、授予对象、条款、版本、签署记录及涵盖的 PR / commit。若 CLA 已覆盖相关旧贡献，且授权足以按 AGPL-3.0-or-later 发布，就可以使用该证据。在行使 Option Five 时，继续兑现按实际提交当天许可证提供这笔贡献的承诺，包括提交时适用 PolyForm 的贡献。若证据不足，可取得足够的授权，或在发布树中排除仍未确认的贡献及未获授权的衍生部分，并复核替代实现和分发内容。

## 待确认事项

| 尚待完成 | 需要的证据或操作 |
| --- | --- |
| 初始快照 | 根据早期来源资料补查 `8bb964d` 所含原创内容的权属，以及是否包含需单独授权的内容。 |
| PR #8、#12 | 等待回覆。收到证据后核对实际贡献、旧提交、所需权利，以及每笔贡献的真实提交日和当日条款。只公开必要的核验结果。 |
| 启用正式 CLA | 由 `yuri77521` 在私人签署件中填真实姓名，让贡献者在签署前核对。启用时固定正式文本版本，按[签署流程](../CONTRIBUTING.md#签署和记录)交换和保存双方签署件。 |

## 核对发布产物

正式发版前，确认候选中的权利范围和状态与最终 Git tag 一致，并从该 tag 生成源码包。核对包内 [LICENSE](../LICENSE)、项目授权声明与[第三方声明](../THIRD_PARTY_NOTICES.md)。游戏导出、Trace、测试用本地素材以及含依赖的附件均需单独核对。若分发编译后的程序，应按 AGPL 的相应条款提供对应的源代码。

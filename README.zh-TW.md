# webgal-mcp

[简体中文](README.md) | **繁體中文** | [English](README.en.md) | [日本語](README.ja.md)

**讓 AI 助手直接幫你讀劇本、查漏圖、改對白、理素材的 WebGAL 創作小助手。**

平時做視覺小說，你可能需要一邊開著 WebGAL Terre 寫劇本，一邊把文字複製給 AI 潤飾，改完再手動貼回去。裝上 `webgal-mcp` 後，AI 就能在你的電腦上直接「看到」你的遊戲專案：

- 幫你讀出已經寫好的劇情對白，量測立繪尺寸與語音時長，並找出未被引用的冗餘素材
- 自動排查場景裡的漏圖、壞音檔、錯拼參數，以及分支斷鏈、死胡同、死循環和未定義變數
- 把一整篇文章整理成視覺小說劇本（支援隔離首版與 Live2D 匯入），先給你看草案再決定要不要用
- 幫你給雜亂的圖片、立繪和背景音樂建目錄，按氣氛搜尋素材
- 支援同步跳轉本機 Terre 即時預覽，並用本機 Chrome 自動跑通多分支、直跳行號、BGM 與語音實機驗收

整個過程只需要三個角色配合，分工很簡單：

| 角色 | 它負責什麼 |
| --- | --- |
| **你的 AI 工具**<br>（Antigravity、Codex 或 DeepSeek Harness） | 和你聊天、聽懂你的需求，並指揮下面的小助手幹活。 |
| **webgal-mcp（本工具）** | AI 讀寫遊戲專案的通道。負責安全地讀取你的遊戲檔案、檢查素材，並在**你點頭同意後**幫忙修改。 |
| **WebGAL Terre** | 你平時用來開啟、編輯、預覽和匯出遊戲本體的製作引擎。 |

---

## 開始前，只需要準備 2 樣東西

不用懂寫程式，也不用背指令。開始前，先確認電腦上有這兩樣東西就行：

1. **一個專門用來試手的 WebGAL 測試專案**
   - 如果還沒裝 WebGAL Terre，可以先去 [這裡下載 Terre](https://github.com/OpenWebGAL/WebGAL_Terre/releases)。
   - 在 Terre 裡新建一個空白測試專案，在開場隨便寫一句對白並儲存。
   - **安全提示**：第一次試用請用**測試專案**，不要直接拿辛辛苦苦寫好的正式作品來試手。
2. **一個支援自動操作的 AI 工具**
   - 目前已測試支援：**Codex**、**DeepSeek Harness（`dsh`）**，以及 Windows 上的 **Antigravity App / CLI**。
   - 理論上其他 AI 工具也可以使用。

> 小提示：電腦需要安裝 Git 和 **Node.js 24**；如果以後要用「素材管理員」整理圖片和音樂，還需要 **Python 3.10 或以上**。**不知道怎麼裝也沒關係**，下面會讓 AI 幫你檢查並一步步指導你。

---

## 傻瓜式安裝：讓 AI 自己幫你裝（推薦）

你不需要自己敲黑框指令，也不需要手動改設定檔。直接按下面 3 步操作，讓 AI 自己搞定：

### 第 1 步：把下面這段話複製發給你的 AI

開啟你的 AI 工具（Antigravity、Codex 或 DeepSeek Harness），新建一個對話，把下面整段話原樣發給它：

```text
請幫我自動安裝並設定 webgal-mcp，全程請用通俗易懂的繁體中文向我說明，不要堆砌技術術語。

請你按下面的步驟替我完成：
1. 檢查我的電腦環境：確認有沒有安裝 Git 和 Node.js 24（如果我要整理素材庫，再順便檢查 Python 3.10+）。如果有缺的，請直接告訴我最簡單的安裝方法，等我裝好後再繼續。
2. 下載並建置專案：從 https://github.com/yuri77521/webgal-mcp-public.git 下載倉庫，進入資料夾執行 npm ci 和 npm run build。
3. 閱讀倉庫裡的官方接入指南：先讀 docs/tool-reference.md，再根據我現在用的用戶端（Antigravity 請讀 docs/antigravity-app.md，DeepSeek Harness 請讀 docs/deepseek-harness.md）嚴格按照文件步驟設定。
4. 用簡單的話問我這幾個問題（我回答完你再繼續寫設定）：
   - 我的 WebGAL 測試專案資料夾在哪裡？（包含 game 資料夾的那個目錄）
   - 我現在有沒有開啟 WebGAL Terre？（如果有，幫我確認 Terre 的本機連接埠和專案資料夾名稱；如果只想先看看磁碟檔案，也可以先跳過 Terre）
   - 我想不想順便安裝額外的小助手？（創作助手 webgal-creator、改稿助手 webgal-editor、素材管理員 webgal-librarian、自動試玩驗收助手 webgal-tester，以及可選的演出參考 webgal-staging / Live2D 助手 webgal-live2d）
5. 替我產生設定檔 webgal-mcp.local.json，並把 webgal-mcp 登記到我現在用的 AI 工具裡。
   - 安全要求：第一次安裝請先設定成「唯讀模式」（不要加 --state-root），等測試成功後再說。
   - 如果我選擇了小助手，也請幫我把對應的 skills 資料夾完整複製到正確位置。
6. 全部配好後，告訴我是否需要重啟 AI 軟體，以及下一步怎麼測試。
```

### 第 2 步：跟著 AI 回答問題，並重開 AI 軟體

AI 會自己檢查環境、下載工具，並向你詢問測試專案的資料夾位置。把資料夾路徑發給它，等它提示「設定好了」，按提示**關掉並重新開啟一次 AI 軟體**，讓新設定生效。

### 第 3 步：發一句話，確認已經連上

重開 AI 軟體後，把下面這句話發給它（如果你的測試專案取了別的名字，把 `my-game` 換成你的專案代號）：

```text
請用 webgal-mcp 的 webgal_status 檢查測試專案 my-game。如果專案可讀，請用 scene_read 唸出 start.txt 的第一句對白。如果檔案不存在，請用 scene_list 列出場景讓我選。請回報 MCP 的實際結果，全程唯讀，不修改檔案。
```

如果 `webgal_status` 回報專案可讀，而且 `scene_read` 傳回剛才在 Terre 儲存的對白，就表示 **MCP 連線成功**。

> 在預設的**唯讀模式**下，`webgal-mcp` 不提供任何寫入磁碟檔案的工具（`preview_sync` 僅用於同步本機 Terre 預覽畫面，不修改檔案）。AI 客戶端的終端機、檔案編輯器等其他工具各有自己的權限。

### 以後想讓 AI 真正幫你改檔案？（開啟寫入模式）

等你熟悉唯讀模式、準備讓 AI 幫忙改劇本或匯入素材時，再把下面這段話發給 AI 即可：

```text
我現在想為 webgal-mcp 開啟「受控寫入模式」。請你按 docs/tool-reference.md（以及我目前用戶端對應的接入指南）幫我設定一個獨立的備份／狀態資料夾（放在遊戲專案和素材資料夾外面），把 --state-root 加進啟動設定裡，然後告訴我需要怎麼重啟並確認寫入功能已經開啟。
```

<details>
<summary>想自己動手安裝，或查看詳細排錯文件？點這裡展開</summary>

如果你習慣自己敲指令，可以直接執行：

```sh
git clone https://github.com/yuri77521/webgal-mcp-public.git
cd webgal-mcp-public
npm ci
npm run build
```

建立本機設定後，執行 `node dist/cli.js doctor --config ./webgal-mcp.local.json`。即使 MCP 無法啟動，也能檢查目錄和 Terre 連線。工程目錄缺失時連線會降為唯讀，修復後請重新啟動。

用本機 Chrome 自動翻頁、按指定選項（`--choices`）走多分支路線、直跳指定場景行號（`--scene --line [--vars]`，本機 WS 快照上限 512 KiB，受 WebGAL 4.6.7 約 500 毫秒快速預覽逾時限制）、批次跑多條路線（`--routes`），核對對白、姓名、立繪演出、BGM 與語音（依 `#currentVocal` `play` 事件與 `media` 請求精準判定沿用）並儲存截圖，詳見 [WebGAL Tester](docs/tool-reference.md#本机播放验收)。

常用新能力速查（詳見 [工具參考](docs/tool-reference.md)）：`branch_analyze`（分支／結局／變數流分析）、`asset_inspect`（圖片尺寸／透明邊距／音檔時長）、`asset_unused` / `replace_asset` / `delete_asset`（孤兒素材清理與安全替換）、`preview_sync`（WebGAL 4.6.7 預覽跳轉）。

詳細的設定格式、各用戶端接入方法、Live2D 匯入說明和常見報錯排查，請查閱對應文件（文件內文為簡體中文）：

- [工具參考與手動安裝（含 Codex 接入、受控寫入、Live2D）](docs/tool-reference.md)
- [Antigravity App / CLI 接入指南（Windows）](docs/antigravity-app.md)
- [DeepSeek Harness (`dsh`) 接入指南](docs/deepseek-harness.md)

</details>

---

## 裝好之後，你可以這樣讓 AI 幫忙

你可以按需要讓 AI 裝上不同的「小助手」，直接用平常說話的方式下指令：

### 1. 把一篇文章變成短篇視覺小說（創作助手 Creator）

> 「請用 webgal-creator 把這篇文章改成視覺小說。先給我看可以修改的劇本大綱和對白，我確認滿意後再一起挑背景圖、立繪和音樂。」

想從零開始做新作品時，還可以讓它使用獨立的新專案模式，避免影響到你原來的舊專案。詳見 [Creator 隔離首版說明](docs/tool-reference.md#creator-隔离首版)。

### 2. 給已有專案改稿、查漏圖、理素材（編輯助手 Editor）

> 「幫我找一下車站場景裡，小澪第二次說『沒事』的地方，先擬個修改草案改成『再陪我一下』，其他對白都不要動。」

> 「幫我檢查一下整個專案，看看有沒有漏圖、空音檔、未被引用的舊素材，再幫我量一下幾張新立繪的尺寸和非透明高度比例。」

改完儲存後，還可以讓 AI 透過 `preview_sync` 把本機 Terre 預覽跳到對應場景和行號附近核對效果。

### 3. 給雜亂的素材庫建目錄、找配樂（素材管理員 Librarian）

> 「請用 webgal-librarian 給我的素材資料夾建個目錄索引，不要改動原來的資料夾結構。建好後幫我找一首適合『放學後在車站告別』的背景音樂。」

只整理圖片和音訊時，也可以單獨使用素材管理員，還能自訂頭像等分類。詳見 [單獨安裝 Librarian](docs/tool-reference.md#单独安装-librarian) 與 [分類設定說明](https://github.com/yuri77521/webgal-mcp-public/blob/main/skills/webgal-librarian/references/index-format.md)。

### 4. 檢查多分支劇情與自動實機試玩（分支分析 + 測試助手 Tester）

> 「幫我用 branch_analyze 檢查整個專案的分支劇情，看看有沒有走不到的場景、死胡同、死循環或拼錯的變數名稱。」

> 「請用 webgal-tester 在本機 Chrome 裡按選項 1,2 試玩一下目前預覽，檢查對白、姓名框、立繪演出和 BGM 有沒有異常，並把截圖和報告給我。」

### webgal-mcp 如何保護專案檔案

`webgal-mcp` 內建了一套「先看再改、改前交接」的保護機制：

1. **預設唯讀。** 未設定 `--state-root` 時，`webgal-mcp` 不提供寫入工具。
2. **先出預覽草案**：開啟寫入模式後，AI 每次動手前都會先給你看打算改哪裡。
3. **你先儲存並關掉 Terre 編輯頁**：防止你在 Terre 裡寫到一半的內容被覆蓋，確認儲存並關掉頁面後，再告訴 AI「可以改了」。
4. **再次確認並自動留備份**：正式寫入前還會讓你單獨點頭一次，動手前會自動把原檔案備份到獨立的狀態資料夾裡。

---

## 新手常見問題

- **我完全不會寫程式，也能用嗎？**
  可以。你只需要會用 WebGAL Terre 和 AI 聊天，安裝和設定都可以直接照上面的「傻瓜式安裝」交給 AI 完成。
- **平時只讀劇本、改台詞，需要裝 Python 嗎？**
  不需要。只有用「素材管理員」整理或搜尋素材（以及 Linux 下匯入 Live2D 模型包）時才需要 Python 3.10+。Windows 下匯入 Live2D 模型包另需安裝在標準位置的 PowerShell 7。
- **AI 幫我檢查說沒問題，遊戲就一定不會出錯嗎？**
  不一定。工具只能檢查硬碟上已儲存的靜態檔案（例如圖片是否存在、語法有沒有明顯錯誤），無法代替實際執行遊戲。正式匯出和發布前，請務必在 WebGAL Terre 裡自己點開預覽測一遍。

---

## 版權與授權聲明

### 1. 專案授權

- 自正式發布的 `v1.0.0` 起，納入遷移範圍的 `webgal-mcp` 原創程式碼採用 **GNU Affero General Public License 第 3 版或（由你選擇）任何後續版本**（SPDX：**AGPL-3.0-or-later**）。
- `v1.0.0` 之前的歷史原始碼繼續按當時所附的 **PolyForm Noncommercial 1.0.0** 授權使用。[v1.0 授權遷移紀錄](docs/license-migration.md)

The original webgal-mcp code in the v1.0.0 release is licensed under the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

### 2. 白話看懂版權與使用規則

- **版權歸屬**：`webgal-mcp` 原創程式碼的著作權歸專案維護者（`yuri77521`）及對應貢獻者所有。
- **你做出來的遊戲版權歸你自己**：用本工具輔助創作視覺小說，**不會**讓你的作品自動變成開源軟體或受到 AGPL 約束。你的劇本、原創美術和音訊仍按你自己的版權條款處理。
- **能不能免費使用／商用？** 遵守 AGPL 條款即可使用 `v1.0.0`，包括用於商業遊戲開發。下載和使用本工具無須簽署 CLA。歷史版本的商用範圍以各自的授權條款為準。
- **能不能修改或二次分發本工具？** AGPL 允許修改和分享本工具。但如果你把本工具（或你的修改版）分發給別人，或者把修改版部署成網路服務讓他人透過網路互動使用，需按 AGPL 條款保留版權與授權聲明，並在適用時免費提供對應的原始碼。具體條款請以 [LICENSE](LICENSE) 原文為準（特別是第 4–6 條與第 13 條）。
- **想給本專案貢獻程式碼或文件？** 自 `v1.0.0` 正式發布起，個人貢獻者按指南透過私人郵件簽署 `webgal-mcp CLA 1.0`。協議基於 Harmony HA-CLA-I，採用 Option Five。貢獻者保留著作權。維護者可為納入專案的貢獻另行授權，包括閉源商業授權，並承諾同時按各筆貢獻實際提交當天適用的授權條款提供該貢獻。[貢獻指南及中文摘要](CONTRIBUTING.md) · [CLA 正文](CLA.md)

### 3. 第三方軟體、開源函式庫與素材聲明

- 本倉庫與本工具的打包產物**不包含** WebGAL / Terre 軟體本體，也**不包含**任何 Live2D 模型樣本（如 Haru、Mao）或 Live2D Cubism 執行庫，這些元件均需使用者按各自官方指引自行取得。
- 你在遊戲裡引入的 WebGAL 引擎、Live2D 模型／執行庫、背景、立繪、音樂、字型，以及本工具依賴的第三方開源元件（如 MCP TypeScript SDK、`webgal-parser`、`zod` 等），均各自適用原權利人的授權與條款。對外發布包含這些內容的遊戲、截圖或錄影前，請務必自行核對署名與分發權限。
- 完整的第三方開源依賴及來源說明，請參閱 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

## 免責聲明

使用 `webgal-mcp` 前，請先閱讀並理解以下聲明：

1. **按現狀提供，不作擔保與責任限制**
   本工具按「現狀（AS IS）」提供，不附帶任何明示或暗示的擔保，包括但不限於適銷性、特定用途適用性、不侵權或持續無故障運行。在適用法律允許的最大範圍內，專案維護者及貢獻者均不對因使用或無法使用本工具所引起的任何直接、間接、偶然、特殊或衍生損失（包括但不限於資料遺失、遊戲專案損壞、進度延誤或利潤損失）承擔任何責任。詳見 [LICENSE](LICENSE) 第 15–16 條。
2. **AI 行為與資料安全提醒**
   AI 可能會誤解你的意圖、產生不符合預期的內容，或提出錯誤的改動建議。請務必先在**獨立測試專案**中試用，並定期手動備份你的重要遊戲專案。啟用寫入功能後，請始終核對修改草案，並嚴格按照「先在 Terre 儲存並關閉編輯頁 → 確認計畫 → 寫入後回讀檢查」的流程操作。
3. **檢查結果不構成發布保證**
   工具的劇本驗證、素材掃描和匯入規劃僅針對本機磁碟上的靜態檔案，無法涵蓋動態變數、外部連結、編輯器未儲存內容或實際播放環境差異。遊戲的實際運行、渲染與匯出效果請以 WebGAL Terre 內的真實預覽和測試為準。
4. **本機運行與隱私邊界**
   `webgal-mcp` 僅在你的本機運行，不會主動向本專案維護者發送遙測資料或上傳你的專案檔案。但當你讓 AI 讀取劇本或專案資訊時，相關文字內容會被發送給你所使用的 AI 用戶端及其背後的模型服務商，請自行留意對應服務商的隱私政策，切勿把敏感隱私資訊、金鑰或未授權檔案暴露給 AI。
5. **內容合規與版權責任**
   使用本工具創作、修改或匯出的任何遊戲內容，以及使用者自行匯入的文字、圖片、音訊、字型、Live2D 模型等素材，其合法性、合規性與版權授權均由使用者自行負責。

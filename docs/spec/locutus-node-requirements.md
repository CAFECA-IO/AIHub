# AIHub 對 Borg 的需求：供應 AIHub 的 Locutus 節點映像

> 2026-12-16。AIHub 提出，由 Borg 專案處理。背景與 AIHub 端的設計：AIHub `docs/PLAN.md` 第 18 節（硬體與 Caloud 的 GPU 規則在 17.3）。
> 協定沿用 Borg 的 `borg-locutus-link/1`（Borg `docs/spec/locutus-platform-link.md`），AIHub 實作集線器端。l013 以連線時的能力協商擴充協定。

## DeepSeek l013

2027-01-02 更新。保留 DeepSeek-V4.1-Flash-1214、每槽 262,144 tokens、1 槽、8 核與 96 GiB。Caloud 維持 `gpu_singleton: true` 且省略 `gpu_memory`，預留整張卡。先套用 `0024_locutus_timing` 資料庫遷移，再啟動新版閘道與管理頁。等 `ghcr.io/cafeca-io/borg-locutus:l013` 可拉取後才替換 Compose 中的 l012 標籤，沿用資料卷、節點授權和模型權重。

### 送出長文前

只接受內部服務金鑰。以與 `POST /v1/chat/completions` 相同的完整 JSON 呼叫 `POST /v1/tokenize`。預檢不佔推理槽位、不預扣、不建立收據，也不回傳 token ID。滿載時仍可在分詞器有餘裕時預檢。預檢不保留排隊名額，正式呼叫會重新核對模型及計數。

```sh
curl --fail-with-body https://aihub.caloud.tw/v1/tokenize \
  -H "Authorization: Bearer $AIHUB_INTERNAL_KEY" \
  -H 'Content-Type: application/json' \
  --data-binary @chat.json
```

計數包含系統訊息、對話模板、推理設定、工具定義、強制工具前綴及結構化輸出格式。Strata 0.2.47 保留 8 個位置。可用輸出取「上下文減去輸入和保留量」與模型輸出上限的較小值。例如輸入 260,521，最多可生成 1,615。若要保留預設 16,384 的輸出空間，輸入應控制在 245,752 以內。

| 預檢欄位 | 用途 |
| --- | --- |
| `count`、`max_model_len`、`reserved_tokens` | 模型實際輸入量、上下文上限及引擎保留量 |
| `available_output_tokens`、`max_tokens` | 本次可用的輸出空間、套用請求上限後的輸出預算 |
| `fits_input` | 剩餘空間至少能生成一個 token。為 false 時請先縮短輸入，直接派單會收到 400 `context_length_exceeded` |
| `queue`、`tokenizer` | 預計使用的佇列及計數來源。預檢只接受 `strata` |

### 派送與取消

- `x-aihub-locutus-queue` 預設 `auto`。輸入不超過 131,072 tokens 走 `interactive`，超過走 `batch`。短文可指定批次。超過門檻又指定即時會收到 400。
- `x-aihub-locutus-max-wait-ms` 可設 0 到 600,000 的整數，0 代表沒有空槽就返回。預設即時最多等 10 秒，批次最多等 10 分鐘。這個時間只限制排隊，閘道的上游時限仍為 20 分鐘，包含排隊與推理。
- 先找相符的空槽。每個節點可另排三筆，最多兩筆等待中的批次。同類依序派送。兩類都有人等候時最多連續派三筆即時，再派最早的批次。工作開始後不搶占 GPU。取消已派送的工作時，l013 會在後端退出後確認釋放。
- 額滿時回 503 `locutus_busy`，等候逾時回 503 `locutus_queue_timeout`。兩者都有 `Retry-After: 10`，沒有推理用量。模型清單暫時隱藏全滿的模型。派送前再次檢查節點授權、供應商、回報時效、模型及版本。
- 對話回應標頭 `x-aihub-locutus-queue`、`x-aihub-locutus-tokenizer`、`x-aihub-input-tokens`、`x-aihub-max-tokens`、`x-aihub-queue-ms` 可核對分流與預算。若因上下文縮短輸出，`x-aihub-adjusted` 包含 `max_tokens`。
- l012 仍可對話，輸入標示 `estimate`。預檢遇到舊節點，或 l013 的分詞服務失效、逾時、繁忙時，回 503 `locutus_tokenizer_unavailable`。已協商的節點無法精確分詞時會停止派單。

### 管理頁驗收

1. 在「Locutus 節點」分別查即時與批次的執行、等待、取消確認及最久等待時間。先送一筆批次，再送批次及即時請求。確認待執行的即時請求優先，已執行的工作不受影響。另以等待上限 0 驗證快速拒絕。
2. 使用串流及非串流各測一次，核對分詞數、推理回報輸入量及簽章收據。核對預填與生成使用同一筆 Strata 回報。首段含推理文字，首個回答只計可見內容、拒答或工具呼叫。SSE 保活訊號及角色訊框不算輸出。
3. 管理頁取最近 200 筆已結算且有計時的請求，各組只用成功且有該欄位的樣本計算 P50 或 P95。缺值顯示「—」。可展開最近 12 筆，依請求編號查排隊時間、派送至首段、生成速度及錯誤。首段與首個回答從閘道收到請求起算，與引擎計時重疊，不可相加。
4. 新欄位 `requests.locutus_timing` 只保存派送識別、分流、計數與耗時。舊紀錄保留空值。逾時與取消分開統計，不能用排隊時間推算顯卡效能，也不能用模擬回應代替正式 GPU 驗收。

## DeepSeek l011 歷史驗收條件

2027-01-01 更新。以下為 l011 的背景紀錄，現行資源與派送規格見上方。後面的 Qwen 配額、模型預設值與測試案例保留為早期需求紀錄。

| 項目 | 驗收方式 |
| --- | --- |
| 資源 | AIHub 合計 13 核、101 GiB，Locutus 使用 8 核、96 GiB，一個槽位、32,768 tokens。保留 `gpu_singleton: true`，省略 `gpu_memory` 以預留整張卡。Caloud 監控分別顯示排程預留與整卡實際用量。 |
| 部署 | 在確認 `ghcr.io/cafeca-io/borg-locutus:l011` 已可拉取後才更新 Compose 標籤。保留原資料卷、權重與節點身分。若退回 l010，仍要保留整張卡。 |
| 回報 | `locutus/deepseek-v4.1-flash-1214` 對應 Strata 的 `deepseek-v4.1-flash-gsq-rco-iq1_s`。比對健康、已載入清單、實際模板及引擎 dsv41 0.1.99。節點自檢失敗、版本不符、斷線或回報逾期皆不可派送。 |
| 權限及能力 | 以內部金鑰確認模型清單的 `capabilities` 與後臺相符。驗證過的 1214 應提供推理、工具、平行工具、`tool_choice: "any"`（含指定名稱）與 `response_format: "json_schema"`。同一代號只採相同權重版本的共同能力。 |
| 嚴格輸出 | 使用 `strict: true` 且根類型為物件。指定整數 23 成功。無效類型回 400，互斥上下限、額外欄位或缺少必填值均須回 502 與 `structured_output_failed`。串流已經開始時以 SSE 錯誤事件結束，不能回傳驗證失敗的答案。 |
| 工具 | 用兩個候選函式分別測試指定名稱、強制呼叫與平行呼叫。未宣告的工具在派送前回 400。強制呼叫結果缺失、參數截斷、名稱不符或重複呼叫識別碼時，回 502 或 `tool_choice_failed` 串流錯誤。格式驗證適用於最後回答，工具回合另依工具選擇檢核。 |
| 效能 | 比較第一筆與重複請求的首段延遲和端到端輸出速度。長上下文與連續請求另測，同步記錄整卡顯存、容器 CPU、記憶體與磁碟 I/O。禁止用模擬輸出推估實卡速度。 |
| 排隊 | 分別檢查空槽、滿載無人排隊、已有一筆排隊、三筆佇列已滿與請求完成後恢復。所有相符節點的佇列都滿時，從可用清單移除模型。 |

## 1. 目的

AIHub 要把 Locutus 節點當成一個模型來源（供應商 `locutus`），先只給 AIHub 的內部服務金鑰試行，不對外開放、不標價。節點是 `locutusd` 加 Strata，跑在 Caloud 的 GPU 節點 `cafeca-aihub-001`，與 AIHub 在同一個 Caloud 專案內，以 compose 內網連到 AIHub 的集線器。

```
AIHub gateway（集線器 ws://gateway:8080/locutus/link）◀─節點連入─ locutusd ─HTTP→ Strata ─ RTX A6000
```

## 2. 初期 Qwen 執行環境（2026-12-16）

| 項目 | 內容 |
| --- | --- |
| 主機 | `cafeca-aihub-001`：RTX A6000 48 GB（Ampere，sm_86）、25.2 核、165.8 GB 記憶體、磁碟可用約 1.5 TB |
| 驅動 | 620.70.06，最高支援 CUDA 13.5 |
| 容器 | Caloud 專案內的服務（gVisor）；compose 只能用具名 volume；Dockerfile 的 `RUN` 階段沒有 GPU；建置後的服務會收到 `CALOUD_GPU_MEMORY_MB` |
| 顯示記憶體配額 | **40 GB**（compose 的 `x-caloud.gpu_memory: 40g`）。Caloud 的宣告不是硬性隔離，超用會影響同卡的其他服務，所以節點要自己守住上限 |
| 映像來源 | AIHub 的 compose 以 `image:` 引用，Caloud 只能拉公開映像 |

## 3. 需求

### R1 節點映像

- 公開映像 `ghcr.io/cafeca-io/borg-locutus:<標籤>`（名稱可由 Borg 決定），內容：CUDA runtime（≤ 13.5）、Strata 的 Linux／CUDA 建置（編譯目標含 sm_86）、`locutusd`、啟動腳本。
- 需要 GPU 的工作都在容器啟動時做，不在建置階段。
- 所有狀態（節點金鑰、權重、`meter.json`）放在單一資料目錄（例如 `/data`），由具名 volume 掛載。
- 以非 root 使用者執行；提供 `HEALTHCHECK` 或等效的就緒判斷（R6）。

### R2 設定介面（環境變數）

| 變數 | 必填 | 說明 |
| --- | --- | --- |
| `LOCUTUS_HUB` | 是 | 集線器位址，AIHub 會給 `ws://gateway:8080/locutus/link`。要支援 `ws://`（內網，無 TLS） |
| `LOCUTUS_HUB_NAME` | 是 | 集線器的名稱，寫進 `[platform] hub`。AIHub 正式站是 `aihub.caloud.tw`。不能省略：沒設定時 `locutusd` 用網址的主機名稱（`gateway`），與 AIHub 的 challenge 不符就不會簽 hello |
| `LOCUTUS_MODEL` | 是 | 模型預設檔 id（R3） |
| `LOCUTUS_SLOTS` | 否 | 同時處理的請求數，預設 2；同時設定 Strata 的並行槽位與 hello 的 `slots` |
| `LOCUTUS_CONTEXT` | 否 | 每個槽位的上下文長度，預設 262144；同時設定 Strata 與 hello 的 `context` |
| `LOCUTUS_VRAM_MB` | 否 | 顯示記憶體上限；沒設定時用 `CALOUD_GPU_MEMORY_MB`，都沒有就用整張卡 |
| `LOCUTUS_REASONING` | 否 | 請求沒指定時的預設思考等級（對應 `locutus.toml` 的 `reasoning_effort`），預設 `low` |
| `LOCUTUS_TIMEOUT_S` | 否 | 單一請求上限，預設 1800 |

啟動腳本由這些變數產生 `locutus.toml`：只有 `[platform]`，`listen` 留空，不設 `chain_url`（不登記到 BorgChain、不收通道付款）。

### R3 模型預設檔（可選模型）

- 映像內附一份預設檔清單，每一項含：id、Strata 的模型家族與檔位、下載來源、每個檔案的 sha256、是否能看圖、最大上下文、最低顯示記憶體需求。
- 第一項：`qwen4-35b-a3b`（Strata 的 Ultra 檔；專家權重約 23.27 GiB 全部放進顯示記憶體，n-gram 嵌入表放主機記憶體）。
- 啟動時：權重不在 volume 才下載（可續傳），下載後核對 sha256；不符就中止並在 log 說明。
- hello 宣告的 `sha256` 要有明確定義（Strata 的檔位由多個檔案組成時，是哪個檔案或清單的雜湊），寫進文件，AIHub 會存在收據裡。
- `LOCUTUS_MODEL` 不在清單、或需求超過顯示記憶體上限時，啟動失敗並說明，不要自動降級。
- 之後新增模型只要加預設檔、出新標籤；AIHub 後臺依節點宣告的模型同步，不需要改 AIHub。

### R4 顯示記憶體上限 40 GB

- Strata 的權重、上下文快取、MTP 草稿與運算緩衝合計不得超過 `LOCUTUS_VRAM_MB`。請確認 Strata 的 Linux 建置如何設定上限（對應的參數），以及超出時的行為（預期是把部分資料放到主機記憶體而變慢，不是當掉）。
- AIHub 的估算（待 Borg 實測更正）：40 GB ≈ 37.25 GiB；專家 23.27 GiB，其餘約 14 GiB 給非專家權重、緩衝與上下文快取。Qwen4 只有 10 層有 KV（2 個 head × 256 維），int8 下每 token 約 10 KB，256K 約 2.6 GB；2 個槽位 × 256K 約 5.2 GB，放得下。
- 請回報實測：載入後的顯示記憶體用量、2 個槽位各 256K 滿載時的峰值。

### R5 節點金鑰用 keystore

- 節點金鑰以 v3 keystore 存在 volume，不接受明文金鑰檔（即使沒有 `chain_url`）。
- 容器內沒有 TPM（gVisor），`password_seal` 不能用，也沒有終端機可輸入。請 Borg 決定容器內 keystore 密碼的來源並寫進 Borg 的設計文件；AIHub 能配合的方式是 Caloud 的加密專案變數（注入為環境變數）或由它導出的檔案。這牽涉 Borg PLAN §11.5（私鑰不放環境變數；密碼是否適用請 Borg 判斷）。
- 第一次啟動自動 `locutusd init`；每次啟動在 log 印出節點地址（管理者要把它登錄到 AIHub 後臺）。不印出金鑰與密碼。
- volume 遺失等於換一個地址，要重新登錄；文件請說明備份方式。

### R6 連線行為

- 後端就緒（權重載入完成）之後才連集線器；載入中或後端停止時不要宣告可用。
- 集線器連不上或回 `error`（例如地址尚未登錄）時持續重試（規格 §2 的 1、2、4… 最多 60 秒），容器不要退出。
- `[platform].formats = ["openai", "anthropic"]`。
- Strata 的 API 請求監看關閉（它會把提示與回答留在記憶體）；Strata 只聽容器內的 127.0.0.1。
- 不使用 `[on_demand]`（獨占的卡，常駐）。
- 收到 SIGTERM 時讓進行中的請求在合理時間內結束或送出 `fail`，再關閉。

### R7 用量回報

- 串流與非串流都要有 `usage`（AIHub 以它計量；收據的 `prompt`／`output` 同源）。串流請求 AIHub 會帶 `stream_options.include_usage`。
- 思考 token 是否計入 `completion_tokens`、是否另有欄位，請說明；思考內容回傳的欄位名稱（`reasoning_content` 或其他）也請說明，AIHub 要據此設定轉換。

### R8 文件修改（Borg 內）

- `docs/spec/locutus-platform-link.md`、`link.rs` 的說明把平台從單指 sinobee.ai 改為通用，註明 AIHub 是第二個集線器實作。
- 規格若有 AIHub 實作時需要澄清的地方（§5 待確認），請補進規格。

### 之後才需要（不在這一批）

- `[platform]` 支援多個集線器（同一個節點同時供應 sinobee.ai 與 AIHub）。
- 一個節點同時宣告多個模型。
- 同一個節點同時登記到 BorgChain 服務 drone。

## 4. 預設值的依據（40 GB 顯示記憶體）

數字是估算，等 R4、R9 的實測後由 AIHub 調整：

| 設定 | 值 | 依據 |
| --- | --- | --- |
| 槽位 | 2 | 2 × 256K 的上下文快取約 5.2 GB，40 GB 內放得下；A6000 的輸出速度受顯示記憶體頻寬限制，槽位再多每個請求會更慢 |
| 每槽上下文 | 262,144 | 模型原生 1M 需約 10.5 GB／槽，40 GB 下只能 1 個槽位，不採用 |
| 預設思考等級 | `low` | 模型預設是 `high`；最高設定實測每題約 20 萬輸出 token，以 A6000 預估的 60–70 tok/s 要約 50 分鐘 |
| 允許的思考等級 | `off`、`low`、`high` | `xhigh` 建議的思考上限 262,144 會用掉整個上下文，AIHub 端降為 `high` |
| `max_tokens` 預設 | 16,384 | 約 4 分鐘（65 tok/s） |
| `max_tokens` 上限 | 65,536 | 約 17 分鐘；輸入加輸出不得超過 262,144 |

思考等級與 `max_tokens` 的限制由 AIHub 的 gateway 執行，節點只需要 `LOCUTUS_REASONING` 的預設值。

## 5. 請 Borg 回覆

1. 映像名稱、標籤與預計時間。
2. R5 keystore 密碼來源的決定。
3. R4：Strata 限制顯示記憶體的參數與超出時的行為。
4. R7：usage 與思考內容的欄位。
5. 思考等級：`locutus.toml` 的 `reasoning_effort` 只在 OpenAI 格式的請求沒指定時加上；Anthropic 格式（`messages`）的預設思考等級由誰處理。

## 6. 驗收（R9）

1. 在 `cafeca-aihub-001` 以 40 GB 配額啟動，`nvidia-smi` 的用量不超過 40 GB（含 2 個槽位各 256K 滿載）。
2. 連到 AIHub 的集線器（或 Borg 的測試集線器），hello 的地址、模型、sha256、slots、context 正確。
3. 一般對話、串流、工具呼叫、`json_schema`、Anthropic 格式各一次，收據簽章可驗證，usage 與收據一致。
4. 取消、集線器重啟後自動重連、容器重啟後不重新下載權重且地址不變。
5. 量測 1 個與 2 個並行請求的輸出速度與首字延遲，以及載入時間。
6. 連續 72 小時。

## 7. AIHub 端的現況（2026-12-16）

集線器已實作（AIHub `apps/gateway/src/locutus/`），並以 Borg `44b6982` 編譯的 `locutusd`（後端是假的 OpenAI 伺服器）驗證過互通：hello 與收據簽章、串流（含切在多位元組字中間的內容）、非串流、Anthropic 格式、取消、兩個並行、未登錄時被拒後重試、集線器重啟後重連。腳本在 AIHub `apps/gateway/scripts/locutus-interop.ts`，Borg 修改 `link.rs` 後可以用它回歸。

從 `link.rs` 讀到、AIHub 依賴的行為（若要改請先告知）：

- `job.body.model` 是節點宣告的 id，節點改寫成後端名稱；收據的請求雜湊以收到的原文計算。
- `data.chunk` 只含完整的 UTF-8，跨讀取邊界的多位元組字留到下一個訊框。
- `cancel` 之後節點不送 `end`；集線器會忽略已取消請求的任何訊框。
- 收據的 `prompt`／`output` 取自後端的 usage，後端狀態不是 2xx 時為 0。
- 集線器的行為：同一個地址的新連線取代舊連線；進行中超過 `slots + 3` 不派單；無效收據會記錄並保存，不會中斷連線。

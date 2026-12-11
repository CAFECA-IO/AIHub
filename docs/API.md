# AIHub API

這份文件說明如何以 AIHub 金鑰呼叫模型，是 API 行為的單一來源：網站的「API 文件」頁由它產生，行為有變動時先改這裡。

- 服務網址：`https://aihub.caloud.tw`
- OpenAI 相容介面的 base URL：`https://aihub.caloud.tw/v1`
- Anthropic SDK 的 base URL：`https://aihub.caloud.tw`

## 開始使用

1. 以 CAFECA 登入主控台。
2. 儲值：把 Solana 上的 USDC 轉到你的入金位址。
3. 建立 API 金鑰。金鑰只在建立時顯示一次。
4. 把現有程式的 base URL 與 API key 換掉：

```bash
curl https://aihub.caloud.tw/v1/chat/completions \
  -H "Authorization: Bearer sk-aihub-…" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "anthropic/claude-sonnet-5-5",
    "max_tokens": 1024,
    "messages": [{"role": "user", "content": "你好"}]
  }'
```

## 驗證

每個請求都要帶 AIHub 金鑰，格式為 `sk-aihub-…`。兩種標頭擇一：

| 標頭 | 說明 |
| --- | --- |
| `Authorization: Bearer sk-aihub-…` | OpenAI SDK 的預設 |
| `x-api-key: sk-aihub-…` | Anthropic SDK 的預設 |

金鑰無效、已停用，或帳號被停用時回 401。

## 端點一覽

| 方法與路徑 | 用途 | 需要金鑰 | 計費 |
| --- | --- | --- | --- |
| `POST /v1/chat/completions` | OpenAI 相容的對話介面，所有模型都能用 | 是 | 是 |
| `POST /v1/messages` | Anthropic 原生介面，只適用 Anthropic 的模型：工具呼叫、思考、提示快取 | 是 | 是 |
| `POST /v1/messages/count_tokens` | 計算一個請求的輸入 token 數 | 是 | 否 |
| `GET /v1/models` | 可用的模型與價格 | 否 | 否 |
| `GET /v1/key` | 金鑰資訊與帳號餘額 | 是 | 否 |

## 模型與價格

模型名稱的格式是 `供應商/模型`。上游有七家：`anthropic`、`openai`、`google`（Gemini）、`xai`（Grok）、`deepseek`、`dashscope`（Qwen，QwenCloud）、`moonshot`（Kimi）。

開放哪些模型由管理者決定，會隨時間調整。`GET /v1/models` 回傳目前開放的模型與價格，網站的「模型與價格」頁顯示同一份資料。價格照上游原價，單位為每百萬 token 的美元。

下表是 Anthropic 模型的價格：

| `model` | 輸入 | 輸出 | 快取讀取 | 快取寫入（5 分鐘） | 快取寫入（1 小時） |
| --- | --- | --- | --- | --- | --- |
| `anthropic/claude-fable-5-2` | 8.00 | 40.00 | 0.20 | 10.00 | 16.00 |
| `anthropic/claude-opus-5-5` | 4.00 | 20.00 | 0.20 | 5.00 | 8.00 |
| `anthropic/claude-sonnet-5-5` | 2.00 | 10.00 | 0.10 | 2.50 | 4.00 |
| `anthropic/claude-haiku-5-5` | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 |
| `anthropic/claude-haiku-5-5`，提示超過 100,000 token | 0.50 | 2.50 | 0.05 | 0.625 | 1.00 |

Haiku 的提示超過 100,000 token 時，整個請求改用較高的單價。上表僅供閱讀，實際價格以 `/v1/models` 的回應為準。這四個模型的上下文長度為 1,000,000 token，單次輸出上限為 128,000 token。

其他供應商的模型也可能依提示長度分級：`pricing.tiers` 有多列時，提示長度達到 `min_prompt_tokens` 的那一列適用於整個請求。快取寫入只有部分供應商另外收費；`cache_write_5m` 與 `cache_write_1h` 在 Anthropic 是 5 分鐘與 1 小時，在 OpenAI 是 30 分鐘與 12 小時，其餘供應商與輸入同價。`context_length` 與 `max_output_tokens` 尚未登錄時為 `null`。

回應範例（節錄）：

```json
{
  "object": "list",
  "data": [
    {
      "id": "anthropic/claude-sonnet-5-5",
      "object": "model",
      "owned_by": "anthropic",
      "name": "Claude Sonnet 5.5",
      "context_length": 1000000,
      "max_output_tokens": 128000,
      "pricing": {
        "unit": "USD per 1M tokens",
        "tiers": [
          { "min_prompt_tokens": 0, "input": 2, "output": 10, "cache_read": 0.1, "cache_write_5m": 2.5, "cache_write_1h": 4 }
        ]
      }
    }
  ]
}
```

## Chat Completions

`POST /v1/chat/completions`，請求與回應的格式與 OpenAI 的 Chat Completions 相同。

| 參數 | 說明 |
| --- | --- |
| `model` | 必填。`/v1/models` 列出的名稱，例如 `anthropic/claude-sonnet-5-5`。不存在或未開放的模型回 404 |
| `messages` | 必填。內容可以是字串，或文字與圖片的陣列 |
| `max_tokens` | 輸出上限，也可以寫成 `max_completion_tokens`。未指定時預設 16,000；額度不夠預設值時，會自動調降到額度負擔得起的上限（低於 1,024 則回 402） |
| `stream` | 設為 `true` 以 SSE 串流回應 |
| `stream_options` | `include_usage` 設為 `true` 時，串流結尾會多一筆用量 |
| `stop` | 停止字串，可以是一個字串或字串陣列 |

其餘參數的處理方式依模型的供應商而不同。

### Anthropic 以外的模型

請求原樣轉給上游，回應原樣轉回，只有 `model` 換成 AIHub 的名稱。工具呼叫（`tools`、`tool_choice`）、結構化輸出（`response_format`）、`temperature` 等取樣參數、圖片輸入都會轉發，由上游依模型決定是否接受；上游不接受時會回 400，訊息是上游的原文。

會讓上游另外計價的選項不支援，帶上會回 400：

| 參數 | 說明 |
| --- | --- |
| `service_tier`（`default` 以外） | 加速或優先層級的價格不同 |
| `tools` 裡 `function` 以外的類型、`web_search_options`、`search_parameters`、`enable_search` | 上游代為執行的搜尋與內建工具按次另計 |
| `audio`、`modalities`（文字以外） | 只提供文字輸出 |
| `n` 大於 1 | 一次只產生一個回應 |
| `prediction`、`prompt_cache_retention` | 不提供 |

用量（`usage`）是上游回報的原值。上游的 `completion_tokens` 不含思考 token 時，計費以 `total_tokens` 減去提示 token 為準。

### Anthropic 的模型

請求會轉成 Anthropic 的 Messages 格式，支援的範圍較小：

- 訊息的角色為 `system`、`user`、`assistant`；第一則非 system 訊息必須來自 user；system 與 assistant 訊息只能是文字。
- 圖片以 `image_url` 傳入，接受 https 網址，或 base64 的 data URL（jpeg、png、gif、webp）。
- `temperature`、`top_p` 等取樣參數不會轉發給上游，因為這一代模型不接受；帶上不會出錯，但沒有作用。

帶上會回 400：

| 參數 | 說明 |
| --- | --- |
| `tools`、`tool_choice`、`functions`、`function_call` | 工具呼叫請改用 Messages 介面 |
| `response_format`（`text` 以外） | 結構化輸出 |
| `n` 大於 1 | 一次只產生一個回應 |
| `logprobs`、`top_logprobs`、`audio`、`prediction`、`web_search_options`、`modalities`（文字以外） | 不提供 |

請求大小上限 20 MB。

## Messages（Anthropic 原生）

`POST /v1/messages`，請求與回應的格式和 Anthropic 的 Messages API 完全相同，可以直接使用 Anthropic SDK：

```python
from anthropic import Anthropic

client = Anthropic(base_url="https://aihub.caloud.tw", api_key="sk-aihub-…")
message = client.messages.create(
    model="claude-sonnet-5-5",
    max_tokens=1024,
    messages=[{"role": "user", "content": "你好"}],
)
```

模型名稱可以省略 `anthropic/` 前綴。`anthropic-version` 與 `anthropic-beta` 標頭照 SDK 的預設即可。

可用的頂層欄位：`model`、`messages`、`system`、`max_tokens`、`stream`、`stop_sequences`、`tools`、`tool_choice`、`thinking`、`output_config`、`metadata`、`cache_control`、`temperature`、`top_p`、`top_k`。取樣參數會轉發，由上游依模型決定是否接受。

工具呼叫：

- 工具由你的程式執行。模型提出的呼叫會原樣交回，AIHub 不代為執行。
- 多輪工具呼叫時，請把上一輪回應中的 thinking 區塊原樣帶回，否則上游會回 400。

不開放，帶上會回 400：

- 伺服器端工具，例如網頁搜尋與程式執行。
- `speed`、`inference_geo`、`service_tier`、`container`、`mcp_servers`、`context_management`。
- 其他未列在上面的頂層欄位。

這些功能上游會另外計費，AIHub 目前沒有對應的計價。

請求大小上限 32 MB。

### 計算 token

`POST /v1/messages/count_tokens` 接受與 Messages 相同的請求（不需要 `max_tokens`），回傳輸入的 token 數，不計費。

## 金鑰資訊

`GET /v1/key` 可以確認金鑰是否有效，並查看餘額：

```json
{
  "data": {
    "name": "正式環境",
    "prefix": "sk-aihub-02Na4hNe",
    "account": "0x64fdac51a74bec427e3024f8bd6cab20d3a37418",
    "limit_usd": null,
    "balance_usd": 86.42
  }
}
```

`limit_usd` 是這把金鑰的累計花費上限，`null` 表示不限。`balance_usd` 是帳號的可用額度，包含尚未到期的優惠點數。

內部服務金鑰（`sk-aihub-int-` 開頭，由管理者在後臺建立，給公司內部服務使用）不屬於任何帳號，回應改為每月預算：

```json
{
  "data": {
    "name": "Unimatrix 文件摘要",
    "prefix": "sk-aihub-int-QmwNpAKN",
    "internal": true,
    "monthly_budget_usd": 200,
    "budget_remaining_usd": 137.9
  }
}
```

兩個欄位為 `null` 表示不限。剩餘預算已扣掉進行中請求的預扣額。

## 串流

- 兩個介面都以 Server-Sent Events 串流。Chat Completions 以 `data: [DONE]` 結束。
- 等待上游期間，每 15 秒會送出一行以冒號開頭的 keepalive 註解，標準的 SSE 用戶端會自動忽略。
- **中途中斷連線仍以完整回應計費**。上游只在串流結尾回報用量，所以 AIHub 會把回應讀完再結算。
- 單次呼叫的時限為 20 分鐘。

每個計費端點的回應都帶有 `x-request-id` 標頭，回報問題時請附上。

## 計費與額度

- 用量照上游原價計費。輸出 token 包含模型的思考 token。
- 呼叫前會以「估計的輸入加上 `max_tokens` 全部用完」預扣額度，結束後依實際用量結算、退回差額。`max_tokens` 設得很大時，餘額要夠付最壞的情況。
- 使用提示快取時，預扣的輸入部分以最貴的快取寫入單價估算。
- 上游回錯誤、或連不上上游時不收費。
- 每把金鑰可以設定累計花費上限，超過後這把金鑰回 403，其他金鑰不受影響。
- 可用額度包含兌換優惠券得到的點數（1 點等於 1 USD）。扣款時優先使用優惠點數，先到期的先用，用完才扣儲值額度；點數一過到期時間就不能再用。
- 內部服務金鑰不扣任何帳號的額度，改以每月預算（台北時間的月份）預扣與檢查；當月用完後回 403，下個月自動恢復。其餘行為與一般金鑰相同。

## 月費方案與加值服務

模型呼叫一律按量計費，不需要訂閱。訂閱**月費方案**後可以使用**加值服務**；每一項加值服務預設都是關閉的，要不要開啟由你決定。月費金額顯示在主控台的「方案」頁。

- 月費從可用額度扣除，可以用優惠點數支付（點數優先）：訂閱時扣第一個月，之後每 30 天一次。月費與模型用量分開計算。
- 扣款時額度不足，加值服務會暫停；已保存的資料保留，30 天內補足額度會自動續扣並恢復。
- 可以隨時取消。取消後用到當期結束，不再扣款，已扣的月費不退還。

目前的加值服務只有知識經驗。

### 知識經驗

開啟後，每一次成功的呼叫，AIHub 都會替你把輸入與輸出整理成一筆**知識經驗**。你付費換來的不只是當下的回答，還有一份持續累積、屬於你的訓練資料：

- **不用另外蒐集**。照常呼叫 API 就會累積，不必自己在程式裡攔截、清理、保存對話。
- **格式可以直接使用**。下載的是 JSONL，每行一筆對話，能直接用於微調、評測，或整理成自己的資料集。
- **資料是你的**。知識經驗只給你自己使用，AIHub 不會拿來訓練、分析或提供給任何人。隨時可以在主控台下載全部或指定範圍，也可以逐筆或全部刪除。
- **不被綁住**。知識經驗跟著你的帳號，不跟著某一個模型；換模型、換供應商，累積的資料都還在。
- **由你決定**。預設關閉，開啟後才開始記錄；隨時可以關閉，已保存的不受影響。

沒有開啟知識經驗時（包含沒有訂閱月費方案的帳號），AIHub 不保存請求與回應的內容，只記錄模型、token 數、費用與延遲。開啟之前的呼叫不會補記。

失敗與中途取消的呼叫不會成為知識經驗。內嵌在請求中的圖片等二進位資料不保存（網址形式的圖片保留網址）。關閉或取消訂閱後，已保存的知識經驗仍可下載與刪除；方案失效滿 1 年後自動刪除，期間內重新訂閱即可保留。保存的內容經過加密。把模型的輸出用於訓練其他模型時，請留意各模型供應商的使用條款。

每一筆的格式。OpenAI 相容介面（`/v1/chat/completions`）的紀錄：

```json
{"format": "chat", "model": "anthropic/claude-sonnet-5-5", "created": "2026-12-11T06:32:08Z", "messages": [{"role": "user", "content": "把這句話翻成英文：你好"}, {"role": "assistant", "content": "Hello"}]}
```

請求帶有 `tools`、`tool_choice`、`response_format` 時一併保存；模型的工具呼叫與思考內容（上游有提供時）放在 assistant 訊息的 `tool_calls`、`reasoning_content`。Anthropic 原生介面（`/v1/messages`）的紀錄 `format` 為 `messages`，另含 `system`、`tools`，assistant 的 `content` 維持 Anthropic 的內容區塊。下載時選「另含 token 數與中繼資料」，每行會多出 `id`、`prompt_tokens`、`completion_tokens`、`api_key_id`。

## 錯誤

Chat Completions 的錯誤格式與 OpenAI 相同：

```json
{ "error": { "message": "…", "type": "invalid_request_error", "code": "model_not_found", "param": "model" } }
```

Messages 介面使用 Anthropic 的格式：

```json
{ "type": "error", "error": { "type": "billing_error", "message": "…" } }
```

| 狀態碼 | Chat Completions 的 `code` | Messages 的 `type` | 原因 | 怎麼處理 |
| --- | --- | --- | --- | --- |
| 400 | `invalid_json`、`invalid_request` | `invalid_request_error` | 請求不是合法的 JSON、參數錯誤，或使用了不支援的功能 | 依訊息修正請求 |
| 401 | `invalid_api_key` | `authentication_error` | 金鑰無效或已停用 | 檢查金鑰，或建立新的 |
| 402 | `insufficient_credits` | `billing_error` | 餘額不夠這次呼叫的成本上限 | 儲值，或調低 `max_tokens` |
| 403 | `key_limit_exceeded` | `permission_error` | 這把金鑰達到花費上限 | 調高上限或改用其他金鑰 |
| 403 | `budget_exceeded` | `permission_error` | 內部服務金鑰本月的預算不夠這次呼叫的成本上限 | 請管理者調高預算，或等下個月 |
| 404 | `model_not_found` | `not_found_error` | 模型不存在 | 查看 `/v1/models` |
| 413 | `request_too_large` | `request_too_large` | 請求超過大小上限 | 縮小請求，例如壓縮圖片 |
| 429 | 上游的錯誤類型 | `rate_limit_error` | 上游正在限流 | 稍後重試 |
| 502 | `upstream_unreachable` 或上游的錯誤類型 | `api_error` | 連不上上游，或上游回錯誤 | 稍後重試；不收費 |
| 503 | `provider_unavailable` 或上游的錯誤類型 | `api_error` | 供應商未設定；Chat Completions 在上游過載時也回 503 | 稍後重試；不收費 |
| 529 | 不適用 | `overloaded_error` | 上游過載（Messages 介面沿用 Anthropic 的狀態碼） | 稍後重試；不收費 |

上游回的 400 類錯誤（例如訊息格式不合）會原樣轉述訊息；上游的認證錯誤屬於 AIHub 的設定問題，不會把細節轉給呼叫端。

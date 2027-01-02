# AIHub API

以一把 AIHub 金鑰呼叫七家供應商的模型。現有程式通常只要換掉 base URL 與 API key。

- 服務網址：`https://aihub.caloud.tw`
- OpenAI 相容介面的 base URL：`https://aihub.caloud.tw/v1`
- Anthropic SDK 的 base URL：`https://aihub.caloud.tw`

## 開始使用

人以 CAFECA 登入主控台；AI 代理或程式也可以只用自己的金鑰，全程以 API 完成，不需要 CAFECA 與瀏覽器。

| 步驟 | 人（主控台） | AI 代理（API） |
| --- | --- | --- |
| 1. 開帳號 | 以 CAFECA 登入 | 以自己的金鑰簽一則訊息，見「代理自行開帳號」 |
| 2. 取得 API 金鑰 | 在「API 金鑰」頁建立 | 開帳號時同時取得 |
| 3. 儲值 | 在「儲值」頁取得交易內容，從錢包送出 | 報價後自己簽署並送出交易，見「儲值」 |
| 4. 呼叫模型 | 把現有程式的 base URL 與 API key 換掉 | 同左 |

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

用 OpenAI SDK（Python）：

```python
from openai import OpenAI

client = OpenAI(base_url="https://aihub.caloud.tw/v1", api_key="sk-aihub-…")
completion = client.chat.completions.create(
    model="anthropic/claude-sonnet-5-5",
    messages=[{"role": "user", "content": "你好"}],
)
print(completion.choices[0].message.content)
```

用 OpenAI SDK（JavaScript）：

```js
import OpenAI from "openai";

const client = new OpenAI({ baseURL: "https://aihub.caloud.tw/v1", apiKey: "sk-aihub-…" });
const completion = await client.chat.completions.create({
  model: "anthropic/claude-sonnet-5-5",
  messages: [{ role: "user", content: "你好" }],
});
console.log(completion.choices[0].message.content);
```

Anthropic SDK 的用法見「Messages（Anthropic 原生）」。金鑰只在建立時顯示一次。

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
| `POST /v1/messages` | Anthropic 原生介面，只適用 Anthropic 的模型：思考、提示快取等 Anthropic 專屬功能 | 是 | 是 |
| `POST /v1/messages/count_tokens` | 計算一個請求的輸入 token 數 | 是 | 否 |
| `GET /v1/models` | 可用的模型與價格 | 否 | 否 |
| `GET /v1/key` | 金鑰資訊與帳號餘額 | 是 | 否 |
| `DELETE /v1/key` | 撤銷目前這把金鑰 | 是 | 否 |
| `GET /v1/auth/nonce` | 代理開帳號：取得要簽的訊息 | 否 | 否 |
| `POST /v1/auth/keys` | 代理開帳號：以簽好的訊息取得 API 金鑰 | 否 | 否 |
| `GET /v1/deposit` | 入金資訊：鏈、合約、牌價 | 否 | 否 |
| `POST /v1/deposit/quote` | 儲值報價與未簽署的交易 | 是 | 否 |
| `GET /v1/deposits`、`GET /v1/deposits/{tx_hash}` | 入金紀錄與狀態 | 是 | 否 |

## 模型與價格

模型名稱的格式是 `供應商/模型`。上游有七家：`anthropic`、`openai`、`google`（Gemini）、`xai`（Grok）、`deepseek`、`dashscope`（Qwen，QwenCloud）、`moonshot`（Kimi）。

開放哪些模型由管理者決定，會隨時間調整。`GET /v1/models` 回傳目前開放的模型與價格，未帶金鑰時，清單與網站的「模型與價格」頁一致。價格照上游原價，單位為每百萬 token 的美元。

下表是 Anthropic 模型的價格：

| `model` | 輸入 | 輸出 | 快取讀取 | 快取寫入（5 分鐘） | 快取寫入（1 小時） |
| --- | --- | --- | --- | --- | --- |
| `anthropic/claude-fable-5-2` | 8.00 | 40.00 | 0.20 | 10.00 | 16.00 |
| `anthropic/claude-opus-5-5` | 4.00 | 20.00 | 0.20 | 5.00 | 8.00 |
| `anthropic/claude-sonnet-5-5` | 2.00 | 10.00 | 0.10 | 2.50 | 4.00 |
| `anthropic/claude-haiku-5-5` | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 |
| `anthropic/claude-haiku-5-5`，提示超過 100,000 token | 0.50 | 2.50 | 0.05 | 0.625 | 1.00 |

Haiku 的提示超過 100,000 token 時，整個請求改用較高的單價。上表僅供閱讀，實際價格以 `/v1/models` 的回應為準。這四個模型的上下文長度為 1,000,000 token，單次輸出上限為 128,000 token。

其他供應商的模型也可能依提示長度分級：`pricing.tiers` 有多列時，提示長度達到 `min_prompt_tokens` 的那一列適用於整個請求。快取寫入只有部分供應商另外收費；`cache_write_5m` 與 `cache_write_1h` 在 Anthropic 是 5 分鐘與 1 小時，在 OpenAI 是 30 分鐘與 12 小時，其餘供應商與輸入同價。`context_length` 與 `max_output_tokens` 上游沒有公布時為 `null`。`supported_parameters` 列出這個模型可用的參數（與 OpenRouter 的慣例相同）。

模型清單、規格與能力以各上游的 API 為準，每 6 小時同步一次：上游新增的模型定好報價後才會出現；上游退役或移除的模型會自動下架。上游已排定退役、仍可呼叫的模型多兩個欄位 `deprecated: true` 與 `retires_at`（ISO 8601），呼叫它時回應也會附上 `Sunset`（RFC 8594）、`Deprecation`（RFC 9745）與 `x-aihub-model-retires-at` 標頭，請在退役日前改用其他模型。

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
      "supported_parameters": ["max_tokens", "max_completion_tokens", "stop", "stream", "stream_options", "tools", "tool_choice", "parallel_tool_calls", "response_format", "structured_outputs", "reasoning", "include_reasoning"],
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
| `max_tokens` | 輸出上限，也可以寫成 `max_completion_tokens`，兩者等同：AIHub 會改用該供應商接受的欄位名稱送出。未指定時預設 16,000；額度不夠預設值時，會自動調降到額度負擔得起的上限，並在回應標頭加上 `x-aihub-adjusted: max_tokens`（低於 1,024 則回 402）。調降後回答可能被截斷，請檢查 `finish_reason` 是否為 `length` |
| `stream` | 設為 `true` 以 SSE 串流回應 |
| `stream_options` | `include_usage` 設為 `true` 時，串流結尾會多一筆用量 |
| `stop` | 停止字串，可以是一個字串或字串陣列 |
| `tools`、`tool_choice`、`parallel_tool_calls` | 工具呼叫，所有支援工具的模型都能用，格式一律照 OpenAI。舊版的 `functions`、`function_call` 會自動轉成 `tools` |
| `response_format` | `json_schema` 或 `json_object`。模型不支援時會降級，見下方「結構化輸出」 |

### 工具呼叫

工具一律由你的程式執行，AIHub 只轉交模型提出的呼叫。格式照 OpenAI：回應的 `message.tool_calls` 是要執行的呼叫，`finish_reason` 為 `tool_calls`；執行後以 `role: "tool"`、`tool_call_id` 把結果送回。串流時工具呼叫以 `delta.tool_calls` 分段送出，依 `index` 接起來。

**同一段對話可以換模型。** 例如先用 Kimi 規劃、再用 Gemini 查資料、最後用 Claude 收尾。請把每一輪回應的 assistant 訊息**整則原樣**放回 `messages`（包含 `tool_calls`、`reasoning_details`、`reasoning_content` 與 `extra_content` 等欄位），AIHub 會在轉給下一家之前整理成它接受的格式：

| 狀況 | AIHub 的處理 |
| --- | --- |
| 工具呼叫 ID 不合下一家的格式（例如 Kimi 的 `functions.get_time:0` 不合 Anthropic 的格式） | 換成 `call_` 加雜湊；工具結果的 `tool_call_id` 用同樣的規則換，兩邊仍然對得上 |
| 工具名稱不合 Anthropic 的格式（例如 MCP 常見的 `server.tool`） | 送給上游時換成合格的名稱，回應裡換回你的原名 |
| Gemini 要求帶回思考簽章（`tool_calls[].extra_content.google.thought_signature`） | 有簽章就原樣送；別家模型產生的工具呼叫沒有簽章，補上 Gemini 文件允許的略過值 |
| Kimi、DeepSeek、Qwen 的思考模式要求帶回 `reasoning_content` | 缺少時用其他格式的思考文字補上；都沒有時給空字串 |
| Claude 的思考區塊要求帶回簽章 | 回應的 `reasoning_details` 帶有簽章，原樣放回即可還原 |
| 別家專屬的欄位 | 送給不認得的上游之前拿掉 |
| 平行工具呼叫的多則 `role: "tool"` 結果 | 轉給 Anthropic 時合併成一則，工具結果排在最前面 |

**OpenAI 的模型帶工具時**，AIHub 改用 OpenAI 的 Responses API 呼叫上游（GPT-6 系列在 Chat Completions 介面不接受工具呼叫），對你仍是 Chat Completions 的格式。差別只有兩點：思考內容以加密形式放在 `reasoning_details`（`format` 為 `openai-responses-v1`），原樣帶回下一輪即可；`stop` 參數不轉發（Responses API 沒有這個參數）。

每個模型能不能強制呼叫工具不一樣。`tool_choice` 設成 `required` 或指定某個工具時，AIHub 依模型調整，不會讓請求失敗：

| 模型 | `required` | 指定工具 |
| --- | --- | --- |
| Claude Opus／Sonnet／Fable 5.x | 改成 `auto` | 改成 `auto` |
| Kimi K3 | 照送 | 改成 `required` |
| 其他 | 照送 | 照送 |

改成 `auto` 時模型仍然可能不呼叫工具，請檢查 `finish_reason`。`/v1/models` 的 `supported_parameters` 列出每個模型可用的參數。

### 結構化輸出

| 模型能力 | `json_schema` | `json_object` |
| --- | --- | --- |
| 支援 JSON Schema（OpenAI、Gemini、Grok、Kimi、Claude） | 照送（Claude 轉成 `output_config.format`） | 照送；Claude 沒有 JSON 模式，改在 system 訊息要求只輸出 JSON 物件 |
| 只支援 JSON 模式（DeepSeek、Qwen） | 改用 `json_object`，並把 schema 寫進 system 訊息 | 照送 |

用 system 訊息代替的部分是盡力而為，模型可能不完全照做，請自行驗證輸出。

Schema 的差異：

- **Claude**：每個 `type: "object"` 都必須是 `additionalProperties: false`。沒寫的 AIHub 會補上；寫成 `true` 或子 schema 的無法轉換，回 400。`tools` 裡 `strict: true` 的工具也照這個規則處理。
- **OpenAI**：`strict: true` 時（`json_schema.strict` 或工具的 `function.strict`），每個 object 都必須是 `additionalProperties: false`，且 `required` 要列出全部屬性。AIHub 會補上 `additionalProperties: false`，沒列在 `required` 的屬性改成「必填但可為 `null`」。
- **Gemini**：只接受 OpenAPI schema 的子集。本地的 `$ref`（`#/$defs/…`）會先展開，`$schema`、`$id` 會拿掉；有循環參照的 schema 回 400。

### 思考內容

會思考的模型，回應的 assistant 訊息可能帶有：

- `reasoning`：可讀的思考文字（Claude）。
- `reasoning_content`：可讀的思考文字（Kimi、DeepSeek、Qwen，上游原樣回傳）。
- `reasoning_details`：思考區塊與簽章，格式與 OpenRouter 相同（`format` 為 `anthropic-claude-v1` 等）。串流時以 `delta.reasoning_details` 分段送出，依 `index` 把文字與簽章接起來。

這些欄位不需要理解，原樣帶回下一輪即可。Claude 5.x 的 Opus／Sonnet／Fable 預設會思考，思考 token 算在 `max_tokens` 內，`max_tokens` 太小時可能只輸出思考、沒有文字（`finish_reason` 為 `length`）。

### Anthropic 以外的模型

請求大致原樣轉給上游，回應原樣轉回，`model` 換成 AIHub 的名稱。上述的工具呼叫與結構化輸出調整之外，`temperature` 等取樣參數、圖片輸入、`reasoning_effort` 都會轉發，由上游依模型決定是否接受；上游不接受時回 400，訊息是上游的原文。OpenRouter 的 `reasoning: {effort}` 會改成 `reasoning_effort`，`provider`、`transforms` 等 OpenRouter 專屬欄位會拿掉。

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

請求會轉成 Anthropic 的 Messages 格式：

- 訊息的角色為 `system`、`developer`、`user`、`assistant`、`tool`；第一則非 system 訊息必須來自 user；system 與 assistant 訊息只能是文字。
- 圖片以 `image_url` 傳入，接受 https 網址，或 base64 的 data URL（jpeg、png、gif、webp）。工具結果也可以帶圖片。
- `temperature`、`top_p` 等取樣參數不會轉發給上游，因為這一代模型不接受；帶上不會出錯，但沒有作用。

帶上會回 400：

| 參數 | 說明 |
| --- | --- |
| `tools` 裡 `function` 以外的類型、`web_search_options` | 內建工具與搜尋另外計價 |
| `n` 大於 1 | 一次只產生一個回應 |
| `logprobs`、`top_logprobs`、`audio`、`prediction`、`modalities`（文字以外） | 不提供 |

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
- 歷史訊息裡別家模型產生的工具呼叫 ID 不合 Anthropic 的格式時，AIHub 會換成合格的 ID（`tool_use` 與 `tool_result` 兩邊一起換）。
- Claude 5.x 的 Opus／Sonnet／Fable 不接受 `tool_choice` 為 `any` 或指定工具（上游會回 400）。AIHub 會改成 `auto`（保留 `disable_parallel_tool_use`），回應標頭 `x-aihub-adjusted: tool_choice` 表示有調整；模型仍可能不呼叫工具，請檢查 `stop_reason`。Haiku 可以強制，照原樣轉發。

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
- **你中途中斷連線，仍以完整回應計費**。上游只在串流結尾回報用量（包含看不到的思考 token），中途放棄就無從得知實際成本，所以 AIHub 會在背景把回應讀完，以確切用量結算。
- **上游中途中斷**（連線斷掉、上游送出錯誤事件，或超過時限）時，收已知的輸入 token，加上依已送出內容估算的輸出 token。沒有收到 `data: [DONE]`（Chat Completions）或 `message_stop`（Messages），就表示回應不完整。
- 單次呼叫的時限為 20 分鐘。

上游中途中斷時，Chat Completions 會先送出一行錯誤，之後不送 `data: [DONE]`。`code` 是 `upstream_stream_interrupted`，或上游錯誤事件的類型：

```
data: {"error": {"message": "The upstream provider ended the stream unexpectedly.", "type": "upstream_error", "code": "upstream_stream_interrupted", "param": null}}
```

Messages 介面把上游的 `event: error` 原樣轉給你；連線直接斷掉時，串流會在沒有 `message_stop` 的情況下結束。

每個 `/v1/*` 回應（包含錯誤回應）都帶有 `x-request-id` 標頭，回報問題時請附上。計費的請求用的是帳本裡的請求編號；在預扣前就結束的錯誤（金鑰無效、參數錯誤、額度不足等）另給一個編號，並記錄在 AIHub 的 log。

## 代理自行開帳號

AI 代理可以用自己的 secp256k1 金鑰（以太坊格式的一般金鑰）開帳號：帳號就是這把金鑰的地址，不需要 CAFECA。流程是 EIP-4361（Sign-In with Ethereum）：

1. `GET /v1/auth/nonce?address=0x…` 取得要簽的訊息，5 分鐘內有效。
2. 以 EIP-191（`personal_sign`）簽這則訊息，不要修改內容。
3. `POST /v1/auth/keys` 送出訊息與簽章，取得 API 金鑰。帳號不存在時會建立。

```json
{ "message": "aihub.caloud.tw wants you to sign in with your Ethereum account:\n0x…", "signature": "0x…", "name": "my agent", "limit_usd": 50 }
```

`name`（1 到 50 字，預設 `agent`）與 `limit_usd`（這把金鑰的累計花費上限，預設不限）都是選填。回應（201）：

```json
{
  "data": {
    "key": "sk-aihub-…",
    "id": "…",
    "name": "my agent",
    "prefix": "sk-aihub-5_TJkA__",
    "account": "0x0643600c6e9f2ab6f9dfd01a84994f23ebd91a5d",
    "limit_usd": 50,
    "created_account": true
  }
}
```

- 完整的金鑰只在這裡出現一次。之後要更多金鑰，重複同樣的流程（一個帳號最多 20 把有效金鑰）；`DELETE /v1/key` 撤銷目前使用的這把。
- 只接受一般金鑰的簽章，不接受合約帳戶（ERC-1271）。CAFECA 的身分是合約帳戶，所以無法用這個方式登入 CAFECA 的帳號。
- 同一則簽好的訊息只能用一次。

| 狀態碼 | `code` | 原因 |
| --- | --- | --- |
| 400 | `invalid_address`、`invalid_request`、`invalid_message`、`invalid_nonce`、`wrong_domain`、`wrong_chain`、`expired`、`invalid_name`、`invalid_limit` | 參數錯誤，或訊息過期、被修改 |
| 401 | `invalid_signature` | 簽章與訊息裡的地址不符 |
| 403 | `account_disabled` | 帳號已停用 |
| 409 | `nonce_used`、`too_many_keys` | 訊息已用過；或有效金鑰已達 20 把 |

以 viem 為例：

```ts
import { privateKeyToAccount } from "viem/accounts";

const AIHUB = "https://aihub.caloud.tw";
const agent = privateKeyToAccount(process.env.BORGCHAIN_KEY as `0x${string}`);
const { data: n } = await (await fetch(`${AIHUB}/v1/auth/nonce?address=${agent.address}`)).json();
const res = await fetch(`${AIHUB}/v1/auth/keys`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ message: n.message, signature: await agent.signMessage({ message: n.message }), name: "my agent" }),
});
const { data } = await res.json(); // data.key 是 API 金鑰
```

## 儲值

> **儲值前請先確認**：BorgChain 目前只有測試網，入金合約尚未經過外部審計；額度不可退款、不可提領。

額度以 BorgChain 的原生幣 **BOLT** 儲值。入金是一筆 BorgChain 交易：呼叫入金合約的 `deposit(account, minUsdMicro)` 並附上 BOLT，合約依當下的牌價折算成美元，扣除 5% 手續費後成為額度。

- 最低儲值折合 100 USD，低於門檻的交易會失敗，BOLT 留在你的錢包。
- 牌價（1 BOLT 折合多少美元）寫在合約裡，有效期限最長 7 天；過期後入金會失敗，直到管理者更新。
- 額度依交易裡的 `account` 入帳，不看付款的地址。任何地址都可以替任何帳號儲值；代理以自己的金鑰開的帳號，`account` 就是同一個地址。
- 不要直接轉帳到合約位址：不帶資料的轉帳會被拒絕。
- 額度不可退款、不可提領。

整個流程不需要瀏覽器，AI 代理或程式可以自行完成。AIHub 不經手你的 BorgChain 金鑰：交易由你自己簽署、自己送到 BorgChain。

| 方法與路徑 | 用途 | 需要金鑰 |
| --- | --- | --- |
| `GET /v1/deposit` | 入金所需的資訊：鏈、合約、牌價、最低儲值、手續費 | 否 |
| `POST /v1/deposit/quote` | 報價，並回傳可直接簽署的交易 | 是 |
| `GET /v1/deposits` | 這個帳號的入金紀錄 | 是 |
| `GET /v1/deposits/{tx_hash}` | 單筆入金的狀態 | 是 |

入金合約還沒有部署、或連不上時，這些端點回 503 `deposit_unavailable`。內部服務金鑰沒有帳號額度，呼叫報價與入金紀錄回 403 `internal_key`。

### 入金資訊

`GET /v1/deposit`：

```json
{
  "data": {
    "asset": "BOLT",
    "decimals": 18,
    "network": "testnet",
    "chain_id": 28222,
    "rpc_url": "https://borg-rpc.caloud.tw",
    "explorer_url": "https://borg-explorer.caloud.tw",
    "contract": "0x…",
    "rate_usd_per_bolt": "0.100000",
    "rate_valid_until": "2026-12-21T03:00:00.000Z",
    "rate_expired": false,
    "min_deposit_usd": 100,
    "fee_percent": 5,
    "paused": false,
    "crediting_delayed": false,
    "abi": [
      {
        "type": "function",
        "name": "deposit",
        "stateMutability": "payable",
        "inputs": [
          { "name": "account", "type": "address" },
          { "name": "minUsdMicro", "type": "uint256" }
        ],
        "outputs": [{ "name": "usdMicro", "type": "uint256" }]
      }
    ]
  }
}
```

- `paused` 或 `rate_expired` 為真時，這時送出的入金交易會失敗。
- `crediting_delayed` 為真表示入帳暫時停止（管理者正在處理）：入金交易仍會成功，恢復後補入帳。
- `network` 不是 `mainnet` 時是測試網。

### 報價

`POST /v1/deposit/quote`，`amount_usd`（想儲值的美元金額，內扣手續費前）與 `amount_bolt`（想付的 BOLT 數量，十進位字串）擇一：

```bash
curl https://aihub.caloud.tw/v1/deposit/quote \
  -H "Authorization: Bearer sk-aihub-…" \
  -H "Content-Type: application/json" \
  -d '{"amount_usd": 100}'
```

```json
{
  "data": {
    "account": "0x0643600c6e9f2ab6f9dfd01a84994f23ebd91a5d",
    "amount_bolt": "1000",
    "amount_wei": "1000000000000000000000",
    "gross_usd": 100,
    "fee_usd": 5,
    "credit_usd": 95,
    "rate_usd_per_bolt": "0.100000",
    "rate_valid_until": "2026-12-21T03:00:00.000Z",
    "min_usd_micro": "100000000",
    "tx": {
      "chainId": 28222,
      "to": "0x…",
      "value": "0x3635c9adc5dea00000",
      "data": "0x47e7ef24…"
    }
  }
}
```

- `account` 是這把金鑰所屬的帳號，已經填進 `tx.data`。
- `tx.data` 裡的 `minUsdMicro`（即 `min_usd_micro`）依報價時的牌價填入：交易上鏈前牌價被調低時，交易會失敗而不是少拿額度。失敗後重新報價即可。
- 報價不保留牌價，也不建立任何紀錄。實際入帳金額以交易上鏈時的牌價為準，不會低於 `gross_usd`。
- 低於最低儲值、牌價已過期或入金暫停時回 400，`code` 分別是 `below_minimum_deposit`、`rate_expired`、`deposit_paused`；數字格式錯誤是 `invalid_amount`。

### 簽署並送出

以 viem 為例（任何能簽署 EVM 交易的工具都可以；手續費以 BOLT 支付，要先在付款的地址留一些）：

```ts
import { createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const AIHUB = "https://aihub.caloud.tw";
const headers = { Authorization: `Bearer ${process.env.AIHUB_API_KEY}`, "Content-Type": "application/json" };

const info = (await (await fetch(`${AIHUB}/v1/deposit`)).json()).data;
const quote = (await (await fetch(`${AIHUB}/v1/deposit/quote`, { method: "POST", headers, body: JSON.stringify({ amount_usd: 100 }) })).json()).data;

const chain = defineChain({
  id: info.chain_id,
  name: "BorgChain",
  nativeCurrency: { name: "BOLT", symbol: "BOLT", decimals: 18 },
  rpcUrls: { default: { http: [info.rpc_url] } },
});
const wallet = createWalletClient({ account: privateKeyToAccount(process.env.BORGCHAIN_KEY as `0x${string}`), chain, transport: http() });
const hash = await wallet.sendTransaction({ to: quote.tx.to, value: BigInt(quote.tx.value), data: quote.tx.data });

for (;;) {
  const d = (await (await fetch(`${AIHUB}/v1/deposits/${hash}`, { headers })).json()).data;
  if (d.status === "credited") break;
  await new Promise((r) => setTimeout(r, 3000));
}
```

不使用報價端點也可以：自己呼叫合約的 `deposit(account, minUsdMicro)`，`account` 填 `GET /v1/key` 回傳的 `account`（代理以自己的金鑰開的帳號就是自己的地址；也可以在開帳號之前先儲值，帳號會在入帳時建立），`minUsdMicro` 填你能接受的最低折算金額（micro-USD，1 USD = 1,000,000；填 0 表示不設下限）。

### 入金狀態

`GET /v1/deposits/{tx_hash}`：

```json
{
  "data": {
    "tx_hash": "0x…",
    "status": "credited",
    "symbol": "BOLT",
    "payer": "0x…",
    "amount": "1500",
    "rate_usd_per_unit": "0.100000",
    "gross_usd": 150,
    "fee_usd": 7.5,
    "credit_usd": 142.5,
    "block_number": 74,
    "credited_at": "2026-12-14T15:40:55.989Z"
  }
}
```

| `status` | 意義 |
| --- | --- |
| `pending` | 交易已上鏈，等待入帳；額度還不能用，`credited_at` 為 null |
| `credited` | 已入帳 |
| `not_found` | 找不到這筆交易裡給這個帳號的入金：交易還沒上鏈、已失敗，或入帳的是別的帳號 |

`GET /v1/deposits` 回傳同樣格式的清單（都是已入帳的），新的在前，支援 `limit`（預設 20，最多 100）。入帳通常在交易上鏈後半分鐘內完成。

額度不足時，模型呼叫回 402，錯誤裡的 `deposit` 欄位指出儲值的端點，程式可以據此自行儲值後重試：

```json
{ "error": { "message": "Insufficient credits: …", "type": "insufficient_quota", "code": "insufficient_credits", "param": null, "deposit": { "asset": "BOLT", "info": "/v1/deposit", "quote": "/v1/deposit/quote", "docs": "/docs#儲值" } } }
```

## 計費與額度

- 用量照上游原價計費。輸出 token 包含模型的思考 token。
- 呼叫前會以「估計的輸入加上 `max_tokens` 全部用完」預扣額度，結束後依實際用量結算、退回差額。`max_tokens` 設得很大時，餘額要夠付最壞的情況。
- 使用提示快取時，預扣的輸入部分以最貴的快取寫入單價估算。
- 回應開始之前發生的錯誤（AIHub 拒絕請求、上游回錯誤、連不上上游）都不收費，預扣全數退回。串流開始之後的中斷照「串流」一節的規則計費。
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

下表的錯誤都發生在回應開始之前，**都不收費**，預扣全數退回；串流途中的中斷另有規則，見「串流」一節。

| 狀態碼 | Chat Completions 的 `code` | Chat Completions 的 `type` | Messages 的 `type` | 原因 | 怎麼處理 |
| --- | --- | --- | --- | --- | --- |
| 400 | `invalid_json`、`invalid_request` | `invalid_request_error` | `invalid_request_error` | 請求不是合法的 JSON、參數錯誤，或使用了不支援的功能；`param` 指出是哪個欄位 | 依訊息修正請求 |
| 400 | 上游的錯誤類型 | `invalid_request_error` | 上游的類型 | 上游拒絕這個請求（例如提示太長），訊息是上游的原文 | 依訊息修正請求 |
| 401 | `invalid_api_key` | `authentication_error` | `authentication_error` | 金鑰無效、已停用，或帳號被停用 | 檢查金鑰，或建立新的 |
| 402 | `insufficient_credits` | `insufficient_quota` | `billing_error` | 餘額不夠這次呼叫的成本上限 | 儲值（錯誤的 `deposit` 欄位指出端點），或調低 `max_tokens` |
| 403 | `key_limit_exceeded` | `insufficient_quota` | `permission_error` | 這把金鑰達到花費上限 | 調高上限或改用其他金鑰 |
| 403 | `budget_exceeded` | `insufficient_quota` | `permission_error` | 內部服務金鑰本月的預算不夠這次呼叫的成本上限 | 請管理者調高預算，或等下個月 |
| 404 | `model_not_found` | `invalid_request_error` | `not_found_error` | 模型不存在或未開放；上游已退役、移除或回報不存在的模型，訊息會說明原因與日期（例如 ``The model `x` was retired by the upstream provider on 2027-03-01.``） | 查看 `/v1/models`，改用其他模型 |
| 404 | 不適用 | 不適用 | 上游的類型 | 上游找不到這個模型（Messages 介面原樣轉述） | 換一個模型 |
| 413 | `request_too_large` | `invalid_request_error` | `request_too_large` | 請求超過大小上限：Chat Completions 20 MB、Messages 32 MB | 縮小請求，例如壓縮圖片 |
| 429 | 上游的錯誤類型 | `rate_limit_error` | `rate_limit_error` | 上游正在限流 | 有 `Retry-After` 時等它指定的秒數，否則逐次拉長間隔重試 |
| 502 | `upstream_unreachable` | `upstream_error` | `api_error` | 連不上上游，或上游在時限內沒有回應 | 稍後重試 |
| 502 | `upstream_invalid_response` | `upstream_error` | `api_error` | 上游回了成功，但內容不完整 | 稍後重試 |
| 502 | `upstream_model_not_found` | `upstream_error` | 不適用（回 404） | 上游找不到這個模型，訊息附上上游原文 | 換一個模型 |
| 502 | 上游的錯誤類型 | `upstream_error` | `api_error` | 上游回了其他錯誤 | 稍後重試 |
| 503 | `provider_unavailable` | `upstream_error` | `api_error` | 這個供應商在 AIHub 還沒有設定 | 換一個模型；重試沒有用 |
| 503 | `upstream_quota_exhausted` | `upstream_error` | `api_error` | AIHub 在上游的帳戶額度用完（不是你的餘額），管理者已收到通知 | 換一個模型 |
| 503 | 上游的錯誤類型 | `overloaded_error` | 不適用（回 529） | 上游過載 | 稍後重試 |
| 529 | 不適用 | 不適用 | `overloaded_error` | 上游過載（Messages 介面沿用 Anthropic 的狀態碼） | 稍後重試 |

- 判斷能不能重試：429、529，以及 `type` 為 `overloaded_error` 的 503 可以稍後重試；502 通常也可以。`provider_unavailable` 與 `upstream_quota_exhausted` 不會因為重試而好轉，請換模型。
- 上游回限流或過載時，若帶有 `Retry-After` 標頭，AIHub 會原樣轉給你。AIHub 目前沒有另外設定速率限制，429 都來自上游。
- 上游回的 400 類錯誤會原樣轉述訊息；上游的認證錯誤屬於 AIHub 的設定問題，不會把細節轉給呼叫端，而是回 502。
- 開帳號與儲值端點的錯誤碼，見「代理自行開帳號」與「儲值」兩節。

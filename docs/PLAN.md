# AIHub 規劃草案 v0.4

> 狀態：討論中（2026-12-11）。標示「待決」的項目尚未定案。
> v0.4 變更：只接受 USDC；新增第 14 節設計提案（保證金加每 30 日結算、自動選擇模型）；AIHub 只保留模型集成與計費，記憶、知識庫、技能、工具切割為外部專案（14.3）。第 6 節描述的預付額度是目前的實作，提案定案後由第 14 節取代。
> v0.3 變更：不要求實名、排除 AI 子錢包、手續費 5%、多簽建議、repo 定案、部署於 Caloud。

## 1. 產品定位

AIHub 是類似 OpenRouter 的 AI 聚合閘道：使用者以一把 AIHub API Key 呼叫多家 AI 模型，以 CAFECA 數位身分登入，並以 Solana 鏈上的 USDC 儲值使用額度，按實際用量扣款。

## 2. 已確認的決策

| 項目 | 決策 |
| --- | --- |
| 登入 | Sign in with CAFECA（EIP-712 `SignIn` + ERC-1271 驗證），帳號主鍵為身分合約地址 `account`；不要求實名；AI 子錢包不可登入 |
| 儲值幣別／鏈 | 只接受 USDC；Solana（第一版僅此一條）。原規劃含 USDT，2026-11-24 決定不支援 |
| 收款方式 | 每位使用者專屬入金位址，由自寫 Solana 程式的 PDA 衍生，無每人私鑰 |
| 收費模式 | token 照上游原價，另收用量的 5% 手續費，出帳時收取。原規劃為儲值時收，2026-12-11 改 |
| 計費方式 | 保證金加每 30 日結算（後付）。保證金最低 100 USD，穩定幣 1:1 美元；結清帳單後可申請退還。原規劃為預付、不可退款，2026-12-11 改 |
| 範圍 | AIHub 只做模型集成與計費；記憶、知識庫、技能、工具為外部專案（14.3） |
| 上游 | 第一版接 OpenAI、Anthropic、Google |
| 技術棧 | TypeScript 全端（Next.js + Node 閘道 + PostgreSQL），加上 Rust／Anchor 的入金程式，單一 monorepo |
| Git | `github.com/CAFECA-IO/AIHub`，私有 |
| 部署 | Caloud（`CAFECA-IO/Caloud`） |

## 3. 系統架構

```
使用者 App / SDK ──(AIHub API Key)──▶ gateway ──▶ OpenAI / Anthropic / Google
                                        │
瀏覽器 ──(Sign in with CAFECA)──▶ web ──┤──(eth_call 驗章)──▶ Boltchain RPC
                                        ▼
                                   PostgreSQL + Redis
                                        ▲
                chain-worker ──(監聽、送出 sweep)──▶ Solana：aihub-deposit 程式 ──▶ 金庫（多簽）
```

Monorepo 結構（pnpm workspace）。工具版本對齊 `CAFECA-IO/cafeca`：Node 24、Next.js 16、React 19、Tailwind 4、viem。

| 路徑 | 職責 |
| --- | --- |
| `apps/web` | Next.js 主控台：登入、API Key 管理、儲值頁、用量與帳單 |
| `apps/gateway` | 對外 API：驗 Key、路由、串流轉發、計量扣款 |
| `apps/chain-worker` | Solana 入金監聽、送出歸集交易、依事件入帳 |
| `programs/aihub-deposit` | Solana 鏈上程式（Anchor）：入金金庫 PDA 與歸集 |
| `packages/db` | Schema 與 migration（Drizzle） |
| `packages/providers` | 三家上游的轉接器與模型／價格表 |
| `packages/billing` | 帳本、預扣／結算邏輯 |
| `packages/auth` | CAFECA 登入驗證與 session |

## 4. 登入（Sign in with CAFECA）

依 `CAFECA-IO/cafeca` 的第三方串接規格，不需向 CAFECA 註冊或申請 client ID：

1. 後端產生一次性 nonce（綁定瀏覽器 session、5 分鐘有效、用過即作廢）。
2. 前端以 `cafeca-connect.js` 開啟錢包。桌機用 popup，行動裝置用 redirect，跨裝置用 QR code（post 模式）。
3. 使用者以 Passkey 簽署 EIP-712 `SignIn` 訊息，內容綁定 AIHub 的網域與 nonce。
4. 後端以 `cafeca-verify.ts`（僅依賴 viem）檢查網域、nonce、chainId、到期時間，再以公開 RPC 呼叫 `account.isValidSignature`，回傳 `0x1626ba7e` 即通過，建立 AIHub 自己的 session。

設計要點：

- 帳號主鍵用 `account`（身分合約地址），換裝置或恢復後不變。`handle` 只用於顯示，不作主鍵。
- 一律呼叫 `isValidSignature`，不自行解析簽章（CAFECA 上線前會加上 ERC-7739 包裝，格式會變）。
- `recoveryPending` 為真時，暫停建立 API Key 等敏感操作。
- CAFECA 身分是 Boltchain 上的 EVM 智能帳戶，與 Solana 無關。儲值時使用者可從任何 Solana 錢包或交易所轉入，額度依入金位址入帳，不看付款人。

- 不要求實名等級：登入與儲值都不檢查 `kyc_level`，也不請求任何實名資料，`claims` 只要求 `handle`。
- AI 子錢包不可登入。因為不檢查實名，改用鏈上檢查排除：(1) 簽章前 20 bytes 的 validator 必須是 KeyringValidator（AI 子錢包的簽章來自 ChannelValidator）；(2) 帳戶必須安裝 KeyringValidator（`isModuleInstalled`，不依賴簽章格式）；(3) 有提供 ChannelManager 位址時，`parentOf(account)` 必須為零位址。前兩項所需的位址都來自錢包的 `/.well-known/cafeca-configuration`；該設定檔目前沒有公布 ChannelManager，所以第三項預設不啟用，需以 `CAFECA_CHANNEL_MANAGER` 另外提供。
- CAFECA 上線前會為簽章加上 ERC-7739 包裝，屆時第 (1) 項的前綴判斷需重新確認。

**風險**：CAFECA 目前部署在 Boltchain 測試網（chainId 8018），AIHub 正式上線時程受 CAFECA 錢包正式網域與主網時程牽動。

## 5. API 閘道

- 端點：`POST /v1/chat/completions`（OpenAI 相容，含 SSE 串流）、`POST /v1/messages`（Anthropic 原生）、`GET /v1/models`、`GET /v1/key`。
- 模型命名採 `provider/model`，與 OpenRouter 習慣一致，既有 SDK 改 base URL 即可使用。
- API Key：格式 `sk-aihub-…`，只在建立時顯示一次，資料庫只存雜湊；每把 Key 可設花費上限（資料層已支援，主控台尚未提供設定）、可撤銷。
- 模型目錄與上游原價放在程式碼（`packages/providers/src/catalog.ts`），不放資料庫：價格變動隨版本控管，部署即生效。
- 上游金鑰目前以 Caloud 專案秘密變數（`ANTHROPIC_API_KEY`）提供，每家一把。多把金鑰輪替與備援留待之後。
- 用量以上游回傳的 usage 為準。

已實作（M2）：Anthropic 的 Fable 5.2、Opus 5.5、Sonnet 5.5、Haiku 5.5；文字與圖片輸入、串流。

Anthropic 原生端點（已實作）：`POST /v1/messages` 與 `/v1/messages/count_tokens` 原樣直通，可直接搭配 Anthropic SDK，工具呼叫、思考區塊、提示快取都能運作，計費沿用同一套預扣與結算。為避免出現沒有計價的費用，頂層欄位採允許清單，擋下伺服器端工具、`speed`、`inference_geo`、`service_tier`、`container`、`mcp_servers`、`context_management`。

已知限制與後續：

- `/v1/chat/completions` 尚未支援工具呼叫。Claude 5.5 系列的思考恆為開啟，工具往返時必須把思考區塊原樣傳回上游，而 OpenAI 格式沒有欄位可帶；要支援需由閘道以工具呼叫代號為鍵暫存思考區塊（Redis）。需要工具時先使用原生端點。
- 伺服器端工具（網頁搜尋每 1,000 次 10 美元等）與伺服器端壓縮尚未計價，所以未開放。
- `/v1/chat/completions` 不轉發取樣參數（`temperature`、`top_p`）：Claude 5.5 系列會拒絕。
- 尚未做速率限制（Redis 已部署但未使用）。

**待確認**：三家上游的商業條款是否允許轉售 API 存取，需逐家確認（可能要另簽協議或走雲端經銷管道）。

## 6. 額度與計費

2026-12-11 起採保證金加每 30 日結算，已實作。規則（等級、上限、期限）在 `packages/billing/src/cycle.ts`，資料庫邏輯在 `packages/db/src/cycle.ts`，對使用者的說明在 README「計費方式」。

- 記帳單位為 micro-USD 整數（1 USD = 1,000,000）。Solana 上的 USDC 是 6 位小數，鏈上最小單位 1:1 對應。
- Token 價格照上游原價。營收來自用量的 5% 手續費，隨每筆用量計算（無條件捨去至 micro-USD），記在 `requests.fee_micro`。
- 帳本是只增不改的分錄（deposit / reserve / settle / adjust；fee 為舊制遺留）。某帳號分錄的總和是它的淨部位：存入與繳費為正，用量與手續費為負。**應付金額 = 保證金 − 淨部位**，不另外存欄位。
- 保證金、等級、目前週期的起點存在 `users`；每期的帳單存在 `invoices`，同一帳號最多一張待繳。
- 本期上限 = min(等級上限, 保證金)。預扣檢查為「應付金額 + 這次的成本上限與手續費 ≤ 本期上限」。因為上限含手續費且不超過保證金，保證金一定足以抵付帳單。
- 請求流程：依「估計輸入 + `max_tokens`」算成本上限 → 加手續費預扣 → 轉發 → 依實際用量結算、退回差額。同一帳號的預扣、入帳、出帳以資料庫的帳號鎖互斥，並發請求不會超過上限。
- 入金（與管理者的手動入帳）：先抵應付金額，其餘計入保證金；繳清待繳帳單時開始下一期，出帳後 7 日內繳清升一級。
- 週期排程由 gateway 每分鐘執行，可重複執行：週期結束且沒有進行中的請求時出帳；沒有應付金額就直接進入下一期（該期有用量則視為準時繳清）；出帳後 14 日未繳清，從保證金扣抵並降一級。
- 週期結束到出帳之間不接受新請求，避免忙碌的帳號永遠等不到「沒有進行中的請求」。
- 價格支援級距與快取讀寫的個別單價。串流中途斷線時不中止上游，讀完後以確切用量結算。停在進行中超過 30 分鐘的請求自動全額退回預扣。
- 舊制的預付餘額在 migration `0005_billing_cycle` 轉為保證金。

尚未實作：保證金退還的申請流程（決議為人工、金庫多簽出金）、帳單 webhook。

## 7. Solana 入金程式（`aihub-deposit`）

以 Anchor 1.2 撰寫，已實作並有 15 個 Rust 測試（在 LiteSVM 執行編譯後的程式）；**尚未審計**。

後端不使用任何第三方 Solana JS 套件：base58、PDA 衍生、交易序列化與簽署、JSON-RPC 都在 `packages/solana` 以 Node 內建模組實作。

### 帳戶

| 帳戶 | 種子 | 內容 |
| --- | --- | --- |
| Config | `["config"]` | 管理者、待接受的管理者、金庫錢包、待生效的金庫錢包與生效時間、唯一接受的代幣（USDC）的 mint、最低歸集金額、暫停旗標 |
| 金庫 PDA | `["vault", account(20 bytes)]` | 沒有資料也不需要建立；只作為使用者 USDC 代幣帳戶（ATA）的擁有者 |

金庫位址由 CAFECA `account` 決定性衍生，任何人都能重算並驗證，沒有每人私鑰。

### 指令

| 指令 | 權限 | 行為 |
| --- | --- | --- |
| `initialize` | 程式的升級權限持有者 | 設定金庫錢包、接受的代幣（須為 6 位小數，之後不可改）、最低歸集金額；呼叫者成為管理者 |
| `sweep(account)` | 任何人 | 餘額達門檻時，把金庫的 USDC 全額轉入金庫錢包的代幣帳戶，並以自我 CPI 發出 `Deposited { account, mint, amount }`；其他代幣一律拒絕 |
| `close_vault_token(account)` | 管理者 | 關閉餘額為零的金庫代幣帳戶、收回租金 |
| `set_paused`、`set_min_sweep_amount` | 管理者 | 暫停歸集、調整門檻 |
| `propose_treasury`、`apply_treasury` | 管理者 | 變更金庫錢包，提出後 48 小時才能生效；可取消 |
| `propose_admin`、`accept_admin` | 管理者／被提名者 | 兩段式移交管理權 |

與原規劃的差異：

- 沒有 `open_vault` 指令。金庫代幣帳戶直接用 SPL 的關聯代幣帳戶程式建立，鏈上程式少一個指令、少一塊要審計的範圍。
- 事件改用自我 CPI（`emit_cpi!`）而不是日誌：不會被截斷，且需要只有本程式簽得出的位址，後端只要確認「交易成功、內部指令的程式是本程式」就能信任事件。
- 主控台顯示的是 USDC 代幣帳戶的位址，而不是金庫 PDA。直接轉到代幣帳戶在各種錢包與交易所都可行；轉錯代幣會直接失敗，不會卡住資產。
- 只接受 USDC。程式設定裡只有一個 mint，USDT 等其他代幣無法歸集。
- 入金位址由程式 ID 衍生；換程式時 chain-worker 會自動重設金庫與事件游標。

### 入帳流程

1. 使用者在主控台要求入金位址 → chain-worker 在鏈上建立 USDC 代幣帳戶（操作金鑰付租金）→ 主控台顯示位址。
2. chain-worker 每 20 秒讀取所有金庫的餘額，未達門檻的顯示為「已到帳、待入帳」。
3. 餘額達門檻時送出 `sweep`。
4. chain-worker 以 `getSignaturesForAddress(程式)` 取得 finalized 的交易，從內部指令解出 `Deposited` 事件後入帳（入金全額與手續費各一筆分錄），以（交易簽章, 事件位置）為唯一鍵。游標存在資料庫；遺失時會重掃全部歷史，不會重複入帳。
5. 事件中的帳號若從未登入過，會先建立使用者，額度在對方登入後即可使用。

### 尚待驗證與處理

- 主流錢包與交易所是否都能直接轉到代幣帳戶位址（devnet 部署後實測）。
- 公用 RPC 有流量限制，金庫數量多時要改用付費 RPC 或改以 webhook／Geyser 取得事件。
- 官方 mint 位址在主網初始化時由發行方文件核對。
- 程式上主網前需外部審計；升級權限與管理權交給多簽。

### 多簽與金庫（建議）

| 角色 | 建議 | 說明 |
| --- | --- | --- |
| 金庫 | Squads 多簽，起步 2-of-3 | 三位簽署人各持一支硬體錢包，分屬不同人；團隊擴大後升為 3-of-5 |
| 程式升級權限 | 同一個多簽，加 48 小時時間鎖 | 審計並穩定運行後考慮凍結升級 |
| Config 管理者 | 同一個多簽 | 變更金庫位址同樣受時間鎖限制，給監控留反應時間 |
| 操作金鑰 | chain-worker 持有的熱金鑰 | 只付交易費與租金，餘額維持少量 SOL，無資金控制權 |

金庫的穩定幣需定期換成法幣支付上游帳單，出金流程（由誰發起、經哪個交易所、帳務如何認列）需與財務另訂。

**待決**：三位簽署人名單。

## 8. 資料模型（初稿）

`users`（主鍵為 CAFECA `account`）、`sessions`、`auth_nonces`、`api_keys`、`vaults`（入金位址與待入帳餘額）、`deposits`、`chain_state`（事件游標與鏈上設定快照）、`ledger_entries`、`requests`（每次呼叫的模型、token 數、預扣額、成本、延遲、狀態）。

## 9. 安全與法遵

- 上游金鑰以主金鑰加密保存；chain-worker 的操作金鑰只有付費用途，資金控制權在多簽。
- 濫用防護：每 Key／每帳號速率限制、單次請求成本上限、異常用量告警。
- 預設不保存請求與回應內容，只存計量中繼資料。
- 法遵：收取穩定幣作為服務對價，可能涉及台灣虛擬資產服務相關規範、洗錢防制與稅務認列，需由法務／會計確認（本文件不構成法律意見）。目前決定不要求實名，法務若認定需要客戶審查，可改為儲值時要求 CAFECA 鏈上實名等級，登入流程不必重做。

## 10. 里程碑

| 階段 | 內容 |
| --- | --- |
| M0 | Monorepo 骨架、CI、Dockerfile、`.caloud/` 設定、DB schema、在 Caloud 部署出一個空殼服務 |
| M1 | Sign in with CAFECA（Boltchain 測試網）、API Key 管理 |
| M2 | 閘道：一家上游的 chat completions + 串流、計量與扣款（先以手動加值測試） |
| M3 | `aihub-deposit` 程式與 chain-worker（已完成）；只接受 USDC 的版本已部署到 devnet，並以測試帳號跑通配址、入金、歸集、入帳；主控台與真實錢包的實測待辦 |
| M4 | 主控台：餘額、儲值頁、用量報表；補齊另外兩家上游 |
| M5 | 程式審計、主網部署、監控、對帳報表、壓測 |

## 11. 未來可評估

CAFECA 已有支出通道（ChannelValidator）與 x402 商家購買流程。日後可評估讓使用者或 AI 代理直接以 CAFECA 支出通道支付 AIHub 用量，作為 Solana 儲值以外的第二條付款路徑。

## 12. 部署（Caloud）

AIHub 以 Caloud「專案」的方式部署：Caloud 經 GitHub App 取得儲存庫，依 `.caloud/compose.yml` 在 Runner 上建置並以 gVisor 執行，每次推送會先跑十個階段的驗證（建置、靜態檢查、啟動、測試、煙霧測試等）。不需要另外推送映像到 registry。

| Caloud 平臺 App 規則 | AIHub 的對應做法 |
| --- | --- |
| 解析順序：`.caloud/compose.yml` → compose 檔 → Dockerfile → 語言範本 | 提供 `.caloud/compose.yml` 明確定義五個服務，不依賴自動解析 |
| 允許 `build`（限儲存庫內路徑）；`ports` 會被移除 | 三個服務以同一份 `Dockerfile` 的不同 `target` 建置，以 `expose` 標示 port |
| 每個專案只有一個對外服務 | 對外服務為 `web:3000`；`/v1/*` 由 web 以串流方式轉發到 gateway |
| 附加資料庫密碼以 `${CALOUD_DB_PASSWORD}` 由平臺產生 | Postgres 與 gateway 的連線字串都引用它 |
| 用戶秘密變數只注入從儲存庫建置的服務 | 上游金鑰主金鑰、Solana 操作金鑰設為專案秘密變數 |
| 驗證可用 `.caloud/verify.yml` 覆寫（會整個取代偵測結果） | 明列測試指令與煙霧測試路徑（`/`、`/api/healthz`、`/v1/models`、`/readyz`） |

已知事項：

- API 經 web 轉發是因應單一對外服務的暫行做法，多一層轉發。待決：Caloud 是否能讓 API 網域直達 gateway，或把 gateway 拆成另一個 Caloud 專案。
- 備份：AIHub 自行排程備份。compose 內加一個備份 service，定期 `pg_dump`、加密後上傳到主機以外的物件儲存；每日一次、保留 30 天為起點，並定期演練還原。入金紀錄可由鏈上 `Deposited` 事件重建，但用量扣款紀錄只存在資料庫。
- 串流：本機已驗證 SSE 經 web 轉發後仍逐筆送達；Caloud Edge 是否緩衝仍待部署後以 `/debug/sse` 實測。
- 可用性：目前為單一主機，閘道停機即全站停機，上線前需評估可接受的停機時間。

## 13. 待決事項總表

2026-12-11 定案（上線前執行，不擋目前的開發）：

- 多簽：金庫、程式升級權限、管理權都用 3 選 2。
- 主網前換成使用者保管金鑰的正式程式 ID，並完成外部審計。
- RPC：devnet 維持公用節點，主網改用付費供應商。
- 備份：每日一次，加密後存到 Caloud 主機以外的物件儲存，保留 30 天，每季演練還原。
- API 維持經 web 轉發，流量成為瓶頸再拆。
- 可用性：單一主機，先明訂不保證可用性，有付費使用者後再評估第二台。

待使用者提供或執行：

- 多簽三位簽署人名單，以及金庫出金流程
- 備份的存放位置
- 執行 `accept-admin.ts` 與 `set-min-sweep.ts`（見 14.1）
- 記憶、技能、工具專案的名稱、repo 與負責人
- 向三家上游確認是否允許轉售 API（公開上線前）
- CAFECA 主網時程（取決於 CAFECA）

## 14. 設計提案（v0.4）

對使用者的說明與示意圖在 README 的「設計總覽」。這一節記錄實作上的做法與尚未決定的事。

### 14.1 保證金加每 30 日結算（已實作）

2026-12-11 定案並實作，內容見第 6 節。定案的項目：

- 手續費只在出帳時收，保證金全額計入。
- 保證金在結清所有帳單後可退還到原付款地址，人工處理。
- 等級上限 100／300／1,000／3,000／10,000 USD；出帳後 7 日內繳清算準時，14 日未繳扣抵並降一級。
- 允許提前繳費釋出額度。
- 既有預付餘額轉為保證金。
- 週期從保證金第一次達到最低金額起算，各帳號獨立；繳清後的下一期從繳清時起算。
- 帳單通知：主控台與 API 回應標頭（`x-aihub-cycle-remaining`、`x-aihub-cycle-ends`）；webhook 之後再做。
- 鏈上最低歸集金額調到 1 USDC（`scripts/set-min-sweep.ts`）。**待使用者執行**：需先以 `accept-admin.ts` 接手管理權。在那之前，小於 100 USDC 的繳費會停在入金位址上。

實作時與原提案不同之處：

- 手續費隨每筆用量即時計入應付金額，而不是期末才加上。這樣本期上限包含手續費，保證金一定足以抵付；原提案的寫法會讓帳單最多超出保證金 5%。
- 期中就已繳清的週期，期末仍留下一張已繳清的帳單紀錄，並算一次準時繳清。

### 14.2 自動選擇模型

已確認：依使用者偏好加請求特徵規則選擇；不使用小模型分類，不做自動升級重試。

- `model` 為 `auto` 或 `auto:<偏好>`。偏好的預設值存在 API 金鑰上。
- 規則為純函式，放在 `packages/providers`：輸入請求的形式特徵與偏好，輸出模型的優先順序清單。不讀取訊息內容，不呼叫任何模型，因此沒有額外延遲與成本，結果可重現、可測試。
- 特徵：估計輸入 token、是否有圖片、工具數量、`max_tokens`、是否要求推理強度。
- 預算限制與可用性作為後處理：從清單中選第一個負擔得起且可用的模型。
- 回應以 `x-aihub-model` 與 `x-aihub-route`（命中的規則）標示，`requests` 表記錄路由結果，供日後檢討規則。
- 兩個端點都支援。原生端點上各模型接受的參數不同，路由後需依所選模型檢查參數。

2026-12-11 定案：

- 門檻沿用 README 的草案，先以只記錄的模式上線兩到四週（記下「若使用 auto 會選哪個模型」，不改變行為），用真實流量校正後再開放。
- 同一段對話換模型：呼叫端可帶 `x-aihub-session`，同一 session 內只升不降。等 `auto` 開放後再做。
- 跨供應商的對照表等接入 OpenAI 與 Google 時再決定。

### 14.3 範圍界定：記憶、知識庫、技能、工具切割為外部專案

2026-12-11 決定：**AIHub 的程式碼只保留類似 OpenRouter 的功能，也就是模型集成與計費**。記憶、知識庫、技能、工具（先前提案的「工作區」）不在本 repo 實作，切割為外部專案，如同 Unimatrix。先前「以工作區為範圍」的決定隨之移到外部專案，不再是 AIHub 的設計。

AIHub 的範圍：

- 登入與 API 金鑰
- 模型呼叫：OpenAI 相容與 Anthropic 原生介面、多家上游、格式轉換、串流
- 選擇模型（14.2）、上游失敗時的備援、速率限制
- 計量、付費、結算（14.1）

不在範圍內，AIHub 不會實作：

- 保存或檢索使用者的文件、記憶、對話內容
- 組裝上下文、改寫系統提示
- 代為執行工具、代為連線 MCP 伺服器
- 技能的保存與載入
- 以上資料的匯出與匯入

邊界規則：

- 外部專案與 AIHub 之間只透過公開 API，以 API 金鑰驗證；不共用資料庫，不建立私下的介面。
- AIHub 不依賴任何外部專案；外部專案停機不影響模型呼叫與計費。
- AIHub 維持不保存請求與回應的內容。
- 工具呼叫由 `/v1/messages` 原樣交回呼叫端，由呼叫端或外部專案執行。因此先前列出的 SSRF 與代管工具風險不在 AIHub，由執行工具的專案承擔。

AIHub 為了讓外部專案好用而需要補的功能，都屬於模型集成：

- `/v1/chat/completions` 支援工具呼叫（目前只有 `/v1/messages` 支援）。
- 用量歸屬：外部專案代許多終端使用者呼叫時，需要能分攤費用。候選做法：請求帶 `user` 欄位並在用量紀錄與查詢 API 中依它彙總；或提供可程式化建立、帶額度上限的子金鑰。待決。
- 用量查詢 API（目前只能在主控台看）。

給外部專案的設計備忘（對照「統一 AI 知識與記憶推理閘道」文件後的結論，供那些專案參考，不是 AIHub 的工作）：

- 值得採用：知識的可信度分級與衝突時以高層為準；檢索結果附出處；檢索內容包在僅供參考的標籤內（只能降低風險）；記憶的生命週期；終端使用者維度；以 MCP 伺服器對外提供。
- 需要留意：每次請求先跑分類模型的延遲與成本；自動萃取記憶會靜默覆寫事實；跨使用者的知識沉澱有外洩風險；PostgreSQL 內建全文檢索不會對中文斷詞。

2026-12-11 定案：

- 用量歸屬先做請求的 `user` 欄位，用量紀錄與查詢 API 依它彙總；子金鑰等有實際需要時再做。
- 外部專案的費率與上限和一般使用者相同，不設特例。
- 外部專案劃分為兩個：Unimatrix 負責知識庫；記憶、技能、工具合併為另一個專案。

待使用者提供：第二個專案的名稱、repo 與負責人。

### 14.4 建議的實作順序

1. 保證金加每 30 日結算（已完成）。
2. 自動選擇模型：範圍小，不需要保存資料。先以只記錄的模式上線。
3. `/v1/chat/completions` 的工具呼叫、用量歸屬與用量查詢 API：外部專案接入的前提。
4. 接入 OpenAI 與 Google。

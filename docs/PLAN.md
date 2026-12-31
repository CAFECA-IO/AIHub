# AIHub 規劃草案 v0.5

> 狀態：討論中（2026-12-14）。標示「待決」的項目尚未定案。
> v0.5 變更：取消收取 USDC、USDT 等穩定幣與 Solana 入金，改收 BorgChain 的原生幣 BOLT（第 7 節重寫：入金合約、牌價、純 API 的入金讓 AI 代理自行儲值、金庫與管理者使用 CAFECA 的帳戶機制；新增第 16 節實作批次；第 1、2、3、6、8、9、10、11、12、13 節連帶修改）。實作進度見第 16 節：入金合約、chain-worker、資料庫與主控台已完成，Solana 的程式已移除；純 API 端點、錢包付款與部署尚未做。 同日再定：BorgChain 的系統金鑰由主金鑰導出，從後臺部署與管理合約，金庫預設是系統金鑰、可換成 CAFECA 的帳戶（7.6）；AI 代理可以不經 CAFECA、以自己的金鑰開帳號（4.1）。
> v0.4 變更：只接受 USDC；新增第 14 節設計提案（自動選擇模型）；計費維持預付額度（保證金加每 30 日結算已取消，見 14.1）；AIHub 只保留模型集成與計費，記憶、知識庫、技能、工具切割為外部專案（14.3）。
> v0.3 變更：不要求實名、排除 AI 子錢包、手續費 5%、多簽建議、repo 定案、部署於 Caloud。

## 1. 產品定位

AIHub 是類似 OpenRouter 的 AI 聚合閘道：使用者以一把 AIHub API Key 呼叫多家 AI 模型，以 CAFECA 數位身分登入，並以 BorgChain 的原生幣 BOLT 儲值使用額度，按實際用量扣款。

## 2. 已確認的決策

| 項目 | 決策 |
| --- | --- |
| 登入 | 人：Sign in with CAFECA（EIP-712 `SignIn` + ERC-1271 驗證），帳號主鍵為身分合約地址 `account`；不要求實名；AI 子錢包不可登入。AI 代理：以自己的 secp256k1 金鑰 Sign-In with Ethereum，帳號是該金鑰的地址（2026-12-14，見 4.1） |
| 儲值幣別／鏈 | 只接受 BorgChain 的原生幣 BOLT（18 位小數）。2026-12-14 決定取消 USDC、USDT 等穩定幣與 Solana |
| 收款方式 | BorgChain 上的入金合約 `AIHubDeposit`：付款時指明要入帳的 CAFECA `account`，BOLT 在同一筆交易轉入金庫；沒有每人的入金位址，後端不持有任何金鑰 |
| 收費模式 | 仿 OpenRouter：token 照上游原價，儲值時收 5% 手續費 |
| 儲值政策 | 依入金當下的 BOLT 牌價折算成美元額度；不可退款、不可提領；最低儲值折合 100 USD |
| 上游 | 七家：OpenAI、Google Gemini、DeepSeek、Qwen、Anthropic、Grok、Kimi，不接聚合服務（第一版只接 OpenAI、Anthropic、Google；擴充見 15.1） |
| 技術棧 | TypeScript 全端（Next.js + Node 閘道 + PostgreSQL），加上 Solidity 的入金合約，單一 monorepo |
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
                chain-worker ──(讀取 Deposited 事件)──▶ BorgChain：AIHubDeposit 合約 ──▶ 金庫（多簽）
```

Monorepo 結構（pnpm workspace）。工具版本對齊 `CAFECA-IO/cafeca`：Node 24、Next.js 16、React 19、Tailwind 4、viem。

| 路徑 | 職責 |
| --- | --- |
| `apps/web` | Next.js 主控台：登入、API Key 管理、儲值頁、用量與帳單 |
| `apps/gateway` | 對外 API：驗 Key、路由、串流轉發、計量扣款 |
| `apps/chain-worker` | BorgChain 入金：讀取入金合約的事件並入帳，不送交易 |
| `packages/borgchain` | 入金合約的 ABI、折算與報價計算、以 viem 讀取合約與事件 |
| `contracts/` | BorgChain 上的入金合約 `AIHubDeposit`（Solidity）、建置腳本、編譯產物與測試 |
| `packages/db` | Schema 與 migration（Drizzle） |
| `packages/providers` | 三家上游的轉接器與模型／價格表 |
| `packages/billing` | 帳本、預扣／結算邏輯 |
| `packages/auth` | CAFECA 登入驗證與 session |

## 4. 登入（Sign in with CAFECA）

依 `CAFECA-IO/cafeca` 的第三方串接規格，不需向 CAFECA 註冊或申請 client ID：

1. 後端產生一次性 nonce（綁定瀏覽器 session、5 分鐘有效、用過即作廢）。
2. 前端以 `cafeca-connect.js` 開啟錢包。桌機用 popup，行動裝置用 redirect，跨裝置用 QR code（post 模式）。
   - 跨裝置 QR（2026-12-26 實作）：首頁「用手機掃描登入」以 `authLink({ mode: "post", responseUri: "/api/auth/qr" })` 產生連結並畫成 QR code（`uqr`，白底、ECC L）。手機上的錢包以 no-cors 把回應 POST 到 `/api/auth/qr`（沒有 cookie、不做同源檢查），後端驗證後把結果寫在 `auth_nonces.qr_result`（migration `0022_auth_nonce_qr`），不在這裡建立 session。電腦頁面每 1.5 秒輪詢 `/api/auth/qr/status`（同源、需持有 nonce cookie），有結果時以 DELETE … RETURNING 取走並建立 session，所以結果只會落在顯示 QR code 的那個瀏覽器。拒絕、驗證失敗、逾時都會顯示在電腦畫面上並可重新產生。
3. 使用者以 Passkey 簽署 EIP-712 `SignIn` 訊息，內容綁定 AIHub 的網域與 nonce。
4. 後端以 `cafeca-verify.ts`（僅依賴 viem）檢查網域、nonce、chainId、到期時間，再以公開 RPC 呼叫 `account.isValidSignature`，回傳 `0x1626ba7e` 即通過，建立 AIHub 自己的 session。

設計要點：

- 帳號主鍵用 `account`（身分合約地址），換裝置或恢復後不變。`handle` 只用於顯示，不作主鍵。
- 一律呼叫 `isValidSignature`，不自行解析簽章（CAFECA 上線前會加上 ERC-7739 包裝，格式會變）。
- `recoveryPending` 為真時，暫停建立 API Key 等敏感操作。
- CAFECA 身分是 Boltchain（chain id 8018）上的 EVM 智能帳戶；BorgChain（測試網 chain id 28222）是另一條鏈，同一個地址在 BorgChain 上不一定有合約。儲值時由付款交易指明要入帳的 `account`，額度依它入帳，不看付款人。

- 不要求實名等級：登入與儲值都不檢查 `kyc_level`，也不請求任何實名資料，`claims` 只要求 `handle`。
- AI 子錢包不可登入。因為不檢查實名，改用鏈上檢查排除：(1) 簽章前 20 bytes 的 validator 必須是 KeyringValidator（AI 子錢包的簽章來自 ChannelValidator）；(2) 帳戶必須安裝 KeyringValidator（`isModuleInstalled`，不依賴簽章格式）；(3) 有提供 ChannelManager 位址時，`parentOf(account)` 必須為零位址。前兩項所需的位址都來自錢包的 `/.well-known/cafeca-configuration`；該設定檔目前沒有公布 ChannelManager，所以第三項預設不啟用，需以 `CAFECA_CHANNEL_MANAGER` 另外提供。
- CAFECA 上線前會為簽章加上 ERC-7739 包裝，屆時第 (1) 項的前綴判斷需重新確認。

**風險**：CAFECA 目前部署在 Boltchain 測試網（chainId 8018），AIHub 正式上線時程受 CAFECA 錢包正式網域與主網時程牽動。

### 4.1 AI 代理以自己的金鑰開帳號（2026-12-14 使用者決定，已實作）

代理不需要 CAFECA，也不需要瀏覽器：

1. `GET /v1/auth/nonce?address=0x…`：伺服器回傳一則 EIP-4361（Sign-In with Ethereum）訊息，網域與 URI 綁定 `AIHUB_PUBLIC_ORIGIN`，Chain ID 是 BorgChain 的 chain id。nonce 是「發出時間＋隨機值＋HMAC」（金鑰由主金鑰導出），5 分鐘內有效，伺服器不保存，所以這個不需要金鑰的端點不寫資料庫。
2. 代理以 EIP-191 簽這則訊息，`POST /v1/auth/keys` 送出訊息與簽章（可帶 `name`、`limit_usd`）。
3. 伺服器驗證網域、URI、Chain ID、nonce 的 HMAC 與時效，以簽章還原地址並比對訊息裡的地址；在同一個資料庫交易裡記下 nonce（`used_sign_in_nonces`，重送就拒絕）、帳號不存在就建立、檢查停用與 20 把金鑰的上限、建立 API 金鑰並回傳。
4. `DELETE /v1/key` 撤銷目前使用的那把金鑰。

設計要點：

- **只接受一般金鑰（EOA）的簽章，不呼叫 ERC-1271。** CAFECA 的身分是 Boltchain 上的合約帳戶，沒有私鑰。若接受 ERC-1271，有人可能在 BorgChain 上以相同地址部署合約（例如同一個工廠合約與 salt），讓它對任何簽章回傳通過，冒用 CAFECA 使用者在 AIHub 的帳號。
- 代理帳號不能登入主控台（主控台只接受 CAFECA），全部以 API 操作。
- 代理可以在開帳號前先儲值：`deposit(自己的地址, …)` 入帳時會建立帳號，之後開帳號就能使用額度。
- 「AI 子錢包不可登入」只限制 CAFECA 的登入路徑；代理以自己的金鑰開帳號是另一條路徑，這是使用者的決定。

## 5. API 閘道

- 端點：`POST /v1/chat/completions`（OpenAI 相容，含 SSE 串流）、`POST /v1/messages`（Anthropic 原生）、`GET /v1/models`、`GET /v1/key`。
- 模型命名採 `provider/model`，與 OpenRouter 習慣一致，既有 SDK 改 base URL 即可使用。
- API Key：格式 `sk-aihub-…`，只在建立時顯示一次，資料庫只存雜湊；每把 Key 可設花費上限（資料層已支援，主控台尚未提供設定）、可撤銷。
- 模型目錄與上游原價放在程式碼（`packages/providers/src/catalog.ts`），不放資料庫：價格變動隨版本控管，部署即生效。
- 上游金鑰在後臺設定，以 AES-256-GCM 加密後存資料庫，主金鑰 `AIHUB_SECRET_KEY` 由 Caloud 自動產生（compose 寫成 `${CALOUD_GEN_JWT_SECRET}`），不進資料庫；主金鑰改變時後臺逐家標示「金鑰無法解開」；每家一把。`ANTHROPIC_API_KEY` 仍可作為 Anthropic 的後備。多把金鑰輪替與備援留待之後。
- 用量以上游回傳的 usage 為準。

已實作（M2）：Anthropic 的 Fable 5.2、Opus 5.5、Sonnet 5.5、Haiku 5.5；文字與圖片輸入、串流。

Anthropic 原生端點（已實作）：`POST /v1/messages` 與 `/v1/messages/count_tokens` 原樣直通，可直接搭配 Anthropic SDK，工具呼叫、思考區塊、提示快取都能運作，計費沿用同一套預扣與結算。為避免出現沒有計價的費用，頂層欄位採允許清單，擋下伺服器端工具、`speed`、`inference_geo`、`service_tier`、`container`、`mcp_servers`、`context_management`。

已知限制與後續：

- `/v1/chat/completions` 的工具呼叫與結構化輸出已支援，思考簽章以 `reasoning_details` 往返（15.2）。
- 伺服器端工具（網頁搜尋每 1,000 次 10 美元等）與伺服器端壓縮尚未計價，所以未開放。
- `/v1/chat/completions` 對 Anthropic 的模型不轉發取樣參數（`temperature`、`top_p`）：Claude 5.5 系列會拒絕。其他供應商照轉。
- 錯誤回應（2026-12-15）：上游的限流與過載轉發 `Retry-After`；上游帳戶額度用完（含 Anthropic 以 400 回報的「credit balance is too low」）兩個介面都回 503，不轉述上游原文；`/v1/chat/completions` 自動調降 `max_tokens` 時帶 `x-aihub-adjusted: max_tokens`。各狀態碼的對照以 `docs/API.md` 的「錯誤」為準。
- 尚未做速率限制（Redis 已部署但未使用）。

**待確認**：三家上游的商業條款是否允許轉售 API 存取，需逐家確認（可能要另簽協議或走雲端經銷管道）。

## 6. 額度與計費

- 記帳單位為 micro-USD 整數（1 USD = 1,000,000），不因改收 BOLT 而改變：上游成本、模型價格、優惠點數與月費都以美元計。BOLT 只在入金時依牌價折算一次（7.3），之後 BOLT 的漲跌不影響已入帳的額度。
- Token 價格照上游原價，不加成。營收來自儲值手續費：入帳額度 = 入金金額 ×（1 − 費率），手續費另記一筆分錄。
- 帳本採只增不改的分錄（deposit / fee / reserve / settle / adjust），餘額由分錄彙總，可隨時與鏈上事件對帳。
- 請求流程：依「估計輸入 + `max_tokens`」預扣上限 → 轉發 → 依實際用量結算、退回差額。餘額不足回 402。同一帳號的並發請求以資料庫鎖排隊檢查餘額，不會超支。
- 價格支援級距（例如 Haiku 5.5 的提示超過 100,000 token 時整個請求改用較高單價）與快取讀寫的個別單價。
- 串流中途斷線時不中止上游，讀完後以確切用量結算（原規劃為估算，但上游只在結尾回報輸出 token，且思考 token 不可見，估算會系統性低收）。
- 停在進行中超過 30 分鐘的請求自動全額退回預扣。
- 入金功能部署前，額度由管理者在主控台手動調整（`AIHUB_ADMIN_ACCOUNTS`），每次調整寫入帳本並記下操作者。
- 額度不可退款、不可提領，需在服務條款與儲值頁明示。

手續費 5%，由入金內扣：轉入折合 100 USD 的 BOLT，入帳 95 USD 額度。100 USD 門檻以內扣前的折算金額計算。費率存在後端設定中，調整時只影響之後的入金。

## 7. BorgChain 入金合約（`AIHubDeposit`）

> 2026-12-14 使用者決定：取消收取 USDC、USDT 等穩定幣的規劃，改收 BorgChain 的原生幣 BOLT。本節取代原本的「Solana 入金程式」。Solana 版的設計與 devnet 部署紀錄留在 git 歷史（`ec7d3a9` 的本節）；程式的移除列在第 16 節。
> 狀態：收款方式、牌價規則、金庫與管理者的做法已於 2026-12-14 定案；牌價的初始值定為 1 BOLT = 0.1 USD（最低儲值 100 USD 即 1,000 BOLT）。實作進度見第 16 節。

### 7.1 BorgChain 與 BOLT

| 項目 | 值（測試網，取自 `CAFECA-IO/Borg` 的 README 與 `docs/TESTNET.md`） |
| --- | --- |
| 鏈 | BorgChain：相容 EVM（Osaka），HotStuff 共識，約 6 秒一塊 |
| chain id | 28222 |
| 原生幣 | BOLT，18 位小數（1 BOLT = 10^18 wei）；程式與合約介面裡的名稱仍是 nanite |
| JSON-RPC | `https://borg-rpc.caloud.tw`（只放行 `eth_*`、`net_*`、`web3_*` 等讀取方法與已簽好的交易） |
| 區塊鏈瀏覽器 | `https://borg-explorer.caloud.tw` |
| 狀態 | **只有測試網，主網尚未上線**。測試網的 BOLT 沒有價值，12 月已換過三次創世，隨時可能再換 |

與 Solana 版相比，三件事不同，設計跟著改：

1. **BOLT 不是穩定幣。** 上游帳單以美元支付，所以入金時要把 BOLT 折算成美元額度，需要一個牌價（7.3）。
2. **BOLT 目前沒有市場價格，也不在交易所。** 使用者不會從交易所提幣，不需要「每人一個可直接轉帳的入金位址」；付款者是能送出 EVM 交易的錢包、程式或 drone。
3. **BorgChain 是 EVM。** 入金合約以 Solidity 撰寫，後端以既有的 viem 讀取事件，不再需要自行實作的 Solana 用戶端。

### 7.2 入金合約

一個不可升級的合約，不替每位使用者建立任何帳戶：

| 函式 | 權限 | 行為 |
| --- | --- | --- |
| `deposit(address account, uint256 minUsdMicro) payable` | 任何人 | 以目前牌價把附帶的 BOLT 折算成 micro-USD；未暫停、牌價未過期、折算金額不低於最低儲值與 `minUsdMicro` 才成功；BOLT 在同一筆交易轉入金庫；發出 `Deposited` |
| `setRate(uint256 usdMicroPerBolt, uint64 validUntil)` | 管理者、牌價管理者 | 更新牌價與有效期限（最長 7 天）。牌價管理者單次最多調整 ±20%，兩次改動至少相隔一天；牌價不變、只延長有效期限不受間隔限制。管理者不受這兩項限制，第一個牌價也只能由管理者設定 |
| `setMinDepositUsdMicro`、`setPaused`、`setRateSetter` | 管理者 | 調整最低儲值、暫停入金、指定牌價管理者 |
| `quote(amountWei)`、`depositable(amountWei)` | 任何人（唯讀） | 依目前牌價折算；現在入金是否會被接受 |
| `forwardStray()` | 任何人 | 把被強制送進合約的 BOLT（例如自毀合約的餘額）轉給金庫，不入帳給任何帳號 |
| `proposeTreasury`、`applyTreasury` | 管理者 | 變更金庫位址，提出後 48 小時才能生效；可取消 |
| `proposeAdmin`、`acceptAdmin` | 管理者／被提名者 | 兩段式移交管理權 |

事件：`Deposited(address indexed account, address indexed payer, uint256 amountWei, uint256 usdMicro, uint256 rate, uint256 seq)`。

設計要點：

- **額度依 `account` 入帳，不看付款人。** CAFECA 身分是 Boltchain（chain id 8018）上的合約帳戶，在 BorgChain 上同一個地址不一定存在，所以由付款交易指明要入帳的帳號。任何人都能替任何帳號儲值。
- **合約不持有資金。** BOLT 在 `deposit` 內直接轉給金庫，轉帳失敗則整筆交易還原。沒有歸集（sweep）這一步。
- **沒有 `receive()`。** 不帶資料的直接轉帳會被拒絕、BOLT 留在付款者手上，不會出現「錢進來了卻不知道記給誰」的情況。
- **低於最低儲值的交易直接失敗。** 不再有「已到帳、待入帳」的累積狀態。
- **入帳金額由鏈上決定。** 牌價與折算結果都寫在事件裡，後端只照事件入帳；`minUsdMicro` 讓付款者鎖定自己看到的牌價，送出後牌價被調低時交易失敗而不是少拿額度。
- **後端沒有熱金鑰。** chain-worker 只讀事件，不送交易；原本付交易費與租金的操作金鑰取消。
- **牌價管理者有調整間隔。** 只限制單次幅度的話，連續呼叫就能繞過；所以兩次改動至少相隔一天（實作時加入）。牌價管理者的金鑰外洩時，每天最多把牌價推動 20%。
- 有效期限 7 天、調幅 ±20%、間隔 1 天、金庫時間鎖 48 小時都是合約裡的常數，要改就部署新合約。
- 建構子指定管理者、金庫、牌價管理者與最低儲值；部署者沒有任何權限。牌價在部署後由管理者設定。
- 合約不可升級；要改規則就部署新合約，後端以「合約位址 + 起始區塊」的清單同時讀新舊合約。

### 7.3 牌價（BOLT 折算美元）

記帳單位維持 micro-USD（第 6 節）。折算公式：`usdMicro = amountWei × usdMicroPerBolt ÷ 10^18`（無條件捨去）；入帳額度 = `usdMicro` ×（1 − 5%）。

2026-12-14 定案：

- 牌價放在合約裡，由牌價管理者人工更新，每次更新都有鏈上紀錄；主控台、`/models` 頁與 `GET /v1/deposit` 顯示目前牌價與有效期限。
- 牌價的有效期限是 7 天。過期後 `deposit` 一律失敗，所以至少每週要更新一次。
- 單次調幅上限 ±20%，超過要由管理者執行。
- 初始值 **1 BOLT = 0.1 USD**（`usdMicroPerBolt = 100000`，使用者 2026-12-14 指定），部署後由管理者以 `setRate` 設定。有市場價格之後，再決定是否依價格來源自動更新。
- **入金沒有上限，也不設名單**：任何帳號、任何金額（不低於最低儲值）都照牌價入帳，測試網的 BOLT 也一樣。

**牌價訂得比 BOLT 的實際價值高，就是平台在補貼。** 額度雖然不可提領，但可以拿去呼叫上游模型，那是平台要付的美元。沒有入金上限之後，牌價是唯一的控制手段；發現訂錯時由管理者暫停入金。

### 7.4 付款方式

入金只需要一筆 BorgChain 交易，不需要瀏覽器，也不需要 AIHub 經手金鑰。三種付款者走同一個合約：

| 方式 | 做法 | 狀態 |
| --- | --- | --- |
| AI 代理與程式（純 API） | 以 AIHub 金鑰取得報價與未簽署的交易 → 自己簽署並送到 BorgChain → 以 API 查詢入帳 → 開始呼叫模型。見下方「純 API 的入金」 | 第一版 |
| 瀏覽器錢包（MetaMask 等，EIP-1193） | 儲值頁輸入金額 → 顯示牌價、手續費與入帳額度 → 加入 BorgChain 網路（`wallet_addEthereumChain`）→ 錢包簽署 | 第一版 |
| CAFECA 錢包 | 使用者已經以 CAFECA 登入，在同一個錢包付款 | 取決於 CAFECA（需求已提出，見 7.6） |

#### 純 API 的入金

目標：AI 代理拿到一把 AIHub 金鑰與一把有 BOLT 的 BorgChain 金鑰後，不需要人介入就能儲值並使用。

| 端點 | 驗證 | 用途 |
| --- | --- | --- |
| `GET /v1/deposit` | 不需要 | 入金所需的全部資訊：chain id、RPC、合約位址、`deposit` 的 ABI、目前牌價與有效期限、最低儲值、手續費率 |
| `POST /v1/deposit/quote` | AIHub 金鑰 | 輸入 `amount_usd` 或 `amount_bolt`，回傳 BOLT 數量、折算金額、手續費、入帳額度，以及可直接簽署的交易（`chainId`、`to`、`value`、`data`）。`account` 取自金鑰所屬的帳號，`minUsdMicro` 依目前牌價填入 |
| `GET /v1/deposits`、`GET /v1/deposits/{tx_hash}` | AIHub 金鑰 | 這個帳號的入金紀錄與單筆狀態：`pending`（已上鏈、等待定案）、`credited`、`not_found` |
| `GET /v1/key` | AIHub 金鑰 | 既有端點，查餘額 |

- AIHub 不代簽也不代送：代理自己以 `eth_sendRawTransaction` 把交易送到 BorgChain 的 RPC。AIHub 金鑰外洩也動不到代理的 BOLT。
- 不使用報價端點也能入金：直接呼叫合約的 `deposit(account, minUsdMicro)`，`account` 填 `GET /v1/key` 回傳的帳號。報價端點只是省去自己組交易。
- 額度不足的 402 回應加上 `deposit` 欄位（`GET /v1/deposit` 與報價端點的路徑；實作時只放路徑，牌價由代理自己查），代理遇到 402 時知道下一步。
- 這些端點不呼叫上游、不扣額度；`GET /v1/deposit` 可快取，報價與查詢依金鑰限流。
- 文件：`docs/API.md` 的「儲值」一節（含 curl 與 viem 的完整範例）與 README 的「付費方式」。

代理開帳號見 4.1：代理只要有一把有 BOLT 的金鑰，就能從開帳號、取得 API 金鑰、儲值到呼叫模型全程自理。

### 7.5 入帳流程（已實作）

chain-worker 每 20 秒跑一輪，只讀鏈、不送交易、不持有金鑰：

1. 讀取合約設定，連同連線資訊寫進 `chain_state` 的 `bolt_deposit`（快照）。主控台、後臺與之後的 API 都讀這份快照。
2. 以 `eth_getLogs` 分段（每段 2,000 個區塊，公開 RPC 的上限是 10,000）讀取 `finalized` 區塊以內的 `Deposited` 事件。
3. 每筆事件入帳一次：帳本記一筆入金（事件的 `usdMicro`）與一筆 5% 手續費；入金紀錄另存 BOLT 數量、牌價、付款者、序號、交易雜湊與區塊高度。以（鏈, 合約, 交易雜湊, log 位置）為唯一鍵，重掃不會重複入帳。
4. 事件中的帳號若從未登入過，先建立使用者，額度在對方登入後即可使用。
5. 游標（`bolt_deposit_cursor:<chain id>:<合約>`）記錄起始區塊、創世區塊的雜湊、已處理到的區塊與它的雜湊、最後一筆的序號；每段處理完才前進。

停止入帳（不自動處理，原因寫進快照的 `halted`，顯示在後臺）：

- 創世區塊的雜湊與游標記錄的不同（鏈換了創世）。
- 游標所在區塊的雜湊與先前不同（重組）。
- 事件的序號不連續，或起始區塊之後的第一筆不是 1（起始區塊設得太晚，漏了事件）。
- 事件的折算金額與牌價不符。

管理者把 `AIHUB_DEPOSIT_START_BLOCK` 改成另一個值時，進度從新的起始區塊重來（已入帳的事件靠唯一鍵不會重複）。RPC 回報的 chain id 不符或讀不到合約時撤掉快照，主控台顯示「儲值功能尚未開放」，恢復後自動繼續。

與原規劃的差異：**資料庫不存「等待定案」的入金**。BorgChain 約 6 秒一塊、定案很快，等待的時間只有幾秒；`GET /v1/deposits/{tx_hash}` 的 `pending` 改由 API 當下以交易收據判斷（第 4 批），資料庫裡的每一列都是已入帳的入金，不需要狀態欄位，也沒有重組時要清掉的列。

### 7.6 系統金鑰、金庫與管理權

2026-12-14 使用者決定（取代同日稍早「測試網先用使用者保管的單一金鑰」）：

- **系統部署時自動產生金鑰**：BorgChain 的系統金鑰由主金鑰 `AIHUB_SECRET_KEY` 以 HKDF 導出（`borgchainOperatorKey`），不另外保存；主金鑰由 Caloud 自動產生，所以部署時就有。
- **後臺提供合約部署**：管理者在「入金與帳本」按一下，系統金鑰部署合約並設定第一個牌價。
- **金庫預設是系統金鑰**，可在後臺換成 CAFECA 的帳戶。

| 角色 | 部署時 | 之後 |
| --- | --- | --- |
| 管理者 | 系統金鑰 | 可移交給 CAFECA 的帳戶（兩段式，對方呼叫 `acceptAdmin()`） |
| 金庫 | 系統金鑰 | 後臺提出變更，48 小時後套用；提出與套用前都先以 `eth_estimateGas` 確認對方收得下 BOLT |
| 牌價管理者 | 系統金鑰 | 管理權移交後仍是系統金鑰，後臺照常更新牌價（受合約的 ±20%、一天間隔限制） |

後臺的操作（`/api/admin/deposit-contract`，只有管理者）：部署與重新部署、更新牌價並延長 7 天、暫停與恢復、提出／套用／取消金庫變更、提名／取消提名管理者、把系統金鑰的 BOLT 轉到金庫。交易在 web 程序內依序送出，等到上鏈才回應；每個操作都記 `admin_action` 日誌。

安全上的取捨：

- **系統金鑰是熱金鑰**，在 web 程序的記憶體裡。後臺被冒用時，攻擊者可以暫停入金、調整牌價、提出金庫變更。為了限制損害：後臺調牌價一律限制單次 ±20%（系統金鑰身為管理者時合約不限制，這個限制在伺服器端）；把 BOLT 轉出只能轉到合約目前的金庫，要轉到別處得先變更金庫並等 48 小時，管理者有時間發現與取消。
- 金庫是系統金鑰時，入金的 BOLT 都在這把熱金鑰裡。建議 CAFECA 的帳戶就緒後盡快把金庫換過去，再按「轉到金庫」移走累積的 BOLT；也可以把管理權一併移交。
- **主金鑰換了，系統金鑰就變成另一把**，舊金鑰裡的 BOLT 與合約的管理權都無法再由系統操作。換主金鑰前先移交金庫與管理權，或在 Caloud 之外備份主金鑰（第 13 節原本就要求備份）。

對 CAFECA 的需求文件（<https://claude.ai/artifact/VBMQXpKGhjdDnPjNZMJUji>）仍然適用：CAFECA 提供多人共同控制的帳戶後，金庫與管理權移交過去。

金庫的 BOLT 如何使用或變現與 AIHub 系統無關，系統不提供出金功能，成本與收入頁也不追蹤變現。

### 7.7 風險與上線前提

- **BorgChain 主網尚未上線。** 在那之前只有測試網；主網上線後重新部署合約。
- **測試網的 BOLT 也會照牌價換成真實的上游用量**（使用者決定不設上限與名單）。平台的損失上限由牌價與「誰拿得到測試網的 BOLT」決定。
- **使用者要先有 BOLT。** 目前取得 BOLT 的方式只有在 Borg 生態裡賺取（驗證者、Locutus、drone 的委託與雇用）。
- **牌價要每週更新。** 忘記更新時入金全部失敗，需要監控與提醒（到期前 48 小時通知管理者）。
- **測試網會換創世。** 每次換創世都要重新部署合約、更新後端設定，CAFECA 的帳戶也要重建。
- **金庫與管理者取決於 CAFECA** 是否能在 BorgChain 上提供多人共同控制的帳戶。
- **合約上主網前需要外部審計。**

### 7.8 驗證紀錄與尚待驗證

2026-12-14 對公開 RPC `https://borg-rpc.caloud.tw` 實測：

| 項目 | 結果 |
| --- | --- |
| `eth_chainId` | `0x6e3e`（28222） |
| `finalized`、`safe` 區塊標籤 | 都支援 |
| `eth_getLogs` | 支援；單次查詢的區塊範圍上限 10,000，chain-worker 要分段讀取 |
| `eth_estimateGas`、`eth_gasPrice` | 支援；`eth_gasPrice` 回 0.02 gwei，基本費用 0.01 gwei |
| `eth_sendRawTransaction` | 放行（送格式錯誤的交易得到解碼錯誤，不是「方法不允許」） |
| 跨來源請求 | `access-control-allow-origin: *`，瀏覽器可以直接呼叫 |

尚待驗證：

- 在 BorgChain 的開發鏈或測試網上實際部署合約並入金（合約測試目前在行程內的 EVM 執行，見 16 節第 1 批）。
- 公開 RPC 的流量限制。
- 合約轉 BOLT 給 CAFECA 帳戶時的 gas 用量（等 CAFECA 提供帳戶）。
- MetaMask 加入 BorgChain 後送出合約呼叫的實際流程（手續費估算、顯示的單位）。

## 8. 資料模型（初稿）

`users`（主鍵為 CAFECA `account`）、`sessions`、`auth_nonces`、`api_keys`、`deposits`（每筆已入帳的入金：鏈、合約、資產、鏈上數量、牌價、付款者、序號、折算金額、手續費、交易雜湊、log 位置、區塊高度）、`chain_state`（入金合約的設定快照與事件游標）。Solana 版的 `vaults` 已刪除（migration 0016）、`ledger_entries`、`requests`（每次呼叫的模型、token 數、預扣額、成本、延遲、狀態）。

## 9. 安全與法遵

- 上游金鑰以主金鑰加密保存；入金合約把 BOLT 直接轉入多簽金庫，後端不持有任何鏈上金鑰。
- 濫用防護：每 Key／每帳號速率限制、單次請求成本上限、異常用量告警。
- 目前不保存請求與回應內容，只存計量中繼資料。使用者訂閱月費方案並開啟知識經驗後，會保存其成功呼叫的輸入與輸出（14.5），需要靜態加密、刪除保證並納入備份。
- 法遵：收取自家生態的原生幣 BOLT 作為服務對價，並以平台訂定的牌價折算，可能涉及台灣虛擬資產服務相關規範、洗錢防制與稅務認列（收入認列的時點與金額、持有 BOLT 的評價），需由法務／會計確認（本文件不構成法律意見）。目前決定不要求實名，法務若認定需要客戶審查，可改為儲值時要求 CAFECA 鏈上實名等級，登入流程不必重做。

## 10. 里程碑

| 階段 | 內容 |
| --- | --- |
| M0 | Monorepo 骨架、CI、Dockerfile、`.caloud/` 設定、DB schema、在 Caloud 部署出一個空殼服務 |
| M1 | Sign in with CAFECA（Boltchain 測試網）、API Key 管理 |
| M2 | 閘道：一家上游的 chat completions + 串流、計量與扣款（先以手動加值測試） |
| M3 | 入金。Solana 版（`aihub-deposit` 程式與 chain-worker，只接受 USDC）已完成並在 devnet 驗證，2026-12-14 決定取消；改為 BorgChain 的 BOLT 入金，分批實作見第 16 節 |
| M4 | 主控台：餘額、儲值頁、用量報表；補齊另外兩家上游 |
| M5 | 入金合約審計、BorgChain 主網部署（取決於主網時程）、監控、對帳報表、壓測 |

## 11. 未來可評估

CAFECA 已有支出通道（ChannelValidator）與 x402 商家購買流程。日後可評估讓使用者或 AI 代理直接以 CAFECA 支出通道支付 AIHub 用量，作為 BOLT 儲值以外的第二條付款路徑。

改收 BOLT 之後，AI 代理與 Borg 的 drone 可以用純 API 自行儲值（7.4）。更進一步的做法：drone 以 BOLT 向 Locutus 買推論時用的是鏈上的付款通道。日後可評估讓 drone 以同樣的付款通道按次支付 AIHub，不必先儲值。

## 12. 部署（Caloud）

AIHub 以 Caloud「專案」的方式部署：Caloud 經 GitHub App 取得儲存庫，依 `.caloud/compose.yml` 在 Runner 上建置並以 gVisor 執行，每次推送會先跑十個階段的驗證（建置、靜態檢查、啟動、測試、煙霧測試等）。不需要另外推送映像到 registry。

| Caloud 平臺 App 規則 | AIHub 的對應做法 |
| --- | --- |
| 解析順序：`.caloud/compose.yml` → compose 檔 → Dockerfile → 語言範本 | 提供 `.caloud/compose.yml` 明確定義五個服務，不依賴自動解析 |
| 允許 `build`（限儲存庫內路徑）；`ports` 會被移除 | 三個服務以同一份 `Dockerfile` 的不同 `target` 建置，以 `expose` 標示 port |
| 每個專案只有一個對外服務 | 對外服務為 `web:3000`；`/v1/*` 由 web 以串流方式轉發到 gateway |
| 附加資料庫密碼以 `${CALOUD_DB_PASSWORD}` 由平臺產生 | Postgres 與 gateway 的連線字串都引用它 |
| 用戶秘密變數只注入從儲存庫建置的服務 | 上游金鑰的主金鑰由平臺產生；改收 BOLT 後 chain-worker 沒有金鑰，入金合約位址等設定是一般變數 |
| 驗證可用 `.caloud/verify.yml` 覆寫（會整個取代偵測結果） | 明列測試指令與煙霧測試路徑（`/`、`/api/healthz`、`/v1/models`、`/readyz`） |

已知事項：

- API 經 web 轉發是因應單一對外服務的暫行做法，多一層轉發。待決：Caloud 是否能讓 API 網域直達 gateway，或把 gateway 拆成另一個 Caloud 專案。
- 備份：AIHub 自行排程備份。compose 內加一個備份 service，定期 `pg_dump`、加密後上傳到主機以外的物件儲存；每日一次、保留 30 天為起點，並定期演練還原。入金紀錄可由 BorgChain 上的 `Deposited` 事件重建（測試網換創世後，舊鏈的事件無法再讀取），但用量扣款紀錄只存在資料庫。
- 串流：本機已驗證 SSE 經 web 轉發後仍逐筆送達；Caloud Edge 是否緩衝仍待部署後以 `/debug/sse` 實測。
- 可用性：目前為單一主機，閘道停機即全站停機，上線前需評估可接受的停機時間。

## 13. 待決事項總表

2026-12-11 定案（上線前執行，不擋目前的開發）：

- 多簽：金庫與入金合約的管理權都用 3 選 2，使用 CAFECA 的帳戶機制（7.6）。
- BorgChain 主網上線後重新部署入金合約，部署前完成外部審計。
- RPC：測試網使用公開的 `https://borg-rpc.caloud.tw`；主網上線後改用自架的跟隨節點或專用 RPC。
- 備份：每日一次，加密後存到 Caloud 主機以外的物件儲存，保留 30 天，每季演練還原。
- API 維持經 web 轉發，流量成為瓶頸再拆。
- 可用性：單一主機，先明訂不保證可用性，有付費使用者後再評估第二台。

待使用者提供或執行：

- 多簽三位簽署人名單（各自要有 CAFECA 身分）
- 備份的存放位置
- 記憶、技能、工具專案的名稱、repo 與負責人
- 向三家上游確認是否允許轉售 API（公開上線前）
- CAFECA 主網時程（取決於 CAFECA）

改收 BOLT（2026-12-14 定案，細節在第 7 節）：

- 收款方式照 7.2 的入金合約；必須支援純 API 的入金，讓 AI 代理自行儲值與使用，並寫進 API 文件與 README。
- 牌價由管理者人工訂定與更新，有效期限 7 天，單次調幅上限 ±20%。
- 入金沒有上限，也不設名單。
- 金庫與管理者使用 CAFECA 的帳戶機制。
- BOLT 如何變現與系統無關。
- 關閉 devnet 上的兩個 Solana 程式。

- 系統部署時自動產生金鑰（由主金鑰導出）；後臺提供合約部署；金庫預設是系統金鑰，可在後臺換成 CAFECA 的帳戶（7.6）。
- AI 代理可以自己呼叫合約儲值，不經 CAFECA 登入，自己開帳號（4.1）。
- 兩個 devnet 上的 Solana 程式已由使用者關閉。
- 牌價初始值 1 BOLT = 0.1 USD。

改收 BOLT 仍待處理：

- 在後臺部署到 BorgChain 測試網：先轉一些 BOLT 給系統金鑰（第 16 節第 7 批）
- CAFECA 對需求文件的回覆；就緒後移交金庫與管理權（7.6）
- 向 Borg 確認主網時程與公開 RPC 的流量限制（7.8）

## 14. 設計提案（v0.4，尚未實作）

對使用者的說明與示意圖在 README 的「設計總覽」。這一節記錄實作上的做法與尚未決定的事。

### 14.1 保證金加每 30 日結算（已取消）

2026-12-11 曾實作保證金加每 30 日結算（等級上限、出帳、逾期扣抵），同日使用者決定取消：制度太複雜。該提交未推送、未部署，已還原。**計費維持第 6 節的預付額度**：儲值時收 5% 手續費，最低儲值 100 USD，額度不可退款、不可提領。

連帶失效的事項：每期上限與等級、帳單與繳費期限、保證金退還、鏈上最低歸集金額調低（維持 100；Solana 版的設定，已隨改收 BOLT 取消）、帳單通知。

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

- 檢索或運用使用者的文件、記憶、對話內容（知識經驗只做原樣留存與下載，見 14.5）
- 組裝上下文、改寫系統提示
- 代為執行工具、代為連線 MCP 伺服器
- 技能的保存與載入
- 以上資料的匯出與匯入

邊界規則：

- 外部專案與 AIHub 之間只透過公開 API，以 API 金鑰驗證；不共用資料庫，不建立私下的介面。
- AIHub 不依賴任何外部專案；外部專案停機不影響模型呼叫與計費。
- AIHub 不解析、不改寫請求內容。保存內容僅限知識經驗（14.5）。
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
- 外部專案的費率和一般使用者相同，不設特例。
- 外部專案劃分為兩個：Unimatrix 負責知識庫；記憶、技能、工具合併為另一個專案。

待使用者提供：第二個專案的名稱、repo 與負責人。

### 14.4 建議的實作順序

1. 自動選擇模型：範圍小，不需要保存資料。先以只記錄的模式上線。
2. `/v1/chat/completions` 的工具呼叫、用量歸屬與用量查詢 API：外部專案接入的前提。
3. 接入 OpenAI 與 Google。

### 14.5 月費方案與加值服務：知識經驗（2026-12-11 決定，已實作）

2026-12-11 使用者的決定：月費參考 Claude 的方案（初始定為 20 USD，相當於 Claude Pro；後臺可改）；月費可以用優惠點數支付；平臺不使用知識經驗的資料，只給使用者自己用；取消訂閱（方案失效）後資料保留 1 年再刪除，使用者也可以隨時自行刪除。

實作時的取捨：內容加密金鑰由主金鑰導出，主金鑰改變時已保存的內容會無法解開，因此主金鑰必須另行備份；內容暫存於主資料庫（加密、壓縮），量大後再移到物件儲存；下載改為即時串流產生，沒有「匯出檔保留 7 天」的機制；逾期未續扣持續重試 30 天後視為失效。

使用者的決定：

- 知識經驗確定要做：每次成功的呼叫整理成一筆可用於訓練的知識經驗，使用者可以下載屬於自己的知識經驗。
- 它是**加值服務**，使用者可自行決定是否開啟，**預設關閉**。
- **訂閱月費方案才能使用加值服務**。月費是方案的費用，不是單一加值服務的費用。
- 對外的說法強調優點（累積屬於自己的訓練資料、可下載、可刪除、不被單一模型綁住），不再只說「不保存內容」；沒有開啟的帳號仍然不保存請求與回應的內容。

範圍：知識經驗只做原樣留存、下載、刪除與開關。不解析、不檢索、不在後續呼叫中帶入；那些仍屬於外部專案。

設計稿（畫布）：「方案」頁（基本與月費方案、加值服務開關、訂閱與取消的規則）、「知識經驗」頁的未訂閱與已開啟兩種狀態、後臺「成本與收入」頁的月費定價。

我在設計稿與文件中做的假設，待確認：

- 月費從可用額度扣除，訂閱時扣第一個月，之後每 30 天一次；額度不足時加值服務暫停、資料保留。
- 取消後用到當期結束，不退費；到期或取消後已保存的知識經驗仍可下載與刪除。
- 開啟之前的呼叫不補記；失敗與中途取消的呼叫不記錄。
- 內部服務金鑰的呼叫也記錄（2026-12-11 使用者決定）。內部金鑰不屬於任何使用者，不受「訂閱月費方案才能使用」的限制；我的假設是每把內部金鑰都記錄、由管理者在後臺下載，實作時再確認是否要逐把金鑰開關。

待決：

- 容量上限（目前沒有限制）。
- 量大後的儲存位置（目前加密後存在主資料庫）。
- 上游條款：部分供應商限制把模型輸出用於訓練其他模型。需要和轉售條款一併確認，並決定對使用者的提醒方式（目前文件只提醒「請留意各供應商的使用條款」）。

## 15. 介面與後臺功能的實作順序（2026-12-11 設計定案）

設計稿在 claude.ai 的設計畫布「AIHub 介面設計」（桌面與手機各 18 個畫面，深色與淺色）。使用者於 2026-12-11 表示設計定案、開始實作。各功能的規則記在第 14.5 節與設計稿；以下是分批實作的順序，每一批都可以單獨部署。

| 批次 | 內容 | 狀態 |
| --- | --- | --- |
| 1 | 前臺改版：新外觀（深淺色）、手機版、分頁式主控台；用量頁（篩選、每日花費、分頁、匯出 CSV）；金鑰的花費上限與已花費；模型與價格頁；API 文件頁 | 已完成 |
| 2 | 後臺基礎：後臺的版型與權限；營運總覽、用量統計、使用者（含停用帳號）、入金與帳本。都是既有資料的唯讀查詢 | 已完成 |
| 3 | 供應商與模型：七家上游（見 15.1）；上游 API Key 改存資料庫（加密、只顯示末四碼、變更紀錄）；模型目錄與價格改由後臺管理；模型開關 | 已完成 |
| 4 | 內部服務金鑰：不走餘額預扣的計量路徑、每月預算、成本獨立統計 | 已完成 |
| 5 | 優惠券：帶到期日的點數、扣款順序、到期失效；前臺兌換與後臺管理 | 已完成 |
| 6 | 成本與收入：估算參數、毛利、以 AI 重新估算 | 已完成 |
| 7 | 月費方案與知識經驗：訂閱與扣款排程、加值服務開關、內容儲存與匯出 | 已完成 |

排序的理由：批次 2 只讀既有資料、風險最低，而且之後各批的後臺頁面都要用到它的版型；批次 3、4 改動 gateway 的請求路徑；批次 5 改動帳本；批次 7 涉及保存使用者內容，放在最後，並且要先確定儲存位置與加密方式。

第 1 批與設計稿的差異：還沒有後端的東西不顯示，包括首頁的知識經驗卡片、總覽的優惠點數、儲值頁的優惠券、「方案」與「知識經驗」兩個分頁；金鑰列表只顯示有效的金鑰，不顯示已撤銷的。

第 2 批與設計稿的差異：營運總覽的系統狀態只顯示入金功能、chain-worker 與過去一小時的請求，上游供應商的狀態等第 3 批；使用者列表不含優惠點數；帳本頁的對帳比的是入金紀錄與帳本分錄的總額，還沒有直接對鏈上事件。

第 7 批的結果：見 14.5 與 README「月費方案與知識經驗」。與設計稿的差異：下載不建立匯出檔、沒有匯出檔清單；內部金鑰一律保存、沒有逐把開關。

第 6 批的結果：月度彙總以台北時間的月份計；毛利 = 手續費收入 − 換匯成本（估）− 硬體成本（估）− 優惠點數成本；扣款差異以帳本的預扣與結算對照請求成本，依請求的月份歸屬。估算參數存在 `settings`；以 AI 重新估算時，web 以「系統內部金鑰」經由自己的閘道呼叫模型（金鑰由主金鑰導出，不保存明文），用量記在內部服務成本，結果存在 `finance_estimates`，由管理者套用或放棄。第一次有入金或請求之前的月份不計硬體成本。與設計稿的差異：統計單位只有每月（沒有每週、每日）；期間為最近 6 個月、最近 12 個月或今年，沒有自訂；月費方案的定價區塊留到第 7 批。同批把介面配色改為標誌的深藍與亮藍。

第 5 批的結果：點數以帳本分錄計入可用額度，結算時依「先到期先用」分配並記在請求的 `points_micro`；到期由 gateway 的排程寫入失效分錄，過期的點數在排程處理前就已不可用。與設計稿的差異：兌換紀錄沒有「匯出 CSV」，只顯示最近 50 筆；使用者列表沒有優惠點數欄（使用者詳細頁有）；營運總覽的「全站可用額度」包含尚未使用的優惠點數。同批加上網站圖示（favicon、apple-touch-icon）。

第 4 批的結果：內部金鑰存在獨立的 `internal_keys` 資料表，請求紀錄以 `internal_key_id` 區分來源；預算以台北時間的月份計，含進行中請求的預扣額。與設計稿的差異：設計稿的「成本與收入」頁另列內部服務成本，等第 6 批；營運總覽的「過去一小時的請求」仍包含內部服務（用來看系統健康）。內部金鑰的呼叫是否計入知識經驗，留到第 7 批決定。順帶補上第 3 批遺留的項目：營運總覽顯示各供應商的金鑰與連線狀態。

第 3 批的結果與待辦：七家供應商與 20 個模型已由 migration `0005` 建立；Anthropic 的 4 個模型維持開放，其餘 16 個預設不開放，等使用者核對牌價後在後臺開放。尚未以真實金鑰對 Anthropic 以外的六家上游實測，只用模擬上游驗證過轉接與計費。

### 15.1 支援所有主流模型（2026-12-11 使用者要求，參考 SinoBee）

**2026-12-11 使用者決定：接 OpenAI、Google Gemini、DeepSeek、DashScope、Anthropic、Grok、Kimi 共七家，不接 OpenRouter 等聚合服務。** 以下是當初的規劃，已依此實作。

SinoBee（CAFECA 的開源 Agent）支援的供應商是 OpenAI、Anthropic、Gemini、OpenRouter、DeepSeek、DashScope，另有本機的 Ollama；模型名稱採 `供應商/模型`，和 AIHub 相同。AIHub 目前只接了 Anthropic。

做法：

- 新增一個「OpenAI 相容上游」的轉接：OpenAI、Google Gemini、DeepSeek、DashScope（通義千問）都提供 OpenAI 相容的 Chat Completions 端點，只要設定 base URL、API Key 與模型清單就能接上，不必每家各寫一套。Anthropic 維持現有的原生轉接。
- 供應商（base URL、加密保存的 API Key、是否啟用）與模型目錄（對外名稱、上游模型代號、上下文長度、輸出上限、各項單價、是否開放）改存資料庫，由後臺的「供應商與模型」頁管理；程式碼裡的目錄變成初始資料。
- 計量：要求上游在串流結尾回報用量（`stream_options.include_usage`），沿用現有的預扣與結算；各家的快取、推理 token 計價欄位不同，逐家對應。
- `/v1/chat/completions` 對這些上游可以原樣轉發工具呼叫，補上目前「不支援工具」的缺口；`/v1/messages` 仍只服務 Anthropic 的模型。
- `auto` 的對照表屆時改為跨供應商。

需要確認的事：

- 價格必須是各家的現行牌價。實作時逐一查各家的定價頁，把初始的模型與價格清單交給使用者確認後才開放；之後調價由管理者在後臺修改。
- 要不要把 OpenRouter 當成上游。它本身就是聚合服務，透過它轉售會多一層條款與成本；建議先不接。
- Ollama 是本機模型，不適用於 AIHub。
- 各家的轉售條款，和先前 Anthropic 的問題一樣需要確認。

### 15.2 跨供應商的工具呼叫與結構化輸出（2026-12-12 使用者要求，已實作）

**起因**：正式站的 `/v1/chat/completions` 遇到 `tools` 與 `response_format` 一律回 400（Anthropic 路徑尚未實作），而目前開放的只有 Anthropic 模型，所以走 OpenAI SDK 的 agent 與工具全部失敗。使用者要求工具呼叫與 `response_format` 確保支援各家格式，並分析同時混用 Kimi K3、Gemini 4、Fable 5.2 時會出錯的狀況。

**以真實請求確認的 Anthropic 行為（2026-12-12，暫時金鑰）**：

- Opus／Sonnet／Fable 5.x 不接受 `tool_choice` 為 `any` 或指定工具（400）；Haiku 5.5 接受。
- `tool_use.id` 必須符合 `^[a-zA-Z0-9_-]+$`，Kimi 的 `functions.get_time:0` 會被拒絕。
- 歷史裡沒有思考簽章的工具呼叫（別家模型產生的）Fable 接受。
- `output_config.format` 的 schema 每個 object 都必須明確寫 `additionalProperties: false`。
- Fable 預設會思考，`max_tokens` 很小時只輸出思考（空內容、`finish_reason: length`）。

**依官方文件（啟用前以真實金鑰核對）**：Gemini 3／4 的函式呼叫必須帶回 `thought_signature`（OpenAI 相容格式在 `tool_calls[].extra_content.google`），別家的呼叫可用略過值 `skip_thought_signature_validator`；Kimi K3 一律思考，多輪工具呼叫須帶回 `reasoning_content`，`tool_choice` 可用 `required`、不可指定工具。

**做法**：

- Anthropic 路徑補上工具呼叫（含平行呼叫、舊版 functions、工具結果合併與排序）、`response_format`（`json_schema` → `output_config.format`；`json_object` 以 system 說明）、思考內容以 OpenRouter 慣例的 `reasoning`／`reasoning_details` 對外提供並可還原。
- 新增 `interop.ts`：無狀態、可重現的 ID 與名稱轉換，Gemini 簽章補值，`reasoning_content` 補值，別家欄位清除，schema 轉換（Anthropic 補 `additionalProperties: false`、Gemini 展開 `$ref`），OpenRouter 欄位相容。
- 模型能力存在 `models.capabilities`（migration 0013），後臺可編輯；閘道依此降級 `tool_choice`、`response_format`，`/v1/models` 依此列出 `supported_parameters`。
- 測試涵蓋 Kimi → Gemini → Fable → Kimi 的多輪工具對話。

**仍待處理**：Kimi 在缺少 `reasoning_content` 時是否接受空字串、DeepSeek／Qwen 的 `json_schema` 支援程度、各家思考 token 的用量回報，都要在啟用這些供應商時以真實金鑰確認，再調整能力設定。

## 16. 改收 BOLT 的實作批次（2026-12-14 規劃，尚未實作）

每一批都可以單獨合併；第 1 至 3 批完成前，額度仍由管理者手動調整。

| 批次 | 內容 | 驗收 |
| --- | --- | --- |
| 1 | 入金合約 `contracts/src/AIHubDeposit.sol`（solc 0.8.30，與 BorgChain 的合約同版）與測試。**已完成（2026-12-14）**：`contracts/` 是工作區套件 `@aihub/contracts`，`build.mjs` 產生 `out/AIHubDeposit.json`（ABI 與位元組碼）與 `out/AIHubDeposit.ts`；36 個測試在行程內的 EVM（`@ethereumjs/evm`，Prague）執行，涵蓋折算與捨去、最低儲值、`minUsdMicro`、牌價過期、調幅與間隔、暫停、金庫時間鎖、兩段式移交、拒絕直接轉帳、金庫拒收時還原、合約金庫與合約管理者 | 測試全過。**尚未做**：在 BorgChain 開發鏈上部署並走完一次入金（這裡沒有 borg-chain 的執行檔），併入第 7 批 |
| 2 | `packages/borgchain`（以 viem 實作：ABI、事件解碼、折算與報價計算、讀取合約的 `RpcDepositSource`）；chain-worker 改為只讀事件的版本（游標、創世與區塊雜湊比對、序號連續性）。**已完成（2026-12-14）**：borgchain 11 個測試、chain-worker 18 個測試（以記憶體內的假鏈）；另以真的 PostgreSQL 驗證入帳與帳本，並對測試網的公開 RPC 做唯讀檢查 | 測試全過。**尚未做**：對真實合約的端對端（等第 7 批部署） |
| 3 | 資料庫 migration `0015_deposits_bolt`：`deposits` 改為通用欄位，舊的 USDC 測試紀錄保留並標為 `solana:devnet`；清掉 Solana 版的游標與設定快照。**已完成（2026-12-14）**。沒有狀態欄位（見 7.5） | 全新資料庫與帶舊資料的資料庫都套用成功，既有入金紀錄的金額不變 |
| 4 | 純 API 的入金：`GET /v1/deposit`、`POST /v1/deposit/quote`、`GET /v1/deposits`、`GET /v1/deposits/{tx_hash}`（`pending` 以交易收據判斷）；402 回應加上 `deposit` 欄位；代理以自己的金鑰開帳號（4.1：`/v1/auth/nonce`、`/v1/auth/keys`、`DELETE /v1/key`，migration `0017_sign_in_nonces`）；後臺部署與管理合約（7.6）；chain-worker 改讀後臺部署的合約（環境變數改為選填的覆寫）。**已完成（2026-12-14）** | gateway 新增 9 個測試（另有 402 的 2 個）、SIWE 5 個、系統金鑰 3 個；系統金鑰的合約操作 6 個測試在本機 EVM 節點（Hardhat，chain id 28222、Prague）執行；並以同一個節點跑過完整流程：後臺部署 → chain-worker 接手 → 代理開帳號 → 402 → 報價 → 自己簽署送出 → `pending` → 約 2 秒後 `credited` → 呼叫模型並扣款 → 後臺調牌價（超過 20% 被拒）、暫停時報價被拒 |
| 5 | 主控台：儲值頁「輸入金額 → 報價 → 交易內容」、牌價與有效期限、入金紀錄的 BOLT 數量與牌價；後臺的入金合約狀態、牌價到期與停止入帳的提醒、合約筆數對帳；**以瀏覽器錢包付款**（EIP-1193：連接、切換或新增 BorgChain 網路、送出交易，再以 `/api/deposit/tx` 追蹤到入帳，顯示實際入帳的金額；取消、交易失敗與沒有錢包都有說明）。**已完成（2026-12-15）**。**未做**：成本與收入頁列出 BOLT 數量 | 以模擬錢包（轉送到本機 Hardhat 節點）在瀏覽器測過：新增網路後付款並入帳、使用者取消、送出前被暫停導致交易失敗、沒有錢包；桌面與手機截圖看過 |
| 6 | 移除 Solana：`programs/`、`packages/solana`、chain-worker 的 Solana 指令碼、CI 的程式建置、Dockerfile 與環境變數；migration `0016_drop_vaults`；README 改寫、三張示意圖重畫。**已完成（2026-12-14）** | repo 內除了歷史說明不再出現 Solana 與 USDC；測試與建置通過 |
| 7 | 部署到 BorgChain 測試網：轉一些 BOLT 給系統金鑰（地址顯示在後臺），在後臺按「部署入金合約」。不需要設定任何環境變數 | 正式站以瀏覽器錢包與純 API 各入金一次並入帳 |

devnet 上的兩個 Solana 程式（`7QT13oKn…QmAs`、`5ZespQcc…eMAw`）已由使用者關閉（2026-12-14）。

與既有功能的關係：

- 優惠券、月費方案、內部服務金鑰、用量扣款都以美元額度計算，不受影響。
- 儲值政策不變：手續費 5%、最低儲值折合 100 USD、不可退款、不可提領。
- 管理者手動調整額度保留，作為入金功能上線前與異常處理的手段。

## 17. 地端 GPU 模型：Strata + Qwen4-35B-A3B（2026-12-15 定案，尚未實作）

> **2026-12-16：接入方式由第 18 節取代**（改為經 Locutus 節點；引擎仍是 Strata，仍只限內部金鑰）。本節的硬體（17.3 的主機規格與 Caloud GPU 規則）、模型事實（17.2）仍然有效；17.3 的 `aihub-local` compose、17.4、17.6、17.8 階段 1 以第 18 節為準。

使用者提出：在架構中加入一個以 GPU Docker 執行的地端模型，作為模型選項之一，引擎用 Strata，模型用 Qwen4-35B-A3B。

**使用者的決定（2026-12-15）**：

- 上游改為**七家加自有地端**（`local`）。不接聚合服務的原則不變。
- 地端模型**只給內部服務金鑰使用**，一般使用者的金鑰看不到也不能呼叫，不對外標價。
- 硬體：主機 `cafeca-aihub-001`（見 17.3）。
- **不改走 Qwen 官方 API**：維持一個自有的地端模型選項，與 `dashscope` 供應商分開。

### 17.1 結論

- **技術上可行，接入成本低**：Strata 提供 OpenAI Chat Completions、Anthropic Messages、OpenAI Responses 三種介面，都支援串流與工具呼叫。AIHub 的 `providers` 資料表已有 `kind`（openai／anthropic）與 `base_url`，地端主機可以當成第八個上游，閘道與計費流程大致沿用。
- **GPU 放在 Caloud**：Caloud 可讓容器使用 GPU。Strata 另開 Caloud 專案 `aihub-local`，部署在 GPU 節點 `cafeca-aihub-001`，AIHub 的 gateway 以 HTTPS 加金鑰呼叫（見 17.3）。
- **Strata 適合 PoC 與低併發，不適合直接當多使用者的正式後端**：預設一次只處理一個請求（可用 `parallel` 開批次槽位）；版本仍是 0.2.x，Qwen4 支援 12/4 才加入，第三方評測稱為「v1」並遇過一次速度掉到三分之一的狀況；沒有官方 Docker 映像，主要針對 Windows 一鍵安裝。
- **建議**：架構上做成「與引擎無關的地端上游」，以 Strata 執行。因為只給內部金鑰使用、併發需求低，Strata 的單槽位限制可以接受；日後若內部用量變大，再評估改用 vLLM 或 SGLang（官方 day-0 支援，具連續批次），AIHub 端只需換網址。

### 17.2 模型與引擎事實（2026-12-15 查證）

| 項目 | 內容 |
| --- | --- |
| 模型 | Qwen4-35B-A3B，2026-12-04 釋出，Apache 2.0；MoE，約 35B 主參數、每 token 啟用約 3B（HF 計 3.8B）；另有約 20.5B 的 n-gram 嵌入表 |
| 能力 | 文字、圖片、影片輸入，文字輸出；原生 1M context；思考分 xhigh／high（預設）／low／off |
| 記憶體需求（Unsloth） | 4-bit 約 20.5–24.7 GB、8-bit 約 40.5 GB（RAM＋VRAM 合計） |
| 官方引擎支援 | Transformers、vLLM、SGLang、llama.cpp、MLX、Ollama |
| Strata | MIT 授權；0.2.26（12/4）起支援 Qwen4，專用引擎 `strata-q4-lite`，三種 .strata 檔（Compact、Balanced、Ultra）及 Unsloth GGUF；VRAM 不足時從 RAM 或磁碟讀取，變慢但不失敗 |
| Strata 實測（第三方，RTX 5090 + 128 GB） | 全部專家（23.27 GiB）放進 VRAM；44K 上下文後輸出約 153–163 tok/s（llama.cpp 62.8）；176K 提示的預填約 1,900 tok/s，只有 llama.cpp 的一半多 |
| Token 用量 | Artificial Analysis 以最高思考設定測得每題平均約 20.5 萬輸出 token（其中 16 萬為思考），同級模型中偏高 |
| 官方 API | 模型卡表示 Qwen 官方 API 會以 `qwen4-35b-a3b` 提供，時間與價格未公布 |

### 17.3 硬體與架構

主機 `cafeca-aihub-001`（使用者 2026-12-15 提供的管理畫面截圖，當時沒有任何配置、空閒中）：

| 資源 | 規格 |
| --- | --- |
| GPU | 1 × NVIDIA RTX A6000，48 GB（Ampere） |
| CPU | 25.2 核（可配置量） |
| 記憶體 | 165.8 GB |
| 磁碟 | 可用 1,505.8 GB |

容量評估（數字為估算，PoC 實測後更新）：

- **權重放得下**：Strata 最高的 Ultra 檔，全部專家約 23.27 GiB，可以全部放進 VRAM；約 20.5B 的 n-gram 嵌入表放在主機記憶體，165.8 GB 足夠。8-bit 整體約 40.5 GB 也放得下，但留給上下文的空間少，先用 Ultra。
- **上下文空間充足**：Qwen4 的 40 層中只有 10 層有 KV cache（2 個 KV head × 256 維）。以 Strata 的 int8 KV 計算，每個 token 約 10 KB，256K 約 2.6 GB、1M 約 10.5 GB；開 2–4 個槽位、每個 256K 仍放得下。
- **速度約為 RTX 5090 的四到五成**：輸出速度主要受顯示記憶體頻寬限制，A6000 約 768 GB/s，5090 約 1.8 TB/s。5090 實測約 150–160 tok/s，推估 A6000 約 60–70 tok/s（單一請求），要實測。
- **長思考很慢**：最高思考設定下一題約 20 萬輸出 token，以 65 tok/s 約 50 分鐘。內部金鑰預設使用 high 以下的思考等級，並設 `max_tokens` 上限。
- A6000 沒有 FP8 Tensor Core；日後若改用 vLLM，FP8 權重只能走純權重量化的路徑，速度不如新一代顯卡。Strata 自己的 .strata 檔不受影響。

部署在 Caloud（使用者 2026-12-15 確認：`cafeca-aihub-001` 是 Caloud 的 Runner 節點，Caloud 可讓容器使用 GPU，依 https://caloud.tw/guide ）。

Caloud 的 GPU 規則（使用手冊）：

- compose 在 `deploy.resources.reservations.devices` 宣告 `capabilities: [gpu]`；`x-caloud.gpu_memory` 指定需要的顯示記憶體（最少 256 MB），不寫就獨占一張卡。也可在專案「設定」分頁填寫，不必改 compose。
- 每個 GPU 服務分到一張符合宣告的卡，只看得到那張卡；服務會收到 `CALOUD_GPU_MEMORY_MB`。宣告不是硬性隔離，超用會影響同卡的其他服務。
- Dockerfile 的 `RUN` 沒有 GPU，需要 GPU 的工作放在服務啟動時；CUDA runtime 映像的版本不能超過節點驅動支援的版本。
- 搬移主機時 GPU 宣告會保留；宣告超過平臺最大的卡或沒有足夠顯示記憶體時部署失敗。

**做法：另開一個 Caloud 專案 `aihub-local`，不放進 AIHub 的 compose。**

| 考量 | 放進 AIHub 的 compose | 另開專案（採用） |
| --- | --- | --- |
| 重新部署 | AIHub 每次推送都重啟 Strata，重新載入約 23 GiB 權重 | 互不影響，模型可長時間不重啟 |
| Caloud 驗證 | 驗證要等模型下載與載入，且 test／smoke 會牽動 GPU | AIHub 的驗證維持現狀 |
| 連線 | compose 內網 `http://strata:8080`，最簡單 | 經 Caloud Edge 的 HTTPS 網址，以 API 金鑰保護 |
| 故障範圍 | 同一專案 | 地端停機只影響 `local` 供應商 |

`aihub-local` 的 compose（草稿，Strata 的 Linux 啟動參數待 PoC 時確認）：

```yaml
services:
  strata:
    build: .                      # 自行建置：CUDA runtime 映像 + Strata 原始碼的 setup.sh（RUN 階段只編譯，不碰 GPU）
    expose: ["8080"]
    environment:
      STRATA_API_KEY: ${STRATA_API_KEY}   # Caloud 加密變數；同一把金鑰在 AIHub 後臺填入 local 供應商
    volumes:
      - models:/models            # 權重約 50 GB，啟動時若不存在才下載
    deploy:
      resources:
        reservations:
          devices:
            - capabilities: [gpu]
    x-caloud: {}                  # 不寫 gpu_memory：獨占 A6000，避免與其他服務共用而 OOM
volumes:
  models:
```

- 對外服務就是 `strata`；Strata 的 API 請求監看關閉；啟動參數先用 Ultra、`--context 256k`、`--parallel 2`、`--vision off`。
- 節點驅動（2026-12-15 `nvidia-smi`）：驅動 620.70.06，最高支援 CUDA 13.5；A6000 顯示記憶體 49,140 MiB，當時閒置（1 MiB、P8）。映像的 CUDA runtime 版本須 ≤ 13.5，且要是 Strata 的 CUDA 建置支援的版本；Ampere（sm_86）要包含在編譯目標內。

待實測（Caloud）：

- 服務的記憶體上限：n-gram 嵌入表放在主機記憶體，容器需要約 30 GB 以上；手冊沒有寫每個服務的預設上限。
- 下載權重的對外連線（Hugging Face 或 Strata 的下載點）是否被允許；不行就先在別處下載再放進 volume。
- Edge 的連線逾時：思考長的請求可能跑數十分鐘，串流有持續輸出應可維持，非串流請求可能被切斷。gateway 對 `local` 一律改用串流向上游請求，再依客戶端需要組回非串流回應。
- 健康檢查：Strata 載入權重需要數分鐘，部署流程的健康檢查要能等待。

AIHub 端（預估一批可完成）：

| 項目 | 做法 |
| --- | --- |
| 供應商 | migration 新增 `local`（顯示名稱待定，`kind` = openai）。目前 schema 註解寫「後臺不能改網址」，這一家例外：後臺可設定 `base_url` 與金鑰 |
| 模型 | `local/qwen4-35b-a3b`，`contextWindow` 依引擎設定（先 262,144），`capabilities` 待實測後填 |
| 併發控制 | 以 Redis 號誌限制同時送往地端的請求數（等於引擎的 `parallel` 槽位），滿載時回 429 加 `Retry-After`，不排隊佔住連線 |
| 逾時 | 思考 token 多，單一請求可能跑很久；需要單獨的上游逾時與 `max_tokens` 上限 |
| 思考內容 | `interop.ts` 的 `REASONING_CONTENT_DIALECT` 是否加入 `local`，視 Strata 回傳思考的欄位而定 |
| 健康狀態 | 地端離線時模型在 `/v1/models` 仍列出但回 503；後臺「供應商與模型」顯示檢查結果（沿用 `checkOk`） |
| 成本 | 硬體折舊、電費、機房費用列入「成本與收入」既有的硬體成本 |

### 17.4 計費（已決定：C，只給內部金鑰）

現行原則是「token 照上游原價、收入來自儲值手續費」。地端沒有上游價，必須另訂：

- A. 以成本定價：每月硬體與電費 ÷ 預估可產出的 token 數。單張 GPU 單一槽位約 150 tok/s，即使滿載一個月也只有約 3.9 億輸出 token，實際使用率低時單價會高。
- B. 參考同模型的公開託管價定價（官方 API 尚未公布價格）。
- C. 只給內部服務金鑰或月費方案使用，不對外標價。

採 C。做法：

- `models` 加「僅限內部」標記（或以供應商 `local` 判斷）；一般金鑰呼叫回 404（與模型不存在相同），`/v1/models`、前臺「模型與價格」與 API 文件都不列出。
- 內部金鑰呼叫照常記錄請求與 token 數，價格設為 0，不扣預算；成本以硬體成本在「成本與收入」的內部服務成本另列，後臺用量可依模型看地端的使用量。
- 對外「token 照上游原價、不加成」的說法不受影響。

### 17.5 風險

- **容量**：以最高思考設定，一題可能輸出約 20 萬 token；單槽位 150 tok/s 下約 20 多分鐘，期間其他請求只能被拒或等待。
- **引擎成熟度**：Strata 為 0.2.x、更新頻繁，Qwen4 支援剛推出；需要固定版本並自行回歸測試。
- **單點故障**：一台 GPU 主機停機即該模型停用；不影響其他七家上游。
- **授權**：模型 Apache 2.0、Strata MIT，商用轉售沒有上游條款問題（與其他七家不同）。

### 17.6 PoC 驗收

1. `cafeca-aihub-001`（RTX A6000 48 GB）以 Docker 執行 Strata，載入 Qwen4-35B-A3B 的 Ultra 檔，連續 72 小時無當機。
2. 經 AIHub 呼叫：一般對話、串流、工具呼叫（含強制工具、跨供應商歷史）、`json_schema`，都要正確回傳並依 usage 計費；串流的 usage 欄位要能取得。
3. 量測 1、2、4 個並行請求下的輸出速度與首字延遲，決定 `parallel` 與併發上限。
4. 同樣的測試以 vLLM（FP8）跑一次，比較多使用者吞吐，決定正式後端。

### 17.7 待決

- `aihub-local` 專案由誰建立與維運；17.3「待實測（Caloud）」的四項。
- 供應商顯示名稱（後臺用，例如「AIHub 地端」）。
- 內部金鑰同時使用地端的上限（等於引擎槽位數，PoC 後決定）。

### 17.8 後臺新建地端模型與 scale out（2026-12-15 評估，尚未決定）

使用者提出：後臺可以新建地端模型；負荷過高時開啟更多相同的服務節點做負載平衡。

結論：**分三段都可行，但「自動擴充」受 GPU 張數與冷啟動時間限制，不是軟體能解決的。**

Caloud 提供與沒提供的（使用手冊 https://caloud.tw/guide 與 Caloud MCP 的說明）：

- 有：MCP 端點 `https://caloud.cafeca.io/mcp`，以權杖 `Authorization: Bearer cld_…` 呼叫，權限分讀取、部署與設定、刪除，操作都留稽核紀錄；`create_app` 上傳 compose 建立並部署 App（不可用 `build`、`ports`、主機路徑掛載，所以要先有建好的映像）；`stop_app`、`get_app`、`get_app_logs`。
- 沒有：副本數（replicas）、自動擴充、跨實例的負載平衡、專案之間的內網。每個網址的流量只送到一個對外服務。
- GPU：沒宣告 `gpu_memory` 的服務獨占一張卡；沒有足夠顯示記憶體的節點時部署失敗，不會排隊。每位使用者最多 20 個專案。

因此負載平衡由 AIHub 的 gateway 做，節點由 AIHub 透過 Caloud MCP 建立：

| 階段 | 內容 | 依賴 |
| --- | --- | --- |
| 1 多節點與負載平衡 | 新資料表 `model_endpoints`（模型、網址、加密金鑰、槽位數、狀態、健康檢查結果）；一個地端模型可有多個節點；gateway 以 Redis 計數選「進行中請求最少」的健康節點，節點失敗時換下一個重試（尚未送出任何內容時才重試），全滿回 429。後臺可手動新增、停用節點 | 只有 AIHub。現在就能做 |
| 2 後臺新建地端模型 | 後臺選「範本」（引擎映像 + 模型 + 啟動參數，例如 Strata + Qwen4-35B-A3B）→ AIHub 以 Caloud 權杖呼叫 `create_app` → 輪詢 `get_app` 到 running → 健康檢查通過後登錄為節點並建立模型。「新增節點」「停止節點」同理 | 預先建好並推到 registry 的引擎映像；Caloud 權杖（部署與設定，不給刪除）以主金鑰加密存放；確認 `create_app` 的 compose 能宣告 GPU 與 `x-caloud` |
| 3 自動擴充 | 規則：全部節點滿載持續 N 分鐘 → 啟動一個預先建立的備用節點；閒置 M 分鐘 → 停止。設節點數上限 | 多張 GPU；可接受的冷啟動時間 |

限制：

- **GPU 張數是上限**：目前只有 `cafeca-aihub-001` 一張 A6000。同一張卡開兩個 Strata 不會增加吞吐（輸出速度受顯示記憶體頻寬限制，兩個實例互搶），正確做法是調高單一實例的 `parallel` 槽位。真正的 scale out 需要 Caloud 加入更多 GPU 節點。
- **冷啟動以分鐘計**：新節點要下載約 50 GB 權重（每個 App 的 volume 各自獨立，手冊沒有共用 volume 的說明）並載入約 23 GiB，來不及應付突發尖峰。自動擴充只能用「預先建好、已下載權重、平常停止」的備用節點；Caloud 的暫停會保留資料與資源，停止後 GPU 是否釋放待確認。
- **引擎限制**：Strata 只支援特定模型家族。要讓後臺新建「任意」地端模型，範本需包含 vLLM 或 llama.cpp 的映像。
- **權杖風險**：具部署權限的 Caloud 權杖放在 AIHub 內，AIHub 被入侵等於可在 Caloud 部署容器。只允許管理者帳號操作、範本固定不接受自由輸入的 compose、所有操作記入稽核。
- 目前地端只給內部金鑰用，負荷有限；階段 3 的效益要等有第二張 GPU 且用量成長後才顯現。

待確認（Caloud）：`create_app` 是否支援 GPU 宣告；停止的 App 是否釋放 GPU；能否指定或得知節點落在哪張卡；App 數量上限是否與專案的 20 個共用；Edge 逾時（同 17.3）。

## 18. 內建 Locutus 節點模型

**2027-01-01 更新**　DeepSeek-V4.1-Flash-1214 的[資源、能力及驗收條件](spec/locutus-node-requirements.md#deepseek-l011)取代下列舊版 Qwen 容量估算及手動設定方式。AIHub 保留已發布的 l010 標籤，待 l011 推送後另行切換。

- 內部服務金鑰的 `GET /v1/models` 回傳同一權重版本的共同規格。缺少能力回報時不宣告可指定工具或可嚴格驗證。一般金鑰、公開清單與 API 文件不列出 Locutus。
- `response_format.json_schema.strict: true`、`tool_choice: "required"` 和指定工具無法保證時在派送前回 400。非嚴格格式改成提示或 JSON 物件時附上 `x-aihub-adjusted: response_format`。串流發生錯誤時送出錯誤事件，不送成功結尾。
- 同一模型優先派到有空槽的節點，其次選等待筆數較少的節點。顯示執行中與排隊筆數，沒有空槽而佇列為空時顯示「滿載，新請求需排隊」。每個節點最多等候三筆。
- 已驗證的 DeepSeek 在強制工具或結構化輸出且未指定思考等級時預設 `none`，一般請求仍採 `low`。明示的等級優先，`xhigh` 和 `max` 沿用原本的 `high` 上限。
- 閘道的 `chat_completion` 紀錄增加 `locutusFirstOutputMs`（自請求開始至收到節點第一段推理、文字或工具資料，含排隊及上游緩衝）和 `locutusEndToEndTokensPerSecond`（成功且有實際用量時，以輸出 token 數除以總耗時）。兩者不含內容。強制選擇工具會先暫存並驗證整次呼叫，再交給用戶端，所以上述首段耗時不等於用戶端看到工具的時間。

**使用者的決定（2026-12-16）**：

1. **僅限內部服務**：一般金鑰、匿名查詢、前臺與公開文件均不顯示 `locutus/*`。有效內部服務金鑰以 Bearer 或 `x-api-key` 查詢 `GET /v1/models`，保留公開清單，另列出當下能派單的 Locutus 模型。供應商與模型須啟用，至少一個啟用且連線的節點須宣告相同上游代號、支援 OpenAI 且仍有執行或排隊容量。每個模型只列一次，查詢不預留容量。
2. **限內部服務金鑰試行**：一般金鑰呼叫回 404；內部金鑰照常記錄用量，價格 0、不扣預算，成本列在內部服務成本（同 17.4 的做法）。日後要開放給用戶時再決定價格。
3. **後端維持 Strata**：節點是 `locutusd` + Strata（Borg 現有的組合），不改用 llama.cpp；`formats = ["openai", "anthropic"]`。
4. **節點和 AIHub 同一個 Caloud 專案**：節點直接連 `ws://gateway:8080/locutus/link`，不經 Edge 與 web。

使用者提出（2026-12-16）：參考 Borg，AIHub 內建「Locutus 節點」作為可選的模型來源；不使用 Strata；AIHub 直接調用 Locutus，提供給用戶使用。

### 18.1 做法概要

Borg 已有現成的機制：`locutusd` 的 `[platform]`（Borg `docs/spec/locutus-platform-link.md`，協定 `borg-locutus-link/1`，原本給 sinobee.ai 用）。節點**主動以 WebSocket 連到平台的集線器**，平台把 OpenAI／Anthropic 格式的請求原樣派給節點，節點交給自己的推論後端、串流原樣送回，結束時附上簽章的收據。AIHub 實作平台端的集線器，節點端沿用 `locutusd`，後端仍是 Strata。

```
用戶 ─(sk-aihub)→ gateway ─(行程內)→ Locutus 集線器 ◀─WSS 節點主動連入─ locutusd ─HTTP→ Strata（GPU）
                     │  預扣、結算、能力降級沿用                      └ 同一個 Caloud 專案的 locutus 服務（cafeca-aihub-001）
                     └ 其他七家上游（不變）
```

相對第 17 節的差別：

| 項目 | 第 17 節（Strata 直連） | 本節（Locutus） |
| --- | --- | --- |
| 連線方向 | gateway 呼叫節點的 HTTPS 網址 | 節點連入 AIHub；節點不需要對外網址與 API 金鑰 |
| 節點身分 | 共用的 API 金鑰 | 節點金鑰（secp256k1）導出的地址，後臺登錄後才派單 |
| 多節點 | 要另做節點表與負載平衡（17.8 階段 1） | 協定內建：派給進行中最少的節點，超過 `slots + 3` 回 503 |
| 稽核 | 無 | 每個請求有節點簽章的收據（請求雜湊、模型 sha256、token 數） |
| 節點位置 | 只能在 AIHub 連得到的地方 | 任何能連出的機器（Caloud、機房、NAT 後面） |
| 引擎 | Strata | Strata（可換任何 OpenAI 相容後端） |
| 對象 | 只給內部金鑰 | 只給內部金鑰（試行） |

### 18.2 AIHub 端

集線器放在 gateway 行程內（`apps/gateway/src/locutus/`），不另開服務：

- **節點入口** `GET /locutus/link`（WebSocket）：challenge → hello（EIP-191 簽章，以 viem `verifyMessage` 驗證，`ts` 誤差 120 秒內、nonce 一次性）→ 地址在登錄名單才 welcome；每 20 秒 ping；同一地址的新連線取代舊連線。
- **派單**：`job` → `head`／`data`／`end`（含收據）／`fail`；用戶斷線或逾時送 `cancel`。選進行中最少、宣告該模型的節點。
- **集線器名稱**：節點只簽給它設定的集線器名稱（`[platform] hub`；沒設定時是連線網址的主機名稱，同專案連 `ws://gateway:8080` 時會是 `gateway`）。閘道的名稱是環境變數 `LOCUTUS_HUB_NAME`，預設為對外網址的主機名稱（`aihub.caloud.tw`）；節點要設定相同的 `hub`，否則不簽 hello。
- **供應商 `locutus`**（第 2 批的 migration 新增，`kind` = locutus，不需要金鑰與網址）：gateway 的相容路徑把上游請求交給集線器而不是 HTTP；預扣、依 usage 結算、串流中斷估算、`finish_reason`、能力降級全部沿用。**`/v1/messages` 不支援 Locutus 的模型**（這個端點目前只服務 Anthropic 的模型，沒有格式轉換）：內部金鑰會得到 400 並被告知改用 `/v1/chat/completions`。節點宣告的 anthropic 格式之後可以用來做原生直通，另案處理。
- **沒有可用節點**：回 503 `upstream_unavailable`，退還預扣。
- **資料表**：`locutus_nodes`（地址、名稱、啟用、最後連線時間、代理程式版本）、`locutus_receipts`（請求 id、節點地址、請求雜湊、模型、模型 sha256、提示與輸出 token、簽章、是否有效）。計費以 gateway 自己解析的 usage 為準，收據用於稽核與日後和節點營運者對帳；收據的 token 數與 gateway 解析的不一致時在後臺標示。
- **後臺「Locutus 節點」**（供應商與模型之下）：登錄／停用節點地址；顯示在線狀態、槽位與進行中數量、節點宣告的模型（id、sha256、上下文長度、是否能看圖）、最近的收據與無效收據數。「同步模型」把節點宣告的模型建立為 `locutus/<id>`，**預設不開放、價格 0，管理者填入價格後才能開放**。這就是「可選模型」：節點供應什麼，後臺就能選什麼。
- **連線路徑**（已決定同專案）：節點以 compose 內網連 `ws://gateway:8080/locutus/link`。gateway 的這個路徑不經 web 轉發，外部連不到；仍然要求 hello 簽章與登錄名單。

`.caloud/compose.yml` 新增的服務（草稿）：

```yaml
  locutus:
    image: ghcr.io/cafeca-io/borg-locutus:<標籤>   # Borg 倉庫建置的公開映像：CUDA runtime + Strata + locutusd
    environment:
      LOCUTUS_HUB: ws://gateway:8080/locutus/link
      LOCUTUS_HUB_NAME: aihub.caloud.tw           # 要和閘道的集線器名稱相同（閘道預設取對外網址的主機名稱）
      LOCUTUS_MODEL: qwen4-35b-a3b                # 映像內的模型預設檔
    volumes:
      - locutus:/data                             # 節點金鑰與模型權重
    deploy:
      resources:
        reservations:
          devices:
            - capabilities: [gpu]
    x-caloud:
      gpu_memory: 40g                             # 2026-12-16 決定以 40 GB 規劃
    depends_on:
      gateway:
        condition: service_started
```

同專案的代價與待實測：

- AIHub 每次推送，Caloud 是否會重建沒有變動的 `locutus` 服務；若會，每次部署都要重新載入約 23 GiB 權重（權重在 volume，不必重新下載），期間 `locutus/*` 回 503。gateway 重啟時節點會自動重連（間隔 1、2、4… 秒，最多 60 秒）。
- Caloud 的十階段驗證環境是否也配 GPU、是否等 `locutus` 就緒；需要時在驗證環境以環境變數讓節點不載入模型。
- 整個專案會被排到有 GPU 的 Runner（`cafeca-aihub-001`），web、gateway、Postgres 跟著搬；17.3「待實測」的記憶體上限、權重下載、CUDA 版本仍適用。Edge 逾時不再影響節點連線。

### 18.3 節點端

映像（由 Borg 倉庫建置並推到 GHCR，沿用 `deploy/caloud/build-push.sh` 的做法；Borg 是私有倉庫，AIHub 不直接建置）：CUDA runtime（≤ 13.5，見 17.3）＋ Strata（Linux／CUDA 建置，含 sm_86）＋ `locutusd` ＋ 啟動腳本。

- **可選模型**：映像內附一份模型清單（預設檔），以環境變數 `LOCUTUS_MODEL` 選擇；啟動腳本下載對應的權重到 volume、核對 sha256、啟動 Strata，再產生 `locutus.toml` 啟動 `locutusd`。第一批預設檔：`qwen4-35b-a3b`（Strata 的 Ultra 檔，見 17.3）。
- `locutus.toml`：只有 `[platform]`（`url` 指向 AIHub、`slots` 等於 Strata 的 `parallel`、`formats = ["openai", "anthropic"]`、`context`；Strata 的 API 請求監看關閉），`listen` 留空、不設 `chain_url`（不登記到 BorgChain、不收通道付款；之後要同時服務 drone 再加）。
- 節點金鑰：第一次啟動時 `locutusd init` 在 volume 產生 keystore，地址印在 log，管理者把它登錄到 AIHub 後臺。
- 部署在 AIHub 的 Caloud 專案內（18.2 的 compose），不需要對外網址與 API 金鑰。
- scale out：再部署一個相同的節點（另一張 GPU 或另一台機器）、登錄地址即可，集線器自動分流。17.8 的階段 2（後臺呼叫 Caloud 建立節點）、階段 3（自動擴充）仍可在此之上做，GPU 張數與冷啟動的限制不變。

Borg 需要配合的修改（依 Borg 的守則，要先與主人確認並更新其設計文件）：

- `locutus-platform-link.md` 與 `link.rs` 的註解把平台從單指 sinobee.ai 改為通用（協定本身不用改）。
- 節點映像與啟動腳本（新檔，`deploy/` 之下）；模型預設檔清單。
- 視需要：`[platform]` 接受多個集線器（同一個節點同時供應 sinobee.ai 與 AIHub）；一個節點宣告多個模型（`LinkConfig.models` 已是陣列，設定檔目前只有一個）。

### 18.4 與 Borg 的關係

Borg 在 2026-12-15 決定測試網的 drone 改用 AIHub 推論、不自架 Locutus（原因是當時 Caloud 的 GPU 只有 16 GB）。本方案之後的路徑是 drone → AIHub → Locutus 節點 → Strata，不構成循環：供應 AIHub 的節點只用本機後端，不得把後端指向 AIHub。同一個節點日後也能登記到 BorgChain 直接服務 drone（`/borg/locutus/1`），與供應 AIHub 並存。

### 18.5 補充決定（2026-12-16）與待決

- **顯示記憶體以 40 GB 規劃**（compose `x-caloud.gpu_memory: 40g`，不再獨占整張卡）：2 個槽位、每槽上下文 262,144。
- **預設值**（估算，節點實測後調整；由 gateway 對 `locutus/*` 執行）：預設思考等級 `low`，`xhigh` 降為 `high`（標頭 `x-aihub-adjusted: reasoning_effort`），其他值原樣交給節點；`max_tokens` 預設 16,384，上限是模型的 `maxOutputTokens`（同步模型時設 65,536）；估計的輸入超過上下文長度回 400，輸入加輸出超過時把輸出上限調降到放得下（有指定時以 `x-aihub-adjusted: max_tokens` 告知）。依據見 `docs/spec/locutus-node-requirements.md` §4。
- **節點金鑰用 keystore**，不用明文檔。容器內沒有 TPM，密碼來源由 Borg 決定。
- **Borg 端的工作由 Borg 專案處理**：需求文件 `docs/spec/locutus-node-requirements.md`。
- 待決：日後開放給用戶時的價格。

### 18.6 實作批次

| 批次 | 內容 | 驗收 |
| --- | --- | --- |
| 1 | 集線器：協定訊框、hello 驗章、派單與取消、容量規則、收據驗章；migration `0018_locutus_nodes`（`locutus_nodes`、`locutus_receipts`）。**已完成（2026-12-16）**：`apps/gateway/src/locutus/`（`proto.ts`、`hub.ts`、`ws.ts`），閘道啟動時在 `/locutus/link` 接受節點；`packages/db/src/locutus.ts`。集線器還沒有接到 `/v1/*`（第 2 批），`locutus` 供應商那一列也留到第 2 批一起加，避免後臺先出現一個不能用的供應商 | 集線器 31 個、WebSocket 入口 5 個測試，gateway 全部 122 個通過；hello 簽章與 Borg 的固定向量相同。以真的 PostgreSQL 驗證 migration、節點登錄／停用與收據寫入。**與真的 `locutusd` 互通**（Borg `44b6982` 編譯，後端是假的 OpenAI 伺服器，`apps/gateway/scripts/locutus-interop.ts`）：未登錄被拒後自動重連、串流（含切在多位元組字中間的內容）、非串流、Anthropic 格式、取消後節點停止讀取後端、兩個並行、集線器重啟後重連，18 項全過，收據全部驗證有效 |
| 2 | gateway 的 `locutus` 上游接到既有相容路徑；計費、`finish_reason`、工具呼叫與 `response_format` 的能力設定；內部金鑰限定；思考等級與輸出上限。**已完成（2026-12-16）**：migration `0019_locutus_provider`（供應商 `locutus`，`kind` = locutus，預設停用）；目錄的 `internalOnly`（一般金鑰 404、不列入公開清單）；`apps/gateway/src/locutus/upstream.ts`（`locutusFetch`、`applyLocutusPolicy`）；`/v1/chat/completions` 的相容路徑只把「送出」換成派單，其餘不變；收據紀錄帶閘道的請求編號。串流途中呼叫端離開時通知節點停止（其他上游是讀完才結算），請求記為 `aborted` | gateway 137 個測試全過（新增 15 個）。**整套實測**：真的 PostgreSQL（全新資料庫套用到 0019）＋建置後的閘道＋真的 `locutusd`（後端是假的 OpenAI 伺服器）：一般金鑰 404、`/v1/models` 不列出、內部金鑰的非串流與串流、預設 `low` 與 `max_tokens` 16,384、`xhigh` 降為 `high`、請求紀錄（成本 0、token 數正確）、收據與請求對得上且 token 數一致、節點離線回 503，10 項全過。**尚未驗證**：真的 Strata（思考內容的欄位、`reasoning_effort` 接受哪些值、串流的 usage）要等節點映像 |
| 3 | 後臺「Locutus 節點」與同步模型；`locutus/*` 僅限內部金鑰（一般金鑰 404，不列入公開清單與前臺）。**已完成（2026-12-16）**：頁面 `/admin/locutus`（`components/LocutusPanel.tsx`）：登錄／改名、啟用／停用節點（停用時立刻切斷連線）、連線狀態、進行中與槽位、節點宣告的模型、啟用供應商、同步模型、最近的收據（與計費的 token 數對照）；「供應商與模型」的 Locutus 一列不顯示金鑰操作，可直接啟用。web 經閘道的內部端點 `GET /internal/locutus/status`、`POST /internal/locutus/disconnect` 取得連線狀態，權杖由主金鑰導出（`gatewayInternalToken`），web 不轉發 `/internal/*`。同步建立的模型：`locutus/<節點宣告的 id>`，未開放、價格 0、輸出上限 65,536、上下文取節點宣告的值；已存在的不修改、節點不再供應的不刪除。節點只能停用，不能刪除（收據要留著） | gateway 140 個測試全過（內部端點 3 個）；web 建置成功。以瀏覽器走完整個流程（真的 PostgreSQL、閘道、`locutusd`，後端是假的 OpenAI 伺服器）：登錄 → 節點自動連上 → 同步模型 → 啟用供應商 → 在「供應商與模型」開放模型 → 內部金鑰經 web 呼叫成功 → 收據出現且與計費一致 → 對外的 `/v1/models` 與「模型與價格」頁都不列出 → 停用節點後閘道立刻切斷。桌面與手機（淺色）截圖看過，手機沒有橫向捲動，瀏覽器主控台沒有錯誤 |
| 4 | 節點映像（Borg 倉庫）；`.caloud/compose.yml` 加 `locutus` 服務。**進行中（2026-12-17）**：Borg 已交付映像 `ghcr.io/cafeca-io/borg-locutus:l001`（18.7）。AIHub 依它的回覆修改：對節點一律用串流、非串流回應由閘道組回（`aggregateCompletion`）；`off` 改寫成 `none`。`.caloud/compose.yml` 已加上 `locutus` 服務（`mock` 預設檔，2026-12-17；沒有 GPU 宣告與 `mem_limit`）。**尚未做**：部署並確認 `mock` 節點連線、換成 `qwen4-35b-a3b` 實測 | gateway 145 個測試全過（新增 5 個：組回含思考與兩個工具呼叫的回應、事件切在訊框中間、串流沒有正常結束與錯誤事件、後端回一般 JSON）；以真的 `locutusd`（`44b6982`，後端是假的 SSE 伺服器）經建置後的閘道實測非串流請求：節點收到 `stream: true`、`include_usage`、`reasoning_effort: none`，回應組回成一個、收據與計費一致。**尚未驗證**：`l001` 映像（這裡沒有 Docker）、真的 Strata；`cafeca-aihub-001` 上線，正式站實測一般對話、串流、工具呼叫、`json_schema`；量測 1、2、4 個並行的速度，決定槽位數；連續 72 小時 |
| 5 | 內部文件；成本與收入頁列出 Locutus 用量（不寫進對外的 `docs/API.md`）。**成本與收入頁已完成（2026-12-16）**：新增「Locutus 節點用量（成本計入硬體成本）」一節，依月份與模型列出請求數、失敗數、輸入與輸出 token、平均耗時（`locutusUsageMonthly`）。Locutus 的價格是 0，不會出現在內部服務成本的金額裡；節點的主機、電費與折舊由管理者算進「硬體成本（估）」的每月金額 | 以真的 PostgreSQL 的資料在瀏覽器看過桌面與手機版面；typecheck 通過 |

批次 1–3 只動 AIHub，不依賴 GPU，可以先做。

**2026-12-20 更新，取代前述手動同步與模型編輯流程**。先更新 AIHub 閘道及後臺，再更新 Borg locutusd。後臺登錄節點地址、開啟全域派送後，毋須建立模型列。先前資料僅供歷史查閱。停用節點會切斷連線，暫停全域派送則保留進行中的工作。

**l006 相容性**。Qwen4 Ultra 的後端代號為 `qwen4-35b-a3b-ultra`，API 呼叫仍用 `locutus/qwen4-35b-a3b`。節點連線、引擎健康、模型載入與派送狀態分開顯示。舊版的 unloaded 可能來自模型識別錯誤，只能確認當下不可派送。新版用 `issue=id_mismatch` 表示代號不符。先確認 GHCR 已發布 l006，再更新 .caloud/compose.yml。部署後應檢查節點日誌的 expected 與 actual、後臺的引擎健康和可派送狀態，以及內部金鑰的模型清單。

- 常駐節點與閘道以 challenge 和 hello 的 `reports: true` 協商。節點立即及每 8 秒傳送全量 report。尚未收到、超過 25 秒未更新、載入中、卸載或健康異常時不派單。舊版節點沿用連線宣告與存活檢查，頁面會註明來源。
- 只有已授權、符合 OpenAI 格式、雜湊有效且可接單的正式模型會出現在內部金鑰的 `/v1/models`，不列入公開清單。保留 mock、test、fake 及其以分隔符號延伸的代號供測試。費用固定為 0。以 `/v1/chat/completions` 呼叫。
- 同名模型選取最早連線且就緒的版本，雜湊不同時隔離，其餘取共同能力與保守上限。提交前再查授權、版本及容量。未回報的能力不保證支援。後臺每 8 秒更新，節點事件只保留本次閘道啟動後最近 20 筆。

**l008 啟動回報**。連線成功後以 `state=loading` 搭配 `startup` 呈現權重下載、校驗、引擎檢查、引擎下載或模型載入。載入中仍拒絕派送。回報過期時隱藏舊進度。已就緒的模型可回報已驗證的 `engineVersion`。保留舊節點相容性。內部目錄只在所有同版就緒來源皆回報 `json_schema` 時列出 `structured_outputs`。

### 18.7 Borg 的回覆與 Caloud 的確認（2026-12-17）

Borg 的回覆全文：`docs/reference/REF-borg-locutus-reply-2026-12-17.md`。映像 `ghcr.io/cafeca-io/borg-locutus:l001`（Strata `0.2.33-cuda13` 為基底），`mock` 預設檔在 Docker 裡跑過，`qwen4-35b-a3b` 還沒有在 GPU 上執行過。

對 AIHub 的影響：

| Borg 的回覆 | AIHub 的處理 |
| --- | --- |
| 思考等級是 `none`、`low`、`medium`、`high`，沒有 `xhigh` | `off` 改寫成 `none`（已做）；`xhigh` 降為 `high`（原本就有） |
| 取消要等後端下一段資料才生效，請一律用串流 | 已做：送給節點的一律是串流請求並要求 usage；呼叫端要非串流時由閘道組回 |
| `data.chunk` 可能切在一個 SSE 事件中間 | 既有的解析會跨訊框緩衝；已補測試 |
| 取消後仍可能收到已送出的訊框；收尾時已送過 `head` 的請求可能收到 `fail 503` | 集線器原本就丟掉不認得的編號；`head` 之後的 `fail` 讓串流以錯誤結束 |
| 集線器要以自己的名稱驗證 hello | 原本就是；節點設 `LOCUTUS_HUB_NAME=aihub.caloud.tw` |
| hello 與收據的 `sha256` 是檔案清單的雜湊；`qwen4-35b-a3b` 是 `79878507…457d`（`l004` 起，加入 tokenizer），`mock` 是預設檔 id 的 sha256 | 同步模型時記在模型的備註；換預設檔後收據的雜湊會跟著變 |
| 容器以 root 啟動（`locutusd` 降為 uid 10001）；Strata 在容器內聽所有位址的 8080，以每次啟動隨機產生的金鑰保護 | compose 不對 `locutus` 開任何 port，也不設為對外服務 |
| keystore 密碼由環境變數 `LOCUTUS_KEYSTORE_PASSWORD` 提供（至少 16 個字元）；節點地址在 log 的 `locutus: node 0x…` | 在 Caloud 設為加密專案變數；備份 volume 裡的 `node/key.json` 與密碼 |

Caloud 的確認（Caloud `3480c68`，使用者轉述）：

- **加密專案變數**：每次部署都會交給 docker compose，直接拉映像的服務只要在 compose 裡寫出變數名稱就拿得到（`- LOCUTUS_KEYSTORE_PASSWORD` 或 `${LOCUTUS_KEYSTORE_PASSWORD}`）。12/15 記的「只注入從儲存庫建置的服務」指的是自動加上名稱。沒設定時 compose 會代入空字串；部署 log 會遮蔽，但 Runner 上有 Docker 權限的人（管理者）看得到；`env_file` 不能用。
- **`memlock`**：可以。在 `cafeca-aihub-001`（gVisor 20261130.0）實測，`ulimits: { memlock: -1 }` 時 `mlockall` 成功（一般與 GPU runtime 都是）。gVisor 是否真的把分頁鎖在主機記憶體沒有驗證；三台 Runner 都有 8 GB swap。
- **記憶體上限**：不能不設。沒宣告的服務是 1 GB；`locutus` 要自己宣告（例如 `mem_limit: 64g`），並請管理者在專案設定 → Resources 提高專案的記憶體上限。`cafeca-aihub-001` 可排程 165.8 GB。**這與 Borg「不要設記憶體上限」不同，要告知 Borg 並一起決定數值（見下）。**
- **root**：可以（gVisor 沙箱內的 root；`privileged`、`cap_add` 仍禁止）。
- **`gpu_memory: 40g`** 注入 `CALOUD_GPU_MEMORY_MB=40960`（`g` 是 1024³）；要 40,000 就寫 `40000m`。A6000 回報 49,140 MiB，Caloud 算 48 GiB，`40g` 的服務在這張卡上留 8 GiB 給其他服務。

`.caloud/compose.yml` 要加的服務（第一步用 `mock`，不需要 GPU）：

```yaml
  locutus:
    image: ghcr.io/cafeca-io/borg-locutus:l004
    environment:
      LOCUTUS_HUB: ws://gateway:8080/locutus/link
      LOCUTUS_HUB_NAME: aihub.caloud.tw
      LOCUTUS_MODEL: mock                          # 第二步改成 qwen4-35b-a3b
      LOCUTUS_KEYSTORE_PASSWORD: ${LOCUTUS_KEYSTORE_PASSWORD}   # Caloud 的加密專案變數，部署前要先設定
    volumes:
      - locutus:/data                              # 節點金鑰（node/key.json）與模型權重
    ulimits: { memlock: -1 }
    shm_size: 2g
    stop_grace_period: 3m
    depends_on:
      gateway:
        condition: service_started
    # 第二步（qwen4-35b-a3b）再加：
    # mem_limit: 64g                               # 要先請管理者提高專案的記憶體上限
    # deploy: { resources: { reservations: { devices: [{ capabilities: [gpu] }] } } }
    # x-caloud: { gpu_memory: 40g }
```

部署前要先做的事：

1. 在 Caloud 專案設定加密變數 `LOCUTUS_KEYSTORE_PASSWORD`（至少 16 個字元），並在 Caloud 之外保存一份。
2. 第二步之前：請 Caloud 管理者提高專案的記憶體上限；決定 `mem_limit` 的值（n-gram 嵌入表 21.76 GB 放在主機記憶體，加上 Strata 鎖定的記憶體與下載時的緩衝，64 GB 是估計值，要和 Borg 確認）。
3. 第二步會讓整個專案排到 `cafeca-aihub-001`；第一次啟動要下載約 50.2 GB，下載與載入期間節點不連集線器，`locutus/*` 回 503。

部署紀錄：

- 2026-12-18 `0eeff66`（`l001`、`mock`）：Caloud 驗證的「啟動」階段跑滿 600 秒逾時（`dcf312ed`），沒有留下該階段的紀錄；正式站維持 `d64f149`。同一次驗證確認相依套件弱點已清除（`ws` 8.23.3、`tmp` 0.2.7 的 overrides）。
- 2026-12-18 Borg 推送 `l002`：健康檢查由「模型載入完成才健康（最多等 2 小時）」改為存活檢查，下載與載入期間也回報健康，後端或 `locutusd` 結束才不健康。compose 改用 `l002`。逾時的原因沒有直接證據，推測是 `l001` 的健康檢查或第一次拉映像；`l002` 部署後才知道是否解決。
- 2026-12-19 `l002` 以 `qwen4-35b-a3b`（GPU 40 GB）在 `cafeca-aihub-001` 啟動失敗：啟動腳本產生的 `locutus.toml` 有一行 `ready_match = ""id""`（預設檔的值帶雙引號、寫入時沒有跳脫），`locutusd` 讀不了設定檔而結束，容器不斷重啟。`mock` 預設檔的值沒有引號，不受影響。這次啟動確認了：加密變數 `LOCUTUS_KEYSTORE_PASSWORD` 拿得到、容器內 `nvidia-smi` 可用（整張卡 49,140 MB）、`CALOUD_GPU_MEMORY_MB` 是 40960。
- 2026-12-19 Borg 推送 `l003`（設定檔改用 TOML 的單引號字串），compose 改用 `l003`。真的 Strata 載入與推論仍未驗證。
- 2026-12-19 `l003` 下載完權重後，Strata 停在「could not be prepared for the engine」並讓容器重啟。Borg 查 Strata 0.2.33 原始碼：以 `MODEL_PATH` 指定檔案時不會自己下載 tokenizer。`l004` 的預設檔加上 tokenizer 的四個檔案（約 13 MB），**模型的 sha256 因此改為 `79878507…457d`**（原本 `8fad4007…596e`）；後端結束時把 Strata 安裝紀錄的結尾印到 log。compose 改用 `l004`。已下載的 50 GB 權重留在 volume，不會重新下載。
- Postgres 的健康檢查改為走 TCP（`pg_isready -h 127.0.0.1`），避免第一次啟動時暫時伺服器讓 gateway 提早連線而重啟一次；效果待下一次通過「啟動」階段的驗證確認。

還沒有答案、部署時觀察：AIHub 每次推送是否重啟 `locutus`（重新載入權重）；Caloud 的驗證環境會不會啟動 `locutus`、沒有密碼變數時會不會讓驗證失敗；`mock` 的節點地址與 `qwen4-35b-a3b` 相同（同一個 volume），但模型的 sha256 不同，換預設檔後要重新同步模型。

實測後要回報給 Borg 的六項（回覆 §7）：啟動到就緒的 log；`nvidia-smi` 的用量與滿載峰值；串流與非串流、有思考與 `none` 的原始回應；Anthropic 格式的預設思考等級；閒置 10 分鐘後第一個請求的時間；需求 §6 驗收的第 2–5 項。

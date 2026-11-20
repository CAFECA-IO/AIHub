# AIHub

以單一 API Key 使用多家 AI 模型的聚合閘道（參考 OpenRouter）。以 CAFECA 數位身分登入，並以 Solana 上的 USDT / USDC 儲值使用額度。

完整規劃見 [docs/PLAN.md](docs/PLAN.md)。目前進度：**M0（骨架）**。

## 專案結構

| 路徑 | 內容 | 狀態 |
| --- | --- | --- |
| `apps/gateway` | 對外 API（Hono）：`/healthz`、`/readyz`、`/v1/models`、`/debug/sse` | M0 空殼 |
| `apps/web` | 主控台（Next.js） | M0 空殼 |
| `apps/chain-worker` | Solana 入金監聽與歸集 | M0 空殼（只有心跳） |
| `packages/db` | Drizzle schema 與 migration | 初版 schema |
| `packages/billing` | 儲值手續費與門檻計算 | 已實作 |
| `deploy/` | 本機開發用的 compose 檔 | |
| `.caloud/` | Caloud 部署與驗證設定 | |

之後的里程碑會加入 `packages/auth`（M1）、`packages/providers`（M2）、`programs/aihub-deposit`（M3）。

## 開發

需求：Node 24（見 `.nvmrc`）、pnpm、Docker。

```bash
pnpm install
cp .env.example .env
pnpm dev:infra        # 啟動本機 Postgres 與 Redis
pnpm dev              # gateway :8080、web :3000、chain-worker
```

| 指令 | 用途 |
| --- | --- |
| `pnpm typecheck` | 型別檢查 |
| `pnpm test` | 單元測試 |
| `pnpm build` | 建置所有服務 |
| `pnpm db:generate` | 修改 `packages/db/src/schema.ts` 後產生 migration |
| `pnpm db:migrate` | 套用 migration（需要 `DATABASE_URL`） |

gateway 在 `RUN_MIGRATIONS=1` 時會於啟動時自動套用 migration。

## 部署（Caloud）

AIHub 以 [Caloud](https://github.com/CAFECA-IO/Caloud) 專案的方式部署：Caloud 從這個儲存庫取得原始碼，依 `.caloud/compose.yml` 建置並啟動。

| 檔案 | 用途 |
| --- | --- |
| `.caloud/compose.yml` | 服務定義。有這個檔案時 Caloud 不做自動解析 |
| `.caloud/verify.yml` | 驗證階段的測試指令與煙霧測試路徑 |
| `Dockerfile` | 多目標：`--target gateway`、`web`、`chain-worker` |

- 對外服務是 `web`（port 3000）。Caloud 每個專案只有一個對外服務，所以 `/v1/*` 由 web 以串流方式轉發到 gateway（`apps/web/src/lib/gateway-proxy.ts`）。
- 資料庫密碼使用 Caloud 產生的 `${CALOUD_DB_PASSWORD}`，不需手動設定。
- 其他機密（之後的上游金鑰主金鑰、Solana 操作金鑰）在 Caloud 專案的秘密變數設定。

本機要模擬 Caloud 的啟動方式：

```bash
CALOUD_DB_PASSWORD=dev docker compose --project-directory . -f .caloud/compose.yml up --build
```

### 串流實測

Caloud 的 Edge 是否會緩衝 SSE 需要實測。部署後執行：

```bash
curl -N "https://<專案網域>/debug/sse?count=10&interval=1000"
```

事件應該每秒到達一筆。若是等 10 秒後一次全部出現，代表 Edge 緩衝了回應。驗證完成後，請把 `.caloud/compose.yml` 中的 `ENABLE_DEBUG_SSE` 移除。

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
| `deploy/` | 本機開發與 Caloud 用的 compose 檔 | |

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

## 映像與部署

一份 `Dockerfile` 以 `--target` 建出三個映像：

```bash
docker build --target gateway -t ghcr.io/cafeca-io/aihub-gateway .
docker build --target web -t ghcr.io/cafeca-io/aihub-web .
docker build --target chain-worker -t ghcr.io/cafeca-io/aihub-chain-worker .
```

推送到 `main` 時，GitHub Actions 會執行檢查並把三個映像推到 GHCR（`latest` 與 commit SHA 兩個標籤）。

部署到 [Caloud](https://github.com/CAFECA-IO/Caloud)：

1. 在 Caloud 管理介面設定加密環境變數 `POSTGRES_PASSWORD`，並設定拉取 GHCR 私有映像的憑證。
2. 上傳 `deploy/caloud.compose.yml`。
3. 把主控台網域轉發到 `web:3000`，API 網域轉發到 `gateway:8080`。

### 串流實測

Caloud 的反向代理是否會緩衝 SSE 需要實測。部署後執行：

```bash
curl -N "https://<API 網域>/debug/sse?count=10&interval=1000"
```

事件應該每秒到達一筆。若是等 10 秒後一次全部出現，代表代理緩衝了回應，需調整 Caloud 的代理設定。驗證完成後，請把 compose 檔中的 `ENABLE_DEBUG_SSE` 移除。

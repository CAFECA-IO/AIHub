import { DEFAULT_DEPOSIT_POLICY, MICRO_PER_USD } from "@aihub/billing";

export default function Home() {
  const feePercent = Number(DEFAULT_DEPOSIT_POLICY.feeBps) / 100;
  const minUsd = Number(DEFAULT_DEPOSIT_POLICY.minDepositMicro / MICRO_PER_USD);
  return (
    <main style={{ maxWidth: 640, margin: "0 auto", padding: "96px 24px", lineHeight: 1.7 }}>
      <h1 style={{ fontSize: 40, margin: 0 }}>AIHub</h1>
      <p>以單一 API Key 使用多家 AI 模型。以 CAFECA 登入，用 Solana 上的 USDT／USDC 儲值。</p>
      <p style={{ color: "#666" }}>
        服務建置中。最低儲值 {minUsd} USD，儲值手續費 {feePercent}%，模型用量依上游原價計費。
      </p>
    </main>
  );
}

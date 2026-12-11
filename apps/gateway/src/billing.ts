import { DEFAULT_CYCLE_POLICY, withUsageFee } from "@aihub/billing";
import type { BeginResult } from "@aihub/db";
import type { Context } from "hono";

const usd = (micro: bigint) => `$${(Number(micro) / 1_000_000).toFixed(6).replace(/0{1,4}$/, "")}`;
const FEE_PERCENT = Number(DEFAULT_CYCLE_POLICY.usageFeeBps) / 100;

export interface Refusal {
  status: 402 | 403;
  /** OpenAI 格式的 error.code */
  code: string;
  /** Anthropic 格式的 error.type */
  anthropicType: "billing_error" | "permission_error";
  message: string;
}

/** 預扣被拒時回給呼叫端的狀態碼與說明。reserveMicro 是這次呼叫的成本上限（不含手續費）。 */
export function refusalOf(begun: Extract<BeginResult, { ok: false }>, reserveMicro: bigint): Refusal {
  const hold = usd(withUsageFee(reserveMicro));
  switch (begun.reason) {
    case "key_limit_exceeded":
      return { status: 403, code: "key_limit_exceeded", anthropicType: "permission_error", message: `This API key has reached its spending limit (remaining ${usd(begun.availableMicro)}, this request may cost up to ${hold}).` };
    case "invoice_unpaid":
      return { status: 402, code: "invoice_unpaid", anthropicType: "billing_error", message: `An invoice of ${usd(begun.dueMicro ?? 0n)} is unpaid. Send USDC to your deposit address to resume service.` };
    case "cycle_closing":
      return { status: 402, code: "cycle_closing", anthropicType: "billing_error", message: "The billing cycle has ended and its invoice is being issued. Check the console in a few minutes." };
    case "collateral_required":
      return { status: 402, code: "collateral_required", anthropicType: "billing_error", message: `A collateral deposit of at least ${usd(DEFAULT_CYCLE_POLICY.minCollateralMicro)} in USDC is required before calling models.` };
    case "insufficient_balance":
      return {
        status: 402,
        code: "cycle_limit_reached",
        anthropicType: "billing_error",
        message: `Billing cycle limit reached: this request may cost up to ${hold} (including the ${FEE_PERCENT}% fee) but only ${usd(begun.availableMicro)} remains in this cycle. Pay the current usage early to free up room, or lower max_tokens.`,
      };
  }
}

/** 預扣成功後，在回應標頭告知本期剩餘額度（USD，含手續費）與週期結束時間 */
export function setCycleHeaders(c: Context, begun: Extract<BeginResult, { ok: true }>): void {
  if (begun.remainingMicro !== undefined) c.header("x-aihub-cycle-remaining", (Number(begun.remainingMicro) / 1_000_000).toFixed(6));
  if (begun.cycleEndsAt) c.header("x-aihub-cycle-ends", begun.cycleEndsAt.toISOString());
}

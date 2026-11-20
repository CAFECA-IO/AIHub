import { createCafecaVerifier } from "@aihub/auth";
import { isAddress } from "viem";
import { walletUrl } from "./env";

type Verifier = ReturnType<typeof createCafecaVerifier>;
const g = globalThis as { __cafeca?: Verifier };

export function cafeca(): Verifier {
  if (!g.__cafeca) {
    const cm = process.env.CAFECA_CHANNEL_MANAGER;
    g.__cafeca = createCafecaVerifier({
      wallet: walletUrl(),
      rpcUrl: process.env.CAFECA_RPC_URL || undefined,
      channelManager: cm && isAddress(cm) ? cm : undefined,
    });
  }
  return g.__cafeca;
}

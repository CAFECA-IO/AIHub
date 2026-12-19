import Link from "next/link";

/** Info: (20261219 - Luphia) 標誌的簡化版（與網站圖示相同）：深藍的部分跟著文字顏色，深色模式下自動變亮 */
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="shrink-0">
      <path fill="currentColor" d="M6.02 29.90L6.02 17.00L32.00 2.00L38.75 5.90L36.28 15.47L32.00 13.00L15.55 22.50L15.55 30.67Z" />
      <path fill="#01a3fb" d="M42.39 8.00L57.98 17.00L57.98 29.90L48.45 30.67L48.45 22.50L38.58 16.80Z" />
      <path fill="currentColor" d="M57.98 34.10L57.98 47.00L32.00 62.00L25.25 58.10L27.72 48.53L32.00 51.00L48.45 41.50L48.45 33.33Z" />
      <path fill="#01a3fb" d="M21.61 56.00L6.02 47.00L6.02 34.10L15.55 33.33L15.55 41.50L25.42 47.20Z" />
    </svg>
  );
}

/** Info: (20261219 - Luphia) 標誌與字標；cluster 不是主網時在旁邊標示，提醒這是測試環境 */
export function Brand({ cluster, href = "/" }: { cluster?: string | null; href?: string }) {
  return (
    <Link href={href} aria-label="AIHub 首頁" className="flex items-center gap-2 text-[18px] font-extrabold tracking-[.01em] text-ink hover:no-underline">
      <BrandMark />
      <span>
        <span className="text-[#01a3fb]">AI</span>Hub
      </span>
      {cluster && cluster !== "mainnet" && <span className="ml-0.5 rounded-full border border-line2 px-2 py-px text-[11px] font-semibold tracking-[.04em] text-teal">{cluster}</span>}
    </Link>
  );
}

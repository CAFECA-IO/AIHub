import Link from "next/link";

/** 字標；cluster 不是主網時在旁邊標示，提醒這是測試環境 */
export function Brand({ cluster, href = "/" }: { cluster?: string | null; href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-2.5 text-[17px] font-extrabold tracking-[.08em] text-ink hover:no-underline">
      AIHUB
      {cluster && cluster !== "mainnet-beta" && <span className="rounded-full border border-line2 px-2 py-px text-[11px] font-semibold tracking-[.04em] text-teal">{cluster}</span>}
    </Link>
  );
}

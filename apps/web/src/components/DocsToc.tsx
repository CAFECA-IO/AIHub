"use client";

import { useEffect, useMemo, useRef, useState } from "react";

export type TocSection = { id: string; text: string; subs: { id: string; text: string }[] };
export type TocGroup = { label: string; sections: TocSection[] };

/** Info: (20261219 - Luphia) 標題距離畫面頂端多少以內算「目前這一節」（手機上要扣掉固定的章節列） */
const ACTIVE_OFFSET = 96;

/** Info: (20261219 - Luphia) 捲動時找出目前所在的章節與子章節 */
function useActive(groups: TocGroup[]) {
  const [active, setActive] = useState<{ sec: string | null; sub: string | null }>({ sec: null, sub: null });
  useEffect(() => {
    const order = groups.flatMap((g) => g.sections.flatMap((s) => [{ sec: s.id, sub: null as string | null, id: s.id }, ...s.subs.map((u) => ({ sec: s.id, sub: u.id, id: u.id }))]));
    const els = order.map((o) => ({ ...o, el: document.getElementById(o.id) })).filter((o) => o.el);
    let frame = 0;
    const update = () => {
      frame = 0;
      let cur: { sec: string | null; sub: string | null } = { sec: els[0]?.sec ?? null, sub: null };
      for (const o of els) {
        if (o.el!.getBoundingClientRect().top > ACTIVE_OFFSET) break;
        cur = { sec: o.sec, sub: o.sub };
      }
      // Info: (20261219 - Luphia) 捲到底時最後幾節的標題到不了頂端，改標最後一節
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2 && els.length) {
        const last = els[els.length - 1]!;
        cur = { sec: last.sec, sub: last.sub };
      }
      setActive((p) => (p.sec === cur.sec && p.sub === cur.sub ? p : cur));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [groups]);
  return active;
}

function filterGroups(groups: TocGroup[], q: string): TocGroup[] {
  const k = q.trim().toLowerCase();
  if (!k) return groups;
  const hit = (t: string) => t.toLowerCase().includes(k);
  return groups
    .map((g) => ({
      label: g.label,
      sections: g.sections
        .filter((s) => hit(s.text) || s.subs.some((u) => hit(u.text)))
        .map((s) => ({ ...s, subs: hit(s.text) ? s.subs : s.subs.filter((u) => hit(u.text)) })),
    }))
    .filter((g) => g.sections.length);
}

function TocList({ groups, active, query, onPick }: { groups: TocGroup[]; active: { sec: string | null; sub: string | null }; query: string; onPick?: () => void }) {
  const shown = filterGroups(groups, query);
  if (!shown.length) return <p className="m-2 text-[13px] text-mut">沒有符合的章節。</p>;
  return (
    <>
      {shown.map((g) => (
        <div key={g.label} className="mt-3.5 first:mt-1">
          <p className="mb-1 ml-2.5 text-[11px] font-semibold tracking-[.06em] text-mut">{g.label}</p>
          {g.sections.map((s) => {
            const on = s.id === active.sec;
            const open = s.subs.length > 0 && (on || query.trim() !== "");
            return (
              <div key={s.id}>
                <a
                  href={`#${s.id}`}
                  onClick={onPick}
                  aria-current={on ? "location" : undefined}
                  className={`flex min-h-11 items-center rounded-lg px-2.5 hover:no-underline md:min-h-[34px] ${on ? "bg-on font-semibold text-onink" : "text-ink2 hover:text-ink"}`}
                >
                  {s.text}
                </a>
                {open && (
                  <div className="mb-1.5 ml-3.5 mt-0.5 border-l border-line2 pl-2.5">
                    {s.subs.map((u) => (
                      <a
                        key={u.id}
                        href={`#${u.id}`}
                        onClick={onPick}
                        aria-current={u.id === active.sub ? "location" : undefined}
                        className={`flex min-h-11 items-center px-2 text-[13px] hover:no-underline md:min-h-[30px] ${u.id === active.sub ? "text-acc" : "text-mut hover:text-ink"}`}
                      >
                        {u.text}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

/**
 * Info: (20261219 - Luphia) API 文件的目錄。寬螢幕：左側固定欄，分組列出章節，捲動時標出目前所在的章節並展開它的子章節，可篩選。
 * 窄螢幕：頁首下方固定一條「本頁內容」，點開從底部拉出同一份目錄。
 */
export function DocsToc({ groups }: { groups: TocGroup[] }) {
  const active = useActive(groups);
  const [query, setQuery] = useState("");
  const [sheetQuery, setSheetQuery] = useState("");
  const sheet = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const total = useMemo(() => groups.reduce((n, g) => n + g.sections.length, 0), [groups]);
  const current = useMemo(() => {
    for (const g of groups) for (const s of g.sections) if (s.id === active.sec) return s.text;
    return groups[0]?.sections[0]?.text ?? "";
  }, [groups, active.sec]);

  const openSheet = () => sheet.current?.showModal();
  const closeSheet = () => {
    sheet.current?.close();
    setSheetQuery("");
  };

  return (
    <>
      {/* Info: (20261219 - Luphia) 寬螢幕：左側固定欄 */}
      <aside aria-label="文件目錄" className="sticky top-4 hidden max-h-[calc(100dvh-2rem)] flex-col md:flex">
        <div className="pb-2">
          <label htmlFor="toc-q" className="mb-1.5 block text-xs text-mut">
            篩選章節
          </label>
          <input id="toc-q" type="search" className="input w-full text-[13px]" placeholder="例如：錯誤、儲值、tool" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <nav aria-label="本頁目錄" className="min-h-0 flex-1 overflow-y-auto pb-2 pr-1">
          <TocList groups={groups} active={active} query={query} />
        </nav>
        <div className="flex justify-between border-t border-line pt-2.5 text-[13px]">
          <a href="#top">回到頂端</a>
          <span className="text-mut">共 {total} 節</span>
        </div>
      </aside>

      {/* Info: (20261219 - Luphia) 窄螢幕：固定在頂端的章節列 */}
      <button
        ref={opener}
        type="button"
        onClick={openSheet}
        aria-haspopup="dialog"
        className="sticky top-0 z-[5] -mx-4 mb-4 flex h-12 w-[calc(100%+2rem)] items-center gap-2.5 border-y border-line bg-card px-4 text-left text-sm text-ink md:hidden"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="shrink-0 text-mut">
          <path d="M4 6h16M4 12h10M4 18h13" />
        </svg>
        <span className="shrink-0 text-mut">本頁內容</span>
        <span className="min-w-0 flex-1 truncate font-semibold">{current}</span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="shrink-0 text-mut">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      <dialog
        ref={sheet}
        aria-label="本頁目錄"
        onClose={() => {
          setSheetQuery("");
          opener.current?.focus({ preventScroll: true });
        }}
        onClick={(e) => {
          if (e.target === sheet.current) closeSheet();
        }}
        className="mb-0 mt-auto h-[min(620px,85dvh)] w-full max-w-none rounded-t-2xl border-0 border-t border-line2 bg-card p-0 text-ink backdrop:bg-black/60 md:hidden"
      >
        <div className="flex h-full flex-col">
          <div className="flex justify-center pt-2" aria-hidden="true">
            <div className="h-1 w-9 rounded-full bg-line2" />
          </div>
          <div className="flex items-center justify-between py-1.5 pl-4 pr-2">
            <b className="text-base">本頁目錄</b>
            <button type="button" onClick={closeSheet} aria-label="關閉目錄" className="flex h-11 w-11 items-center justify-center text-ink2">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <div className="px-4 pb-2">
            <label htmlFor="toc-q-m" className="sr-only">
              篩選章節
            </label>
            <input id="toc-q-m" type="search" className="input w-full" placeholder="篩選章節" value={sheetQuery} onChange={(e) => setSheetQuery(e.target.value)} />
          </div>
          <nav aria-label="本頁目錄" className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
            <TocList groups={groups} active={active} query={sheetQuery} onPick={closeSheet} />
          </nav>
        </div>
      </dialog>
    </>
  );
}

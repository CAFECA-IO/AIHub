"use client";
import type { PerformanceRow as Row } from "@aihub/db";
import { categories, category, profitGroups, countChange, lowBase, type Category, fields, value, chartScale, rankRows, type Field } from "./performance-data";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { DataTable, compact, num, usd } from "./ui";

const money = (x: number) => usd(BigInt(Math.round(x)), Math.abs(x) < 10000 ? 6 : Math.abs(x) < 1e6 ? 4 : 2);
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + "%" : "—");
const change = (a: number, b: number, k: Field) => {
  if (k !== "profit" && k !== "cost") return countChange(a, b, k);
  const delta = Math.round(a) - Math.round(b);
  return delta === 0 ? (
    "較前期持平"
  ) : (
    <>
      較前期{" "}
      <span className="inline-block">
        {delta > 0 ? "+" : "−"}
        {money(Math.abs(delta))}
      </span>
    </>
  );
};
const show = (v: number, k: Field) => (k === "cost" || k === "profit" ? money(v) : k === "error" ? v.toFixed(1) + "%" : num(v));
function Switch<T extends string>({ items, selected, set }: { items: [T, string][]; selected: T; set: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {items.map(([k, label]) => (
        <button key={k} type="button" aria-pressed={selected === k} className={selected === k ? "btn btn-sm" : "btn btn-sm btn-ghost"} onClick={() => set(k)}>
          {label}
        </button>
      ))}
    </div>
  );
}
type Props = {
  rows: Row[];
  query: string;
  dates: string[];
  step: number;
  names: Record<string, string>;
  previousDates: string[];
  concentration: number;
  source: string;
  fx: string;
};
export function Performance({ rows, query, dates, step, names, previousDates, concentration, source, fx }: Props) {
  const [metric, setMetric] = useState<Field>("requests");
  const [sort, setSort] = useState<Field>("ok");
  const [group, setGroup] = useState<"provider" | "model">("model");

  const current = rows.filter((r) => r.current),
    prior = rows.filter((r) => !r.current);
  const total = (rs: Row[]) => rs.find((r) => r.bucket === null && !r.provider);
  const now = total(current),
    before = total(prior);
  const buckets = (rs: Row[]) => {
    const map = new Map(rs.map((r) => [r.bucket, r]));
    return dates.map((_, i) => map.get(i));
  };
  const a = buckets(current),
    b = buckets(prior);
  const { peak, max, ticks } = chartScale(a, b, metric);
  const [picked, setPicked] = useState<number | null>(null);
  const idx = Math.min(picked ?? peak, dates.length - 1);
  const dense = dates.length > 10;
  const stride = Math.ceil(dates.length / 6);
  const [selectedId, select] = useState<string | null>(null);

  const [full, setFull] = useState(false);
  const [trend, setTrend] = useState(true);
  const [overflow, setOverflow] = useState(false);
  const [segment, setSegment] = useState<Category>("gain");
  const plot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = plot.current;
    if (!el) return;
    const update = () => {
      if (!el.clientWidth) return;
      setOverflow(el.scrollWidth > el.clientWidth);
      const center = ((idx + 0.5) * el.scrollWidth) / dates.length;
      if (center < el.scrollLeft + 28 || center > el.scrollLeft + el.clientWidth - 28) el.scrollLeft = center - el.clientWidth / 2;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [idx, dates.length, full, trend, metric]);
  const internal = source === "internal";
  const options = (keys: Field[]): [Field, string][] => keys.filter((k) => !internal || !["users", "profit"].includes(k)).map((k) => [k, fields[k]]);
  const link = (params: Record<string, string>) => {
    const q = new URLSearchParams(query);
    if (params.provider) q.delete("model");
    for (const [k, v] of Object.entries(params)) q.set(k, v);
    return "/admin/usage?" + q;
  };
  const sorted = rankRows(current, group, sort);
  const groups = profitGroups(sorted);
  const byProfit = sort === "profit";
  const ranking = byProfit ? groups[segment] : sort === "ok" ? sorted.filter((r) => r.ok > 0) : sorted;
  const reportRows = byProfit ? Object.values(groups).flat() : sorted;
  const noGains = byProfit && !groups.gain.length && sorted.length > 0;
  const notice = noGains ? (
    <p role="status" className="text-sm text-mut">
      本期尚無產生正貢獻的{group === "model" ? "模型" : "供應商"}。
    </p>
  ) : null;
  function choose(k: Field) {
    setSort(k);
    setSegment("gain");
    select(null);
  }
  const selected = ranking.find((r) => (r.model ?? r.provider) === selectedId);
  const old = new Map(prior.filter((r) => r.provider).map((r) => [JSON.stringify([r.provider, r.model]), r]));
  const maxRank = Math.max(1, ...ranking.map((r) => Math.abs(value(r, sort))));
  const title = (r: Row) => r.model ?? (Object.hasOwn(names, r.provider!) ? names[r.provider!]! : r.provider!);
  const exportReport = () => {
    const csv = [
      ["供應商", "模型", "完成", "請求", "活躍帳號", "輸入 Token", "輸出 Token", "成本 USD", "估算貢獻 USD", "貢獻分類"],
      ...reportRows.map((r) => [
        r.provider,
        r.model ?? "",
        r.ok,
        r.requests,
        r.users,
        r.input,
        r.output,
        r.cost / 1e6,
        internal ? "" : (value(r, "profit") / 1e6).toFixed(6),
        internal ? "" : categories[category(r)],
      ]),
    ]
      .map((row) =>
        row
          .map((c) => '"' + (typeof c === "string" && /^\s*[=+@-]/.test(c) && !/^-\d+\.\d+$/.test(c) ? "'" : "") + String(c).replaceAll('"', '""') + '"')
          .join(","),
      )
      .join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    a.download = "AIHub-" + group + "-" + dates[0]?.slice(0, 10) + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const summary: Field[] = internal ? ["requests", "tokens", "cost"] : ["requests", "users", "profit"];
  const desc = (r: Row) => ({ model: r.model ?? "", provider: r.provider! });
  const tick = (n: number) => (metric === "cost" ? money(n) : metric === "error" ? n.toFixed(1) + "%" : compact(Math.round(n * 10) / 10));
  const at = (r: Row | undefined) => (metric === "error" && !r ? "—" : show(value(r, metric), metric));
  const sortPicker = (
    <select
      aria-label="排行依據"
      className="input"
      value={sort}
      onChange={(e) => {
        choose(e.target.value as Field);
      }}
    >
      {options(["ok", "profit", "users", "requests", "tokens", "cost"]).map(([k, label]) => (
        <option key={k} value={k}>
          {label}
        </option>
      ))}
    </select>
  );
  const controls = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Switch
        items={[
          ["model", "模型"],
          ["provider", "供應商"],
        ]}
        selected={group}
        set={(k) => {
          setGroup(k);
          setSegment("gain");
          select(null);
        }}
      />
      {sortPicker}
    </div>
  );
  const caption =
    sort === "profit"
      ? "估算貢獻已扣優惠、換匯與內部成本，未扣固定硬體費。"
      : sort === "users"
        ? "活躍帳號在各組內去重，跨組可重複。"
        : "完成次數包含結束異常的回應。";
  const cols = byProfit
    ? ["用量扣款", "優惠補貼", "手續費", "月費", "換匯", "內部成本", "估算貢獻"]
    : ["完成 / 請求", "完成率", "活躍使用者", "輸入 / 輸出 Token", "P95 延遲", "上游成本"];
  if (full)
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button className="btn btn-ghost btn-sm" onClick={() => setFull(false)}>
            ← 返回摘要
          </button>
          {controls}
          <button className="btn btn-sm btn-ghost" disabled={!reportRows.length} onClick={exportReport}>
            匯出排行 CSV
          </button>
        </div>
        {!internal && (
          <div className="mb-3">
            <Switch
              items={[
                ["volume", "使用表現"],
                ["finance", "獲利明細"],
              ]}
              selected={byProfit ? "finance" : "volume"}
              set={(k) => {
                if (k === "finance") choose("profit");
                else if (byProfit) choose("ok");
              }}
            />
          </div>
        )}
        {notice}
        <DataTable
          minWidth={1000}
          columns={[{ label: group === "model" ? "模型" : "供應商" }, ...cols.map((label) => ({ label, align: "right" as const }))]}
          rows={reportRows.map((r) => [
            <Link key="name" className="break-all" href={link(desc(r))}>
              {title(r)}
              {byProfit && <span className="block text-xs text-mut">{categories[category(r)]}</span>}
            </Link>,
            ...(byProfit
              ? [r.cost - r.internal, r.points, r.fee, r.plan, r.fx, r.internal, value(r, "profit")].map(money)
              : [
                  num(r.ok) + " / " + num(r.requests),
                  pct(r.ok, r.requests),
                  num(r.users),
                  compact(r.input) + " / " + compact(r.output),
                  r.p95 === null ? "—" : num(r.p95) + " ms",
                  money(r.cost),
                ]),
          ])}
          empty="本期沒有符合條件的請求。"
        />
        {!internal && (
          <details className="mt-3 text-sm text-mut">
            <summary className="cursor-pointer">估算貢獻如何計算？</summary>
            <p className="mt-2">
              用量按上游原價扣款。估算貢獻 ＝ 分攤手續費 ＋ 現金月費分攤 − 優惠補貼 − 換匯成本 −
              內部成本。以台北月份及帳號為單位，依各次現金用量占全月現金用量的比例分攤。當月入帳淨額較高時，手續費以入帳淨額為分母，未用部分不分攤，不跨月追溯。換匯依
              {fx}估算。當月數值隨結算更新，未含固定硬體費。<Link href="/admin/finance">查看全站成本與收入</Link>
            </p>
          </details>
        )}
      </>
    );
  return (
    <>
      <div className="card grid grid-cols-3 divide-x divide-line py-2">
        {summary.map((k) => {
          const v = value(now, k),
            prev = value(before, k);
          const content = (
            <>
              <div className="text-xs font-medium text-mut md:text-sm">{fields[k]}</div>
              <div className="my-0.5 flex flex-col items-baseline gap-0.5">
                <strong className="break-all text-[15px] font-semibold tabular-nums md:text-2xl">{show(v, k)}</strong>
                <span className={`text-xs font-medium ${v === prev || k === "cost" ? "text-mut" : v > prev ? "text-ok" : "text-bad"}`}>
                  {change(v, prev, k)}
                </span>
              </div>
              <span className="break-all text-xs text-mut">
                前期{lowBase(prev, k) ? "僅" : ""} {show(prev, k)}
              </span>
            </>
          );
          const cls = "flex min-w-0 flex-col px-2 text-left md:px-5";
          return k === "profit" ? (
            <button
              className={cls + " hover:bg-accb"}
              key={k}
              onClick={() => {
                choose("profit");
                setTrend(false);
                setFull(true);
              }}
            >
              {content}
            </button>
          ) : (
            <Link key={k} className={cls + " hover:bg-accb"} style={{ color: "var(--ink)" }} href={link({ view: k === "users" ? "accounts" : "records" })}>
              {content}
            </Link>
          );
        })}
      </div>
      {(concentration >= 0.5 || lowBase(before?.requests ?? 0, "requests")) && (
        <p className="text-xs text-warn">
          {concentration >= 0.5 && <>單一帳號占請求 {pct(concentration, 1)}。 </>}
          {lowBase(before?.requests ?? 0, "requests") ? "前期請求不足 10 次，僅列增減量。" : "請搭配活躍帳號數判讀成長。"}
        </p>
      )}
      <div className="flex gap-1 rounded-xl bg-mutb p-1 lg:hidden">
        {(internal ? ["趨勢", "人氣"] : ["趨勢", "人氣", "獲利"]).map((label, i) => {
          const active = i === (trend ? 0 : byProfit ? 2 : 1);
          return (
            <button
              key={label}
              aria-pressed={active}
              className={"min-h-10 flex-1 rounded-lg text-sm font-semibold " + (active ? "bg-card text-acc shadow-sm" : "text-mut")}
              onClick={() => {
                setTrend(i === 0);
                if (i) choose(i === 2 ? "profit" : "ok");
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <section aria-label="用量趨勢" className={`card min-w-0 flex-col gap-2 p-3 ${trend ? "flex" : "hidden lg:flex"}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="font-semibold">每{step === 1 ? "小時" : step === 24 ? "日" : " 7 日"}</h2>
              <select
                aria-label="趨勢指標"
                className="input"
                value={metric}
                onChange={(e) => {
                  setMetric(e.target.value as Field);
                  setPicked(null);
                }}
              >
                {options(["requests", "users", "tokens", "cost", "error"]).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2 text-xs text-mut">
              <span className="size-2.5 rounded-sm bg-mut opacity-50" />
              前期
              <span className="size-2.5 rounded-sm bg-acc" />
              本期
            </div>
          </div>
          <div className="flex gap-2">
            <div className="mt-4 mb-7 flex flex-col justify-between text-right text-[11px] text-mut">
              {ticks.map((f) => (
                <span key={f}>{tick(f)}</span>
              ))}
            </div>
            <div ref={plot} className="min-w-0 flex-1 overflow-x-auto">
              <div className="relative mt-6 mb-9 flex h-32 md:h-44" style={{ minWidth: dates.length * (dense ? 32 : 33) }}>
                {ticks.map((f) => (
                  <div key={f} className="absolute inset-x-0 border-t border-line" style={{ bottom: (100 * f) / max + "%" }} />
                ))}
                {dates.map((date, i) => (
                  <button
                    key={date}
                    aria-pressed={idx === i}
                    aria-label={date + " " + fields[metric] + " " + at(a[i]) + "，前期 " + at(b[i])}
                    onClick={() => setPicked(i)}
                    className={"relative flex flex-1 cursor-pointer items-end justify-center gap-0.5 rounded-t hover:bg-accb " + (i === idx ? "bg-accb" : "")}
                  >
                    {i === idx && (
                      <span
                        className="pointer-events-none absolute z-10 whitespace-nowrap rounded bg-card px-1 text-xs font-semibold text-acc"
                        style={{
                          bottom: (Math.max(value(b[i], metric), value(a[i], metric)) * 100) / max + "%",
                          ...(i < stride ? { left: 0 } : i >= dates.length - stride ? { right: 0 } : {}),
                        }}
                      >
                        {at(a[i])}
                      </span>
                    )}
                    {[b[i], a[i]].map((r, j) => (
                      <span
                        key={j}
                        className={"relative w-1/4 max-w-7 rounded-t-sm " + (j ? "bg-acc" : "bg-mut/50")}
                        style={{ minHeight: value(r, metric) > 0 ? 2 : 0, height: (value(r, metric) * 100) / max + "%" }}
                      >
                        {value(r, metric) > 0 &&
                          value(r, metric) < max * 0.05 &&
                          tick(value(r, metric)).length <= 2 &&
                          (i !== idx || (j === 0 && value(a[i], metric) > max * 0.2)) && (
                            <span className={"absolute bottom-full left-1/2 -translate-x-1/2 text-[10px] " + (j ? "text-acc" : "text-mut")}>
                              {tick(value(r, metric))}
                            </span>
                          )}
                      </span>
                    ))}
                    <span
                      className={
                        "absolute top-full mt-2 whitespace-nowrap text-[11px] text-mut " +
                        (dense ? (i % stride !== 0 ? "hidden" : i === 0 ? "left-0" : "") : "")
                      }
                    >
                      {step === 1 ? date.slice(-5) : date.slice(5, 10).replace("-", "/")}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          {overflow && <p className="text-center text-xs text-mut">← 左右滑動查看其他時段 →</p>}
          <div className="mt-auto flex flex-wrap items-center justify-between gap-1 rounded-lg bg-accb px-3 py-2 text-xs" aria-live="polite">
            <span>
              <b>
                {idx === peak && value(a[idx], metric) > 0 ? "高峰 · " : ""}
                {dates[idx]?.slice(5).replace("-", "/")}　{at(a[idx])}
              </b>
              <span className="ml-3">
                前期 {previousDates[idx]?.slice(5).replace("-", "/")}　{at(b[idx])}
              </span>
              　{metric === "error" ? null : change(value(a[idx], metric), value(b[idx], metric), metric)}
            </span>
            <Link href={link({ view: "records", slot: String(idx) })}>查看紀錄 →</Link>
          </div>
        </section>
        <section className={`card min-w-0 flex-col gap-2 p-3 ${trend ? "hidden lg:flex" : "flex"}`} aria-label="人氣與獲利排行">
          {controls}
          {selected ? (
            <div className="flex flex-1 flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="break-all font-semibold">{title(selected)}</h2>
                <button className="btn btn-sm btn-ghost" onClick={() => select(null)}>
                  返回排行
                </button>
              </div>
              {[
                [fields.ok, num(selected.ok)],
                ["完成率", pct(selected.ok, selected.requests)],
                ["上游成本", money(selected.cost)],
                ...(internal
                  ? []
                  : [
                      ["手續費與月費分攤", money(selected.fee + selected.plan)],
                      ["補貼、換匯與內部成本", money(selected.points + selected.fx + selected.internal)],
                      ["估算貢獻", money(value(selected, "profit"))],
                    ]),
              ].map(([name, v]) => (
                <div key={name} className="flex justify-between gap-2 text-sm">
                  <span className="text-mut">{name}</span>
                  <b>{v}</b>
                </div>
              ))}
              <div className="mt-auto flex flex-wrap justify-between gap-2 text-sm">
                <Link href={link(desc(selected))}>查看趨勢 →</Link>
                <Link href={"/admin/providers?provider=" + encodeURIComponent(selected.provider!)}>管理供應商 →</Link>
              </div>
            </div>
          ) : (
            <>
              {byProfit && sorted.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {(Object.keys(categories) as Category[])
                    .filter((k) => k === "gain" || groups[k].length)
                    .map((k) => (
                      <button
                        key={k}
                        aria-pressed={segment === k}
                        className={"rounded-lg px-2 py-2 text-xs " + (segment === k ? "bg-accb font-semibold text-acc" : "text-mut hover:bg-mutb")}
                        onClick={() => setSegment(k)}
                      >
                        {categories[k]} {groups[k].length}
                      </button>
                    ))}
                </div>
              )}
              {segment === "gain" && notice}
              <div className="flex-1">
                {!!sorted.length && sort === "ok" && !ranking.length && <p className="py-8 text-center text-mut">本期尚無完成請求。</p>}
                {!sorted.length && <p className="py-8 text-center text-mut">本期沒有符合條件的請求。</p>}
                {ranking.slice(0, 4).map((r, i) => {
                  const v = value(r, sort),
                    last = value(old.get(JSON.stringify([r.provider, r.model])), sort);
                  return (
                    <button
                      key={r.model ?? r.provider}
                      className="block w-full cursor-pointer rounded-lg px-1 py-1.5 text-left hover:bg-accb"
                      onClick={() => select(r.model ?? r.provider)}
                    >
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="break-all">
                          {(!byProfit || segment === "gain") && <span className="mr-2 text-xs text-mut">{i + 1}</span>}
                          {title(r)}
                        </span>
                        <span className="shrink-0 text-right">
                          <b>{show(v, sort)}</b>
                          <span className="block text-xs text-mut">{change(v, last, sort)}</span>
                        </span>
                      </div>
                      <div className="mt-1 h-1 rounded-full bg-mutb">
                        <div
                          className={"h-full rounded-full " + (v < 0 ? "bg-bad" : i === 0 ? "bg-acc" : "bg-acc opacity-60")}
                          style={{ minWidth: v ? 2 : 0, width: (100 * Math.abs(v)) / maxRank + "%" }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-mut">
                <span>
                  {ranking[0]
                    ? sort === "profit"
                      ? categories[segment] + " · " + ranking.length + " 項"
                      : value(now, sort)
                        ? "第一名占 " + pct(value(ranking[0], sort), value(now, sort))
                        : "本期此指標為零"
                    : ""}
                </span>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    setFull(true);
                  }}
                >
                  完整排行與匯出 →
                </button>
              </div>
            </>
          )}
        </section>
      </div>
      <p className="text-xs text-mut">
        <span className={trend ? "hidden lg:inline" : ""}>{caption}　</span>完成率 {pct(now?.ok ?? 0, now?.requests ?? 0)} · 失敗 {num(now?.failed ?? 0)} 筆 ·
        上游成本 {money(now?.cost ?? 0)}
      </p>
    </>
  );
}

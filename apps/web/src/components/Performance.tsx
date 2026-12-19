"use client";
import type { PerformanceRow as Row } from "@aihub/db";
import { fields, value, chartScale, rankRows, type Field } from "./performance-data";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { DataTable, compact, num, usd } from "./ui";

const money = (x: number) => usd(BigInt(Math.round(x)), Math.abs(x) < 10000 ? 6 : 2);
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + "%" : "—");
const change = (a: number, b: number) => (b === 0 ? (a === 0 ? "持平" : "新增") : a === b ? "持平" : (a > b ? "↑ " : "↓ ") + pct(Math.abs(a - b), Math.abs(b)));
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
  const { peak, max } = chartScale(a, b, metric);
  const [picked, setPicked] = useState<number | null>(null);
  const idx = Math.min(picked ?? peak, dates.length - 1);
  const dense = dates.length > 10;
  const stride = Math.ceil(dates.length / 6);
  const [selectedId, select] = useState<string | null>(null);

  const [full, setFull] = useState(false);
  const plot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = plot.current;
    if (!el) return;
    const center = ((idx + 0.5) * el.scrollWidth) / dates.length;
    if (center < el.scrollLeft + 28 || center > el.scrollLeft + el.clientWidth - 28) el.scrollLeft = center - el.clientWidth / 2;
  }, [idx, dates.length, full]);
  const internal = source === "internal";
  const options = (keys: Field[]): [Field, string][] => keys.filter((k) => !internal || !["users", "profit"].includes(k)).map((k) => [k, fields[k]]);
  const link = (params: Record<string, string>) => {
    const q = new URLSearchParams(query);
    if (params.provider) q.delete("model");
    for (const [k, v] of Object.entries(params)) q.set(k, v);
    return "/admin/usage?" + q;
  };
  const ranking = rankRows(current, group, sort);
  const selected = ranking.find((r) => (r.model ?? r.provider) === selectedId);
  const old = new Map(prior.filter((r) => r.provider).map((r) => [JSON.stringify([r.provider, r.model]), r]));
  const maxRank = Math.max(1, ...ranking.map((r) => Math.abs(value(r, sort))));
  const title = (r: Row) => r.model ?? (Object.hasOwn(names, r.provider!) ? names[r.provider!]! : r.provider!);
  const [view, setView] = useState<"volume" | "finance">("volume");
  const financial = view === "finance" && !internal;
  const exportReport = () => {
    const csv = [
      ["供應商", "模型", "完成", "請求", "活躍帳號", "輸入 Token", "輸出 Token", "成本 USD", "估算貢獻 USD"],
      ...ranking.map((r) => [
        r.provider,
        r.model ?? "",
        r.ok,
        r.requests,
        r.users,
        r.input,
        r.output,
        r.cost / 1e6,
        internal ? "" : (value(r, "profit") / 1e6).toFixed(6),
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
        const k = e.target.value as Field;
        setSort(k);
        setView(k === "profit" ? "finance" : "volume");
        select(null);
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
  const cols = financial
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
          <button className="btn btn-sm btn-ghost" disabled={!ranking.length} onClick={exportReport}>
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
              selected={view}
              set={setView}
            />
          </div>
        )}
        <DataTable
          minWidth={1000}
          columns={[{ label: group === "model" ? "模型" : "供應商" }, ...cols.map((label) => ({ label, align: "right" as const }))]}
          rows={ranking.map((r) => [
            <Link key="name" className="break-all" href={link(desc(r))}>
              {title(r)}
            </Link>,
            ...(financial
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
      <div className="card grid grid-cols-3 divide-x divide-line py-4">
        {summary.map((k) => {
          const v = value(now, k),
            prev = value(before, k);
          const content = (
            <>
              <div className="text-xs font-medium text-mut md:text-sm">{fields[k]}</div>
              <div className="my-1 flex flex-col items-baseline gap-x-3 md:flex-row md:flex-wrap">
                <strong className="break-all text-base font-semibold tabular-nums md:text-[26px]">{show(v, k)}</strong>
                <span className={`text-xs font-medium ${v === prev || k === "cost" ? "text-mut" : v > prev ? "text-ok" : "text-bad"}`}>
                  {k === "profit" ? (v > prev ? "+" : "") + money(v - prev) : change(v, prev)}
                </span>
              </div>
              <span className="break-all text-xs text-mut">前期 {show(prev, k)}</span>
            </>
          );
          const cls = "flex min-w-0 flex-col px-2 text-left md:px-5";
          return k === "profit" ? (
            <button
              className={cls + " hover:bg-accb"}
              key={k}
              onClick={() => {
                setSort("profit");
                setView("finance");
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
      {concentration >= 0.5 && <div className="text-sm text-warn">單一帳號占請求 {(concentration * 100).toFixed(1)}%，請搭配活躍帳號數判讀成長。</div>}
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <section aria-label="用量趨勢" className="card flex min-w-0 flex-col gap-4 p-4">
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
              {[1, 0.75, 0.5, 0.25, 0].map((f) => (
                <span key={f}>{tick(max * f)}</span>
              ))}
            </div>
            <div ref={plot} className="min-w-0 flex-1 overflow-x-auto">
              <div className="relative mt-6 mb-9 flex h-48" style={{ minWidth: dates.length * (dense ? 15 : 34) }}>
                {[0, 25, 50, 75, 100].map((f) => (
                  <div key={f} className="absolute inset-x-0 border-t border-line" style={{ bottom: f + "%" }} />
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
                        className={"w-1/4 max-w-7 rounded-t-sm " + (j ? "bg-acc" : "bg-mut opacity-50")}
                        style={{ height: (value(r, metric) * 100) / max + "%" }}
                      />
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
          <div className="mt-auto flex flex-wrap items-center justify-between gap-1 rounded-lg bg-accb px-3 py-2 text-xs" aria-live="polite">
            <span>
              <b>
                {idx === peak && value(a[idx], metric) > 0 ? "高峰 · " : ""}
                {dates[idx]?.slice(5).replace("-", "/")}　{at(a[idx])}
              </b>
              <span className="ml-3">
                前期 {previousDates[idx]?.slice(5).replace("-", "/")}　{at(b[idx])}
              </span>
              　{metric === "error" ? null : change(value(a[idx], metric), value(b[idx], metric))}
            </span>
            <Link href={link({ view: "records", slot: String(idx) })}>查看紀錄 →</Link>
          </div>
        </section>
        <section className="card flex min-w-0 flex-col gap-3 p-4" aria-label="人氣與獲利排行">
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
              <div className="flex-1">
                {!ranking.length && <p className="py-8 text-center text-mut">本期沒有符合條件的請求。</p>}
                {ranking.slice(0, 4).map((r, i) => {
                  const v = value(r, sort),
                    last = value(old.get(JSON.stringify([r.provider, r.model])), sort);
                  return (
                    <button
                      key={r.model ?? r.provider}
                      className="block w-full cursor-pointer rounded-lg px-1 py-2.5 text-left hover:bg-accb"
                      onClick={() => select(r.model ?? r.provider)}
                    >
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="break-all">
                          <span className="mr-2 text-xs text-mut">{i + 1}</span>
                          {title(r)}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="mr-2 text-xs text-mut">{sort === "profit" ? (v > last ? "+" : "") + money(v - last) : change(v, last)}</span>
                          <b>{show(v, sort)}</b>
                        </span>
                      </div>
                      <div className="mt-1.5 h-2 rounded-full bg-mutb">
                        <div
                          className={"h-full rounded-full " + (v < 0 ? "bg-bad" : i === 0 ? "bg-acc" : "bg-acc opacity-60")}
                          style={{ width: (100 * Math.abs(v)) / maxRank + "%" }}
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
                      ? value(ranking[0], sort) > 0
                        ? "估算貢獻已扣除補貼與換匯"
                        : "本期沒有正貢獻"
                      : value(now, sort)
                        ? "第一名占 " + pct(value(ranking[0], sort), value(now, sort))
                        : "本期此指標為零"
                    : ""}
                </span>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    setView(sort === "profit" ? "finance" : "volume");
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
        {caption}　完成率 {pct(now?.ok ?? 0, now?.requests ?? 0)} · 失敗 {num(now?.failed ?? 0)} 筆 · 上游成本 {money(now?.cost ?? 0)}
      </p>
    </>
  );
}

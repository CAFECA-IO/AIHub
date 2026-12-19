"use client";
import type { PerformanceRow as Row } from "@aihub/db";
import Link from "next/link";
import { useState } from "react";
import { DataTable, Kpi, Section, compact, num, usd } from "./ui";

const money = (x: number) => usd(BigInt(Math.round(x)), 6);
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + "%" : "—");
const change = (a: number, b: number) =>
  b === 0 ? (a === 0 ? "持平" : "新增") : a === b ? "持平" : (a > b ? "↑ " : "↓ ") + pct(Math.abs(a - b), Math.abs(b));
const fields = { ok: "完成次數", users: "活躍使用者", requests: "請求數", tokens: "Token", cost: "上游成本", profit: "估算貢獻", error: "失敗率" };
type Field = keyof typeof fields;
function value(r: Row | undefined, k: Field): number {
  if (!r) return 0;
  switch (k) {
    case "tokens":
      return r.input + r.output;
    case "profit":
      return r.fee + r.plan - r.points - r.fx - r.internal;
    case "error":
      return r.requests ? (100 * r.failed) / r.requests : 0;
    default:
      return r[k];
  }
}
const show = (v: number, k: Field) => (k === "cost" || k === "profit" ? money(v) : k === "error" ? v.toFixed(1) + "%" : num(v));
const spark = (values: number[]) => {
  const min = Math.min(0, ...values),
    max = Math.max(1, ...values);
  return (
    <svg viewBox="0 0 120 24" className="mt-2 h-6 w-full text-acc" preserveAspectRatio="none" aria-hidden>
      <polyline
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        fill="none"
        points={values.map((v, i) => [(i * 120) / Math.max(1, values.length - 1), 22 - (20 * (v - min)) / (max - min)].join(",")).join(" ")}
      />
    </svg>
  );
};
function Switch<T extends string>({ items, selected, set }: { items: [T, string][]; selected: T; set: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {items.map(([k, label]) => (
        <button
          key={k}
          type="button"
          aria-pressed={selected === k}
          className={selected === k ? "btn btn-sm" : "btn btn-sm btn-ghost"}
          onClick={() => set(k)}
        >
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
  providerPage: boolean;
  source: string;
  fx: string;
};
export function Performance({ rows, query, dates, step, names, providerPage, source, fx }: Props) {
  const [metric, setMetric] = useState<Field>("requests");
  const [sort, setSort] = useState<Field>("ok");
  const [group, setGroup] = useState<"provider" | "model">(providerPage ? "provider" : "model");
  const [hover, setHover] = useState(dates.length - 1);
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
  const max = Math.max(1, ...[...a, ...b].map((r) => value(r, metric)));
  const x = (i: number) => ((i + 0.5) * 100) / dates.length;
  const y = (r: Row | undefined) => 96 - (92 * value(r, metric)) / max;
  const internal = source === "internal";
  const options = (keys: Field[]): [Field, string][] => keys.filter((k) => !internal || !["users", "profit"].includes(k)).map((k) => [k, fields[k]]);
  const link = (params: Record<string, string>) => {
    const q = new URLSearchParams(query);
    if (params.provider) q.delete("model");
    for (const [k, v] of Object.entries(params)) q.set(k, v);
    return "/admin/usage?" + q;
  };
  const ranking = current
    .filter((r) => r.provider && (group === "model" ? r.model : !r.model))
    .sort((r, s) => value(s, sort) - value(r, sort) || s.requests - r.requests || (r.model ?? r.provider!).localeCompare(s.model ?? s.provider!));
  const old = new Map(prior.filter((r) => r.provider).map((r) => [JSON.stringify([r.provider, r.model]), r]));
  const maxRank = Math.max(1, ...ranking.map((r) => Math.abs(value(r, sort))));
  const largest = (k: Field) => ranking.reduce<Row | undefined>((best, r) => (value(r, k) > value(best, k) ? r : best), undefined);
  const title = (r: Row) => r.model ?? (Object.hasOwn(names, r.provider!) ? names[r.provider!]! : r.provider!);
  const hot = largest("ok"),
    spend = largest("cost"),
    earn = largest("profit");
  const [view, setView] = useState<"volume" | "finance">("volume");
  const financial = view === "finance" && !internal;
  const idx = Math.min(hover, dates.length - 1);
  const biggest = current
    .filter((r) => r.model)
    .map((r) => ({ name: r.model, delta: r.requests - (old.get(JSON.stringify([r.provider, r.model]))?.requests ?? 0) }))
    .sort((a, b) => b.delta - a.delta)[0];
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
  const summary: Field[] = internal ? ["requests", "ok", "tokens", "cost"] : ["requests", "users", "cost", "profit"];
  const cols = financial
    ? ["用量扣款", "優惠補貼", "手續費", "月費", "換匯", "內部成本", "估算貢獻"]
    : ["完成 / 請求", "完成率", "活躍使用者", "輸入 / 輸出 Token", "P95 延遲", "上游成本"];
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 [&>div:last-child]:col-span-2 lg:[&>div:last-child]:col-span-1">
        {summary.map((k) => {
          const v = value(now, k),
            prev = value(before, k);
          return (
            <Kpi
              key={k}
              label={fields[k]}
              value={<span className="break-all">{show(v, k)}</span>}
              sub={
                <>
                  {k === "profit" ? "較前期 " + money(v - prev) : change(v, prev)} · 前期 {show(prev, k)}
                  {spark(a.map((r) => value(r, k)))}
                </>
              }
            />
          );
        })}
        <Kpi
          label="完成率"
          value={pct(now?.ok ?? 0, now?.requests ?? 0)}
          sub={
            <>
              前期 {pct(before?.ok ?? 0, before?.requests ?? 0)} · 失敗 {num(now?.failed ?? 0)} 筆
              {spark(a.map((r) => (r ? (r.ok * 100) / r.requests : 0)))}
            </>
          }
        />
      </div>
      <div className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-bold">使用趨勢 · 每{step === 1 ? "小時" : step === 24 ? "日" : " 7 日"}</h2>
          <Switch items={options(["requests", "users", "tokens", "cost", "error"])} selected={metric} set={setMetric} />
        </div>
        {biggest && biggest.delta > 0 && (
          <p className="mt-2 break-all text-sm text-mut">
            請求增量最多的模型為 {biggest.name}，較前期增加 {num(biggest.delta)} 次。其他模型合計變化{" "}
            {num((now?.requests ?? 0) - (before?.requests ?? 0) - biggest.delta)} 次。
          </p>
        )}
        <div className="my-3 flex flex-wrap gap-4 text-sm tabular-nums" aria-live="polite">
          <strong>{dates[idx]}</strong>
          <span className="text-acc">━ 本期 {show(value(a[idx], metric), metric)}</span>
          <span className="text-mut">┄ 前期 {show(value(b[idx], metric), metric)}</span>
          <span className="ml-auto text-xs text-mut">選取時段查看紀錄</span>
        </div>
        <div className="flex gap-3">
          <div className="flex flex-col justify-between py-1 text-right text-xs text-mut">
            {[1, 0.5, 0].map((n) => (
              <span key={n}>{metric === "cost" || metric === "error" ? show(max * n, metric) : compact(Math.round(max * n * 10) / 10)}</span>
            ))}
          </div>
          <div className="relative h-44 min-w-0 flex-1">
            <svg className="h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
              {[4, 27, 50, 73, 96].map((t) => (
                <line key={t} x2="100" y1={t} y2={t} stroke="var(--line)" vectorEffect="non-scaling-stroke" />
              ))}
              <line x1={x(idx)} x2={x(idx)} y2="100" stroke="var(--line2)" vectorEffect="non-scaling-stroke" />
              {[b, a].map((series, j) => (
                <polyline
                  key={j}
                  points={series.map((r, i) => x(i) + "," + y(r)).join(" ")}
                  fill="none"
                  stroke={j ? "var(--acc)" : "var(--mut)"}
                  strokeWidth="2.5"
                  strokeDasharray={j ? undefined : "5 5"}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
            {[b, a].map((s, j) => (
              <span
                key={j}
                className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-card"
                style={{ background: j ? "var(--acc)" : "var(--mut)", left: x(idx) + "%", top: y(s[idx]) + "%" }}
              />
            ))}
            <div className="absolute inset-0 flex">
              {dates.map((d, i) => (
                <Link
                  prefetch={false}
                  className="flex-1 hover:bg-accb"
                  key={d}
                  onFocus={() => setHover(i)}
                  onMouseEnter={() => setHover(i)}
                  aria-label={d + " " + fields[metric] + " " + show(value(a[i], metric), metric) + " 前期 " + show(value(b[i], metric), metric)}
                  href={link({ slot: String(i) }) + "#records"}
                />
              ))}
            </div>
          </div>
        </div>
        <div className="mt-1 flex justify-between pl-10 text-xs text-mut">
          {dates
            .filter((_, i) => i === 0 || i === dates.length - 1 || (i % Math.ceil(dates.length / 5) === 0 && i < dates.length - 2))
            .map((d) => (
              <span key={d}>{d.slice(5)}</span>
            ))}
        </div>
      </div>
      <Section
        title="人氣與獲利排行"
        right={
          <Switch
            items={[
              ["provider", "供應商"],
              ["model", "模型"],
            ]}
            selected={group}
            set={setGroup}
          />
        }
      >
        <div className="card mb-3 p-4">
          <div className="flex flex-wrap justify-between gap-2">
            <Switch
              items={options(["ok", "users", "requests", "tokens", "cost", "profit"])}
              selected={sort}
              set={(k) => {
                setSort(k);
                setView(k === "profit" ? "finance" : "volume");
              }}
            />
            <button className="btn btn-sm btn-ghost" disabled={!ranking.length} onClick={exportReport}>
              匯出排行 CSV
            </button>
          </div>
          {!internal && now && !earn && <p className="mt-3 text-sm text-mut">本期沒有正貢獻的{group === "model" ? "模型" : "供應商"}。</p>}
          <div className="my-4 grid gap-3 text-sm md:grid-cols-3">
            {(
              [
                [hot, "完成最多", "ok"],
                [spend, "成本最高", "cost"],
                [earn, "正貢獻最高", "profit"],
              ] as const
            ).map(
              ([r, label, k]) =>
                r && (
                  <div className="min-w-0 border-l-2 border-acc pl-3" key={k}>
                    <span className="text-xs text-mut">
                      {label} · {show(value(r, k), k)}
                    </span>
                    <div className="break-all font-semibold">{title(r)}</div>
                  </div>
                ),
            )}
          </div>
          {ranking.slice(0, 5).map((r, i) => {
            const v = value(r, sort),
              last = value(old.get(JSON.stringify([r.provider, r.model])), sort);
            return (
              <div key={title(r)} className="my-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-sm md:grid-cols-[minmax(0,2fr)_3fr_1fr_1fr]">
                <Link className="break-all" href={link(r.model ? { model: r.model } : { provider: r.provider! })}>
                  {i + 1}　{title(r)}
                </Link>
                <div className="hidden h-2 rounded-full bg-mutb md:block">
                  <div className={"h-full rounded-full " + (v < 0 ? "bg-bad" : "bg-acc")} style={{ width: (100 * Math.abs(v)) / maxRank + "%" }} />
                </div>
                <span className="text-right tabular-nums">{show(v, sort)}</span>
                <span className="col-span-2 text-right text-xs text-mut md:col-span-1">
                  {sort !== "profit" && pct(v, value(now, sort)) + " · "}
                  {sort === "profit" ? money(v - last) : change(v, last)}
                </span>
              </div>
            );
          })}
          <p className="text-xs text-mut">
            依{fields[sort]}排序 · {sort === "profit" ? "金額與較前期差額" : "占總量比例與前期變化"}
            。活躍使用者為至少一次完成請求的帳號，跨模型會重複。完成含結束異常。
          </p>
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
            <Link key="name" className="break-all" href={link(r.model ? { model: r.model } : { provider: r.provider! })}>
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
      </Section>
    </>
  );
}

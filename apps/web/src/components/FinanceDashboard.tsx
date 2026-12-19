"use client";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { dollars, money, sign, initialPlan, overview, simulate, quadrant, groups, type FinanceData, type Scenario, type ModelResult } from "./finance-data";
import { value } from "./performance-data";
import { num } from "./ui";

const tabs = ["經營損益", "模型效益", "定價試算", "成本設定"];
const panel = "card flex min-w-0 flex-col gap-3 p-3.5 md:p-5";
const pair = "grid min-w-0 gap-3 md:grid-cols-2";
const row = "flex flex-wrap items-center justify-between gap-2";
const muted = "text-xs text-mut";
const action = "btn btn-sm btn-ghost";
const pct = (v: number) => v.toFixed(1) + "%";
function Choice({ labels, active, onChange }: { labels: string[]; active: number; onChange: (i: number) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {labels.map((l, i) => (
        <button key={l} type="button" aria-pressed={active === i} className={active === i ? "btn btn-sm" : action} onClick={() => onChange(i)}>
          {l}
        </button>
      ))}
    </div>
  );
}
function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={row + " border-b border-line py-2 text-sm last:border-0"}>
      <span className="text-mut">{label}</span>
      <b className="break-all font-medium tabular-nums">{children}</b>
    </div>
  );
}
function Jump({ title, hint, go }: { title: string; hint: string; go: () => void }) {
  return (
    <button className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left hover:bg-accb" onClick={go}>
      <span className="min-w-0 [overflow-wrap:anywhere] text-sm font-semibold">
        {title}
        <span className={"mt-1 block font-normal " + muted}>{hint}</span>
      </span>
      <span className="text-acc">›</span>
    </button>
  );
}
function Amount({ amount }: { amount: number }) {
  return <span className={sign(amount)}>{money(amount)}</span>;
}

export function FinanceDashboard({ data: d, history, settings }: { data: FinanceData; history: ReactNode; settings: ReactNode }) {
  const [tab, setTab] = useState(0),
    [forecast, setForecast] = useState(false),
    [matrix, setMatrix] = useState(false);
  const [id, setId] = useState(""),
    [page, setPage] = useState(0);
  const [plan, setPlan] = useState(() => initialPlan(d)),
    [saved, save] = useState<Scenario | null>(null);
  const [message, setMessage] = useState("");
  const r = d.row,
    top = d.models[0],
    selected = d.models.find((m) => m.model === id);
  const cost = dollars(r.upstreamMicro),
    share = (m: ModelResult) => (cost ? pct((dollars(m.cost) * 100) / cost) : "—");
  const o = overview(d, forecast);
  const navigation = useRef<HTMLElement>(null);
  const showStart = () => {
    const nav = navigation.current;
    if (nav && nav.getBoundingClientRect().top < 0) nav.scrollIntoView({ block: "start" });
  };
  const open = (i: number) => {
    showStart();
    setTab(i);
    setId("");
    setMessage("");
  };
  const inspect = (m: ModelResult) => {
    showStart();
    setTab(1);
    setId(m.model);
  };
  const trial = (changes: Partial<Scenario>) => {
    setPlan({ ...initialPlan(d), ...changes });
    open(2);
  };
  const actual = simulate(d, initialPlan(d)),
    projected = simulate(d, plan);
  const summary = (
    <div className="rounded-xl bg-accb p-3" aria-live="polite">
      <small>試算後全站損益</small>
      <div className={row}>
        <b className="text-2xl">
          <Amount amount={projected.result} />
        </b>
        <span>
          較目前 {projected.result > actual.result ? "+" : ""}
          <Amount amount={projected.result - actual.result} />
        </span>
      </div>
    </div>
  );
  const compare = [
    ["手續費", "fee"],
    ["現金月費", "plans"],
    ["加價收入", "markup"],
    ["換匯成本", "fx"],
    ["優惠補貼", "subsidy"],
    ["內部成本", "internal"],
    ["固定成本", "fixed"],
    ["估算損益", "result"],
  ] as const;
  const update = (changes: Partial<Scenario>) => {
    setMessage("");
    setPlan({ ...plan, ...changes });
  };
  const slider = (key: "price" | "extra" | "markup" | "fee", label: string, max: number, step: number, unit: string) => (
    <label className="block text-sm">
      <span className={row}>
        <span>{label}</span>
        <b className="text-acc">
          {plan[key]}
          {unit}
        </b>
      </span>
      <input
        aria-label={label}
        type="range"
        className="block h-9 w-full accent-[var(--acc)]"
        min={0}
        max={max}
        step={step}
        value={plan[key]}
        onChange={(e) => update({ [key]: e.target.valueAsNumber })}
      />
    </label>
  );
  const first = page * 6;
  const gapOptions = [
    o.deposits !== null ? "額外入金 " + money(o.deposits) : "",
    o.subscriptions !== null ? "新增 " + num(o.subscriptions) + " 筆 " + money(d.price) + " 月費" : "",
  ].filter(Boolean);
  return (
    <div className="flex min-w-0 flex-col gap-3 [&_h2]:text-base [&_h2]:font-semibold">
      <header className={row}>
        <h1 className="text-xl font-bold md:text-[22px]">成本與收入</h1>
        <span className={muted}>
          {r.month.replace("-", "/")}/01 – {d.day} 日 · 台北時間 · USD
        </span>
      </header>
      <nav ref={navigation} aria-label="財務分析" className="flex border-b border-line sm:gap-6">
        {tabs.map((t, i) => (
          <button
            key={t}
            aria-pressed={tab === i}
            className={
              "min-h-11 flex-1 border-b-[3px] px-1 text-sm font-semibold sm:flex-none " +
              (tab === i ? "border-acc text-acc" : "border-transparent text-mut hover:text-ink")
            }
            onClick={() => open(i)}
          >
            <span className="sm:hidden">{["損益", "模型", "試算", "設定"][i]}</span>
            <span className="hidden sm:inline">{t}</span>
          </button>
        ))}
      </nav>
      {tab === 0 && (
        <>
          <div className={row}>
            <Choice labels={["本月至今", "月底預估"]} active={+forecast} onChange={(i) => setForecast(!!i)} />
            <small className={muted}>{forecast ? "含今日共 " + d.day + " 天日均外推 " + d.days + " 天" : "固定成本以整月計"}</small>
          </div>
          <div className="card grid grid-cols-2 gap-y-3 py-3 md:grid-cols-4" aria-live="polite">
            {[
              ["估算損益", o.result, "已扣內部成本"],
              ["平臺收入", o.income, "手續費及現金月費"],
              ["營運貢獻", o.contribution, "扣除變動成本後"],
              ["固定成本", o.fixed, d.initial ? "初始估算 · 待核實" : "每月硬體估算"],
            ].map(([label, n, hint], i) => (
              <div key={label} className="min-w-0 border-line px-3 even:border-l md:border-l md:px-5 md:first:border-0">
                <div className="text-sm text-mut">{label}</div>
                <div className={"my-1 break-all text-xl font-semibold tabular-nums lg:text-[26px] " + (i % 2 === 0 ? sign(Number(n)) : "")}>
                  {money(Number(n))}
                </div>
                <div className={muted}>{hint}</div>
              </div>
            ))}
          </div>
          <div className={pair}>
            <section className={panel}>
              <div className={row}>
                <h2>損益平衡</h2>
                <span className="rounded-md bg-accb px-2 py-1 text-xs text-acc">{o.gap ? "尚未達標" : o.fixed ? "已達標" : "未計固定成本"}</span>
              </div>
              <div className="my-auto flex flex-wrap items-center gap-4 md:gap-6">
                <div
                  className="size-28 rounded-full p-2.5 lg:size-32"
                  style={{ background: "conic-gradient(var(--acc) " + Math.max(0, Math.min(o.coverage ?? 0, 100)) + "%, var(--accb) 0)" }}
                >
                  <div className="grid h-full place-content-center rounded-full bg-card text-center">
                    <b className="text-lg">{o.coverage === null ? "—" : o.coverage > 999 ? ">999%" : o.coverage < -999 ? "<−999%" : pct(o.coverage)}</b>
                    <span className={muted}>成本覆蓋率</span>
                  </div>
                </div>
                <div className="min-w-0 flex-1">
                  <span className={muted}>{o.gap ? "尚需增加貢獻" : "剩餘貢獻"}</span>
                  <div className="break-all text-xl font-bold md:text-2xl">{money(Math.abs(o.result))}</div>
                  <span className={muted}>固定成本 {money(o.fixed)}</span>
                </div>
              </div>
              <div className="rounded-xl bg-accb p-3 text-sm">
                {o.gap ? gapOptions.join(" 或 ") || "目前費率無法補足缺口" : o.fixed ? "營運貢獻已覆蓋固定成本" : "本月未計固定成本，請核對成本設定"}
                <div className={muted}>假設以現金支付，用量及其他成本不變</div>
              </div>
              <button className="btn" onClick={() => trial({})}>
                試算定價方案 →
              </button>
            </section>
            <section className={panel}>
              <h2>優先檢視</h2>
              <div className="divide-y divide-line">
                {r.diffMicro !== 0n && (
                  <p role="alert" className="py-2 text-bad">
                    本月扣款差異 {money(dollars(r.diffMicro))}，請先對帳。
                  </p>
                )}
                <Jump
                  title={o.income ? "每月固定成本 " + money(o.fixed) : "尚無平臺收入"}
                  hint={d.initial ? "核對硬體成本初始估算" : "查看硬體與換匯設定"}
                  go={() => open(3)}
                />
                {top && cost > 0 ? (
                  <Jump title={top.model + " 占成本 " + share(top)} hint="本月實績 · 查看付費依賴與下架影響" go={() => inspect(top)} />
                ) : (
                  <Jump title="本月未發生使用者上游成本" hint="查看模型使用情形" go={() => open(1)} />
                )}
                <Jump
                  title={r.planCashMicro ? "本月現金月費 " + money(dollars(r.planCashMicro)) : "尚無現金月費收入"}
                  hint="以本月至今的缺口試算新增訂閱"
                  go={() => trial({ extra: Math.min(1000, overview(d).subscriptions ?? 0) })}
                />
              </div>
              <details className="mt-auto text-sm">
                <summary className="cursor-pointer text-acc">查看{forecast ? "預估" : "本月"}損益拆解</summary>
                {compare
                  .slice(0, -1)
                  .filter(([, k]) => k !== "markup")
                  .map(([label, k]) => (
                    <Item key={k} label={label}>
                      {money(actual[k] * (k === "fixed" ? 1 : o.scale))}
                    </Item>
                  ))}
                <p className={muted}>用量按上游原價扣款。營運貢獻已扣除換匯、優惠補貼及內部成本。</p>
              </details>
            </section>
          </div>
          {history}
        </>
      )}
      {tab === 1 &&
        (selected ? (
          <ModelDetail
            model={selected}
            models={d.models}
            share={share(selected)}
            back={() => setId("")}
            trial={() => trial({ model: selected.model, markup: 10 })}
          />
        ) : (
          <>
            <div className={row}>
              <h2>模型效益</h2>
              <Choice labels={["成本清單", "決策矩陣"]} active={+matrix} onChange={(i) => setMatrix(!!i)} />
            </div>
            {!d.models.length ? (
              <p className={panel}>尚無模型或請求。</p>
            ) : matrix ? (
              <section className={panel}>
                <div className={row}>
                  <b>估算貢獻 ↑</b>
                  <small className={muted}>付費帳號 →　以 3 個帳號及 $0 貢獻為分界</small>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {[1, 0, 3, 2, 4, 5].map((i) => {
                    const list = d.models.filter((m) => quadrant(m) === i);
                    if (i >= 4 && !list.length) return null;
                    return (
                      <div key={i} className={"min-w-0 rounded-xl p-2 sm:p-3 " + (i === 0 ? "bg-accb" : "bg-mutb")}>
                        <h3 className="mb-2 text-sm font-semibold">
                          {i < 4 ? (i % 2 ? "低需求 · " : "高需求 · ") : ""}
                          {groups[i]} ({list.length})
                        </h3>
                        <div className="grid gap-1.5">
                          {list.map((m) => (
                            <button
                              className="flex min-h-11 flex-wrap items-center justify-between gap-1 rounded-lg bg-card p-2 text-left text-xs hover:text-acc sm:text-sm"
                              key={m.model}
                              onClick={() => inspect(m)}
                            >
                              <span className="break-all">{m.model}</span>
                              {m.ok ? <Amount amount={dollars(value(m, "profit"))} /> : <span>無完成請求</span>}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className={muted}>依本月完成並使用現金額度的帳號數分組。分攤收入只供比較，未含固定成本與未分攤收入。請搭配樣本量判讀。</p>
              </section>
            ) : (
              <section className={panel}>
                <div className={row}>
                  <h2>本月上游成本　{money(cost)}</h2>
                  <small className={muted}>含已開放但無用量的模型 · 點選查看影響</small>
                </div>
                <div className="divide-y divide-line">
                  <div className="hidden grid-cols-[2fr_1fr_1fr_1fr_1fr_12px] gap-3 pb-2 text-right text-xs text-mut md:grid">
                    <span className="text-left">模型</span>
                    <span>成本</span>
                    <span>成本占比</span>
                    <span>每千次成本</span>
                    <span>估算貢獻</span>
                  </div>
                  {d.models.slice(first, first + 6).map((m) => (
                    <button
                      key={m.model}
                      onClick={() => inspect(m)}
                      className="grid w-full grid-cols-[minmax(0,1fr)_auto_12px] items-center gap-x-2 gap-y-1 py-3 text-right text-sm tabular-nums hover:bg-accb md:grid-cols-[2fr_1fr_1fr_1fr_1fr_12px] md:gap-3"
                    >
                      <span className="break-all text-left font-medium">
                        {m.model}
                        <span className={"block " + muted}>
                          {m.available ? "開放" : "目前未開放"} · {num(m.ok)} 次完成
                        </span>
                      </span>
                      <span>{money(dollars(m.cost))}</span>
                      <span className="col-start-1 row-start-2 text-left text-xs md:col-auto md:row-auto md:text-right">
                        {share(m)}
                        <span className="mt-1 block h-1.5 rounded bg-mutb">
                          <span className="block h-full rounded bg-acc" style={{ width: cost ? Math.min(100, (dollars(m.cost) * 100) / cost) + "%" : "0%" }} />
                        </span>
                      </span>
                      <span className="hidden md:block">{m.settled ? money((dollars(m.cost) * 1000) / m.settled) : "—"}</span>
                      <span className="text-xs md:text-sm">
                        <span className="md:hidden">貢獻 </span>
                        {m.ok ? <Amount amount={dollars(value(m, "profit"))} /> : "—"}
                      </span>
                      <span className="col-start-3 row-start-1 text-acc md:col-auto md:row-auto">›</span>
                    </button>
                  ))}
                </div>
                {d.models.length > 6 && (
                  <div className={row}>
                    <button className={action} disabled={!page} onClick={() => setPage(page - 1)}>
                      上一頁
                    </button>
                    <small>
                      {page + 1} / {Math.ceil(d.models.length / 6)}
                    </small>
                    <button className={action} disabled={first + 6 >= d.models.length} onClick={() => setPage(page + 1)}>
                      下一頁
                    </button>
                  </div>
                )}
                <p className={muted}>每千次成本含失敗與中斷請求，不含進行中請求。貢獻依帳號當月現金用量分攤，未扣固定成本。</p>
              </section>
            )}
          </>
        ))}
      {tab === 2 && (
        <>
          <div className={row}>
            <h2>本月定價試算</h2>
            <button className={action} onClick={() => update(initialPlan(d))}>
              恢復原價
            </button>
          </div>
          <div className={pair}>
            <section className={panel}>
              <div className="sticky top-0 z-[1] bg-card py-1 md:hidden">{summary}</div>
              <div className={row}>
                <h2>調整條件</h2>
                <small className={muted}>僅供試算，不會變更售價</small>
              </div>
              <div>
                {slider("fee", "全站入金手續費", 15, 0.5, "%")}
                {slider("price", "新增訂閱月費", Math.max(60, d.price), 0.01, " USD")}
                {slider("extra", "新增現金月費", Math.max(20, Math.min(1000, overview(d).subscriptions ?? 0), saved?.extra ?? 0), 1, " 筆")}
                <label className={row + " text-sm"}>
                  用量範圍
                  <select className="input max-w-full md:max-w-[70%]" value={plan.model} onChange={(e) => update({ model: e.target.value })}>
                    <option value="">全部模型</option>
                    {d.models.map((m) => (
                      <option key={m.model} value={m.model}>
                        {m.model}
                      </option>
                    ))}
                  </select>
                </label>
                {slider("markup", "模型加價率（模擬）", 100, 1, "%")}
                <div className="mb-1 text-sm">所選模型需求變化</div>
                <Choice
                  labels={["保守 −20%", "持平", "樂觀 +10%"]}
                  active={[-20, 0, 10].indexOf(plan.demand)}
                  onChange={(i) => update({ demand: [-20, 0, 10][i]! })}
                />
              </div>
              <p className={muted}>
                固定本月入金 {money(dollars(r.grossMicro))}。加價只計現金用量，需求按比例影響加價、補貼及上游換匯。月費只計新增筆數，未計新增服務成本。
              </p>
            </section>
            <section className={panel}>
              <h2>試算結果 · 不變更正式價格</h2>
              <div className="hidden md:block">{summary}</div>
              <div className="grid grid-cols-[.9fr_1fr_1fr] gap-x-1 gap-y-3 break-all text-right text-xs tabular-nums sm:text-sm">
                <span className="text-left">項目</span>
                <span>目前</span>
                <span>試算後</span>
                {compare.map(([l, k]) => (
                  <div className="contents" key={k}>
                    <span className="text-left">{l}</span>
                    <span>{money(actual[k])}</span>
                    <b>{money(projected[k])}</b>
                  </div>
                ))}
              </div>
              <div className={row + " mt-auto"}>
                {saved && (
                  <button className={action} onClick={() => update(saved)}>
                    載入暫存
                  </button>
                )}
                <button
                  className="btn"
                  onClick={() => {
                    save(plan);
                    setMessage("已暫存於本頁，重新整理後清除。");
                  }}
                >
                  暫存方案
                </button>
              </div>
              <span className={muted} role="status">
                {message}
              </span>
            </section>
          </div>
        </>
      )}
      <div hidden={tab !== 3}>{settings}</div>
    </div>
  );
}

function ModelDetail({
  model: m,
  models,
  share,
  back,
  trial,
}: {
  model: ModelResult;
  models: ModelResult[];
  share: string;
  back: () => void;
  trial: () => void;
}) {
  const alternatives = models.filter((a) => a.available && a.provider === m.provider && a.model !== m.model && a.ok > 0).slice(0, 3);
  return (
    <>
      <div className={row}>
        <button className={action} onClick={back}>
          ‹ 返回模型效益
        </button>
        <span className="break-all font-semibold">{m.model}</span>
        <button className="btn btn-sm" onClick={trial}>
          試算此模型加價 →
        </button>
      </div>
      <div className={pair}>
        <section className={panel}>
          <h2>本月效益</h2>
          <div>
            <Item label="上游成本 / 占比">
              {money(dollars(m.cost))} / {share}
            </Item>
            <Item label="每千次已結算請求成本">{m.settled ? money((dollars(m.cost) * 1000) / m.settled) : "—"}</Item>
            <Item label="每千次完成成本">{m.ok ? money((dollars(m.cost) * 1000) / m.ok) : "—"}</Item>
            <Item label="分攤手續費 / 月費">
              {money(dollars(m.fee))} / {money(dollars(m.plan))}
            </Item>
            <Item label="補貼 / 換匯">
              {money(dollars(m.points))} / {money(dollars(m.fx))}
            </Item>
            <Item label="估算貢獻">
              <Amount amount={dollars(value(m, "profit"))} />
            </Item>
          </div>
          <p className={muted}>依帳號當月現金用量占比分攤。手續費分母取入金淨額與現金用量較高者，未分攤收入及固定成本不列入。</p>
        </section>
        <section className={panel}>
          <h2>下架影響 · {m.available ? "已開放" : "目前未開放"}</h2>
          <div>
            <Item label="活躍帳號 / 只使用此模型">
              {num(m.users)} / {num(m.exclusive)}
            </Item>
            <Item label="使用現金額度的帳號">{num(m.paid)}</Item>
            <Item label="完成 / 已結算">
              {num(m.ok)} / {num(m.settled)}
            </Item>
            <Item label="完成率 / P95 延遲">
              {m.settled ? pct((m.ok * 100) / m.settled) : "—"} / {m.p95 === null ? "—" : num(m.p95) + " ms"}
            </Item>
          </div>
          <div className="rounded-lg bg-accb p-3 text-sm">
            <b>{groups[quadrant(m)]}</b> ·{" "}
            {m.exclusive ? "先確認專屬使用者的遷移方案。" : m.ok ? "下架前需核對相容性與可節省的固定費。" : "沒有完成請求，請核對開放狀態及錯誤紀錄。"}
          </div>
          <p className={muted + " break-all"}>同供應商有完成紀錄的候選（相容性待驗證）　{alternatives.map((a) => a.model).join("、") || "無"}</p>
          <div className={row + " mt-auto text-sm"}>
            <Link href={"/admin/usage?range=month&provider=" + encodeURIComponent(m.provider) + "&model=" + encodeURIComponent(m.model)}>查看用量 →</Link>
            <Link href={"/admin/providers?provider=" + encodeURIComponent(m.provider)}>管理供應商 →</Link>
          </div>
        </section>
      </div>
    </>
  );
}

import { getPlanFeeMicro, getSubscription, isActive } from "@aihub/db";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { KnowledgeToggle, PlanButtons } from "@/components/PlanActions";
import { Chip, PageHeader, Section, usd } from "@/components/ui";
import { fmtDate } from "@/server/cluster";
import { db } from "@/server/db";
import { getSession } from "@/server/session";

export const metadata: Metadata = { title: "方案" };

export default async function Plan() {
  const s = await getSession();
  if (!s) redirect("/");
  const [sub, fee] = await Promise.all([getSubscription(db(), s.account), getPlanFeeMicro(db())]);
  const active = isActive(sub);
  const state = !active ? "none" : sub!.cancelledAt ? "cancelled" : "active";
  const feeText = usd(fee, 2);

  return (
    <>
      <PageHeader title="方案與加值服務" sub="模型呼叫一律按量計費。訂閱月費方案後，可以使用加值服務，每一項都由你決定是否開啟。" />
      <div className="flex flex-col gap-[18px]">
        {sub?.pastDueAt && !active && (
          <p role="alert" className="note m-0 bg-warnb">
            {fmtDate(sub.periodEnd)} 續扣月費時可用額度不足，加值服務已暫停，已保存的資料仍在。補足額度後會在幾分鐘內自動續扣並恢復；也可以直接按「訂閱月費方案」。
          </p>
        )}
        <div className="flex flex-wrap gap-4">
          <div className="card min-w-0 flex-[1_1_320px] p-5">
            <div className="flex items-center justify-between gap-2.5">
              <h2 className="m-0 text-[17px] font-[650]">基本</h2>
              <Chip>所有帳號</Chip>
            </div>
            <p className="mb-0 mt-2.5 text-[22px] font-[650]">不收月費</p>
            <ul className="mb-0 mt-3 flex list-disc flex-col gap-1.5 pl-5 text-mut">
              <li>所有模型，照上游原價按量計費。</li>
              <li>API 金鑰、用量紀錄、優惠券。</li>
              <li>不保存你的請求與回應內容。</li>
            </ul>
          </div>
          <div className={`card min-w-0 flex-[1_1_320px] p-5 ${active ? "border-btn" : ""}`}>
            <div className="flex items-center justify-between gap-2.5">
              <h2 className="m-0 text-[17px] font-[650]">月費方案</h2>
              {state === "active" ? <Chip kind="ok">訂閱中</Chip> : state === "cancelled" ? <Chip kind="warn">已取消，{fmtDate(sub!.periodEnd)} 到期</Chip> : <Chip>未訂閱</Chip>}
            </div>
            <p className="mb-0 mt-2.5 text-[22px] font-[650]">每月 {feeText}</p>
            <ul className="mb-0 mt-3 flex list-disc flex-col gap-1.5 pl-5 text-mut">
              <li>包含基本的所有內容。</li>
              <li>可以使用加值服務，每一項自行決定是否開啟。</li>
              <li>月費從可用額度扣除（可用優惠點數支付），每 30 天一次。{state === "active" && `下次扣款 ${fmtDate(sub!.periodEnd)}。`}</li>
            </ul>
            <PlanButtons state={state} fee={feeText} />
          </div>
        </div>

        <Section title="加值服務" right={<span className="text-xs text-mut">需要月費方案；預設都是關閉</span>}>
          <div className="card flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="min-w-0 flex-[1_1_420px]">
              <h3 className="m-0 text-[15px] font-[650]">知識經驗</h3>
              <p className="m-0 mt-1 text-mut">
                每次成功的呼叫都整理成一筆可用於訓練的知識經驗，累積成屬於你的資料，隨時可以下載或刪除。<Link href="/knowledge">查看與下載</Link>
              </p>
            </div>
            <KnowledgeToggle enabled={Boolean(active && sub?.knowledgeEnabled)} allowed={active} />
          </div>
        </Section>

        <div className="card p-5">
          <h2 className="m-0 mb-2 text-[15px] font-[650]">訂閱與取消</h2>
          <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-mut">
            <li>訂閱時從可用額度扣除第一個月的月費，之後每 30 天扣一次。優惠點數會先用於月費。月費與模型用量分開計算。</li>
            <li>扣款時額度不足，加值服務會暫停；已保存的資料保留，30 天內補足額度會自動續扣並恢復。</li>
            <li>可以隨時取消。取消後用到當期結束，不再扣款，已扣的月費不退還。</li>
            <li>方案到期或取消後，加值服務停止運作；已保存的知識經驗仍可下載與刪除，保留 1 年後自動刪除。</li>
            <li>知識經驗只給你自己使用，AIHub 不會拿來訓練、分析或提供給任何人。</li>
          </ul>
        </div>
      </div>
    </>
  );
}

#!/usr/bin/env python3
"""產生 README 用的示意圖（SVG）。修改後執行：python3 docs/images/src/build.py

圖中實線方塊是已實作的部分，虛線方塊是規劃中的設計。
只用 <rect>、<path>、<text>，不用 foreignObject，GitHub 上以 <img> 顯示時文字才會正常出現。
"""
import pathlib
import unicodedata
from xml.sax.saxutils import escape

OUT = pathlib.Path(__file__).resolve().parent.parent
FONT = "-apple-system, 'Segoe UI', 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', sans-serif"
MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
INK, MUTED, LINE, ACCENT = "#1f2933", "#52606d", "#9aa5b1", "#0f8a8a"
FILLS = {
    "solid": ("#f5f7fa", "#7b8794", ""),
    "accent": ("#e3f4f4", ACCENT, ""),
    "money": ("#fff6e0", "#c08a1e", ""),
    "planned": ("#ffffff", "#7b8794", ' stroke-dasharray="6 4"'),
    "stop": ("#fdecec", "#c0392b", ""),
}


def width_of(s: str, size: float) -> float:
    """粗估文字寬度：全形字約等於字級，半形約 0.56 倍"""
    return sum(size if unicodedata.east_asian_width(c) in "WF" else size * 0.56 for c in s)


class Svg:
    def __init__(self, name: str, w: int, h: int, title: str):
        self.name, self.w, self.h, self.title = name, w, h, title
        self.parts: list[str] = []

    def text(self, x, y, s, size=13, anchor="middle", weight="400", fill=INK, mono=False):
        fam = MONO if mono else FONT
        self.parts.append(f'<text x="{x}" y="{y}" font-family="{fam}" font-size="{size}" font-weight="{weight}" fill="{fill}" text-anchor="{anchor}">{escape(s)}</text>')

    def box(self, x, y, w, h, title, lines=(), kind="solid", mono_lines=False):
        fill, stroke, dash = FILLS[kind]
        self.parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="{fill}" stroke="{stroke}" stroke-width="1.5"{dash}/>')
        n = len(lines)
        block = 16 + n * 17
        ty = y + (h - block) / 2 + 14
        self.text(x + w / 2, ty, title, 14.5, weight="600")
        for i, ln in enumerate(lines):
            size = 11.5 if mono_lines else 12
            if width_of(ln, size) > w - 10:
                print(f"  ! {self.name}: text too wide for box ({w}px): {ln}")
            self.text(x + w / 2, ty + 19 + i * 17, ln, size, fill=MUTED, mono=mono_lines)
        if width_of(title, 14.5) > w - 10:
            print(f"  ! {self.name}: title too wide for box ({w}px): {title}")

    def container(self, x, y, w, h, label):
        self.parts.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="#ffffff" stroke="{ACCENT}" stroke-width="1.5"/>')
        self.text(x + 14, y + 22, label, 13, anchor="start", weight="600", fill=ACCENT)

    def arrow(self, pts, label=None, dashed=False, label_at=None, label_anchor="middle", color=LINE):
        d = "M" + " L".join(f"{x},{y}" for x, y in pts)
        dash = ' stroke-dasharray="5 4"' if dashed else ""
        self.parts.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="1.6"{dash} marker-end="url(#arrow)"/>')
        if label:
            if label_at is None:
                (x1, y1), (x2, y2) = pts[0], pts[1]
                label_at = ((x1 + x2) / 2, (y1 + y2) / 2 - 6)
            lx, ly = label_at
            wd = width_of(label, 11.5) + 8
            bx = lx - wd / 2 if label_anchor == "middle" else (lx - 4 if label_anchor == "start" else lx - wd + 4)
            self.parts.append(f'<rect x="{bx}" y="{ly - 12}" width="{wd}" height="16" fill="#ffffff"/>')
            self.text(lx, ly, label, 11.5, anchor=label_anchor, fill=MUTED)

    def line(self, x1, y1, x2, y2, color=LINE, dashed=False, width=1.5):
        dash = ' stroke-dasharray="5 4"' if dashed else ""
        self.parts.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{width}"{dash}/>')

    def raw(self, s):
        self.parts.append(s)

    def legend(self, y, planned_only=False):
        x = 20
        if not planned_only:
            self.raw(f'<rect x="{x}" y="{y - 11}" width="22" height="14" rx="3" fill="#f5f7fa" stroke="#7b8794" stroke-width="1.5"/>')
            self.text(x + 30, y, "已實作", 12, anchor="start", fill=MUTED)
            x += 100
        self.raw(f'<rect x="{x}" y="{y - 11}" width="22" height="14" rx="3" fill="#ffffff" stroke="#7b8794" stroke-width="1.5" stroke-dasharray="6 4"/>')
        self.text(x + 30, y, "規劃中，尚未實作", 12, anchor="start", fill=MUTED)

    def save(self):
        body = "\n".join(self.parts)
        svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" role="img" aria-label="{escape(self.title)}">
<title>{escape(self.title)}</title>
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{LINE}"/></marker></defs>
<rect width="{self.w}" height="{self.h}" rx="10" fill="#ffffff"/>
{body}
</svg>
'''
        (OUT / f"{self.name}.svg").write_text(svg, encoding="utf-8")
        print(f"wrote {self.name}.svg")


# ───────────────────────── 1. 系統架構 ─────────────────────────
def architecture():
    s = Svg("architecture", 960, 610, "AIHub 系統架構")
    s.box(20, 56, 170, 66, "你的程式", ["OpenAI SDK", "Anthropic SDK、curl"])
    s.box(20, 134, 170, 52, "瀏覽器", ["主控台"])
    s.box(20, 330, 170, 76, "CAFECA", ["以 Passkey 簽署", "Boltchain 上的身分"])

    s.container(230, 30, 480, 396, "AIHub（部署於 Caloud）")
    s.box(250, 66, 200, 104, "web", ["主控台、登入、金鑰管理", "把 /v1/* 轉發到 gateway"])
    s.box(490, 66, 200, 104, "gateway", ["驗證金鑰、預扣與結算", "轉換格式、串流轉發"])
    s.box(250, 188, 200, 58, "工作區服務", ["記憶、知識庫、工具、技能"], "planned")
    s.box(490, 188, 200, 58, "模型路由", ["未指定模型時代為選擇"], "planned")
    s.box(250, 264, 200, 62, "PostgreSQL", ["帳本、用量、金鑰、入金"])
    s.box(490, 264, 200, 62, "Redis", ["速率限制"], "planned")
    s.box(250, 348, 440, 58, "chain-worker", ["建立入金位址、歸集、依鏈上事件入帳"])

    s.box(760, 66, 180, 76, "Anthropic", ["Claude 模型"], "accent")
    s.box(760, 188, 180, 58, "OpenAI、Google", ["其他上游"], "planned")

    s.box(20, 490, 170, 76, "你的錢包", ["Solana 上的 USDC"], "money")
    s.box(340, 490, 260, 76, "Solana：aihub-deposit 程式", ["每人專屬入金位址", "歸集目的地固定為金庫"], "money")
    s.box(760, 490, 180, 76, "金庫錢包", ["多簽保管"], "money")

    s.arrow([(190, 90), (250, 90)], "API 金鑰", label_at=(220, 82))
    s.arrow([(190, 152), (250, 152)], "登入", label_at=(220, 144))
    s.arrow([(105, 186), (105, 330)], "簽署", label_at=(105, 262))
    s.arrow([(250, 166), (190, 336)], "驗證簽章", label_at=(222, 250))
    s.arrow([(450, 104), (490, 104)])
    s.arrow([(690, 104), (760, 104)], "上游金鑰", label_at=(725, 96))
    s.arrow([(690, 140), (760, 206)], dashed=True)
    s.arrow([(470, 406), (470, 490)], "歸集、讀事件", label_at=(470, 452))
    s.arrow([(190, 528), (340, 528)], "轉入 USDC", label_at=(265, 520))
    s.arrow([(600, 528), (760, 528)], "歸集", label_at=(680, 520))
    s.legend(594)
    s.save()


# ───────────────────────── 2. 呼叫流程 ─────────────────────────
def call_flow():
    s = Svg("call-flow", 960, 470, "一次 API 呼叫的流程：指定模型與不指定模型")
    s.box(20, 50, 190, 84, "送出請求", ["Authorization: Bearer", "sk-aihub-…"], mono_lines=True)
    s.box(250, 50, 170, 84, "驗證金鑰", ["找出帳號與工作區"])
    s.box(460, 50, 150, 84, "有指定模型？", ["看 model 欄位"], "accent")
    s.box(670, 20, 270, 70, "有：直接使用", ['model: "anthropic/claude-sonnet-5-5"'], mono_lines=True)
    s.box(670, 106, 270, 70, "沒有：自動選擇", ['model: "auto"，依偏好與請求特徵'], "planned")

    s.arrow([(210, 92), (250, 92)])
    s.arrow([(420, 92), (460, 92)])
    s.arrow([(610, 78), (670, 58)])
    s.arrow([(610, 106), (670, 138)], dashed=True)
    # 兩條路匯流後回到左邊，接第二列
    s.raw(f'<path d="M940,55 L952,55 L952,212 M940,141 L952,141" fill="none" stroke="{LINE}" stroke-width="1.6"/>')
    s.arrow([(952, 212), (115, 212), (115, 250)])

    s.box(20, 250, 190, 84, "組裝上下文", ["加入工作區的記憶、", "知識庫、技能、工具"], "planned")
    s.box(250, 250, 200, 84, "預扣額度", ["以成本上限檢查剩餘額度", "並暫時保留"])
    s.box(490, 250, 200, 84, "呼叫上游", ["以串流逐筆轉回"])
    s.box(730, 250, 210, 84, "結算並回應", ["依實際用量記帳", "回應標示實際使用的模型"])
    s.arrow([(210, 292), (250, 292)])
    s.arrow([(450, 292), (490, 292)])
    s.arrow([(690, 292), (730, 292)])

    s.box(250, 376, 200, 50, "額度不足", ["回 402，不呼叫上游"], "stop")
    s.box(490, 376, 200, 50, "上游錯誤", ["不收費，退回預扣"], "stop")
    s.arrow([(350, 334), (350, 376)])
    s.arrow([(590, 334), (590, 376)])
    s.legend(452)
    s.save()


# ───────────────────────── 3. 付費 ─────────────────────────
def payment_flow():
    s = Svg("payment-flow", 960, 300, "以 Solana 上的 USDC 付費的流程")
    xs = [10, 160, 310, 460, 610]
    boxes = [
        ("主控台", ["取得你專屬的", "入金位址"], "solid"),
        ("你的錢包", ["轉入 Solana", "上的 USDC"], "money"),
        ("入金位址", ["由你的身分衍生", "沒有私鑰"], "money"),
        ("歸集", ["全額轉到金庫錢包", "並發出鏈上事件"], "money"),
        ("chain-worker", ["交易最終確認後", "讀事件入帳"], "solid"),
    ]
    for x, (t, ls, k) in zip(xs, boxes):
        s.box(x, 50, 124, 90, t, ls, k)
    s.box(760, 50, 190, 90, "帳本", ["先繳清未付帳單", "餘額計入保證金"], "planned")
    for x in xs:
        s.arrow([(x + 124, 95), (x + 150, 95)])
    s.text(855, 162, "目前的實作：直接計入可用額度", 12, fill=MUTED)

    notes = ["只接受 Solana 上的 USDC；其他代幣在鏈上就會被拒絕", "任何人都能觸發歸集，但目的地只能是金庫錢包", "以（交易簽章, 事件位置）去重，重複處理不會重複入帳"]
    for i, n in enumerate(notes):
        s.raw(f'<circle cx="26" cy="{203 + i * 22}" r="2.5" fill="{MUTED}"/>')
        s.text(36, 207 + i * 22, n, 12.5, anchor="start", fill=MUTED)
    s.legend(284)
    s.save()


# ───────────────────────── 4. 計費週期 ─────────────────────────
def billing_cycle():
    s = Svg("billing-cycle", 960, 440, "每 30 日結算的計費週期")
    ax, x0, x1, x2, x3 = 250, 70, 500, 640, 900  # 軸的 y 與各時間點的 x
    cap = 120
    # 本期上限
    s.line(x0, cap, x1, cap, color="#c08a1e", dashed=True)
    s.text(x0, cap - 10, "本期上限", 12.5, anchor="start", weight="600", fill="#8a6412")
    s.text(x1, cap - 10, "用到上限即暫停，可提前繳費釋出額度", 12, anchor="end", fill=MUTED)
    # 用量累積（階梯狀上升）
    pts = [(x0, ax), (150, 232), (230, 214), (300, 190), (380, 168), (450, 150), (x1, 142)]
    area = "M" + " L".join(f"{x},{y}" for x, y in pts) + f" L{x1},{ax} Z"
    s.raw(f'<path d="{area}" fill="#e3f4f4"/>')
    s.raw(f'<path d="M{" L".join(f"{x},{y}" for x, y in pts)}" fill="none" stroke="{ACCENT}" stroke-width="2"/>')
    s.text(300, 228, "本期用量（上游原價）", 12.5, fill=ACCENT)
    # 等待繳費
    s.raw(f'<rect x="{x1}" y="{cap}" width="{x2 - x1}" height="{ax - cap}" fill="#fdecec"/>')
    s.text((x1 + x2) / 2, 180, "等待繳費", 13, weight="600", fill="#c0392b")
    s.text((x1 + x2) / 2, 199, "服務暫停", 12, fill="#c0392b")
    # 下一期
    pts2 = [(x2, ax), (720, 236), (800, 220), (x3, 200)]
    s.raw(f'<path d="M{" L".join(f"{x},{y}" for x, y in pts2)} L{x3},{ax} Z" fill="#e3f4f4"/>')
    s.raw(f'<path d="M{" L".join(f"{x},{y}" for x, y in pts2)}" fill="none" stroke="{ACCENT}" stroke-width="2"/>')
    s.line(x2, cap - 22, x3, cap - 22, color="#c08a1e", dashed=True)
    s.text(x3, cap - 32, "準時繳清：上限提高一級", 12.5, anchor="end", fill="#8a6412")
    # 時間軸
    s.arrow([(x0 - 20, ax), (x3 + 30, ax)], color=INK)
    for x, lab in [(x0, "第 0 日"), (x1, "第 30 日"), (x2, "繳清")]:
        s.line(x, ax - 6, x, ax + 6, color=INK)
        s.text(x, ax + 24, lab, 12.5, weight="600")
    s.text((x0 + x1) / 2, ax + 24, "第 N 期", 12.5, fill=MUTED)
    s.text((x2 + x3) / 2, ax + 24, "第 N+1 期", 12.5, fill=MUTED)
    # 下方說明
    s.box(340, 304, 270, 78, "出帳", ["帳單 = 本期用量 + 5% 手續費", "以 USDC 轉到你的入金位址繳清"], "planned")
    s.arrow([(x1, ax + 32), (x1, 304)])
    s.box(710, 304, 230, 78, "逾期未繳", ["從保證金扣抵並降一級", "補足保證金後恢復"], "planned")
    s.arrow([(610, 343), (710, 343)], "逾期 14 日", label_at=(660, 335))
    s.box(20, 304, 290, 78, "保證金", ["儲值的 USDC，最低 100", "每期上限取等級上限與保證金的較小者", "不會被用量消耗"], "planned")
    s.legend(422, planned_only=True)
    s.save()


# ───────────────────────── 5. 選擇模型 ─────────────────────────
def model_routing():
    s = Svg("model-routing", 960, 360, "未指定模型時如何選擇模型")
    s.box(20, 40, 250, 92, "偏好", ["省錢、均衡、品質", "金鑰可設預設值", "每次請求可覆寫"], "planned")
    s.box(20, 164, 250, 110, "請求特徵", ["輸入長度、是否帶圖片", "是否帶工具、要求的輸出長度", "是否要求深入推理", "只看形式，不讀內容"], "planned")
    s.arrow([(270, 86), (330, 132)], dashed=True)
    s.arrow([(270, 219), (330, 172)], dashed=True)
    s.box(330, 112, 150, 80, "路由規則", ["判定複雜度", "查表得出模型"], "planned")
    s.arrow([(480, 152), (530, 152)], dashed=True)

    # 對照表
    tx, ty, cw, ch = 530, 40, 100, 46
    cols = ["", "省錢", "均衡", "品質"]
    rows = [("簡單", ["Haiku", "Haiku", "Sonnet"]), ("一般", ["Haiku", "Sonnet", "Opus"]), ("複雜", ["Sonnet", "Opus", "Fable"])]
    s.raw(f'<rect x="{tx}" y="{ty}" width="{cw * 4}" height="{ch * 4}" rx="8" fill="#ffffff" stroke="#7b8794" stroke-width="1.5" stroke-dasharray="6 4"/>')
    for i in range(1, 4):
        s.line(tx + cw * i, ty, tx + cw * i, ty + ch * 4, color="#cbd2d9", width=1)
        s.line(tx, ty + ch * i, tx + cw * 4, ty + ch * i, color="#cbd2d9", width=1)
    for i, c in enumerate(cols):
        if c:
            s.text(tx + cw * i + cw / 2, ty + ch / 2 + 5, c, 13, weight="600")
    for r, (name, cells) in enumerate(rows, start=1):
        s.text(tx + cw / 2, ty + ch * r + ch / 2 + 5, name, 13, weight="600")
        for i, cell in enumerate(cells, start=1):
            s.text(tx + cw * i + cw / 2, ty + ch * r + ch / 2 + 5, cell, 13, fill=ACCENT)
    s.text(tx + cw / 2, ty + ch / 2 + 4, "複雜度＼偏好", 11.5, fill=MUTED)
    s.text(tx + cw * 2, ty + ch * 4 + 24, "回應會標示實際使用的模型，並依該模型的原價計費", 12.5, fill=MUTED)
    s.text(tx + cw * 2, ty + ch * 4 + 44, "所選模型暫時無法使用時，改用同一格的下一順位", 12.5, fill=MUTED)
    s.legend(340, planned_only=True)
    s.save()


# ───────────────────────── 6. 工作區：記憶、知識庫、技能、工具 ─────────────────────────
def workspace_context():
    s = Svg("workspace-context", 960, 500, "工作區如何把記憶、知識庫、技能與工具提供給模型")
    s.container(20, 20, 280, 372, "工作區")
    s.box(40, 56, 240, 68, "記憶", ["模型可讀寫的筆記檔（Markdown）", "跨對話保留"], "planned")
    s.box(40, 136, 240, 68, "知識庫", ["你上傳的文件", "切段並建立索引，供檢索"], "planned")
    s.box(40, 216, 240, 68, "技能", ["封裝好的作法與指示", "需要時才載入全文"], "planned")
    s.box(40, 296, 240, 76, "工具", ["你登記的 HTTP 端點", "遠端 MCP 伺服器", "呼叫端自己執行的工具"], "planned")

    s.box(360, 56, 250, 110, "組裝上下文", ["系統提示：記憶索引、技能清單", "工具清單：讀寫記憶、檢索知識庫、", "載入技能、你登記的工具", "不會把整個知識庫塞進提示"], "planned")
    s.arrow([(300, 110), (360, 110)], dashed=True)
    s.box(700, 56, 240, 110, "模型", ["依需要決定要不要", "讀記憶、查知識庫、", "載入技能或呼叫工具"], "accent")
    s.arrow([(610, 110), (700, 110)], dashed=True)

    s.box(700, 232, 240, 84, "模型提出工具呼叫", ["例如：檢索「退款政策」", "或：把這項偏好寫入記憶"], "planned")
    s.arrow([(820, 166), (820, 232)], dashed=True)
    s.box(360, 232, 250, 84, "AIHub 代為執行", ["讀寫記憶、檢索知識庫、載入技能", "呼叫你的端點或 MCP 伺服器"], "planned")
    s.arrow([(700, 274), (610, 274)], dashed=True)
    s.arrow([(300, 274), (360, 274)], dashed=True)
    s.arrow([(485, 232), (485, 166)], "結果交回模型，直到完成", dashed=True, label_at=(485, 204))
    s.text(655, 345, "同一次請求內可往返多輪；每一輪的用量都計入同一筆帳", 12.5, fill=MUTED)

    s.box(360, 384, 580, 62, "匯出與匯入", ["一個壓縮檔：記憶（Markdown）、知識庫（原始檔與清單）、技能、工具設定", "開放格式，可搬到別處，也可匯回另一個工作區"], "planned")
    s.arrow([(160, 392), (160, 415), (360, 415)], dashed=True)
    s.legend(480, planned_only=True)
    s.save()


if __name__ == "__main__":
    for f in (architecture, call_flow, payment_flow, billing_cycle, model_routing, workspace_context):
        f()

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

    def legend(self, y, planned_only=False, implemented_only=False):
        x = 20
        if not planned_only:
            self.raw(f'<rect x="{x}" y="{y - 11}" width="22" height="14" rx="3" fill="#f5f7fa" stroke="#7b8794" stroke-width="1.5"/>')
            self.text(x + 30, y, "已實作", 12, anchor="start", fill=MUTED)
            x += 100
        if implemented_only:
            return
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
    s.box(20, 44, 170, 62, "外部專案", ["知識庫、記憶、技能、工具", "獨立的專案，不在本 repo"], "planned")
    s.box(20, 134, 170, 52, "你的程式", ["OpenAI、Anthropic SDK"])
    s.box(20, 198, 170, 48, "瀏覽器", ["主控台"])
    s.box(20, 330, 170, 76, "CAFECA", ["以 Passkey 簽署", "Boltchain 上的身分"])

    s.container(230, 30, 480, 396, "AIHub（部署於 Caloud）")
    s.box(250, 66, 200, 180, "web", ["主控台、登入、金鑰管理", "把 /v1/* 轉發到 gateway"])
    s.box(490, 66, 200, 104, "gateway", ["驗證金鑰、預扣與結算", "轉換格式、串流轉發"])
    s.box(490, 188, 200, 58, "模型路由", ["未指定模型時代為選擇"], "planned")
    s.box(250, 264, 200, 62, "PostgreSQL", ["帳本、用量、金鑰、入金"])
    s.box(490, 264, 200, 62, "Redis", ["速率限制"], "planned")
    s.box(250, 348, 440, 58, "chain-worker", ["建立入金位址、歸集、依鏈上事件入帳"])

    s.box(760, 66, 180, 76, "Anthropic", ["Claude 模型"], "accent")
    s.box(760, 188, 180, 58, "OpenAI、Google", ["其他上游"], "planned")

    s.box(20, 490, 170, 76, "你的錢包", ["Solana 上的 USDC"], "money")
    s.box(340, 490, 260, 76, "Solana：aihub-deposit 程式", ["每人專屬入金位址", "歸集目的地固定為金庫"], "money")
    s.box(760, 490, 180, 76, "金庫錢包", ["多簽保管"], "money")

    s.arrow([(190, 80), (250, 80)], "API 金鑰", dashed=True, label_at=(220, 72))
    s.arrow([(105, 134), (105, 106)], dashed=True)
    s.arrow([(190, 160), (250, 160)], "API 金鑰", label_at=(220, 152))
    s.arrow([(190, 222), (250, 222)], "登入", label_at=(220, 214))
    s.arrow([(105, 246), (105, 330)], "簽署", label_at=(105, 292))
    s.arrow([(250, 242), (190, 336)], "驗證簽章", label_at=(218, 296))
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
    s.box(250, 50, 170, 84, "驗證金鑰", ["找出所屬帳號"])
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

    s.box(20, 250, 260, 84, "預扣額度", ["以成本上限檢查本期剩餘額度", "並暫時保留"])
    s.box(350, 250, 260, 84, "呼叫上游", ["以串流逐筆轉回"])
    s.box(680, 250, 260, 84, "結算並回應", ["依實際用量記帳", "回應標示實際使用的模型"])
    s.arrow([(280, 292), (350, 292)])
    s.arrow([(610, 292), (680, 292)])

    s.box(50, 376, 200, 50, "不能呼叫", ["額度不足或有待繳帳單：回 402"], "stop")
    s.box(380, 376, 200, 50, "上游錯誤", ["不收費，退回預扣"], "stop")
    s.arrow([(150, 334), (150, 376)])
    s.arrow([(480, 334), (480, 376)])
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
    s.box(760, 50, 190, 90, "入帳", ["先抵應付金額", "其餘計入保證金"])
    for x in xs:
        s.arrow([(x + 124, 95), (x + 150, 95)])

    notes = ["只接受 Solana 上的 USDC；其他代幣在鏈上就會被拒絕", "任何人都能觸發歸集，但目的地只能是金庫錢包", "以（交易簽章, 事件位置）去重，重複處理不會重複入帳"]
    for i, n in enumerate(notes):
        s.raw(f'<circle cx="26" cy="{203 + i * 22}" r="2.5" fill="{MUTED}"/>')
        s.text(36, 207 + i * 22, n, 12.5, anchor="start", fill=MUTED)
    s.legend(284, implemented_only=True)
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
    s.text(300, 228, "本期用量加手續費", 12.5, fill=ACCENT)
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
    s.box(340, 304, 270, 78, "出帳", ["帳單 = 本期用量 + 5% 手續費", "以 USDC 轉到你的入金位址繳清"])
    s.arrow([(x1, ax + 32), (x1, 304)])
    s.box(710, 304, 230, 78, "逾期未繳", ["從保證金扣抵並降一級", "補足保證金後恢復"])
    s.arrow([(610, 343), (710, 343)], "逾期 14 日", label_at=(660, 335))
    s.box(20, 304, 290, 78, "保證金", ["存入的 USDC，最低 100", "每期上限取等級上限與保證金的較小者", "不會被用量消耗"])
    s.legend(422, implemented_only=True)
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


# ───────────────────────── 6. 外部專案：知識庫、記憶、技能、工具 ─────────────────────────
def external_projects():
    s = Svg("external-projects", 960, 500, "知識庫、記憶、技能與工具由外部專案提供，透過 API 金鑰使用 AIHub 的模型")
    s.box(20, 150, 170, 80, "你的程式", ["應用程式或 Agent"])

    s.container(250, 30, 300, 330, "外部專案（獨立的 repo 與部署）")
    s.box(270, 66, 260, 76, "知識庫", ["例如 Unimatrix", "文件解析、檢索、引用出處"], "planned")
    s.box(270, 160, 260, 76, "記憶", ["跨對話的事實與偏好", "保存、更新、遺忘、匯出"], "planned")
    s.box(270, 254, 260, 86, "技能與工具", ["封裝的作法、代管的工具執行", "以 MCP 或 HTTP 對外提供"], "planned")

    s.container(640, 30, 300, 330, "AIHub")
    s.box(660, 66, 260, 76, "模型呼叫", ["/v1/messages", "/v1/chat/completions"], mono_lines=True)
    s.box(660, 160, 260, 76, "工具呼叫", ["模型提出的呼叫原樣交回呼叫端", "AIHub 不代為執行"])
    s.box(660, 254, 260, 86, "計費", ["用量記在金鑰所屬的帳號", "不保存請求與回應的內容"])

    s.arrow([(190, 190), (250, 190)], dashed=True)
    s.text(220, 180, "①", 13, fill=MUTED)
    s.arrow([(550, 104), (640, 104)], "API 金鑰", dashed=True, label_at=(595, 96))
    s.text(595, 124, "②", 13, fill=MUTED)
    s.arrow([(105, 230), (105, 392), (790, 392), (790, 360)], "API 金鑰", label_at=(450, 386))
    s.text(120, 386, "③", 13, anchor="start", fill=MUTED)

    notes = [
        "① 你的程式向外部專案檢索知識、讀寫記憶、取得技能與工具",
        "② 外部專案需要模型時（例如摘要、萃取），以自己的 AIHub 金鑰呼叫，費用記在它的帳號",
        "③ 你的程式把取得的內容放進請求，直接呼叫 AIHub；模型要用工具時，由你的程式或外部專案執行",
    ]
    for i, n in enumerate(notes):
        s.text(24, 428 + i * 20, n, 12.5, anchor="start", fill=MUTED)
    s.legend(492)
    s.save()


if __name__ == "__main__":
    for f in (architecture, call_flow, payment_flow, billing_cycle, model_routing, external_projects):
        f()

# -*- coding: utf-8 -*-
"""
ETF 份额数据流水线
======================================================
合并ETF每日份额增量抓取与 ETF 池审查为单一脚本。

    【阶段 1】ETF池审查
        抓取沪深快照 → 分类过滤 → 组内截断 → 成交额过滤 → 直接产出行业主题列表
        每月 2 号（非交易日顺延至下一交易日）执行。

    【阶段 2】份额增量更新
        读取旧数据 → 计算缺失日期 → 批量补抓 → 输出宽基/行业主题两个 JS
        每个交易日执行。

输出文件：
    - etf_share_data_broad.js      # 宽基份额数据 window.__ETF_SHARE_BROAD__
    - etf_share_data_sector.js     # 行业主题份额数据 window.__ETF_SHARE_SECTOR__

代码来源：宽基内置 + 阶段 1 审查筛出的行业主题。
meta 格式：{ "159516": {"name": "半导体设备ETF国泰"}, ... }
          宽基名称请在 etf_share_data_broad.js 中手动维护，脚本读取旧文件时原样保留。

交易日历、JS 读写等公共部分见 common 包（common/__init__.py）。
"""
import akshare as ak
import warnings
import pandas as pd
import requests
import json
import io
import os
import random
import sys
import time
from datetime import date, timedelta


# 直接跑 etf/etf_share.py 时，sys.path[0] 只有 etf/，项目根不在里面，
# 于是 import common 找不到项目根下的 common/ 包（IDE 里靠 PYTHONPATH 才碰巧能找到）。
# 这里显式把项目根插到最前面，不依赖 IDE 配置、也不依赖从哪个目录启动。
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
warnings.filterwarnings("ignore", message="Workbook contains no default style")
import common

# ============================================================
# 配置
# ============================================================
# 宽基 ETF（内置代码，名称请在 etf_share_data_broad.js 的 meta 中维护）
BROAD_BASE_CODES = [
    # 沪深300
    "159919","510330","510300", "510310",
    # 科创50
    "588000", "588080",
    # 中证500
    "510500","159922","512500",
    # 创业/上证50
    "159915", "159952","159949","510050",
    # 中证1000 中证2000
    "512100", "563300",
    # 汇金名单里的二线宽基（2026-12-11 补）
    "560010", "515800", "588050", "159977",
]

# 新上市 ETF 待观察列表：只抓当日份额，不抓历史。
# 人工确认有追踪价值后，从这里删掉，加到 HTML 的正式分组里。
# 确认不追踪时，也从这里删掉，下次运行会自动清除其残留数据。
# 5 开头和 1 开头都支持，走同一批量抓取函数。
WATCH_CODES = [
    # "159227",   # 示例
]

# 输出文件
BROAD_JS = "etf_share_data_broad.js"
SECTOR_JS = "etf_share_data_sector.js"

# 日期范围：【方案A】跑批统一到「T+1 早上 08:06」，所以日历截至「最近一个已收盘的交易日」。
# 早上跑时它正好是 T 日（昨天），既保证能拿到当天份额，也不会把还没收盘的今天算进缺口里反复空抓；
# 当天 21:00 后手动补跑则取今天。
END_DATE = common.data_target_date(evening_hour=21)
# 宽基查询近 6 年，行业主题获取近 3 年
BROAD_START_DATE = date(END_DATE.year - 6, END_DATE.month, END_DATE.day)
SECTOR_START_DATE = date(END_DATE.year - 3, END_DATE.month, END_DATE.day)

# 自行限速防IP被封
SLEEP_PER_REQUEST = 0.15         # 上交所单日份额接口
SLEEP_PER_NAME_REQUEST = 0.1     # 上交所扩位简称批量接口

# 抓取重试：【方案A】早上 08:06 跑时数据早已落库，重试只为兜接口抖动，默认 3 次、间隔 10s
# （这个节奏线上一直很稳）。次数/间隔可用 AMC_ETF_FETCH_ATTEMPTS / AMC_ETF_FETCH_WAIT(秒) 调。
FETCH_ATTEMPTS = max(1, int(os.getenv("AMC_ETF_FETCH_ATTEMPTS", "3")))
FETCH_WAIT = max(1, int(os.getenv("AMC_ETF_FETCH_WAIT", "10")))

# 深交所份额接口：akshare 的 fund_scale_daily_szse 内部固定 10s 读超时，
# 而该接口返回整表 xlsx、实测单日要 25~35s，必然 ReadTimeout（份额因此长期停在 T-1）。
# 这里直接按同一个接口自己请求，把读超时放宽到 90s，清洗口径与 akshare 保持一致。
SZSE_URL = "https://www.szse.cn/api/report/ShowReport"
SZSE_HEADERS = {
    "Referer": "https://www.szse.cn/market/fund/volume/etf/index.html",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
}
# 读超时 90s 不是重试间隔：该接口单日全量实测 30s 左右，压到 10s 会次次 ReadTimeout，
# 所以这里必须远大于 30s；可用 AMC_SZSE_TIMEOUT 调大（深交所高峰期更慢）。
SZSE_TIMEOUT = max(10, int(os.getenv("AMC_SZSE_TIMEOUT", "90")))

# ============================================================
# ETF池审查配置
# ============================================================
# 排除池：在分类前砍掉非目标类型，减少后续工作量
EXCLUDE_KEYWORDS = "货币|债|现金流|增强|主动|短融"

# 份额门槛：低于 10亿份的迷你基金直接淘汰
MIN_SHARES_YI = 10.0

# 份额阈值（亿份）：只有低于该值的才需要查成交额
TURNOVER_CHECK_SHARES_YI = 100.0

# 成交额门槛（亿元）：截断后的标的，成交额低于该值则剔除
MIN_TURNOVER_YI = 1.0

# 目前只自动追踪行业主题类，宽基排除
REMOVE_BROAD_CATEGORIES = {"宽基"}

# ---- 月度池审查参数（2026-12 起：只增不减 + 增量入池 + 连续未进前3淘汰）----
# 增量入池：近 DELTA_LOOKBACK_DAYS 天份额绝对增量 >= 该值（亿份）才纳入候选。
# 用绝对增量而不是百分比，避免迷你基金几亿份的波动把池子冲乱。
ABS_DELTA_YI = float(os.getenv("AMC_SECTOR_ABS_DELTA", "50"))
DELTA_LOOKBACK_DAYS = int(os.getenv("AMC_SECTOR_DELTA_DAYS", "90"))
# 淘汰：连续 N 次审查都进不了组内份额前 3 才移出（默认 5 次，约半年）
DROP_STREAK = max(1, int(os.getenv("AMC_SECTOR_DROP_STREAK", "5")))
# 审查结果超过该天数未更新 → 视为过期，跑批时告警
REVIEW_STALE_DAYS = max(7, int(os.getenv("AMC_SECTOR_STALE_DAYS", "35")))
# 组内份额排名前几算“有存在感”（未进前 N 记一次 miss）
KEEP_TOP_N = 3

# 黑名单：明确不想再跟的代码，逗号分隔（默认剔掉地产）
BLOCK_CODES = {c.strip() for c in
               (os.getenv("AMC_SECTOR_BLOCK") or "512200").replace("，", ",").split(",")
               if c.strip()}

# 份额硬门槛（亿份）：入口①（每组第1）和池内存量都按这条卡；
# 存量跌破该值 → 直接移出（前端 + 数据一起清掉）并告警。
MIN_SHARE_TOP_YI = float(os.getenv("AMC_SECTOR_MIN_SHARE", "100"))


# ============================================================
# 通用工具
# ============================================================

def normalize_code(v) -> str | None:
    """把输入统一成 6 位数字代码，无效返回 None。"""
    if v is None:
        return None
    s = str(v).strip()
    return s if s.isdigit() and len(s) == 6 else None


def exchange_of(code: str) -> str:
    """5 开头 → SSE，1 开头 → SZSE；其余抛错。"""
    if code.startswith("5"):
        return "SSE"
    if code.startswith("1"):
        return "SZSE"
    raise ValueError(f"无法根据代码 {code} 判断交易所，请检查输入。")


def fetch_szse_xlsx(start_date: date, end_date: date) -> pd.DataFrame:
    """按深交所官方 xlsx 接口取基金规模日频数据。

    返回列：日期(date) / 基金代码(6 位 str) / 基金简称 / 基金份额(float，单位：份)。
    等价于 ak.fund_scale_daily_szse(start, end, "ETF")，区别只是读超时放宽到 SZSE_TIMEOUT。
    """
    resp = requests.get(
        SZSE_URL,
        params={
            "SHOWTYPE": "xlsx",
            "CATALOGID": "scsj_fund_jjgm",
            "TABKEY": "tab1",
            "txtStart": start_date.strftime("%Y-%m-%d"),
            "txtEnd": end_date.strftime("%Y-%m-%d"),
            "jjlb": "ETF",
            "random": str(random.random()),
        },
        headers=SZSE_HEADERS,
        timeout=SZSE_TIMEOUT,
    )
    resp.raise_for_status()

    df = pd.read_excel(io.BytesIO(resp.content), engine="openpyxl").dropna(how="all")
    cols = ["日期", "基金代码", "基金简称", "基金份额"]
    if df.empty:
        return pd.DataFrame(columns=cols)

    df = df.rename(columns={"基金规模(份)": "基金份额"})
    if "基金代码" in df.columns:
        code_num = pd.to_numeric(df["基金代码"], errors="coerce")
        df = df[code_num.notna()].copy()
        df["基金代码"] = code_num[code_num.notna()].astype(int).astype(str).str.zfill(6)
    if "日期" in df.columns:
        df["日期"] = pd.to_datetime(df["日期"], errors="coerce").dt.date
        df = df[df["日期"].notna()]
    if "基金份额" in df.columns:
        s = df["基金份额"].astype(str).str.replace(",", "", regex=False)
        df["基金份额"] = pd.to_numeric(s, errors="coerce")

    return df[cols] if not df.empty else pd.DataFrame(columns=cols)


def is_review_day() -> bool:
    """今天是否应该跑ETF池审查。

    结论由调度（common/central_control.py）通过 AMC_REVIEW 下发：本月 2 号及以后首个交易日，
    或节假日前最后一个交易日。手动单跑（没有这个变量）时才退回自己判断。
    """
    flag = os.environ.get("AMC_REVIEW")
    if flag is not None:
        return flag == "1"
    return common.is_first_trading_day_of_month(day_from=2)


# ============================================================
# 阶段 1：ETF池审查逻辑
# ============================================================
# 核心逻辑：行业主题优先，宽基垫底。
# 列表顺序决定了匹配优先级，越靠前越先匹配。
# 必须严格遵守“防截胡”原则：越精细的规则必须越靠前。
THEME_RULES = [
    # 【一、极易被截胡的规则必须排在前面】
    # 否则 "新能源" 会被后面的 "能源" 抢走，
    ("新能源", ["新能源", "光伏", "电池", "锂电", "碳中和", "绿电", "绿色电力"]),
    ("创新药", ["创新药"]),  # 必须在 医药医疗 之前
    ("稀土/有色", ["有色", "稀土", "金属", "矿业"]),  # 必须在 资源 之前

    # 【二、细分行业与主题】
    # 传统金融与周期
    ("红利/价值/成长", ["红利", "股息", "价值", "成长"]),

    ("跨境/海外",
     ["东南亚", "德国", "法国", "巴西", "沙特", "亚太", "日", "纳指", "纳斯达克",
      "标普", "道琼斯", "美国50", "恒生", "港股", "中概", "香港", "H股"]),
    ("电力", ["电力"]),
    ("电网设备", ["电网设备"]),
    ("汽车", ["汽车"]),
    ("黄金", ["黄金", "上海金", "金ETF", "黄金股"]),
    ("证券/保险", ["证券", "券商", "金融", "保险"]),
    ("银行", ["银行"]),
    ("油气", ["石油", "石化", "油气"]),
    ("煤炭/钢铁/化工", ["煤炭", "钢铁", "化工", "建材"]),
    # 新材料单独成类，必须在“科创综指”之前匹配，
    # 否则 “科创新材料ETF” 会被 “科创综指” 截胡并当作宽基误删
    ("新材料", ["新材料"]),
    ("房地产/基建", ["房地产", "地产", "基建"]),

    # 科技与泛科技
    ("人工智能", ["人工智能", "AI", "智能"]),
    ("机器人", ["机器人"]),
    # 芯片与半导体必须分开：跟踪指数不同（芯片=中证芯片/科创芯片，
    # 半导体=科创板半导体/半导体设备），合成一组会让审查只留一只、把另一只挤掉。
    ("芯片", ["芯片", "集成电路"]),
    ("半导体", ["半导体", "机床", "机械", "工业母机", "工程"]),
    ("电子/TMT", ["电子", "TMT", "信息技术"]),

    # 医药与农业
    ("医药医疗", ["医药", "医疗", "生物", "疫苗", "CXO", "中药"]),
    ("农牧渔", ["养殖", "农牧", "农业", "豆粕"]),

    # TMT细分
    ("软件/计算机", ["软件", "计算机", "信创"]),
    ("云计算/大数据", ["云计算", "大数据", "数字经济"]),
    ("通信/5G", ["通信", "5G", "电信"]),
    ("传媒/游戏/教育", ["传媒", "游戏", "教育", "影视"]),

    # 弱周期
    ("军工", ["军工", "国防", "航天", "航空", "卫星", "船舶"]),
    ("消费", ["消费", "食品", "饮料", "酒", "家电", "旅游", "粮食"]),
    ("央企/国企", ["央企", "国企"]),
    ("环保/保护", ["环保", "保护"]),
    ("资源", ["资源"]),

    # 【三、宽基】（全部会在步骤 4 整体剔除）
    # 这些关键词的作用是把宽基准确识别出来，避免它们落入“其他”而躲过剔除。
    # 因为最终会被 REMOVE_BROAD_CATEGORIES 整体删除。
    # 注意：必须放在所有行业/主题规则之后，防止 “创业板人工智能” 这类行业主题
    #       被 “创业板” 截胡（行业规则在前，会先命中）。
    ("宽基", [
        # 细分宽基
        "科创100", "科创板100", "科创200", "科创板200",
        "科创50", "科创板50", "科创综指",
        "创业板50", "创50", "双创", "科创创业",
        # 全市场宽基
        "创业板", "创业大盘", "上证50", "沪深300", "中证300",
        "中证500", "中证1000", "中证2000", "中证800",
        "A500", "A50", "A100", "沪港深",
        "上证指数", "上证180", "深证100", "深成",
    ]),
]


def fetch_sse_snapshot(date_str: str | None = None):
    """
    获取上交所全量份额快照（合并扩位简称）。

    date_str：YYYYMMDD。传了就取「该交易日」的份额，只用于算增量，
              走的是带 STAT_DATE 的同一接口，名称只能是截断短名；
              不传则取最新快照，并补一层官方扩位简称（页面展示用）。
    1. 先获取全量份额表。
    2. 再获取对应的扩位简称（如“科创芯片设计ETF广发”）。仅最新快照可用。
    3. 根据“基金代码”将两者合并。

    TOT_VOL 字段单位是“万份”，除以 10000 换算为“亿份”。
    """
    headers = {"User-Agent": "Mozilla/5.0", "Referer": "https://www.sse.com.cn/"}

    # 1. 请求官方份额接口
    params_share = {"sqlId": "COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L",
                    "isPagination": "true", "pageHelp.pageSize": "5000"}
    if date_str:
        params_share["STAT_DATE"] = date_str
    resp = requests.get("https://query.sse.com.cn/commonQuery.do",
                        params=params_share, headers=headers)
    df_share = pd.DataFrame(resp.json().get("result", []))
    if df_share.empty:
        return pd.DataFrame(columns=["基金代码", "场内简称", "份额_亿份"])
    df_share = df_share[["SEC_CODE", "SEC_NAME", "TOT_VOL"]].rename(
        columns={"SEC_CODE": "基金代码", "TOT_VOL": "份额_原始"})

    if date_str:
        # 历史快照：接口不返回扩位简称，用截断短名占位（只用于算增量）
        df_share = df_share.rename(columns={"SEC_NAME": "场内简称"})
        df_share["份额_亿份"] = pd.to_numeric(df_share["份额_原始"], errors="coerce") / 10000
        return df_share[["基金代码", "场内简称", "份额_亿份"]]

    # 2. 请求官方扩位简称接口（由于代码过多，每 100 只基金打包请求一次）
    codes = df_share["基金代码"].tolist()
    names_data = []
    for i in range(0, len(codes), 100):
        cb = f"jsonpCallback{int(time.time())}"  # 伪造 JSONP 回调名防止被拦截
        params_name = {"jsonCallBack": cb, "secCodes": ",".join(codes[i:i + 100])}
        text = requests.get("https://query.sse.com.cn/security/stock/queryExpandName.do",
                            params=params_name, headers=headers).text.strip()
        if text.startswith(cb):
            text = text[text.find("(") + 1: text.rfind(")")]
        names_data.extend(json.loads(text).get("result", []))
        time.sleep(SLEEP_PER_NAME_REQUEST)

    df_name = pd.DataFrame(names_data, columns=["基金代码", "场内简称"])

    # 3. 将份额表和简称表通过“基金代码”进行左连接拼接
    df = pd.merge(df_share, df_name, on="基金代码", how="left")
    # 4. 单位换算：上交所原始数据是“万份”，除以 10000 换算为“亿份”
    df["份额_亿份"] = pd.to_numeric(df["份额_原始"], errors="coerce") / 10000
    return df[["基金代码", "场内简称", "份额_亿份"]]


def szse_frame(start_date: date, end_date: date):
    """深交所区间份额，统一成 日期 / 基金代码 / 场内简称 / 份额_亿份（原始“份”→亿份）。

    快照（阶段 1）和增量（阶段 2）原来各自写了一遍“列改名 + 除以 1e8”，
    合并到这里，免得两处口径走偏。
    """
    df = fetch_szse_xlsx(start_date, end_date)
    df = df.rename(columns={"基金简称": "场内简称", "基金份额": "份额_原始"})
    df["份额_亿份"] = pd.to_numeric(df["份额_原始"], errors="coerce") / 1e8
    return df


def fetch_szse_snapshot(snapshot_date: date):
    """
    获取深交所指定交易日的全量份额快照。
    snapshot_date 传目标交易日（T 日）：深交所份额当晚陆续落库，T+1 早上一定齐全；
    原来取 T-1 是因为当晚抓不到，而当晚抓不到的真正原因是 akshare 内部固定 10s 读超时
    （该接口返回整表 xlsx、单日要 30s 左右），现在改直连接口、读超时 90s，一次就能拿到 T 日。
    原始单位是“份”，除以 1e8 换算为“亿份”。
    """
    df = szse_frame(snapshot_date, snapshot_date)
    return df[["基金代码", "场内简称", "份额_亿份"]]


def filter_by_turnover(df):
    """
    对份额 < TURNOVER_CHECK_SHARES_YI 亿份的基金，查询成交额，
    剔除成交额 < MIN_TURNOVER_YI 亿元的标的。
    数据源：akshare 新浪接口（fund_etf_category_sina）。
    接口失败或匹配率过低时，明确告警并放弃过滤。
    """
    need_check = df[df["份额_亿份"] < TURNOVER_CHECK_SHARES_YI].copy()
    skip_check = df[df["份额_亿份"] >= TURNOVER_CHECK_SHARES_YI].copy()

    if need_check.empty:
        print("   无需检查成交额（所有标的份额均 >= 100亿）")
        return df

    print(f"   需检查成交额的标的数：{len(need_check)}")
    need_check["基金代码"] = need_check["基金代码"].astype(str).str.strip()

    # 新浪返回列通常为：代码, 名称, 最新价, 涨跌额, 涨跌幅, 买入, 卖出, 昨收,
    # 今开, 最高, 最低, 成交量, 成交额
    # 代码列可能带 sh/sz 前缀，需要截掉后 6 位
    try:
        sina_df = ak.fund_etf_category_sina(symbol="ETF基金")
        sina_df["代码"] = sina_df["代码"].astype(str).str.strip().str[-6:]
        turnover_map = (sina_df[["代码", "成交额"]]
                        .drop_duplicates("代码")
                        .rename(columns={"代码": "基金代码", "成交额": "成交额_原始"}))
        print(f"   新浪接口成功，返回 {len(turnover_map)} 条")
    except Exception as e:
        print(f"   [警告] 新浪接口失败：{type(e).__name__}: {e}，"
              f"本次成交额过滤未生效！低流动性标的可能混入结果，请检查网络后重跑。")
        return df

    # ---------- 合并与匹配率保护 ----------
    need_check = need_check.merge(turnover_map, on="基金代码", how="left")

    match_rate = need_check["成交额_原始"].notna().mean()
    if match_rate < 0.5:
        print(f"   [警告] 成交额匹配率仅 {match_rate:.0%}，"
              f"代码格式可能不匹配，放弃成交额过滤")
        return df

    # ---------- 单位归一化 ----------
    # 新浪接口的成交额通常是「万元」。
    # 保险做法：先按「元」处理，如果整体中位数明显偏小（< 1e4），再按「万元」换算。
    vals = pd.to_numeric(need_check["成交额_原始"], errors="coerce")
    if vals.median() < 1e4:  # 若中位数 < 1万元，说明单位可能是「万元」
        need_check["成交额_亿元"] = vals / 1e4  # 万元 → 亿元
        print("   [单位] 成交额按「万元」口径换算为亿元")
    else:
        need_check["成交额_亿元"] = vals / 1e8  # 元 → 亿元
        print("   [单位] 成交额按「元」口径换算为亿元")

    before = len(need_check)
    need_check = need_check[need_check["成交额_亿元"] >= MIN_TURNOVER_YI].copy()
    after = len(need_check)
    print(f"   成交额过滤：{before} 条 → {after} 条"
          f"（剔除 {before - after} 条成交额不足 {MIN_TURNOVER_YI} 亿的标的）")

    return pd.concat(
        [skip_check, need_check.drop(columns=["成交额_原始", "成交额_亿元"])],
        ignore_index=True,
    )


def classify(name):
    """接收单只基金的简称，返回其所属分类。"""
    name_upper = str(name).upper()  # 转大写，防止漏掉 "AI"、"5G" 等大小写问题
    # 遍历预先排好序的 THEME_RULES（精细行业在前，宽基在后）
    for theme, kws in THEME_RULES:
        if any(kw in name_upper for kw in kws):
            return theme
    # 关键优化：如果没匹配上，不要保留原名，统一归为“其他”
    # 否则每个没匹配上的都会变成独立组，各自占 1 个名额，导致筛选完全失效
    return "其他"


def fetch_full_snapshot(d: date) -> pd.DataFrame:
    """某一交易日的沪深合并全量份额快照（只用于算增量，不保证名称是扩位简称）。"""
    frames = [x for x in (fetch_sse_snapshot(d.strftime("%Y%m%d")), fetch_szse_snapshot(d))
              if x is not None and not x.empty]
    if not frames:
        return pd.DataFrame(columns=["基金代码", "场内简称", "份额_亿份"])
    df = pd.concat(frames, ignore_index=True)
    df["基金代码"] = df["基金代码"].astype(str).str.strip()
    return df.dropna(subset=["场内简称"]).copy()


def notify_wecom(title: str, lines: list[str]):
    """池审查相关告警：先打日志，配了 WECOM_WEBHOOK 再推企微。"""
    print(f"⚠️ [告警] {title}：" + "；".join(lines))
    hook = (os.getenv("WECOM_WEBHOOK") or "").strip()
    if not hook:
        return
    try:
        content = f"⚠️ **{title}**\n" + "\n".join(f"> {x}" for x in lines)
        requests.post(hook, json={"msgtype": "markdown", "markdown": {"content": content}},
                      timeout=10)
    except Exception as e:
        print(f"   （企微推送失败：{type(e).__name__}: {e}）")


def run_review(snapshot_date: date) -> tuple[dict[str, str], dict[str, str], dict]:
    """阶段 1：审查 ETF 池。

    2026-12 改版规则（只增不减 + 增量入池 + 连续未进前3淘汰）：
      · 入口①：每组份额第 1，且份额 ≥ MIN_SHARE_TOP_YI；
      · 入口②：每组「近 DELTA_LOOKBACK_DAYS 天绝对增量」第 1，且增量 >= ABS_DELTA_YI；
      · 存量硬门槛：份额跌破 MIN_SHARE_TOP_YI → 直接移出（前端 + 数据一起清），并告警；
      · 已在池的成员默认保留，唯一出口是连续 DROP_STREAK 次审查都掉出组内份额前 KEEP_TOP_N；
      · 新进候选（不在旧池）直接转正入池，记入 review_state.added 并推企微；
      · 手工 WATCH_CODES 仍为人工待观察，不被自动转正。

    返回 (正式池 {code: name}, 待观察 {code: name}, 审查状态 dict)。
    """
    print("=" * 60)
    print(f"阶段 1：审查 ETF 池（快照日 {snapshot_date}）")
    print(f"规则：只增不减 · 每组份额第1 ＋ 近{DELTA_LOOKBACK_DAYS}天增量≥{ABS_DELTA_YI:g}亿份的第1"
          f" · 连续{DROP_STREAK}次未进前{KEEP_TOP_N}才淘汰")
    print("=" * 60)

    # ---- 旧状态：连续未进前 N 计数 / 待观察名单 / 上次审查日期 ----
    existing = load_existing_js(SECTOR_JS)
    prev_state = existing.get("review_state") if isinstance(existing.get("review_state"), dict) else {}
    streak = {str(k): int(v) for k, v in (prev_state.get("streak") or {}).items()}
    # 同一天重复跑审查不许把 streak 越加越多：只有跨审查日才 +1
    same_day = str(prev_state.get("date") or "") == snapshot_date.strftime("%Y-%m-%d")
    watch_prev = dict(prev_state.get("watch") or {})
    old_pool = {c: (m.get("name") if isinstance(m, dict) else "")
                for c, m in (existing.get("meta") or {}).items() if c not in watch_prev}

    # 【步骤 1】当日 + 对比期快照
    print("1. 抓取当日与对比期快照...")
    df_now = fetch_full_snapshot(snapshot_date)
    win = common.get_trade_dates(snapshot_date - timedelta(days=DELTA_LOOKBACK_DAYS),
                                 snapshot_date - timedelta(days=1))
    base_date = win[0] if win else snapshot_date - timedelta(days=DELTA_LOOKBACK_DAYS)
    df_base = fetch_full_snapshot(base_date)
    print(f"   当日 {len(df_now)} 条，对比期 {base_date} {len(df_base)} 条")

    # 【步骤 2】基础过滤（垃圾词 + 迷你基金）
    print(f"2. 基础过滤（剔除干扰词 + 份额 > {MIN_SHARES_YI}亿）...")
    mask = ~df_now["场内简称"].str.contains(EXCLUDE_KEYWORDS, na=False) & (df_now["份额_亿份"] > MIN_SHARES_YI)
    df = df_now[mask].copy()

    # 【步骤 3】行业分类
    print("3. 进行行业分类...")
    df["跟踪指数"] = df["场内简称"].apply(classify)

    # 【步骤 4】剔除宽基
    print(f"4. 剔除宽基类基金（共 {len(REMOVE_BROAD_CATEGORIES)} 个分类）...")
    before = len(df)
    df = df[~df["跟踪指数"].isin(REMOVE_BROAD_CATEGORIES)].copy()
    print(f"   剔除 {before - len(df)} 条宽基标的，剩余 {len(df)} 条")

    # 【步骤 5】增量：对比期没有该代码（新上市）→ 记 0，不参与增量入口
    base_map = {c: v for c, v in zip(df_base["基金代码"], df_base["份额_亿份"])}
    df["增量"] = [round(v - base_map[c], 2) if c in base_map else 0.0
                 for c, v in zip(df["基金代码"], df["份额_亿份"])]

    # 【步骤 6】两个入口
    print(f"6. 选取候选（每组份额第1且≥{MIN_SHARE_TOP_YI:g}亿 ＋ 每组增量第1且≥{ABS_DELTA_YI:g}亿份）...")
    df["组内份额排名"] = df.groupby("跟踪指数")["份额_亿份"].rank(method="first", ascending=False)
    df["组内增量排名"] = df.groupby("跟踪指数")["增量"].rank(method="first", ascending=False)
    pick_share = df[(df["组内份额排名"] <= 1) & (df["份额_亿份"] >= MIN_SHARE_TOP_YI)]
    pick_delta = df[(df["组内增量排名"] <= 1) & (df["增量"] >= ABS_DELTA_YI)]
    pick = pd.concat([pick_share, pick_delta]).drop_duplicates(subset=["基金代码"])
    print(f"   份额第1且达标：{len(pick_share)} 只；增量第1且达标：{len(pick_delta)} 只")

    # 【步骤 7】成交额过滤（仅对候选里份额 < 100 亿的）
    print("7. 成交额过滤...")
    themes_before = set(pick["跟踪指数"])
    pick = filter_by_turnover(pick)
    dropped_themes = themes_before - set(pick["跟踪指数"])
    if dropped_themes and dropped_themes != {""}:
        print(f"   因成交额不足被剔除后空缺的分类（{len(dropped_themes)} 个）：{sorted(dropped_themes)}")

    new_candidates: dict[str, str] = {}
    for _, row in pick.iterrows():
        nc = normalize_code(row["基金代码"])
        if nc and nc not in BLOCK_CODES:
            new_candidates[nc] = str(row["场内简称"]).strip()

    # 【步骤 8】只增不减 + 淘汰（连续 DROP_STREAK 次未进组内份额前 KEEP_TOP_N）
    print("8. 合并旧池并计算淘汰...")
    top_n = {normalize_code(c) for c in
             df.loc[df["组内份额排名"] <= KEEP_TOP_N, "基金代码"] if normalize_code(c)}
    now_share = {c: float(v) for c, v in zip(df_now["基金代码"], df_now["份额_亿份"])}

    final: dict[str, str] = {}
    dropped: list[tuple[str, str, int]] = []
    pruned: list[tuple[str, str, float]] = []
    for code, name in old_pool.items():
        nc = normalize_code(code)
        if not nc:
            continue
        if nc in BLOCK_CODES:      # 黑名单里的直接踢出，连计数都不留
            print(f"   按黑名单移出 {nc} {name}")
            continue
        sh = round(now_share.get(nc, 0.0), 2)
        if sh < MIN_SHARE_TOP_YI:
            pruned.append((nc, name, sh))
            continue
        if nc in top_n:
            streak[nc] = 0
            final[nc] = name
            continue
        streak[nc] = streak.get(nc, 0) + (0 if same_day else 1)
        if streak[nc] >= DROP_STREAK:
            dropped.append((nc, name, streak[nc]))
            streak.pop(nc, None)
        else:
            final[nc] = name
            print(f"   保留 {nc} {name}（连续 {streak[nc]}/{DROP_STREAK} 次未进前 {KEEP_TOP_N}）")

    # 候选里不在旧池的：直接转正（已过与老成员同一套过滤，含成交额门槛）
    added: dict[str, str] = {c: n for c, n in new_candidates.items() if c not in old_pool}
    final.update(added)
    # 手工维护的待观察名单（WATCH_CODES）继续挂着，不自动转正
    watch = dict(watch_prev)

    state = {
        "date": snapshot_date.strftime("%Y-%m-%d"),
        "streak": {k: v for k, v in streak.items() if v},
        "watch": watch,
        "added": added,
    }

    if dropped:
        notify_wecom("ETF 池淘汰", [f"{c} {n}（连续 {s} 次未进前 {KEEP_TOP_N}）" for c, n, s in dropped])
    if pruned:
        notify_wecom(f"ETF 池份额低于 {MIN_SHARE_TOP_YI:g} 亿份，已移出",
                     [f"{c} {n}（{sh:g} 亿份）" for c, n, sh in pruned])
    if added:
        notify_wecom("ETF 池新进", [f"{c} {n}" for c, n in added.items()])
    print(f"完成！正式池 {len(final)} 只（新进 {len(added)}），待观察 {len(watch)} 只，"
          f"淘汰 {len(dropped)} 只，份额不足移出 {len(pruned)} 只。\n")
    return final, watch, state


# ============================================================
# 阶段 2：历史份额增量更新
# ============================================================
def gather_codes(sector_map: dict[str, str]) -> dict[str, str]:
    """合并宽基 + 行业主题，返回 {code: name}，去重保序。

    名称优先级：sector_map 名称 > 空字符串（宽基名称由用户在 js 中维护）。
    """
    ordered: dict[str, str] = {}

    # 先铺内置宽基（名称留空，由 js 维护）
    for c in BROAD_BASE_CODES:
        nc = normalize_code(c)
        if not nc or nc in ordered:
            continue
        try:
            exchange_of(nc)
            ordered[nc] = ""
        except ValueError:
            print(f"跳过无法识别的交易所代码：{nc}")

    # 再叠加行业主题；若 sector_map 提供了名称则覆盖空名
    for nc, nm in sector_map.items():
        nc = normalize_code(nc)
        if not nc:
            continue
        try:
            exchange_of(nc)
        except ValueError:
            print(f"跳过无法识别的交易所代码：{nc}")
            continue
        if nc not in ordered or nm:
            ordered[nc] = nm

    return ordered


def split_broad_sector(codes: list[str]) -> tuple[list[str], list[str]]:
    """把代码列表拆成 (宽基, 行业主题)。"""
    broad_set = {normalize_code(c) for c in BROAD_BASE_CODES} - {None}
    broad = [c for c in codes if c in broad_set]
    sector = [c for c in codes if c not in broad_set]
    return broad, sector


def load_existing_js(path: str) -> dict:
    """读取已有 JS 文件（window.xxx = {...}; 格式），返回 {meta, series}。"""
    if not os.path.exists(path):
        print(f"未发现已有文件 {path}，将全量抓取。")
        return {}
    try:
        data = common.read_js_json(path, default={})
        print(f"已读取已有文件 {path}，包含 {len(data.get('series', {}))} 只基金。")
        return data
    except Exception as e:
        print(f"读取已有文件失败（{e}），将全量抓取。")
        return {}


def merge_series(existing_pts: list, new_pts: list) -> list:
    """合并旧数据和新抓取的数据，按日期去重，保留 2 位小数。"""
    merged: dict[str, dict] = {}
    # 旧数据在前、新数据在后：同日以新抓取为准
    for p in existing_pts + new_pts:
        d, v = p.get("date"), p.get("shares_yi")
        if not d or v is None or pd.isna(v):
            continue
        merged[d] = {"date": d, "shares_yi": round(float(v), 2)}
    return [merged[k] for k in sorted(merged)]


def compute_missing(existing_pts: list, all_dates: list[str]) -> set[str]:
    """只补「最后一个已有日期之后」的新交易日，不做历史回补。

    历史空洞已在 2026-12 一次性补完（41 只、按交易日历核对 0 缺失），
    日常跑批再去翻全历史既没必要也很费资源，这里保持最常见的增量口径。
    """
    have = {p["date"] for p in existing_pts if p.get("date")}
    if not have:
        return set(all_dates)
    last = max(have)
    return {d for d in all_dates if d > last}


def retry_fixed(fn, times=FETCH_ATTEMPTS, wait=FETCH_WAIT, label=""):
    """固定间隔重试（3 次 × 10 秒），抓不到返回 None。

    与 common.with_retry 的“1s、2s、4s 翻倍”是两种节奏：份额接口只是慢/抖，
    均匀间隔更合适；两处批量抓取共用这一份，不再各写一遍 try/except。
    """
    for i in range(times):
        try:
            return fn()
        except Exception as e:
            print(f"  [{label}] 第 {i + 1}/{times} 次失败: {type(e).__name__}: {e}")
            if i < times - 1:
                time.sleep(wait)
    print(f"  [{label}] {times} 次都没成功，本次跳过")
    return None


def init_batch(code_dates: dict[str, set[str]]):
    """两个交易所的批量抓取共用开头：按代码建空结果 + 合并所有待抓日期（升序）。"""
    results: dict[str, list[dict]] = {c: [] for c in code_dates}
    return results, sorted({d for s in code_dates.values() for d in s})


def fetch_sse_batch(code_dates: dict[str, set[str]]) -> dict[str, list[dict]]:
    """SSE：每个缺失交易日只请求一次，服务当天所有缺失的 SSE 代码。"""
    results, all_dates = init_batch(code_dates)
    if not all_dates:
        return results

    for d_str in all_dates:
        df = retry_fixed(lambda d=d_str: ak.fund_etf_scale_sse(date=d.replace("-", "")),
                         label=f"上交所 {d_str}")
        if df is not None and not df.empty and "基金代码" in df.columns:
            sub = df.copy()
            sub["_code"] = sub["基金代码"].astype(str).str.strip().str.zfill(6)
            for c, dates in code_dates.items():
                if d_str not in dates:
                    continue
                hit = sub[sub["_code"] == c]
                if hit.empty:
                    continue
                shares = pd.to_numeric(hit.iloc[0]["基金份额"], errors="coerce")
                if pd.notna(shares):
                    results[c].append({
                        "date": d_str,
                        "shares_yi": round(float(shares) / 1e8, 2),
                    })
        time.sleep(SLEEP_PER_REQUEST)
    return results


def fetch_szse_batch(code_dates: dict[str, set[str]]) -> dict[str, list[dict]]:
    """SZSE：直连交易所 xlsx 接口（读超时 90s），按分段抓取 + 统一重试。"""
    results, all_dates = init_batch(code_dates)
    if not all_dates:
        return results

    # 分段抓取：单次区间默认 90 天。该接口单次返回有约 2 万行的上限，
    # 区间越长越可能被截断（实测 31 天就返回 19,968 行），所以命中上限时告警，
    # 需要时把 AMC_SZSE_SEG_DAYS 调小即可，日常只补 1~2 天不会有影响。
    seg_days = max(3, int(os.getenv("AMC_SZSE_SEG_DAYS", "90")))
    start_d = pd.to_datetime(all_dates[0]).date()
    end_d = pd.to_datetime(all_dates[-1]).date()

    frames = []
    cursor = start_d
    while cursor <= end_d:
        seg_end = min(cursor + timedelta(days=seg_days), end_d)
        # 与上交所/全流程共用同一套重试参数（AMC_ETF_FETCH_ATTEMPTS / AMC_ETF_FETCH_WAIT）
        df = retry_fixed(lambda c0=cursor, c1=seg_end: szse_frame(c0, c1),
                         label=f"深交所 {cursor}~{seg_end}")
        if df is not None and not df.empty:
            frames.append(df)
            if len(df) >= 19000:
                print(f"  [警告] 深交所 {cursor}~{seg_end} 返回 {len(df)} 行，可能已触到 2 万行上限被截断")
        else:
            print(f"  [错误] 深交所 {cursor}~{seg_end} 没取到数据。")

        cursor = seg_end + timedelta(days=1)

    if not frames:
        print("  [错误] 深交所所有分段均无数据，返回空结果！")
        return results

    # --- 以下数据清洗逻辑保持不变 ---
    df = pd.concat(frames, ignore_index=True)
    code_col = "基金代码" if "基金代码" in df.columns else "代码"
    df["_code"] = df[code_col].astype(str).str.strip().str.zfill(6)
    date_col = next((c for c in ("日期", "date", "净值日期") if c in df.columns), None)

    if date_col is None:
        print(f"  [错误] 深交所返回的列名不匹配，实际列名: {df.columns.tolist()}")
        raise RuntimeError("深交所区间结果未找到日期列。")

    df["_date"] = pd.to_datetime(df[date_col]).dt.strftime("%Y-%m-%d")

    for c, dates in code_dates.items():
        sub = df[(df["_code"] == c) & (df["_date"].isin(dates))].copy()
        if sub.empty:
            continue
        sub["shares_yi"] = pd.to_numeric(sub["份额_亿份"], errors="coerce").round(2)
        sub = sub.dropna(subset=["shares_yi"]).drop_duplicates("_date")
        for _, r in sub.iterrows():
            results[c].append({"date": r["_date"], "shares_yi": float(r["shares_yi"])})

    return results


def save_js(path: str, var_name: str, payload: dict):
    """把 payload 写为 window.<var_name> = {...}; 形式。"""
    common.write_js_json(path, var_name, payload, indent=2)
    print(f"已写入 {path}")


def run_update(snapshot_date: date, sector_map: dict[str, str] | None = None,
               watch_map: dict[str, str] | None = None,
               review_state: dict | None = None):
    """阶段 2：历史份额增量更新，输出宽基 / 行业主题两个 JS 文件。

    sector_map：审查日由 run_review 直接传入；非审查日传 None 时，
    从已有 SECTOR_JS 的 meta 恢复行业主题代码（等价于上次审查结果）。
    watch_map / review_state：审查日的待观察名单与审查状态；非审查日从
    SECTOR_JS 的 review_state 恢复，保证「待观察」不会因为跨天丢失。
    """
    print("=" * 60)
    print("阶段 2：历史份额增量更新")
    print("=" * 60)

    # 读旧文件（两个），把 meta / series 合并到一起处理
    existing_broad = load_existing_js(BROAD_JS)
    existing_sector = load_existing_js(SECTOR_JS)
    old_meta = {**(existing_broad.get("meta") or {}), **(existing_sector.get("meta") or {})}
    series = {**(existing_broad.get("series") or {}), **(existing_sector.get("series") or {})}

    # 审查状态：审查日由 run_review 传入，其余日子从旧 sector js 恢复
    prev_state = existing_sector.get("review_state")
    if not isinstance(prev_state, dict):
        prev_state = {}
    if review_state is None:
        review_state = prev_state or {"date": "", "streak": {}, "watch": {}}
    dyn_watch = {**(prev_state.get("watch") or {}), **(watch_map or {})}
    review_state = {**review_state, "watch": {**(review_state.get("watch") or {}), **dyn_watch}}

    # 审查过期检查：每天跑批都查，而不是只在审查日查
    rdate = str(review_state.get("date") or "")
    if rdate:
        try:
            age = (END_DATE - date.fromisoformat(rdate)).days
        except ValueError:
            age = 0
        if age > REVIEW_STALE_DAYS:
            notify_wecom("ETF 池审查已过期", [f"上次审查 {rdate}，距今 {age} 天（阈值 {REVIEW_STALE_DAYS} 天）",
                                           "本月的池审查没有生效，请检查跑批日志/AMC_REVIEW"])

    # 非审查日：从已有 SECTOR_JS 的 meta 恢复行业主题代码（排除待观察代码，
    # 否则 watch 代码会被当成正式代码做全量历史补齐，违反“只抓当日”的设计）
    if sector_map is None:
        sector_map = {}
        watch_set = {nc for nc in (normalize_code(c) for c in list(WATCH_CODES) + list(dyn_watch)) if nc}
        for nc, entry in (existing_sector.get("meta") or {}).items():
            if nc in watch_set:
                continue
            name = str(entry.get("name") or "") if isinstance(entry, dict) else ""
            sector_map[nc] = name

    name_map = gather_codes(sector_map)
    target_codes = list(name_map.keys())
    print(f"\n共 {len(target_codes)} 只正式 ETF。")
    print(f"待观察 ETF：{list(dyn_watch) or '（无）'}")

    # 获取两套交易日历（宽基 6 年，行业主题 3 年）
    broad_trade_dates = common.get_trade_dates(BROAD_START_DATE, END_DATE)
    sector_trade_dates = common.get_trade_dates(SECTOR_START_DATE, END_DATE)
    print(f"宽基交易日历：{BROAD_START_DATE} ~ {END_DATE} 共 {len(broad_trade_dates)} 个真实交易日。")
    print(f"行业主题交易日历：{SECTOR_START_DATE} ~ {END_DATE} 共 {len(sector_trade_dates)} 个真实交易日。")

    all_dates_broad = [d.strftime("%Y-%m-%d") for d in broad_trade_dates]
    all_dates_sector = [d.strftime("%Y-%m-%d") for d in sector_trade_dates]

    # 重建 meta（只保留本次目标代码；宽基名称保留旧值，行业主题用审查名称）
    meta: dict[str, dict] = {}
    for code in target_codes:
        old_entry = old_meta.get(code) or {}
        old_name = str(old_entry.get("name") or "") if isinstance(old_entry, dict) else ""
        # 名称优先级：审查名称 > 旧 js 名称 > 空
        meta[code] = {"name": name_map.get(code) or old_name or ""}
        series.setdefault(code, [])

    # 待观察代码：保留 meta 和 series（用于画曲线），但不参与历史补齐
    # 来源 = 代码里手填的 WATCH_CODES ∪ 审查自动产出的 dyn_watch
    watch_codes_clean = list(dict.fromkeys(
        nc for nc in (normalize_code(c) for c in list(WATCH_CODES) + list(dyn_watch)) if nc))
    for nc in watch_codes_clean:
        old_entry = old_meta.get(nc) or {}
        old_name = str(old_entry.get("name") or "") if isinstance(old_entry, dict) else ""
        meta[nc] = {"name": dyn_watch.get(nc) or old_name or nc}
        series.setdefault(nc, [])

    # 拆分宽基和行业主题代码
    broad_codes, sector_codes = split_broad_sector(target_codes)

    # ---- 计算缺失日期 ----
    sse_missing: dict[str, set[str]] = {}
    szse_missing: dict[str, set[str]] = {}

    # 待观察代码：只抓 SNAPSHOT_DATE 当天，永不进入 compute_missing
    watch_date = snapshot_date.strftime("%Y-%m-%d")
    for nc in watch_codes_clean:
        have = {p["date"] for p in series[nc] if p.get("date")}
        if watch_date in have:
            continue
        if exchange_of(nc) == "SSE":
            sse_missing.setdefault(nc, set()).add(watch_date)
        else:
            szse_missing.setdefault(nc, set()).add(watch_date)
        print(f"{nc}（待观察）：只抓 {watch_date} 一个点。")

    # 正式代码：增量补齐（宽基用 6 年日历，行业主题用 3 年日历）
    for code in target_codes:
        existing_pts = series.get(code, [])
        dates_to_check = all_dates_broad if code in broad_codes else all_dates_sector
        miss = compute_missing(existing_pts, dates_to_check)
        print(f"{code}：已有 {len(existing_pts)} 个点，缺失 {len(miss)} 个交易日。")
        if not miss:
            continue
        if exchange_of(code) == "SSE":
            sse_missing[code] = miss
        else:
            szse_missing[code] = miss

    # ---- 深交所优先 ----
    if szse_missing:
        print(f"\n[深交所] 批量抓取 {len(szse_missing)} 只代码……")
        for code, pts in fetch_szse_batch(szse_missing).items():
            series[code] = merge_series(series.get(code, []), pts)
            print(f"  {code}：本次新增 {len(pts)} 个点，合并后 {len(series[code])} 个。")

    # ---- 上交所 ----
    if sse_missing:
        print(f"\n[上交所] 批量抓取 {len(sse_missing)} 只代码……")
        for code, pts in fetch_sse_batch(sse_missing).items():
            series[code] = merge_series(series.get(code, []), pts)
            print(f"  {code}：本次新增 {len(pts)} 个点，合并后 {len(series[code])} 个。")

    # ---- 【方案A】深市那一次可能拿不全，就再抓一次 ----
    # 深交所份额 T 日数据是最晚落库的（实测当晚 23:10 还没有、次日早上才齐），
    # 早上 08:06 跑时通常一次就能拿全；这里只保留“3 次 × 10 秒”兜接口抖动/部分页没返回，
    # 且只针对快照日这一天（历史缺口交给 compute_missing 每天自愈）。
    # 次数/间隔可用 AMC_ETF_FETCH_ATTEMPTS / AMC_ETF_FETCH_WAIT(秒) 调。
    attempt_total, attempt_wait = FETCH_ATTEMPTS, FETCH_WAIT
    snap_str = snapshot_date.strftime("%Y-%m-%d")

    def missing_on(snap: str):
        """统计正式 + 待观察代码里，snap 这一天还没拿到份额的（按交易所分组）。"""
        sse_out, szse_out = {}, {}
        for code in list(target_codes) + list(watch_codes_clean):
            dates = all_dates_broad if code in broad_codes else all_dates_sector
            if snap not in dates:
                continue
            if snap in {p["date"] for p in series.get(code, []) if p.get("date")}:
                continue
            bucket = sse_out if exchange_of(code) == "SSE" else szse_out
            bucket.setdefault(code, set()).add(snap)
        return sse_out, szse_out

    for attempt in range(2, attempt_total + 1):
        sse_left, szse_left = missing_on(snap_str)
        if not sse_left and not szse_left:
            break
        print(f"\n[重试 {attempt}/{attempt_total}] {snap_str} 还有 "
              f"{len(sse_left) + len(szse_left)} 只 ETF 没拿到份额，等 {attempt_wait}s 再抓……")
        time.sleep(attempt_wait)
        if szse_left:
            for code, pts in fetch_szse_batch(szse_left).items():
                series[code] = merge_series(series.get(code, []), pts)
                print(f"  [重试·深交所] {code} 新增 {len(pts)} 个点")
        if sse_left:
            for code, pts in fetch_sse_batch(sse_left).items():
                series[code] = merge_series(series.get(code, []), pts)
                print(f"  [重试·上交所] {code} 新增 {len(pts)} 个点")

    sse_left, szse_left = missing_on(snap_str)
    if sse_left or szse_left:
        print(f"⚠️ {snap_str} 仍有 {len(sse_left) + len(szse_left)} 只 ETF 缺份额"
              f"（深交所可能还没落库），次日跑批会自动补齐，不是脚本失败。")

    # ---- 清理孤儿数据（既不在正式列表，也不在 watch 列表）----
    keep = set(target_codes) | set(watch_codes_clean)
    for code in list(series.keys()):
        if code not in keep:
            print(f"  清除孤儿数据：{code}")
            del series[code]
            meta.pop(code, None)

    # ---- 拆分落盘 ----
    # watch 代码归入行业主题文件（对应 HTML 里放在 sector 最顶端的 "待观察" 分组）
    sector_all = list(dict.fromkeys(sector_codes + watch_codes_clean))

    save_js(BROAD_JS, "__ETF_SHARE_BROAD__", {
        "meta": {c: meta[c] for c in broad_codes},
        "series": {c: series[c] for c in broad_codes},
    })
    save_js(SECTOR_JS, "__ETF_SHARE_SECTOR__", {
        "meta": {c: meta[c] for c in sector_all},
        "series": {c: series[c] for c in sector_all},
        # 审查状态：上次审查日 / 连续未进前N计数 / 待观察名单
        "review_state": review_state,
    })
    print(f"\n完成！宽基 {len(broad_codes)} 只，行业主题 {len(sector_codes)} 只，"
          f"待观察 {len(watch_codes_clean)} 只。")


# ============================================================
# 主流程
# ============================================================
def main():

    # 交易日判断已上移到 common/central_control.py：非交易日不会调用本脚本。
    # 【方案A】快照日与 END_DATE 保持一致：早上 08:06 跑 → 取上一交易日（T 日，已是完整数据）；
    # 当天 21:00 后手动补跑 → 取当天（此时沪市份额已更新，深市可能还差一点，
    # 由 run_update 的两次抓取兜底，仍缺的第二天早上自动补齐）。
    snapshot_date = END_DATE
    print(f"快照日（T 日 = {snapshot_date}）：按 T+1 早上跑批口径取数")

    # 池审查仍按「已定稿」的最近交易日算：审查要一次拿到全市场规模，
    # 而审查日（每月 2 号）的份额当晚可能还没刷全，用最近已定稿日更稳。
    review_date = common.last_trade_date()

    # 池审查：每月 2 号（非交易日顺延至下一交易日）
    # 审查日直接将筛出的行业主题列表传给阶段 2，不再经过 CSV 中转。
    # 审查失败时不再中断流程：sector_map 保持 None，
    # 由 run_update 自动从 SECTOR_JS 的 meta 恢复上次审查结果继续增量更新。
    sector_map = None
    watch_map = None
    review_state = None
    if is_review_day():
        try:
            sector_map, watch_map, review_state = run_review(review_date)
        except Exception as e:
            print(f"[警告] 审查失败：{type(e).__name__}: {e}，本次沿用上次结果继续增量更新。")
            notify_wecom("ETF 池审查失败", [f"{type(e).__name__}: {e}", "本次沿用上次审查结果"])

    # 历史份额增量：每天都会调用，内部通过 compute_missing 自动跳过无缺失的日期
    # 非交易日运行或重复运行时，不会发起任何网络请求
    run_update(snapshot_date, sector_map, watch_map, review_state)


if __name__ == "__main__":
    main()
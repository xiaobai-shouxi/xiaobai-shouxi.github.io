#!/usr/bin/env python3
"""全 A 股粗筛红利股票池,结果写进 pool.json;页面再按原有的排雷、质量、估值规则精选。

进池:近 12 个月股息率 ≥ 3%(特别分红按近三年平均算)、连续分红 ≥ 5 年(页面不满 5 年只会标「只观察」)、
      市值 ≥ 100 亿、近 3 年扣非净利润都为正、
      非金融股近 3 年经营现金流 ≥ 分红,而且要连续两次扫描都达标。
出池:已在池里的股息率跌破 2.5%(跌破 3% 但还在 2.5% 以上先留着)、亏损、现金流不够分红、连续两年没分红,
      连续两次扫描都不达标才移出;ST 立即移出。
只用标准库,本地和 GitHub Actions 都能直接跑:python3 scripts/pool_scan.py [--dry]
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'pool.json')
BJ = timezone(timedelta(hours=8))
NOW = datetime.now(BJ)
TODAY = NOW.date().isoformat()
YEAR = NOW.year
UA = {'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36', 'Referer': 'https://data.eastmoney.com/'}

MIN_YIELD = 0.03
KEEP_YIELD = 0.025  # 已在池里的缓冲:跌破 3% 但还不低于这条,先留着,不进待确认移出
MIN_CONS = 5
MIN_CAP = 100e8
STREAK = 2
STREAK_GAP = 5


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def get(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                d = json.loads(r.read().decode('utf-8'))
            if d.get('result') is not None or d.get('success') is not False:
                return d
            if '没有数据' in str(d.get('message', '')):
                return d
        except Exception as e:
            if i == tries - 1:
                raise
            log('  重试', type(e).__name__, url[:90])
        time.sleep(2 + i * 3)
    return {}


def dc(report, columns, filt, sort, host='datacenter-web.eastmoney.com'):
    out, page = [], 1
    while True:
        q = urllib.parse.urlencode({'reportName': report, 'columns': columns, 'filter': filt, 'pageSize': 500, 'pageNumber': page,
                                    'sortColumns': sort, 'sortTypes': 1, 'source': 'WEB', 'client': 'WEB'})
        r = (get(f'https://{host}/api/data/v1/get?{q}') or {}).get('result') or {}
        out += r.get('data') or []
        if page >= (r.get('pages') or 0):
            return out
        page += 1
        time.sleep(.3)


def market():
    """最近一个交易日全市场的名称、行业、市值、收盘价"""
    cols = 'SECURITY_CODE,SECURITY_NAME_ABBR,BOARD_NAME,TOTAL_MARKET_CAP,CLOSE_PRICE,TRADE_DATE'
    for back in range(12):
        d = (NOW.date() - timedelta(days=back)).isoformat()
        rows = dc('RPT_VALUEANALYSIS_DET', cols, f"(TRADE_DATE='{d}')", 'SECURITY_CODE')
        if len(rows) > 3000:
            return d, {r['SECURITY_CODE']: r for r in rows}
    raise SystemExit('拉不到最近的全市场估值数据')


def bonus():
    """近 8 年所有现金分红方案,按代码分组;停止 / 未通过 / 取消的方案不算,和页面口径一致"""
    cols = 'SECURITY_CODE,REPORT_DATE,PRETAX_BONUS_RMB,EX_DIVIDEND_DATE,PLAN_NOTICE_DATE,ASSIGN_PROGRESS'
    rows = dc('RPT_SHAREBONUS_DET', cols, f"(REPORT_DATE>='{YEAR - 8}-01-01')(PRETAX_BONUS_RMB>0)", 'REPORT_DATE')
    by = {}
    for x in rows:
        if re.search('停止|未通过|取消', x.get('ASSIGN_PROGRESS') or ''):
            continue
        rd = (x.get('REPORT_DATE') or '')[:10]
        if not rd:
            continue
        by.setdefault(x['SECURITY_CODE'], []).append({
            'y': int(rd[:4]), 'ann': rd[5:7] == '12', 'ps': x['PRETAX_BONUS_RMB'] / 10,
            'ex': (x.get('EX_DIVIDEND_DATE') or '')[:10], 'notice': (x.get('PLAN_NOTICE_DATE') or '')[:10],
        })
    return by


def dps_at(recs, d):
    """和页面 dpsAt 相同:最近一个已公告年报方案的财年全年分红,过了次年 6 月底改用近 12 个月除息的分红"""
    ok = lambda e: (e['notice'] or e['ex'] or '9') <= d
    ys = [e['y'] for e in recs if e['ann'] and ok(e)]
    if ys:
        Y = max(ys)
        if d <= f'{Y + 2}-06-30':
            return sum(e['ps'] for e in recs if ok(e) and e['y'] == Y)
    frm = (date.fromisoformat(d) - timedelta(days=365)).isoformat()
    return sum(e['ps'] for e in recs if e['ex'] and frm < e['ex'] <= d)


def by_year(recs):
    b = {}
    for e in recs:
        b[e['y']] = b.get(e['y'], 0) + e['ps']
    return b


def steady_yield(recs, b, px):
    """最近一个财年的分红超过前三年平均的 2 倍,当作特别分红,改用近三个财年平均重算股息率"""
    ys = [e['y'] for e in recs if e['ann'] and (e['notice'] or e['ex'] or '9') <= TODAY]
    if not ys:
        return None
    fy = max(ys)
    prev = [b.get(y, 0) for y in (fy - 1, fy - 2, fy - 3)]
    if sum(prev) > 0 and b.get(fy, 0) > 2 * sum(prev) / 3:
        return sum(b.get(y, 0) for y in (fy, fy - 1, fy - 2)) / 3 / px
    return None


def cons_years(b):
    if not b or max(b) < YEAR - 2:
        return 0
    n, y = 0, max(b)
    while b.get(y, 0) > 0:
        n, y = n + 1, y - 1
    return n


def fin(code):
    sec = code + ('.SH' if code[0] in '69' else '.BJ' if code[0] in '48' else '.SZ')
    q = urllib.parse.urlencode({'type': 'RPT_F10_FINANCE_MAINFINADATA', 'sty': 'APP_F10_MAINFINADATA', 'filter': f'(SECUCODE="{sec}")',
                                'p': 1, 'ps': 24, 'sr': -1, 'st': 'REPORT_DATE'})
    rows = ((get(f'https://datacenter.eastmoney.com/securities/api/data/get?{q}') or {}).get('result') or {}).get('data') or []
    num = lambda v: None if v in (None, '') else float(v)
    qs = [{'y': int(z['REPORT_DATE'][:4]), 'ann': z.get('REPORT_TYPE') == '年报', 'kf': num(z.get('KCFJCXSYJLR')), 'cf': num(z.get('MGJYXJJE'))} for z in rows]
    return {'fin': bool(re.search('银行|保险|证券', (rows[0].get('ORG_TYPE') or '') if rows else '')), 'qs': qs, 'ys': [z for z in qs if z['ann']][::-1]}


def check(f, b, strict):
    """返回不达标的原因列表;strict 用于新进池(近 3 年都要盈利),否则只看死雷口径"""
    why, ys, qs = [], f['ys'], f['qs']
    if len(ys) < 3:
        return ['年报不足 3 年']
    if strict:
        if any(z['kf'] is None or z['kf'] <= 0 for z in ys[-3:]):
            why.append('近 3 年扣非净利润有亏损')
    elif (ys[-1]['kf'] or 0) < 0 or (len(qs) >= 2 and (qs[0]['kf'] or 0) < 0 and (qs[1]['kf'] or 0) < 0):
        why.append('扣非净利润为负')
    if not f['fin']:
        y3 = [z for z in ys[-3:] if z['cf'] is not None]
        dsum, csum = sum(b.get(z['y'], 0) for z in y3), sum(z['cf'] for z in y3)
        if len(y3) >= 2 and dsum > 0 and csum / dsum < 1:
            why.append(f'近 3 年经营现金流 / 分红 {csum / dsum:.2f}')
    fy = ys[-1]['y']
    if not b.get(fy) and not b.get(fy - 1):
        why.append('连续两年没分红')
    return why


# 行业 → 红利类型和分组;页面按类型用不同的质量阈值和否决项。按顺序匹配,具体的写在前面
# (化学制药要先归医药,工程机械要先归机械,酒店餐饮不能被「酒」吃掉)
T_MAP = [
    ('银行', 'fin', '城商农商行'), ('保险', 'fin', '非银'), ('证券', 'fin', '非银'), ('多元金融', 'fin', '非银'),
    ('药', 'oth', '医药'), ('医', 'oth', '医药'), ('生物制品', 'oth', '医药'),
    ('电网设备', 'oth', '电力设备'), ('光伏设备', 'oth', '电力设备'), ('电池', 'oth', '电力设备'), ('电机', 'oth', '电力设备'),
    ('电力', 'stable', '火电综合能源'), ('燃气', 'stable', '燃气'), ('水务', 'stable', '水务环保'), ('环境', 'stable', '水务环保'), ('环保', 'stable', '水务环保'),
    ('通信服务', 'stable', '运营商'), ('电信', 'stable', '运营商'), ('公路', 'stable', '公路铁路'), ('铁路', 'stable', '公路铁路'),
    ('港口', 'oth', '港口'), ('机场', 'oth', '交运物流'), ('航空', 'oth', '交运物流'), ('物流', 'oth', '交运物流'),
    ('航运', 'cyc', '航运'), ('油服', 'cyc', '石油石化'), ('石油', 'cyc', '石油石化'), ('炼化', 'cyc', '石油石化'), ('油气', 'cyc', '石油石化'),
    ('煤炭', 'cyc', '煤炭'), ('工程机械', 'oth', '机械汽车'), ('基础建设', 'cyc', '建筑'), ('装修装饰', 'cyc', '建筑'), ('建筑', 'cyc', '建筑'),
    ('水泥', 'cyc', '建材'), ('建材', 'cyc', '建材'), ('玻璃', 'cyc', '建材'), ('钢', 'cyc', '化工钢铁'), ('化学', 'cyc', '化工钢铁'),
    ('化工', 'cyc', '化工钢铁'), ('化纤', 'cyc', '化工钢铁'), ('农化', 'cyc', '化工钢铁'), ('金属', 'cyc', '有色金属'), ('有色', 'cyc', '有色金属'),
    ('养殖', 'cyc', '养殖'), ('饲料', 'cyc', '养殖'), ('种植', 'cyc', '农业'), ('房地产', 'cyc', '地产'), ('造纸', 'cyc', '造纸'), ('包装', 'cyc', '造纸'),
    ('白色家电', 'cons', '白电'), ('黑色家电', 'cons', '白电'), ('厨卫', 'cons', '白电'), ('家电', 'cons', '白电'),
    ('酒店', 'cons', '消费服务'), ('旅游', 'cons', '消费服务'), ('饰品', 'cons', '消费服务'), ('化妆品', 'cons', '消费服务'), ('文娱', 'cons', '消费服务'),
    ('零售', 'cons', '消费服务'), ('专业服务', 'oth', '消费服务'),
    ('酒', 'cons', '食品饮料'), ('饮料', 'cons', '食品饮料'), ('乳', 'cons', '食品饮料'), ('食品', 'cons', '食品饮料'), ('调味', 'cons', '食品饮料'),
    ('纺织', 'cons', '家居纺服'), ('服装', 'cons', '家居纺服'), ('家居', 'cons', '家居纺服'),
    ('传媒', 'oth', '传媒'), ('出版', 'oth', '传媒'), ('游戏', 'oth', '传媒'), ('影视', 'oth', '传媒'), ('广告', 'oth', '传媒'), ('互联网', 'oth', '传媒'),
    ('车', 'oth', '机械汽车'), ('机械', 'oth', '机械汽车'), ('设备', 'oth', '机械汽车'),
    ('计算机', 'oth', '科技'), ('通信', 'oth', '科技'), ('电子', 'oth', '科技'), ('光学', 'oth', '科技'), ('半导体', 'oth', '科技'),
    ('贸易', 'oth', '贸易'),
]


T_ORDER = ['fin', 'stable', 'cons', 'cyc', 'oth']


def classify(board):
    bd = re.sub('[ⅡⅢ]', '', board or '')
    for k, t, sub in T_MAP:
        if k in bd:
            return t, sub
    return 'oth', bd or '其他'


def seed():
    """第一次运行时用页面里手工维护的名单起步,之后由扫描增减"""
    src = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
    m = re.search(r'const POOL_RAW = \{\n(.*?)\n\};', src, re.S)
    out = []
    for line in m.group(1).splitlines():
        t = re.match(r'\s*(\w+): \{', line)
        if not t:
            continue
        for sub, codes in re.findall(r"(\S+?): '([\d ]+)'", line):
            out += [{'c': c, 't': t.group(1), 'sub': sub, 'since': ''} for c in codes.split()]
    return out


def bump(st, code, why):
    """连续计数;两次计数至少隔 5 天,同一周手动多跑几次不会提前凑够"""
    s = st.get(code)
    if s and (date.fromisoformat(TODAY) - date.fromisoformat(s['d'])).days < STREAK_GAP:
        s['why'] = why
        return s['n']
    st[code] = {'n': (s['n'] if s else 0) + 1, 'd': TODAY, 'why': why}
    return st[code]['n']


def main(dry, force, admit):
    """admit:候选这次达标就直接进池,不等第二次确认(手动起步时用)"""
    old = json.load(open(OUT, encoding='utf-8')) if os.path.exists(OUT) else {}
    if not dry and not force and (old.get('at') or '').startswith(TODAY):
        log(f'今天 {old["at"][11:16]} 已经扫过,跳过(要重扫加 --force)')
        return
    members = {x['c']: x for x in old.get('list') or seed()}
    log(f'名单 {len(members)} 只' + ('' if old else '(首次运行,用页面里的手工名单起步)'))

    day, mk = market()
    log(f'行情 {day} · 全市场 {len(mk)} 只')
    bn = bonus()
    log(f'分红记录覆盖 {len(bn)} 只')

    base = {}
    for code, r in mk.items():
        recs, px = bn.get(code), r.get('CLOSE_PRICE') or 0
        if not recs or px <= 0:
            continue
        b = by_year(recs)
        yld = dps_at(recs, TODAY) / px
        base[code] = {'n': r['SECURITY_NAME_ABBR'], 'board': r.get('BOARD_NAME') or '', 'cap': r.get('TOTAL_MARKET_CAP') or 0,
                      'yld': yld, 'yldE': min(yld, steady_yield(recs, b, px) or yld), 'cons': cons_years(b), 'b': b}
    main_board = lambda c: c[:2] in ('60', '00', '30', '68')
    st_name = lambda n: bool(re.search('ST|退', n))
    pre = [c for c, x in base.items() if c not in members and main_board(c) and not st_name(x['n'])
           and x['yldE'] >= MIN_YIELD and x['cons'] >= MIN_CONS and x['cap'] >= MIN_CAP]
    spec = sum(1 for c, x in base.items() if c not in members and x['yld'] >= MIN_YIELD > x['yldE'] and x['cap'] >= MIN_CAP)
    log(f'粗筛:股息率 ≥3% 且连续分红 ≥{MIN_CONS} 年且市值 ≥100 亿的新候选 {len(pre)} 只(特别分红按三年平均重算后挡掉 {spec} 只)')

    todo = pre + [c for c in members if c in base]
    fins = {}
    for i, c in enumerate(todo):
        try:
            fins[c] = fin(c)
        except Exception as e:
            log('  财报失败', c, e)
        if i % 50 == 49:
            log(f'  财报 {i + 1}/{len(todo)}')
        time.sleep(.35)

    if dry:
        boards = {}
        for c in pre:
            boards.setdefault(base[c]['board'], []).append(base[c]['n'])
        for bd, ns in sorted(boards.items(), key=lambda x: -len(x[1])):
            log(f'  {bd} → {classify(bd)} · {len(ns)} 只 · {"、".join(ns[:6])}')

    st_in, st_out = old.get('enter') or {}, old.get('leave') or {}
    add, drop, wait = [], [], []
    for c in pre:
        f = fins.get(c)
        if not f:
            if c in st_in:
                wait.append({'c': c, 'n': base[c]['n'], 'yld': round(base[c]['yldE'], 4), 'cnt': st_in[c]['n']})
            continue
        why = check(f, base[c]['b'], True)
        if why:
            st_in.pop(c, None)
            continue
        n = bump(st_in, c, '')
        if n >= STREAK or admit:
            t, sub = classify(base[c]['board'])
            add.append({'c': c, 'n': base[c]['n'], 't': t, 'sub': sub, 'since': TODAY})
            st_in.pop(c, None)
        else:
            wait.append({'c': c, 'n': base[c]['n'], 'yld': round(base[c]['yldE'], 4), 'cnt': n})
    for c in list(st_in):
        if c not in pre:
            st_in.pop(c)

    for c, m in members.items():
        if c not in mk:
            continue
        x, m['n'] = base.get(c), mk[c]['SECURITY_NAME_ABBR']
        if st_name(m['n']):
            drop.append({**m, 'why': '名称带 ST / 退', 'd': TODAY})
            continue
        why = []
        if x is None:
            why = ['近年没有现金分红']
        else:
            if x['yld'] < KEEP_YIELD:
                why.append(f'股息率 {x["yld"] * 100:.2f}% 不到 2.5%')
            if c in fins:
                why += check(fins[c], x['b'], False)
        if not why:
            st_out.pop(c, None)
            continue
        if bump(st_out, c, '、'.join(why)) >= STREAK:
            drop.append({**m, 'why': '、'.join(why), 'd': TODAY})
            st_out.pop(c, None)

    gone_codes = {x['c'] for x in drop}
    lst = [m for c, m in members.items() if c not in gone_codes] + add
    for m in lst:
        m.setdefault('n', base.get(m['c'], {}).get('n', m['c']))
    hist = old.get('log') or []
    if add or drop:
        hist = [{'d': TODAY, 'add': [[x['c'], x['n']] for x in add], 'del': [[x['c'], x['n'], x['why']] for x in drop]}] + hist
    gone = (drop + [g for g in old.get('gone') or [] if g['c'] not in {m['c'] for m in lst}])[:120]
    out = {
        'v': 1, 'day': day, 'at': NOW.isoformat(timespec='seconds'),
        'rule': {'yield': MIN_YIELD, 'keep': KEEP_YIELD, 'cons': MIN_CONS, 'cap': MIN_CAP, 'streak': STREAK},
        'stat': {'market': len(mk), 'payers': len(base), 'pre': len(pre), 'list': len(lst)},
        'list': sorted(lst, key=lambda m: (T_ORDER.index(m['t']) if m['t'] in T_ORDER else 9, m['sub'], m['c'])),
        'wait': sorted(wait, key=lambda w: -w['yld']),
        'warn': [{'c': c, 'n': members[c].get('n', c), 'why': s['why'], 'cnt': s['n']} for c, s in st_out.items() if c in members],
        'gone': gone, 'log': hist[:30], 'enter': st_in, 'leave': st_out,
    }
    log(f'结果:名单 {len(lst)} 只 · 新增 {len(add)} · 移出 {len(drop)} · 待确认进池 {len(wait)} · 待确认移出 {len(out["warn"])}')
    for x in drop:
        log(f'  移出 {x["c"]} {x.get("n", "")}:{x["why"]}')
    if dry:
        for w in out['warn']:
            log(f'  待确认移出 {w["c"]} {w["n"]}:{w["why"]}')
        for w in wait[:40]:
            log(f'  待确认进池 {w["c"]} {w["n"]} {w["yld"] * 100:.2f}%')
        return
    with open(OUT, 'w', encoding='utf-8') as fp:
        json.dump(out, fp, ensure_ascii=False, separators=(',', ':'))
        fp.write('\n')


if __name__ == '__main__':
    main('--dry' in sys.argv, '--force' in sys.argv, '--admit' in sys.argv)

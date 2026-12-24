/** Independent, local checks. Never infer a missing amount from these matches. */
type Direction = 'income' | 'expense';
type Candidate = { amountMinor?: number | undefined; type?: Direction | undefined };
interface Price { cents: number; direction?: Direction | undefined }
const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

function integer(word: string): number {
  let large = 0, group = 0, part = 0;
  for (const ch of word) {
    const unit = units[ch];
    if (unit === 10000) {
      large += (group + part) * unit;
      group = part = 0;
    } else if (unit) {
      group += (part || 1) * unit;
      part = 0;
    } else part = part * 10 + (digits[ch] ?? Number(ch));
  }
  return large + group + part;
}

function prices(raw: string): Price[] {
  const text = raw.normalize('NFKC').replace(/(?:星期|礼拜|周)[一二三四五六日天]/g, '当天').replace(/(?:上午|下午|早上|晚上|中午)?[0-9一二三四五六七八九十]{1,2}[:：][0-5][0-9](?::[0-5][0-9])?/g, '时刻').replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1').replace(/\s+/g, '');
  const pattern = /([0-9零〇一二两三四五六七八九十百千万]+)(?:[.点]([0-9零〇一二两三四五六七八九]+))?(?:(元|块|角|毛|分)钱?)?(?:([0-9零〇一二两三四五六七八九]{1,2})(角|毛|分)?(?:([0-9一二两三四五六七八九])分)?)?/g;
  const result: Price[] = [];
  let previous = 0;
  for (const match of text.matchAll(pattern)) {
    const [whole, major, decimal, unit, extra, suffix, fen] = match;
    const before = text.slice(previous, match.index);
    const after = text.slice(match.index! + whole.length);
    if (!unit && (/(?:第|尾号|订单号|编号|手机号|电话|卡号|单号)$/.test(before) ||
        /^(?:号|路|线|年|月|日|点|时|场|盒|顿|碗|串|款|罐|颗|桶|分钟|秒|周|天|个|次|杯|件|张|瓶|份|袋|斤|公斤|公里|公里数|人|位|笔|折|成|:|\/|%|楼|层|台|只|双|本|家|箱|辆|支|晚|共|起|下)/.test(after) ||
        /[:/]\s*$/.test(before) || (decimal && whole.includes('点') && /(?:上午|下午|晚上|早上|中午)$/.test(before)))) continue;
    if (unit === '分' && (/^(?:钟|秒)/.test(after) || /(?:点|时)$/.test(before))) continue;
    if (!unit && major === '零' && after.startsWith('食')) continue;
    if (!unit && major === '一' && /^(?:共|起|笔|个|下|次|瓶|顿|碗|张|些|盒|单|直|份|样)/.test(after)) continue;
    let cents = integer(major!) * (unit === '角' || unit === '毛' ? 10 : unit === '分' ? 1 : 100);
    if (decimal) cents += decimal.length > 2 ? NaN : integer(decimal) * (decimal.length === 1 ? 10 : 1);
    if (extra) cents += integer(extra) * (suffix === '分' || extra.length === 2 || unit === '毛' || unit === '角' ? 1 : 10);
    if (fen) cents += integer(fen);
    const income = /(?:收到|收入|到账|进账|赚了|入账工资|工资到账|工资|奖金|薪水|获得奖金|退回|收到退款)/.test(before);
    const expense = /(?:支出|消费|付款|付了|支付|花了|花费|扣款|转出|买了|交了|扣了)/.test(before);
    const direction = income === expense ? undefined : income ? 'income' : 'expense';
    if (/(?:不是|原价|标价|优惠了|减免|优惠券|折扣|满减|立减|每杯|每件|单价)$/.test(before)) continue;
    const total = /(?:合计|总计|一共|总共|共计|实付|实际支付|最后付了|实际花了|共)$/.test(before);
    if (total && result.length) {
      const sum = result.reduce((s, r) => s + r.cents, 0);
      if (result.length > 1 && sum === cents) continue;
      if (result.length === 1) result.pop();
    }
    result.push({ cents, direction });
    previous = match.index! + whole.length;
  }
  return result;
}

export function inspectVoiceEvidence(transcript: string, entries: readonly Candidate[]) {
  const amounts = prices(transcript);
  const overflow = amounts.length > 5 || entries.length > 5;
  const extra = amounts.length > entries.length;
  // A missing price in a multi-entry utterance may be on any row. Preserve order
  // among the priced rows, and never reuse evidence for a second transaction.
  let cursor = 0;
  const rows = entries.map((entry, index) => {
    const aligned = amounts.length === entries.length;
    const price = aligned ? amounts[index] : entry.amountMinor == null ? undefined : amounts[cursor++];
    const direction = price?.direction;
    return {
      checkType: !entry.type || (direction != null && entry.type !== direction),
      checkAmount: entry.amountMinor != null && (!price || price.cents !== entry.amountMinor),
    };
  });
  return { overflow, extra, rows };
}

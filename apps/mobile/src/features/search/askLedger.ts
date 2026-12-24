import { localDateKey } from '../../utils/date';
import { presetDates, type LedgerSearchDraft, type SearchCategory } from './ledgerSearch';

type Named = SearchCategory & { type: 'expense' | 'income'; isArchived?: boolean };
const aliases: Record<string, string> = {
  吃饭: '餐饮', 吃喝: '餐饮', 午饭: '午餐', 晚饭: '晚餐', 早饭: '早餐',
  出租车: '打车', 网约车: '打车', 咖啡: '咖啡奶茶', 奶茶: '咖啡奶茶',
};

/** Only returns an ordinary search filter. No remote calls, SQL or write operations. */
export function askLedger(text: string, categories: readonly Named[], now = new Date()): LedgerSearchDraft | null {
  const phrase = text.replace(/[？?。！!\s，,]/g, '').replace(/^(?:我想查一下|帮我查一下|帮我查|查一下|我)/, '');
  const match = /^(上个月|上月|这个月|本月|这月|今天|昨天|本周|这周|今年|最近[七7]天|近[七7]天|最近30天|近30天)(.*)$/.exec(phrase);
  if (!match) return null;
  const [, range, tail = ''] = match;
  if (/(?:转账|余额|最多|最少|比较|相比|平均|还是|或者|预算|删除|修改|记一笔|昨天|今天|上月|上个月|本月)/.test(tail)) return null;
  const income = /(?:收入|赚了|到账|进账|工资|奖金)/.test(tail);
  if (income && /(?:支出|花了|花费)/.test(tail)) return null;
  const type = income ? 'income' : 'expense';
  const subject = tail.replace(/^(?:我|的|在|喝了|喝|买了|买|坐了|坐)/, '').replace(/(?:的)?(?:一共|共计|总共|合计|总)?(?:消费了|消费|开销|花费了|花费|花了|花|支出|收入|赚了|到账|进账|是)?(?:有|了)?(?:多少钱|多少元|多少次|多少笔|多少|几次|几笔)?$/, '');
  if (subject.length > 16 || /[0-9]|多少|几次|几笔|和|以及/.test(subject)) return null;
  const eligible = categories.filter(c => c.type === type && !c.isArchived);
  const names = [subject, aliases[subject]].filter(Boolean);
  const category = names.map(n => eligible.find(c => c.name === n && c.parentId === null) ??
    eligible.find(c => c.name === n)).find(Boolean);
  const today = localDateKey(now);
  const daysAgo = (days: number) => localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
  const dates = range === '昨天' ? { startDate: daysAgo(1), endDate: daysAgo(1) }
    : range === '今年' ? { startDate: now.getFullYear() + '-01-01', endDate: today }
    : range === '本周' || range === '这周' ? { startDate: daysAgo((now.getDay() + 6) % 7), endDate: today }
    : range?.includes('30') ? { startDate: daysAgo(29), endDate: today }
    : presetDates(range === '今天' ? '今天' : range?.startsWith('上') ? '上月' : range?.includes('天') ? '近7天' : '本月', now);
  return { ...dates, type, query: category ? '' : subject, categoryId: category?.id ?? null };
}

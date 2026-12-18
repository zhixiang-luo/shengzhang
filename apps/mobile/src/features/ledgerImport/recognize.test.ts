import { afterEach, expect, it, vi } from 'vitest';
import { recognizeHeaders, standardHeaderMapping } from './recognize';

afterEach(() => vi.unstubAllGlobals());

it('识别标准列不联网，单金额缺方向仍需确认', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(await recognizeHeaders(['日期', '金额', '收支', '币种', '交易状态']))
    .toMatchObject({ local: true, status: 'ready', mapping: { currency: 3, status: 4 } });
  expect(await recognizeHeaders(['日期', '收入', '支出'])).toMatchObject({ local: true, status: 'ready' });
  expect(await recognizeHeaders(['日期', '金额'])).toMatchObject({ local: true, status: 'needs_confirmation' });
  expect(fetch).not.toHaveBeenCalled();
});

it('未知列、重复列和含混金额不自动通过，数据行不发送', async () => {
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  expect(standardHeaderMapping(['日期', '交易日期', '金额'])).toBeNull();
  expect(standardHeaderMapping(['日期', '收入', '金额'])).toBeNull();
  await expect(recognizeHeaders(['2026-11-01', '20'])).rejects.toThrow('列名');
  expect(fetch).not.toHaveBeenCalled();
  const headers = ['日期', '金额', '未知状态'];
  await expect(recognizeHeaders(headers)).rejects.toThrow('重试');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ headers });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeepSeekStructuredParser } from './deepseek-llm.js';

const parser = new DeepSeekStructuredParser('test-key', 'https://api.deepseek.com', 'deepseek-chat');

describe('DeepSeekStructuredParser', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ['昨天午餐二十，十二月一号打车十元', [16, 1], [16, 1]],
    ['昨天午餐二十，今天打车十元', [16, 17], [16, 17]],
    ['昨天午餐二十，打车十元', [16, null], [16, 17]],
    ['午餐二十，打车十元，都记在昨天', [null, null], [16, 16]],
  ] as const)('keeps each spoken date scoped to its entry: %s', async (transcript, dates, expected) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'));
    const entries = dates.map(day => ({
      amountMinor: 1000, occurredAt: day ? new Date(Date.UTC(2026, 11, day, 4)).toISOString() : null,
    }));
    vi.stubGlobal('fetch', async () => Response.json({
      choices: [{ message: { content: JSON.stringify({ entries }) } }],
    }));
    const parsed = await parser.parse({ transcript, timezone: 'Asia/Shanghai', categories: [] });
    expect(parsed.entries.map(row => new Date(row.occurredAt!).getUTCDate())).toEqual(expected);
  });

  it('parses structured entries and reports missing amounts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    entries: [
                      {
                        type: 'expense',
                        amountMinor: 2500,
                        categoryPath: ['支出', '餐饮', '午餐'],
                        note: '午饭',
                      },
                      {
                        type: 'expense',
                        categoryPath: ['交通', '打车'],
                        note: '打车',
                      },
                    ],
                    unresolvedFields: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const result = await parser.parse({
      transcript: '午饭25，打车',
      timezone: 'Asia/Shanghai',
      categories: [
        { name: '餐饮', type: 'expense', children: ['午餐'] },
        { name: '交通', type: 'expense', children: ['打车'] },
      ],
    });

    expect(result.entries).toHaveLength(2);
    expect(result.unresolvedFields).toEqual(['entries[1].amountMinor']);
  });

  it('rejects non-json model output', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'not-json' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(
      parser.parse({ transcript: '午饭', timezone: 'Asia/Shanghai', categories: [] }),
    ).rejects.toThrow('LLM_INVALID_JSON');
  });

  it('uses the current time when the transcript has no temporal expression', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    entries: [
                      {
                        type: 'income',
                        amountMinor: 20000,
                        categoryPath: ['工资'],
                        occurredAt: '2026-01-01T12:00:00+08:00',
                        note: '收入',
                      },
                    ],
                    unresolvedFields: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const before = Date.now();
    const result = await parser.parse({
      transcript: '收入200',
      timezone: 'Asia/Shanghai',
      categories: [{ name: '工资', type: 'income', children: [] }],
    });
    const after = Date.now();
    const occurredAt = new Date(result.entries[0]?.occurredAt ?? '').getTime();

    expect(occurredAt).toBeGreaterThanOrEqual(before);
    expect(occurredAt).toBeLessThanOrEqual(after);
  });
});

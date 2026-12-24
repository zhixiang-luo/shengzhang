import { describe, expect, it } from 'vitest';

import {
  VoiceSaveError,
  classifyVoiceSaveDatabaseError,
  normalizedVoiceSaveError,
  voiceSaveDatabaseError,
} from './voiceSaveError';

describe('voice save error codes', () => {
  it.each([
    ['SQLITE_BUSY: database is locked', 'database_busy'],
    ['SQLITE_CONSTRAINT: UNIQUE constraint failed', 'database_constraint'],
    ['SQLITE_IOERR: disk I/O error', 'database_storage'],
    ['transaction rejected', 'database_error'],
  ] as const)('classifies %s', (message, expected) => {
    expect(classifyVoiceSaveDatabaseError(new Error(message))).toBe(expected);
  });

  it.each([
    [5, 'database_busy'],
    [19, 'database_constraint'],
    [13, 'database_storage'],
    [999, 'database_error'],
  ] as const)('classifies native SQLite code %s', (code, expected) => {
    expect(
      classifyVoiceSaveDatabaseError(
        Object.assign(new Error('native SQLite failure'), { code }),
      ),
    ).toBe(expected);
  });

  it('gives a safe, actionable message instead of database details', () => {
    const error = voiceSaveDatabaseError(new Error('database is locked'));

    expect(error).toBeInstanceOf(VoiceSaveError);
    expect(error).toMatchObject({
      code: 'database_busy',
      message: '账本正在更新，请稍后重试。',
    });
  });

  it('labels errors without a stable code as unknown', () => {
    expect(normalizedVoiceSaveError('unexpected')).toMatchObject({
      code: 'unknown',
      message: '记账失败，请重试。',
    });
  });
});

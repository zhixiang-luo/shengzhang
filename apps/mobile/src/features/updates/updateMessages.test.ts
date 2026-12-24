import { describe, expect, it } from 'vitest';

import { toUpdateFailureMessage } from './updateMessages';

describe('toUpdateFailureMessage', () => {
  it('tells the user what to do after a network timeout', () => {
    expect(toUpdateFailureMessage(new Error('The request timed out'))).toBe(
      '网络连接超时，请稍后重试。手动记账仍可使用。',
    );
  });

  it('explains when the installed runtime cannot use the current OTA channel', () => {
    expect(
      toUpdateFailureMessage(new Error('No compatible update for runtimeVersion')),
    ).toBe('当前安装包无法直接更新。请先导出并验证备份，再从官网下载最新版覆盖安装，不要先卸载。');
  });

  it('hides technical exception text from the user', () => {
    expect(toUpdateFailureMessage(new Error('java.net.UnknownHostException'))).toBe(
      '检查更新失败，请检查网络后重试。手动记账仍可使用。',
    );
  });
});

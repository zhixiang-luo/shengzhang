export function toUpdateFailureMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  const normalized = detail.toLowerCase();

  if (
    normalized.includes('timed out') ||
    normalized.includes('timeout') ||
    normalized.includes('abort')
  ) {
    return '网络连接超时，请稍后重试。手动记账仍可使用。';
  }

  if (
    normalized.includes('runtime') ||
    normalized.includes('compatible') ||
    normalized.includes('channel')
  ) {
    return '当前安装包无法直接更新。请先导出并验证备份，再从官网下载最新版覆盖安装，不要先卸载。';
  }

  return '检查更新失败，请检查网络后重试。手动记账仍可使用。';
}

import type { VoiceSaveErrorCode } from '@shengzhang/contracts';

const DEFAULT_SAVE_ERROR_MESSAGE = '记账失败，请重试。';

export class VoiceSaveError extends Error {
  constructor(
    readonly code: VoiceSaveErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VoiceSaveError';
  }
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    const nativeError = error as Error & { code?: unknown; errno?: unknown };
    return [error.name, error.message, nativeError.code, nativeError.errno]
      .filter((value) => value !== undefined && value !== null)
      .join(' ');
  }
  if (typeof error === 'object' && error !== null) {
    const nativeError = error as { code?: unknown; errno?: unknown; message?: unknown };
    return [nativeError.message, nativeError.code, nativeError.errno]
      .filter((value) => value !== undefined && value !== null)
      .join(' ');
  }
  return String(error ?? '');
}

function nativeErrorCode(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'number' && Number.isInteger(code) ? code & 0xff : null;
}

export function voiceSaveErrorMessage(
  error: unknown,
  fallback = DEFAULT_SAVE_ERROR_MESSAGE,
): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

export function classifyVoiceSaveDatabaseError(error: unknown): VoiceSaveErrorCode {
  const primaryCode = nativeErrorCode(error);
  if (primaryCode === 5 || primaryCode === 6) return 'database_busy';
  if (primaryCode === 19) return 'database_constraint';
  if ([8, 10, 11, 13, 14, 26].includes(primaryCode ?? -1)) {
    return 'database_storage';
  }

  const details = errorDetails(error).toLowerCase();
  if (
    /sqlite_(?:ioerr|full|readonly|corrupt|notadb|cantopen)|disk i\/o|disk is full|read-only|malformed/.test(
      details,
    )
  ) {
    return 'database_storage';
  }
  if (
    /sqlite_constraint|constraint failed|unique constraint|foreign key constraint|not null constraint/.test(
      details,
    )
  ) {
    return 'database_constraint';
  }
  if (/sqlite_busy|sqlite_locked|database is locked|\bbusy\b/.test(details)) {
    return 'database_busy';
  }
  return 'database_error';
}

export function voiceSaveDatabaseError(error: unknown): VoiceSaveError {
  return new VoiceSaveError(
    classifyVoiceSaveDatabaseError(error),
    voiceSaveErrorMessage(error),
  );
}

export function normalizedVoiceSaveError(error: unknown): VoiceSaveError {
  if (error instanceof VoiceSaveError) return error;
  return new VoiceSaveError('unknown', voiceSaveErrorMessage(error));
}

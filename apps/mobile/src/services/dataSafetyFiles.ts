import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { MAX_IMPORT_FILE_BYTES } from '../features/ledgerImport/limits';

export interface PickedBackupFile {
  name: string;
  text: string;
}

export async function pickBackupFile(): Promise<PickedBackupFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'text/json', 'text/plain'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (!asset) throw new Error('没有选择备份文件');
  return readPickerCopy(asset.uri, async file => ({ name: asset.name, text: await file.text() }));
}

export function readImportFile(asset: { uri: string; size?: number }) {
  return readPickerCopy(asset.uri, async file => {
    const size = asset.size ?? file.size;
    if (!size || size > MAX_IMPORT_FILE_BYTES) throw new Error('请选择 5 MB 以内的非空账单文件。');
    return file.bytes();
  });
}

async function readPickerCopy<T>(uri: string, read: (file: File) => Promise<T>): Promise<T> {
  const file = new File(uri);
  try {
    return await read(file);
  } finally {
    // Only the picker-generated copy is disposable. Never delete the source URI.
    try {
      const pickerCache = new File(Paths.cache, 'DocumentPicker', file.name);
      if (pickerCache.uri === file.uri && file.exists) file.delete();
    } catch { /* The OS can reclaim its cache. */ }
  }
}

export async function shareTextFile(options: {
  content: string;
  fileName: string;
  mimeType: string;
  dialogTitle: string;
}): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('当前设备不支持系统文件分享');
  }
  const file = new File(Paths.cache, options.fileName);
  if (file.exists) file.delete();
  file.create({ intermediates: true, overwrite: true });
  try {
    await file.write(options.content);
    await Sharing.shareAsync(file.uri, {
      dialogTitle: options.dialogTitle,
      mimeType: options.mimeType,
    });
  } finally {
    if (file.exists) file.delete();
  }
}

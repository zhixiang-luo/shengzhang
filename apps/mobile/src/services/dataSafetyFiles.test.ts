import { beforeEach, expect, it, vi } from 'vitest';
import { pickBackupFile, readImportFile, shareTextFile } from './dataSafetyFiles';

const io = vi.hoisted(() => ({
  pick: vi.fn(), remove: vi.fn(), read: vi.fn(), write: vi.fn(), share: vi.fn(),
}));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: io.pick }));
vi.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: io.share }));
vi.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: class {
    uri: string;
    name: string;
    exists: boolean;
    constructor(...parts: string[]) {
      this.uri = parts.join('/');
      this.name = this.uri.split('/').at(-1)!;
      this.exists = parts.length === 1;
    }
    create() { this.exists = true; }
    delete() { io.remove(this.uri); this.exists = false; }
    text = io.read;
    bytes = io.read;
    write = io.write;
  },
}));

beforeEach(() => vi.resetAllMocks());

it('cleans import copies after reading, size rejection and I/O failure without deleting originals', async () => {
  const uri = 'file:///cache/DocumentPicker/import.csv';
  const bytes = new Uint8Array([65]);
  io.read.mockResolvedValueOnce(bytes).mockRejectedValueOnce(new Error('read')).mockResolvedValueOnce(bytes);
  expect(await readImportFile({ uri, size: 1 })).toEqual(bytes);
  await expect(readImportFile({ uri, size: 6 * 1024 * 1024 })).rejects.toThrow('5 MB');
  await expect(readImportFile({ uri, size: 1 })).rejects.toThrow('read');
  await readImportFile({ uri: 'content://shared/import.csv', size: 1 });
  expect(io.remove.mock.calls).toEqual([[uri], [uri], [uri]]);
});

it('leaves the selected source and files outside the picker cache intact', async () => {
  io.read.mockResolvedValue('example');
  for (const uri of ['file:///documents/sample.json', 'file:///cache/other/sample.json', 'content://shared/sample.json']) {
    io.pick.mockResolvedValueOnce({ canceled: false, assets: [{ name: 'sample.json', uri }] });
    expect((await pickBackupFile())?.text).toBe('example');
  }
  io.pick.mockResolvedValueOnce({ canceled: true });
  expect(await pickBackupFile()).toBeNull();
  expect(io.remove).not.toHaveBeenCalled();
});

it('cleans only the temporary picker copy even on read error', async () => {
  const uri = 'file:///cache/DocumentPicker/copy.json';
  io.pick.mockResolvedValue({ canceled: false, assets: [{ name: 'original.json', uri }] });
  io.read.mockRejectedValueOnce(new Error('read'));
  await expect(pickBackupFile()).rejects.toThrow('read');
  expect(io.remove).toHaveBeenCalledExactlyOnceWith(uri);
});

it.each(['write', 'share'])('removes the app export on %s failure', async step => {
  (step === 'write' ? io.write : io.share).mockRejectedValueOnce(new Error(step));
  await expect(shareTextFile({
    content: 'example', fileName: 'sample.json', mimeType: 'application/json', dialogTitle: '导出',
  })).rejects.toThrow(step);
  expect(io.remove).toHaveBeenCalledExactlyOnceWith('file:///cache/sample.json');
});

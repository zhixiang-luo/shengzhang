import { type ImportMapping } from '@shengzhang/contracts';
import { formatCents } from '@shengzhang/domain';
import * as Crypto from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon } from '../components/Icon';
import { useDatabase } from '../db/DatabaseProvider';
import { normalizeImportRows, parseImportFile, type ImportSheet } from '../features/ledgerImport/files';
import { mappingLabels, recognizeHeaders, standardHeaderMapping } from '../features/ledgerImport/recognize';
import { commitImport, previewImport } from '../features/ledgerImport/storage';
import { colors, radii, spacing } from '../theme/tokens';
import { localDateKey } from '../utils/date';

type Preview = Awaited<ReturnType<typeof previewImport>>;
type Invalid = { row: number; reason: string };
type DisplayRow = { entry: Preview[number] } | { issue: Invalid };
type Workbook = { name: string; hash: string; sheets: ImportSheet[] };
const statusLabel = {
  new: '可新增',
  duplicate: '已导入',
  possible: '可能重复',
  changed: '流水内容有变化',
};

function Action({
  text,
  onPress,
  disabled,
  primary,
}: {
  text: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.action, primary && styles.primary, disabled && styles.disabled]}
    >
      <Text style={[styles.actionText, primary && styles.primaryText]}>{text}</Text>
    </Pressable>
  );
}

export default function ImportLedgerScreen() {
  const db = useDatabase();
  const lock = useRef(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [workbook, setWorkbook] = useState<Workbook | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [headerLine, setHeaderLine] = useState('1');
  const [source, setSource] = useState('');
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [isLocal, setIsLocal] = useState(false);
  const [positive, setPositive] = useState<'expense' | 'income' | null>(null);
  const [confirmDirection, setConfirmDirection] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [issues, setIssues] = useState<Invalid[]>([]);
  const [selected, setSelected] = useState(new Set<number>());
  const [done, setDone] = useState('');
  const sheet = workbook?.sheets[sheetIndex];
  const headerIndex = Number(headerLine) - 1;
  const headers = sheet?.rows[headerIndex] ?? [];
  const localHeaders = standardHeaderMapping(headers) !== null;
  const fileKey = workbook ? `${workbook.hash}:${sheetIndex}` : '';

  function resetMapping() {
    setMapping(null);
    setPositive(null);
    setConfirmDirection(false);
    setPreview(null);
    setIssues([]);
    setError('');
    setSelected(new Set());
  }
  async function run(label: string, work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作没有完成，请重试。');
    } finally {
      lock.current = false;
      setBusy('');
    }
  }
  async function pick() {
    const result = await DocumentPicker.getDocumentAsync({
      type: '*/*',
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    const file = new File(asset.uri);
    const size = asset.size ?? file.size;
    if (!size || size > 5 * 1024 * 1024) throw new Error('请选择 5 MB 以内的非空账单文件。');
    const bytes = await file.bytes();
    const sheets = await parseImportFile(asset.name, bytes);
    if (!sheets.length) throw new Error('文件中没有可读取的工作表。');
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, Uint8Array.from(bytes));
    const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    resetMapping();
    setSheetIndex(0);
    setHeaderLine('1');
    setDone('');
    setWorkbook({ name: asset.name, hash, sheets });
  }
  async function recognize() {
    if (!sheet || !Number.isInteger(headerIndex) || headerIndex < 0 || !headers.length)
      throw new Error('请指定含列名的行。');
    if (!source.trim()) throw new Error('请填写来源账本，例如「小星 · 日常」，下次导入同一账本时沿用。');
    const result = await recognizeHeaders(headers);
    if (result.status === 'not_a_ledger')
      throw new Error('没有识别出逐笔账单。请选择原 App 导出的明细，或改选表头行。');
    if (!('mapping' in result)) throw new Error('表头识别未完成，请重试。');
    setMapping(result.mapping);
    setIsLocal(result.local);
    setConfirmDirection(
      result.mapping.direction === undefined &&
        result.mapping.amount !== undefined,
    );
    setPositive(null);
  }
  async function buildPreview() {
    if (!sheet || !mapping || (confirmDirection && !positive)) return;
    const rows = normalizeImportRows(sheet, headerIndex, mapping, positive ?? 'income');
    const entries = await previewImport(db, rows.valid, fileKey, source.trim());
    setPreview(entries);
    setIssues(rows.invalid);
    setSelected(new Set(entries.filter((e) => e.status === 'new').map((e) => e.row.row)));
  }
  async function save() {
    if (!preview || !selected.size) return;
    const result = await commitImport(
      db,
      preview.map((e) => e.row),
      fileKey,
      source.trim(),
      [...selected],
      preview.filter((e) => e.status === 'possible' && selected.has(e.row.row)).map((e) => e.row.row),
    );
    setDone(
      `已新增 ${result.inserted} 笔账单${result.inserted < selected.size ? '，部分记录在保存前发生变化，已跳过，请重新预览。' : ''}`,
    );
    setPreview(null);
    setWorkbook(null);
    setMapping(null);
  }
  function toggle(row: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      return next;
    });
  }
  const shown: DisplayRow[] = [
    ...(preview ?? []).map((entry) => ({ entry })),
    ...issues.map((issue) => ({ issue })),
  ];
  const included = (preview ?? []).filter((e) => selected.has(e.row.row));
  const sum = (type: 'income' | 'expense') =>
    formatCents(included.reduce((n, e) => n + (e.row.type === type ? e.row.amountMinor : 0), 0));
  const selectedDates = included.map((e) => e.row.occurredAt).sort();
  return (
    <SafeAreaView style={styles.page} edges={['top', 'bottom']}>
      <View style={styles.bar}>
        <Pressable accessibilityLabel="返回" onPress={() => router.back()} style={styles.back}>
          <Icon name="back" size={19} color={colors.ink} />
        </Pressable>
        <Text style={styles.heading}>导入其他 App 的账单</Text>
      </View>
      <FlatList
        data={shown}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        keyExtractor={(item) => String('issue' in item ? item.issue.row : item.entry.row.row)}
        ListHeaderComponent={
          <View style={styles.group}>
            {done ? (
              <Text accessibilityLiveRegion="polite" style={styles.title}>
                {done}
              </Text>
            ) : null}
            <Text style={styles.body}>
              选择旧 App 导出的 CSV、XLSX 或扁平 JSON 逐笔账单。确认后追加到当前账本，已有记录会保留。
            </Text>
            <Action
              text={workbook ? `更换文件 · ${workbook.name}` : '选择账单文件'}
              disabled={!!busy}
              onPress={() => void run('读取文件', pick)}
            />
            {workbook && !preview ? (
              <>
                {workbook.sheets.length > 1 ? (
                  <>
                    <Text style={styles.label}>选择工作表</Text>
                    {workbook.sheets.map((s, i) => (
                      <Action
                        key={i}
                        text={`${i === sheetIndex ? '✓ ' : ''}${s.name}`}
                        disabled={!!busy}
                        onPress={() => {
                          setSheetIndex(i);
                          setHeaderLine('1');
                          resetMapping();
                        }}
                      />
                    ))}
                  </>
                ) : null}
                <Text style={styles.label}>来源账本</Text>
                <TextInput
                  accessibilityLabel="来源账本"
                  editable={!busy}
                  value={source}
                  onChangeText={(s) => {
                    setSource(s);
                    resetMapping();
                  }}
                  placeholder="例如：小星 · 日常（重复导入请用同名）"
                  maxLength={60}
                  style={styles.input}
                />
                <Text style={styles.label}>表头在第几行？</Text>
                <TextInput
                  accessibilityLabel="表头行号"
                  editable={!busy}
                  value={headerLine}
                  onChangeText={(v) => {
                    setHeaderLine(v);
                    resetMapping();
                  }}
                  keyboardType="number-pad"
                  maxLength={5}
                  style={styles.input}
                />
                <Text style={styles.body}>{headers.join(' · ') || '这一行没有列名'}</Text>
                {!mapping ? (
                  <>
                    <Text style={styles.body}>
                      {localHeaders
                        ? '已匹配标准表头，列名和账单明细都在本机处理。'
                        : '请确认上方只有列名。点击后仅将这一行发给声账的 AI 服务，账单明细在本机处理。'}
                    </Text>
                    <Action
                      primary
                      text={localHeaders ? '在本机识别' : '仅发送表头并识别'}
                      disabled={!!busy || !source.trim() || !headers.length}
                      onPress={() => void run('正在识别表头', recognize)}
                    />
                  </>
                ) : (
                  <>
                    <Text style={styles.label}>
                      {isLocal ? '已匹配本地标准表头' : '请核对 AI 识别的列'}
                    </Text>
                    <Text style={styles.body}>
                      {Object.entries(mapping)
                        .map(
                          ([field, index]) =>
                            `${mappingLabels[field as keyof ImportMapping]} ← 第 ${index + 1} 列 · ${headers[index]}`,
                        )
                        .join('\n')}
                    </Text>
                    {confirmDirection ? (
                      <>
                        <Text style={styles.label}>正数表示什么？负数将按相反方向处理。</Text>
                        {(['income', 'expense'] as const).map((t) => (
                          <Action
                            key={t}
                            disabled={!!busy}
                            text={`${positive === t ? '✓ ' : ''}正数是${t === 'income' ? '收入' : '支出'}`}
                            onPress={() => setPositive(t)}
                          />
                        ))}
                      </>
                    ) : null}
                    <Action
                      primary
                      text="核对无误，预览账单"
                      disabled={!!busy || (confirmDirection && !positive)}
                      onPress={() => void run('生成预览', buildPreview)}
                    />
                  </>
                )}
              </>
            ) : null}
            {preview ? (
              <>
                <Text style={styles.title}>核对导入明细</Text>
                <Text style={styles.body}>
                  {preview.filter((e) => e.status === 'duplicate').length} 笔已导入 ·{' '}
                  {preview.filter((e) => e.status === 'possible').length} 笔可能重复 ·{' '}
                  {preview.filter((e) => e.status === 'changed').length} 笔流水有变化 · {issues.length}{' '}
                  行无效
                </Text>
                <Text style={styles.label}>
                  所选收入 ¥{sum('income')}　支出 ¥{sum('expense')}
                </Text>
                {selectedDates.length ? (
                  <Text style={styles.body}>
                    {localDateKey(selectedDates[0]!)} 至{' '}
                    {localDateKey(selectedDates[selectedDates.length - 1]!)}
                  </Text>
                ) : null}
                <Text style={styles.body}>
                  可能重复的记录默认跳过。核对下方两笔信息后，点选可保留两笔。
                </Text>
                <Action
                  primary
                  text={`确认新增 ${selected.size} 笔`}
                  disabled={!selected.size || !!busy}
                  onPress={() => void run('写入账本', save)}
                />
                <Action
                  text="返回核对条件"
                  disabled={!!busy}
                  onPress={() => {
                    setPreview(null);
                    setIssues([]);
                  }}
                />
              </>
            ) : null}
            {busy ? (
              <View>
                <ActivityIndicator />
                <Text style={styles.body}>{busy}</Text>
              </View>
            ) : null}
            {error ? (
              <Text accessibilityLiveRegion="polite" style={styles.error}>
                {error}
              </Text>
            ) : null}
          </View>
        }
        renderItem={({ item }) => {
          if ('issue' in item)
            return (
              <Text style={styles.issue}>
                第 {item.issue.row} 行 · {item.issue.reason}
              </Text>
            );
          const { row, status, existing } = item.entry;
          return (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected.has(row.row) }}
              disabled={!!busy || status === 'duplicate' || status === 'changed'}
              onPress={() => toggle(row.row)}
              style={styles.item}
            >
              <Text style={styles.label}>
                {selected.has(row.row) ? '☑' : '☐'} 第 {row.row} 行 · {statusLabel[status]} ·{' '}
                {row.type === 'income' ? '+' : '−'}¥{formatCents(row.amountMinor)}
              </Text>
              <Text style={styles.body}>
                {localDateKey(row.occurredAt)}　{item.entry.categoryLabel}　{row.note}
              </Text>
              {existing ? (
                <Text style={styles.body}>
                  对照记录：{localDateKey(existing.occurredAt)}　
                  {existing.type === 'expense' ? '−' : '+'}¥{formatCents(existing.amountMinor)}　
                  {existing.note}
                </Text>
              ) : null}
            </Pressable>
          );
        }}
      />
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.canvas },
  bar: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg },
  heading: { fontSize: 19, fontWeight: '700', color: colors.ink },
  back: { height: 44, width: 44, alignItems: 'center', justifyContent: 'center' },
  content: { padding: spacing.lg, paddingBottom: 36 },
  group: { gap: spacing.md },
  title: { fontSize: 19, fontWeight: '700', color: colors.ink },
  body: { fontSize: 14, lineHeight: 21, color: colors.inkSecondary },
  label: { fontSize: 15, fontWeight: '600', color: colors.ink },
  action: {
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: radii.md,
    backgroundColor: colors.surfaceSunken,
    padding: spacing.sm,
  },
  primary: { backgroundColor: colors.ink },
  actionText: { fontSize: 15, color: colors.ink, fontWeight: '600' },
  primaryText: { color: colors.surface },
  disabled: { opacity: 0.45 },
  input: {
    backgroundColor: colors.surface,
    borderRadius: radii.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    color: colors.ink,
  },
  error: { color: colors.danger, fontSize: 14 },
  issue: { padding: spacing.md, color: colors.danger },
  item: { paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 4 },
});

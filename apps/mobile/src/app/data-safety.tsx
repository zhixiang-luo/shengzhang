import { buildBackupDocument, buildTransactionsCsv, formatCents, parseBackupText } from '@shengzhang/domain';
import { openDatabaseAsync } from 'expo-sqlite';
import Constants from 'expo-constants';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon } from '../components/Icon';
import {
  changeLocalLedger,
  LedgerChangedError,
  readLedgerCounts,
  type LedgerCounts,
  markBackupShareRequested,
  readLastExportAt,
  readLocalVerification,
  readLocalSnapshot,
} from '../db/dataSafetyRepository';
import { withFreshDatabase, withLedgerWriter } from '../db/freshDatabase';
import { useDatabase } from '../db/DatabaseProvider';
import {
  buildClearConfirmation,
  buildRestoreConfirmation,
  describeBackup,
  formatDataSafetyError,
  formatLastExportAt,
} from '../features/dataSafety/dataSafetyMessages';
import { noteMatchingVerification, trialRestore } from '../features/dataSafety/trialRestore';
import { trackAnalyticsEvent } from '../services/analytics';
import { pickBackupFile, shareTextFile } from '../services/dataSafetyFiles';
import { colors, radii, spacing, typography } from '../theme/tokens';

type BusyAction = 'json' | 'csv' | 'verify' | 'restore' | 'clear' | null;

function confirmAction(title: string, message: string, confirmText: string) {
  return new Promise<boolean>((resolve) => {
    Alert.alert(title, message, [
      { text: '取消', style: 'cancel', onPress: () => resolve(false) },
      {
        text: confirmText,
        style: 'destructive',
        onPress: () => resolve(true),
      },
    ]);
  });
}

export default function DataSafetyScreen() {
  const db = useDatabase();
  const [counts, setCounts] = useState<LedgerCounts | null>(null);
  const locked = useRef(false);
  const loadId = useRef(0);
  const [verification, setVerification] = useState<Awaited<ReturnType<typeof readLocalVerification>>>(null);
  const [lastExportAt, setLastExportAt] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const cancelRestore = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const id = ++loadId.current;
    setCounts(null);
    setError(null);
    try {
      const summary = await withFreshDatabase(async fresh => ({
        counts: await readLedgerCounts(fresh.$client),
        last: await readLastExportAt(fresh),
        verification: await readLocalVerification(fresh.$client),
      }));
      if (id !== loadId.current || !summary) return;
      setCounts(summary.counts);
      setLastExportAt(summary.last);
      setVerification(summary.verification);
    } catch {
      if (id === loadId.current) setError('本机账本读取失败，请重新读取后再操作。');
    }
  }, []);

  const begin = (action: NonNullable<BusyAction>) => {
    if (locked.current || !counts) return false;
    locked.current = true;
    setBusy(action);
    setError(null);
    return true;
  };

  const finish = () => {
    locked.current = false;
    setBusy(null);
  };

  const reportChangeError = async (caught: unknown) => {
    if (caught instanceof LedgerChangedError) {
      await refresh();
      setError(caught.message);
    } else {
      setError(formatDataSafetyError(caught));
    }
  };

  useFocusEffect(
    useCallback(() => {
      trackAnalyticsEvent('data_safety_opened');
      void refresh();
    }, [refresh]),
  );

  const exportJson = async () => {
    if (!begin('json')) return;
    try {
      const exportedAt = new Date().toISOString();
      const document = buildBackupDocument({
        exportedAt,
        appVersion: Constants.expoConfig?.version ?? 'unknown',
        data: await readLocalSnapshot(db),
      });
      await shareTextFile({
        content: JSON.stringify(document, null, 2),
        fileName: `声账备份-${exportedAt.slice(0, 10)}.json`,
        mimeType: 'application/json',
        dialogTitle: '保存声账备份',
      });
      trackAnalyticsEvent('data_backup_exported');
      try {
        await markBackupShareRequested(db, exportedAt);
        setLastExportAt(exportedAt);
      } catch {
        setError('未能记录本次分享时间。请在保存位置查找文件并验证备份。');
      }
      Alert.alert('请确认备份已保存', '声账无法确认分享结果。请在保存位置找到 JSON 文件，再用“验证备份”检查。');
    } catch (caught) {
      setError(formatDataSafetyError(caught));
    } finally {
      finish();
    }
  };

  const exportCsv = async () => {
    if (!begin('csv')) return;
    try {
      const snapshot = await readLocalSnapshot(db);
      const categoryMap = new Map(snapshot.categories.map((category) => [category.id, category]));
      const csv = buildTransactionsCsv(
        snapshot.transactions
          .filter((transaction) => !transaction.deletedAt)
          .map((transaction) => ({
            occurredAt: transaction.occurredAt,
            type: transaction.type,
            amountMinor: transaction.amountMinor,
            categoryName: categoryMap.get(transaction.categoryId)?.name ?? '其他',
            subcategoryName: transaction.subcategoryId
              ? categoryMap.get(transaction.subcategoryId)?.name ?? null
              : null,
            note: transaction.note,
            source: transaction.source,
          })),
      );
      await shareTextFile({
        content: csv,
        fileName: `声账账单-${new Date().toISOString().slice(0, 10)}.csv`,
        mimeType: 'text/csv',
        dialogTitle: '导出账单 CSV',
      });
      trackAnalyticsEvent('data_csv_exported');
    } catch (caught) {
      setError(formatDataSafetyError(caught));
    } finally {
      finish();
    }
  };

  const verifyJson = async () => {
    if (!begin('verify')) return;
    try {
      const picked = await pickBackupFile();
      if (!picked) return;
      const backup = parseBackupText(picked.text);
      const months = await trialRestore(openDatabaseAsync, backup);
      const matches = await withLedgerWriter(client => noteMatchingVerification(client, backup));
      await refresh();
      const monthly = months.slice(0, 3).map(row =>
        row.month + ' · ' + row.count + ' 笔 · 支出 ¥' + formatCents(row.expense) + ' · 收入 ¥' + formatCents(row.income));
      Alert.alert('试恢复成功', [describeBackup(backup),
        matches ? '这份文件与当前本机账本一致。' : '这份文件和本机账本不同，请核对日期和笔数。',
        ...(months.length > 3 ? ['最近 3 个有记录的月份'] : []),
        ...monthly, '仅写入临时账本，本机账单未变。'].join('\\n'));
    } catch (caught) {
      setError(formatDataSafetyError(caught));
    } finally {
      finish();
    }
  };

  const restoreJson = async () => {
    if (!begin('restore')) return;
    cancelRestore.current = false;
    const cancelled = new Error('已取消恢复');
    const onProgress = (done: number, total: number) => {
      if (cancelRestore.current) throw cancelled;
      setProgress(done === total ? null : Math.floor(done * 100 / total));
    };
    try {
      const picked = await pickBackupFile();
      if (!picked) return;
      const backup = parseBackupText(picked.text);
      const restored = await withLedgerWriter(client =>
        changeLocalLedger(client, { kind: 'restore', data: backup.data, onProgress }, async current => {
          const preview = buildRestoreConfirmation(backup, current);
          if (!(await confirmAction(preview.title, preview.message, '继续恢复'))) return false;
          return confirmAction('最后确认覆盖', '当前账本将被替换。请确认已保存需要保留的本机数据。', '确认覆盖');
        }),
      );
      await refresh();
      if (!restored) return;
      trackAnalyticsEvent('data_backup_restored');
      const visible = backup.data.transactions.filter(row => row.deletedAt === null).length;
      Alert.alert('恢复完成', `已恢复 ${visible} 笔可见账单和 ${backup.counts.categories} 个分类。`);
    } catch (caught) {
      if (caught === cancelled) Alert.alert('已取消恢复', '本机账本保持不变。');
      else await reportChangeError(caught);
    } finally {
      setProgress(null);
      finish();
    }
  };

  const clearLedger = async () => {
    if (!begin('clear')) return;
    try {
      const cleared = await withLedgerWriter(client =>
        changeLocalLedger(client, { kind: 'clear' }, async current => {
          const first = buildClearConfirmation(current);
          if (!(await confirmAction(first.title, first.message, '继续'))) return false;
          return confirmAction('确认永久清空', '清空后账单无法恢复，内置分类会重新出现。确定继续吗？', '永久清空');
        }),
      );
      await refresh();
      if (!cleared) return;
      trackAnalyticsEvent('local_ledger_cleared');
      Alert.alert('本机账本已清空', '内置分类已经恢复。');
    } catch (caught) {
      await reportChangeError(caught);
    } finally {
      finish();
    }
  };

  const disabled = !counts || busy !== null;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} style={styles.backButton} accessibilityLabel="返回">
          <Icon name="back" size={20} color={colors.inkSecondary} />
        </Pressable>
        <Text style={styles.headerTitle}>数据安全</Text>
        <View style={styles.headerSpace} />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.hero}>
          <View pointerEvents="none" style={styles.heroOrb} />
          <Text style={styles.heroEyebrow}>YOUR DATA, YOURS TO KEEP</Text>
          <Text style={styles.heroTitle}>账本默认只保存在本机，{'\n'}你可以随时带走。</Text>
          <Text style={styles.heroBody}>
            录音只用于本次识别，完成后丢弃。JSON 备份包含完整账本，CSV 适合用 Excel 或 WPS 查看。
          </Text>
        </View>

        <View style={styles.stats}>
          <View style={styles.stat}>
            <Text style={styles.statValue}>{counts?.transactionCount ?? '—'}</Text>
            <Text style={styles.statLabel}>本机账单</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.statValue}>{counts?.categoryCount ?? '—'}</Text>
            <Text style={styles.statLabel}>分类</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.stat}>
            <Text style={styles.lastExport}>{counts ? formatLastExportAt(lastExportAt) : '—'}</Text>
            <Text style={styles.statLabel}>最近发起分享</Text>
          </View>
        </View>

        {counts && verification ? <Text style={styles.verification}>
          {formatLastExportAt(verification.verifiedAt)} 已验证与本机一致的备份。{verification.changed
            ? '此后账本有变化，请重新导出并验证。' : '换机时请保留这份文件。'}
        </Text> : null}
        {!counts && !error ? <ActivityIndicator accessibilityLabel="正在读取本机账本" color={colors.blushDeep} /> : null}
        {!counts && error ? (
          <ActionRow label="重新读取" description="读取成功后才能恢复或清空账本。" busy={false} disabled={busy !== null} onPress={() => void refresh()} last />
        ) : null}
        {error ? (
          <View style={styles.errorCard}>
            <Text style={styles.errorTitle}>数据操作没有完成</Text>
            <Text style={styles.errorBody}>{error}</Text>
          </View>
        ) : null}

        <Text style={styles.sectionLabel}>迁移旧账</Text>
        <View style={styles.group}>
          <ActionRow label="导入其他 App 的账单" description="预览明细、核对重复项，再追加到本机账本。" busy={false} disabled={disabled} onPress={() => router.push('/import-ledger')} last />
        </View>

        <Text style={styles.sectionLabel}>带走与恢复</Text>
        <View style={styles.group}>
          <ActionRow
            disabled={disabled}
            busy={busy === 'json'}
            description="明文文件，含账单、分类、已删除记录和语音转写，请妥善保管。"
            label="导出 JSON 备份"
            onPress={() => void exportJson()}
          />
          <ActionRow
            disabled={disabled}
            busy={busy === 'csv'}
            description="适合用 Excel 或 WPS 查看中文账单，不作为恢复格式。"
            label="导出 CSV 账单"
            onPress={() => void exportCsv()}
          />
          <ActionRow
            disabled={disabled}
            busy={busy === 'verify'}
            description="选回 JSON，在临时账本中试恢复并与本机逐笔比对，不会覆盖。"
            label="验证备份与试恢复"
            onPress={() => void verifyJson()}
          />
          <ActionRow
            disabled={disabled}
            busy={busy === 'restore'}
            description="确认后替换整个本机账本。换机前请先验证备份。"
            label={progress === null ? '从 JSON 恢复' : `正在恢复 ${progress}%`}
            onPress={() => void restoreJson()}
            last={progress === null}
          />
          {progress !== null ? (
            <ActionRow
              label="取消恢复"
              description="停止写入并保留原账本。"
              busy={false}
              disabled={false}
              onPress={() => { cancelRestore.current = true; }}
              last
            />
          ) : null}
        </View>

        <Text style={styles.sectionLabel}>危险操作</Text>
        <View style={styles.group}>
          <ActionRow
            disabled={disabled}
            busy={busy === 'clear'}
            danger
            description="永久删除本机账单、分类排序和语音批次；无法从服务器找回。"
            label="清空本机账本"
            onPress={() => void clearLedger()}
            last
          />
        </View>

        <Text style={styles.footnote}>
          当前版本没有云备份。换机前请先导出 JSON，并在新设备安装声账后恢复。
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function ActionRow({
  label,
  description,
  busy,
  disabled,
  danger = false,
  last = false,
  onPress,
}: {
  label: string;
  description: string;
  busy: boolean;
  disabled: boolean;
  danger?: boolean;
  last?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionRow,
        !last && styles.actionDivider,
        pressed && styles.actionPressed,
      ]}
    >
      <View style={styles.actionCopy}>
        <Text style={[styles.actionLabel, danger && styles.dangerText]}>{label}</Text>
        <Text style={styles.actionDescription}>{description}</Text>
      </View>
      {busy ? (
        <ActivityIndicator color={danger ? colors.danger : colors.blushDeep} />
      ) : (
        <Icon name="chevron-right" size={17} color={colors.inkTertiary} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  verification: { fontSize: 14, lineHeight: 22, color: colors.inkSecondary, backgroundColor: colors.sageSoft, padding: spacing.md, borderRadius: radii.md, marginTop: spacing.sm },
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    color: colors.ink,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  headerSpace: {
    width: 44,
  },
  content: {
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  hero: {
    overflow: 'hidden',
    marginTop: spacing.sm,
    padding: spacing.xl,
    borderRadius: radii.lg,
    backgroundColor: colors.ink,
  },
  heroOrb: {
    position: 'absolute',
    top: -78,
    right: -48,
    width: 190,
    height: 190,
    borderRadius: 95,
    backgroundColor: colors.blushDeep,
    opacity: 0.2,
  },
  heroEyebrow: {
    color: colors.sand,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.4,
  },
  heroTitle: {
    marginTop: spacing.md,
    color: colors.surface,
    fontFamily: typography.display,
    fontSize: 27,
    lineHeight: 36,
    letterSpacing: -0.6,
  },
  heroBody: {
    marginTop: spacing.md,
    color: 'rgba(255, 253, 248, 0.66)',
    fontSize: 12,
    lineHeight: 20,
  },
  stats: {
    flexDirection: 'row',
    alignItems: 'stretch',
    marginTop: spacing.md,
    paddingVertical: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 18,
    backgroundColor: colors.surface,
  },
  stat: {
    flex: 1,
    minHeight: 42,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  statDivider: {
    width: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
  },
  statValue: {
    color: colors.ink,
    fontFamily: typography.number,
    fontSize: 23,
    fontWeight: '700',
  },
  lastExport: {
    color: colors.ink,
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'center',
  },
  statLabel: {
    marginTop: 4,
    color: colors.inkTertiary,
    fontSize: 9,
  },
  errorCard: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: 16,
    backgroundColor: colors.dangerSoft,
  },
  errorTitle: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  errorBody: {
    marginTop: 5,
    color: colors.inkSecondary,
    fontSize: 11,
    lineHeight: 18,
  },
  sectionLabel: {
    marginTop: spacing.xl,
    marginBottom: spacing.sm,
    marginLeft: 2,
    color: colors.inkTertiary,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  group: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  actionRow: {
    minHeight: 76,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  actionDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  actionPressed: {
    backgroundColor: colors.surfaceSunken,
  },
  actionCopy: {
    flex: 1,
  },
  actionLabel: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '700',
  },
  actionDescription: {
    marginTop: 5,
    color: colors.inkTertiary,
    fontSize: 10,
    lineHeight: 16,
  },
  dangerText: {
    color: colors.danger,
  },
  footnote: {
    marginTop: spacing.lg,
    paddingHorizontal: spacing.sm,
    color: colors.inkTertiary,
    fontSize: 10,
    lineHeight: 17,
    textAlign: 'center',
  },
});

import { formatCents, summarizeAmounts } from '@shengzhang/domain';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useDatabase } from '../db/DatabaseProvider';
import { UNDO_MS, useVoiceResultStore } from '../stores/voiceResultStore';
import { voiceDateLabels } from '../features/voice/voiceResultEditing';
import { colors, spacing, typography } from '../theme/tokens';
import { AnimatedSheetModal } from './AnimatedSheetModal';
import { Icon } from './Icon';

export function VoiceResultSheet() {
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const { receipt, clear, retry, opened, undo } = useVoiceResultStore();
  const result = receipt?.result;
  const requestId = result?.requestId;
  const saveState = receipt?.status;
  const error = receipt?.error;
  const [openedRequest, setOpenedRequest] = useState<string | null>(null);
  const [sheetVisible, setSheetVisible] = useState(false);
  const [pendingEditId, setPendingEditId] = useState<string | null>(null);

  useEffect(() => {
    if (!requestId) return;
    const frame = requestAnimationFrame(() => setSheetVisible(true));
    return () => cancelAnimationFrame(frame);
  }, [requestId]);

  useEffect(() => {
    if (!sheetVisible || !requestId || openedRequest !== requestId ||
        (saveState !== 'saved' && saveState !== 'existing')) return;
    opened(requestId);
    const start = useVoiceResultStore.getState().receipt?.openedAt;
    if (start == null || error) return;
    const timer = setTimeout(() => setSheetVisible(false), Math.max(0, start + UNDO_MS - performance.now()));
    return () => clearTimeout(timer);
  }, [sheetVisible, requestId, openedRequest, saveState, error, opened]);

  if (!receipt || !result || !requestId) return null;

  const summary = summarizeAmounts(result.entries);
  const dates = voiceDateLabels(result.entries);
  const totalMinor = summary.balanceMinor;
  const isSaved = saveState !== 'failed';
  const title = !isSaved ? '保存未完成' : saveState === 'undone' ? '已撤销'
    : result.entries.length > 1 ? '已记好 ' + result.entries.length + ' 笔' : '已记好';
  const hint = saveState === 'existing' ? '这组账单已保存，没有重复记账。点一笔可修改。'
    : isSaved ? '点一笔可修改，8 秒内可整批撤销' : '关闭后可回到账本核对';
  const close = () => setSheetVisible(false);

  const handleClosed = () => {
    const editId = pendingEditId;
    setOpenedRequest(null);
    setPendingEditId(null);
    clear(requestId);
    if (editId) {
      requestAnimationFrame(() => {
        router.push({ pathname: '/entry', params: { id: editId } });
      });
    }
  };

  return (
    <AnimatedSheetModal
      closeAccessibilityLabel="关闭语音结果"
      onOpened={() => setOpenedRequest(requestId)}
      onClosed={handleClosed}
      onRequestClose={close}
      sheetStyle={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]}
      visible={sheetVisible}
    >
          <View style={styles.handle} />
          <View style={styles.heading}>
            <View style={styles.check}>
              <Icon name={isSaved ? 'check' : 'mic'} size={24} color={colors.surface} strokeWidth={2.3} />
            </View>
            <View style={styles.headingCopy}>
              <Text style={styles.title}>{title}</Text>
              <Text numberOfLines={3} style={styles.subtitle}>“{result.transcript}”</Text>
            </View>
            <View style={styles.totalWrap}>
              <Text style={styles.totalLabel}>{summary.incomeMinor && summary.expenseMinor ? '净变化' : '合计'}</Text>
              <Text style={styles.total}>
                {totalMinor < 0 ? '−' : totalMinor > 0 ? '+' : ''}¥{formatCents(Math.abs(totalMinor))}
              </Text>
            </View>
          </View>

          <ScrollView style={styles.entries} showsVerticalScrollIndicator={false}>
            {result.entries.map((entry, index) => {
              const transactionId = receipt.ids[index];
              const canEdit = isSaved && Boolean(transactionId);
              return (
                <Pressable
                  accessibilityHint={canEdit ? '打开账单编辑' : undefined}
                  accessibilityRole={canEdit ? 'button' : undefined}
                  disabled={!canEdit}
                  key={`${result.requestId}-${index}`}
                  onPress={() => {
                    if (!transactionId) return;
                    setPendingEditId(transactionId);
                    setSheetVisible(false);
                  }}
                  style={({ pressed }) => [styles.entry, pressed && styles.entryPressed]}
                >
                  <View style={styles.entryCopy}>
                    <Text style={styles.entryTitle}>
                      {entry.note || entry.subcategoryName || entry.categoryName}
                    </Text>
                    <Text style={styles.entryMeta}>
                      {dates[index] ? dates[index] + ' · ' : ''}
                      {entry.subcategoryName
                        ? `${entry.categoryName} · ${entry.subcategoryName}`
                        : entry.categoryName}
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.entryAmount,
                      entry.type === 'income' && styles.incomeAmount,
                    ]}
                  >
                    {entry.type === 'income' ? '+' : '−'}¥{formatCents(entry.amountMinor)}
                  </Text>
                  {canEdit ? (
                    <Icon name="chevron-right" size={14} color={colors.inkTertiary} />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>

          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Text style={styles.undoHint}>{hint}</Text>
          <View style={styles.actions}>
            {isSaved ? (
              <>
                {saveState === 'saved' ? <Pressable
                  onPress={() => {
                    if (!undo(requestId, db)) return;
                    setPendingEditId(null);
                    setSheetVisible(false);
                  }}
                  style={styles.undoButton}
                >
                  <Text style={styles.undoText}>撤销</Text>
                </Pressable> : null}
                <Pressable onPress={() => setSheetVisible(false)} style={styles.doneButton}>
                  <Text style={styles.doneText}>收好</Text>
                </Pressable>
              </>
            ) : null}
            {saveState === 'failed' ? (
              <>
                <Pressable onPress={() => setSheetVisible(false)} style={styles.undoButton}>
                  <Text style={styles.undoText}>关闭</Text>
                </Pressable>
                <Pressable onPress={() => retry(requestId, db)} style={styles.doneButton}>
                  <Text style={styles.doneText}>重试</Text>
                </Pressable>
              </>
            ) : null}
          </View>
    </AnimatedSheetModal>
  );
}

const styles = StyleSheet.create({
  sheet: {
    maxHeight: '82%',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    backgroundColor: colors.canvas,
  },
  handle: {
    width: 38,
    height: 4,
    alignSelf: 'center',
    borderRadius: 2,
    backgroundColor: colors.border,
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.xl,
  },
  check: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 17,
    backgroundColor: colors.blushDeep,
  },
  headingCopy: {
    flex: 1,
    marginLeft: spacing.md,
  },
  title: {
    color: colors.ink,
    fontFamily: typography.display,
    fontSize: 23,
  },
  subtitle: {
    marginTop: 3,
    color: colors.inkTertiary,
    fontSize: 12,
  },
  total: {
    color: colors.ink,
    fontFamily: typography.number,
    fontSize: 17,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  totalWrap: {
    alignItems: 'flex-end',
  },
  totalLabel: {
    marginBottom: 2,
    color: colors.inkTertiary,
    fontSize: 11,
    fontWeight: '600',
  },
  entries: {
    marginTop: spacing.xl,
  },
  entry: {
    minHeight: 55,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  entryPressed: {
    opacity: 0.62,
  },
  entryCopy: {
    flex: 1,
  },
  entryTitle: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '600',
  },
  entryMeta: {
    marginTop: 3,
    color: colors.inkTertiary,
    fontSize: 11,
  },
  entryAmount: {
    color: colors.blushDeep,
    fontFamily: typography.number,
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  incomeAmount: {
    color: colors.income,
  },
  undoHint: {
    marginTop: spacing.md,
    color: colors.inkTertiary,
    fontSize: 12,
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.md,
    marginTop: spacing.lg,
  },
  undoButton: {
    flex: 1,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    backgroundColor: '#FFF1EE',
  },
  undoText: {
    color: colors.danger,
    fontSize: 13,
    fontWeight: '700',
  },
  error: {
    marginTop: spacing.md,
    color: colors.danger,
    fontSize: 11,
    lineHeight: 18,
    textAlign: 'center',
  },
  doneButton: {
    flex: 1.5,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    backgroundColor: colors.ink,
  },
  doneText: {
    color: colors.surface,
    fontSize: 13,
    fontWeight: '700',
  },
  disabledButton: {
    opacity: 0.58,
  },
});

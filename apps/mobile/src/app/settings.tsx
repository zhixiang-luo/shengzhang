import Constants from 'expo-constants';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon } from '../components/Icon';
import { useAppUpdates } from '../components/UpdateProvider';
import { listCategories } from '../db/categoryRepository';
import { readLastExportAt } from '../db/dataSafetyRepository';
import { useDatabase } from '../db/DatabaseProvider';
import { countTransactions } from '../db/transactionRepository';
import {
  loadAnalyticsPreference,
  setAnalyticsEnabled,
  trackAnalyticsEvent,
  useAnalyticsPreference,
} from '../services/analytics';
import { formatLastExportAt } from '../features/dataSafety/dataSafetyMessages';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { localDateKey } from '../utils/date';

export default function SettingsScreen() {
  const db = useDatabase();
  const [transactionCount, setTransactionCount] = useState(0);
  const [categoryCount, setCategoryCount] = useState(0);
  const [lastExportAt, setLastExportAt] = useState<string | null>(null);
  const analytics = useAnalyticsPreference();
  const privacyNotice = {
    reading: '正在读取你的选择…',
    saving: '正在保存…',
    'read-error': '暂时无法读取你的选择，已暂停统计。',
    'disable-error': '本次已停止统计，但关闭设置未保存。请在退出应用前重试。',
    'enable-error': '开启失败，统计仍暂停。请重试。',
    unavailable: '此版本已停用统计。',
    ready: null,
  }[analytics.status];
  const updates = useAppUpdates();
  const nativeAvailable = Boolean(updates.nativeUpdate?.downloadUrl && updates.nativeUpdate.updateType !== 'none');

  useEffect(() => {
    trackAnalyticsEvent('settings_opened');
    void loadAnalyticsPreference();
  }, []);

  useFocusEffect(
    useCallback(() => {
      setTransactionCount(countTransactions(db));
      setCategoryCount(listCategories(db).length);
      void readLastExportAt(db).then(setLastExportAt).catch(() => setLastExportAt(null));
    }, [db]),
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} style={styles.backButton} accessibilityLabel="返回">
          <Icon name="back" size={20} color={colors.inkSecondary} />
        </Pressable>
        <Text style={styles.title}>设置</Text>
        <View style={styles.headerSpace} />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text style={styles.sectionLabel}>本机账本</Text>
        <View style={styles.group}>
          <SettingRow label="账单" value={`${transactionCount} 笔`} />
          <SettingRow
            label="分类管理"
            value={`${categoryCount} 个分类`}
            onPress={() => router.push('/categories')}
          />
          <SettingRow
            label="数据安全"
            value="备份、恢复、导入旧账"
            last
            onPress={() => router.push('/data-safety')}
          />
        </View>
        <Text style={styles.note}>账本只保存在本机。换机或卸载前，请导出 JSON 备份，保存到手机以外的位置并验证文件。</Text>
        {lastExportAt ? <Text style={styles.note}>最近发起备份分享 {formatLastExportAt(lastExportAt)}，请确认文件已保存。</Text> : null}

        <Text style={styles.sectionLabel}>效率</Text>
        <View style={styles.group}>
          <SettingRow
            label="付款页快捷记账"
            value="一键读取付款结果"
            last
            onPress={() => router.push('/screen-capture-settings')}
          />
        </View>
        <Text style={styles.note}>Android 11 及以上可添加快捷开关。主动触发后，付款页截图会发往云端识别，请先遮挡无关信息。</Text>

        <Text style={styles.sectionLabel}>隐私</Text>
        <View style={styles.group}>
          <View style={[styles.row, styles.analyticsRow]}>
            <View style={styles.analyticsCopy}>
              <Text style={styles.rowLabel}>匿名使用统计</Text>
              <Text style={styles.analyticsHint}>通过匿名安装标识统计功能使用、时长、笔数和错误类型，不含账单内容或录音。关闭不影响记账。</Text>
            </View>
            <Switch
              accessibilityLabel="匿名使用统计"
              disabled={analytics.status !== 'ready'}
              onValueChange={(value) => void setAnalyticsEnabled(value)}
              thumbColor={colors.surface}
              trackColor={{ false: colors.surfaceSunken, true: colors.blush }}
              value={analytics.enabled}
            />
          </View>
          {privacyNotice ? <View style={styles.notice}>
            <Text accessibilityLiveRegion="polite" style={styles.analyticsHint}>{privacyNotice}</Text>
            {analytics.status.endsWith('-error') ? (
              <Pressable accessibilityRole="button" style={styles.retry} onPress={() => {
                if (analytics.status === 'read-error') void loadAnalyticsPreference(true);
                else void setAnalyticsEnabled(analytics.status === 'enable-error');
              }}>
                <Text style={styles.retryText}>{analytics.status === 'read-error' ? '重新读取' : '重新保存'}</Text>
              </Pressable>
            ) : null}
          </View> : null}
        </View>

        <Text style={styles.sectionLabel}>帮助与反馈</Text>
        <View style={styles.group}>
          <SettingRow
            label="改进与反馈"
            value="问题或建议"
            onPress={() => router.push('/feedback')}
            last
          />
        </View>

        <Text style={styles.sectionLabel}>应用更新</Text>
        <View style={styles.group}>
          <SettingRow
            label="检查更新"
            value={updates.nativeChecking ? '正在检查…' :
              updates.status === 'up-to-date' && nativeAvailable ? '有新安装包' :
              updates.status === 'up-to-date' && (updates.nativeError || !updates.nativeUpdate) ? '再检查一次' :
              updateStatusLabel(updates.status)}
            onPress={
              updates.status === 'unsupported' || updates.nativeChecking || updates.status === 'downloading'
                ? undefined
                : () => void updates.check(true)
            }
            last={
              updates.status !== 'ready' &&
              (!updates.nativeUpdate?.downloadUrl ||
                updates.nativeUpdate.updateType === 'none')
            }
          />
          {updates.status === 'ready' ? (
            <SettingRow
              label="安装并重启"
              value="新版本已下载"
              onPress={() => void updates.apply()}
              last
            />
          ) : null}
          {updates.nativeUpdate?.downloadUrl &&
          updates.nativeUpdate.updateType !== 'none' ? (
            <SettingRow
              label="安装包更新"
              value={
                updates.nativeUpdate.updateType === 'required'
                  ? '必须更新'
                  : updates.nativeUpdate.requiresReinstall
                    ? '需要重新下载'
                    : '可更新'
              }
              onPress={
                updates.nativeUpdate.requiresReinstall
                  ? updates.showNativeUpdate
                  : () => void updates.openNativeUpdate()
              }
              last
            />
          ) : null}
        </View>
        <Text style={styles.note}>
          {updates.nativeError ??
            updates.error ??
            (updates.info.enabled
              ? '小更新会自动下载，重启后生效。更换安装包前请先验证备份，覆盖安装，别先卸载。'
              : '当前版本暂不支持应用内更新。')}
        </Text>

        <Text style={styles.sectionLabel}>关于</Text>
        <View style={styles.aboutCard}>
          <Text style={styles.aboutName}>声账</Text>
          <Text style={styles.aboutTagline}>说一句，就记好。</Text>
          <Text style={styles.aboutVersion}>
            版本 {Constants.expoConfig?.version ?? '未知'}
            {!updates.info.isEmbeddedLaunch && updates.info.createdAt ? ` · 更新发布于 ${localDateKey(updates.info.createdAt)}` : ''}
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function updateStatusLabel(status: ReturnType<typeof useAppUpdates>['status']) {
  switch (status) {
    case 'checking':
      return '正在检查…';
    case 'downloading':
      return '正在下载…';
    case 'ready':
      return '有新版本';
    case 'up-to-date':
      return '已是最新';
    case 'unsupported':
      return '暂不支持';
    case 'error':
      return '检查失败';
    default:
      return '点击检查';
  }
}

function SettingRow({
  label,
  value,
  last = false,
  onPress,
}: {
  label: string;
  value: string;
  last?: boolean;
  onPress?: () => void;
}) {
  const content = (
    <>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.rowTrailing}>
        <Text style={styles.rowValue}>{value}</Text>
        {onPress ? <Icon name="chevron-right" size={15} color={colors.inkTertiary} /> : null}
      </View>
    </>
  );
  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [styles.row, !last && styles.rowDivider, pressed && styles.rowPressed]}
      >
        {content}
      </Pressable>
    );
  }
  return <View style={[styles.row, !last && styles.rowDivider]}>{content}</View>;
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  header: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    backgroundColor: colors.surface,
  },
  title: {
    color: colors.ink,
    fontFamily: typography.display,
    fontSize: 21,
  },
  headerSpace: {
    width: 44,
  },
  content: {
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.huge,
  },
  sectionLabel: {
    marginTop: spacing.xxl,
    marginBottom: spacing.sm,
    color: colors.inkTertiary,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  group: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
  },
  row: {
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
  },
  rowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowLabel: {
    color: colors.ink,
    fontSize: 14,
  },
  rowValue: {
    flexShrink: 1,
    textAlign: 'right',
    color: colors.inkTertiary,
    fontSize: 12,
  },
  rowTrailing: {
    flexShrink: 1,
    marginLeft: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  rowPressed: {
    backgroundColor: colors.canvas,
  },
  analyticsRow: {
    paddingVertical: spacing.md,
    minHeight: 76,
    gap: spacing.lg,
  },
  analyticsCopy: {
    flex: 1,
  },
  analyticsHint: {
    marginTop: 4,
    color: colors.inkTertiary,
    fontSize: 12,
    lineHeight: 19,
  },
  notice: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  retry: {
    alignSelf: 'flex-start',
    justifyContent: 'center',
    minHeight: 44,
  },
  retryText: {
    color: colors.blushDeep,
    fontSize: 14,
    fontWeight: '600',
  },
  note: {
    marginTop: spacing.sm,
    paddingHorizontal: 4,
    color: colors.inkTertiary,
    fontSize: 12,
    lineHeight: 19,
  },
  aboutCard: {
    padding: spacing.xl,
    borderRadius: radii.lg,
    backgroundColor: colors.ink,
  },
  aboutName: {
    color: colors.surface,
    fontFamily: typography.display,
    fontSize: 27,
  },
  aboutTagline: {
    marginTop: 5,
    color: colors.blushSoft,
    fontSize: 12,
  },
  aboutVersion: {
    marginTop: spacing.xl,
    color: colors.surfaceSunken,
    fontSize: 12,
  },
});

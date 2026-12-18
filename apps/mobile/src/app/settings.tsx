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
  isAnalyticsEnabled,
  setAnalyticsEnabled,
  trackAnalyticsEvent,
} from '../services/analytics';
import { formatLastExportAt } from '../features/dataSafety/dataSafetyMessages';
import { colors, radii, spacing, typography } from '../theme/tokens';

export default function SettingsScreen() {
  const db = useDatabase();
  const [transactionCount, setTransactionCount] = useState(0);
  const [categoryCount, setCategoryCount] = useState(0);
  const [lastExportAt, setLastExportAt] = useState<string | null>(null);
  const [analyticsEnabled, setAnalyticsEnabledState] = useState(true);
  const updates = useAppUpdates();

  useEffect(() => {
    trackAnalyticsEvent('settings_opened');
    void isAnalyticsEnabled().then(setAnalyticsEnabledState);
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
        <Text style={styles.sectionLabel}>本机数据</Text>
        <View style={styles.group}>
          <SettingRow label="账单" value={`${transactionCount} 笔`} />
          <SettingRow label="分类" value={`${categoryCount} 个`} last />
        </View>
        <Text style={styles.note}>账本保存在本机，可离线记收入和支出。</Text>

        <Text style={styles.sectionLabel}>分类</Text>
        <View style={styles.group}>
          <SettingRow
            label="分类管理"
            value="新增、改名、隐藏"
            last
            onPress={() => router.push('/categories')}
          />
        </View>

        <Text style={styles.sectionLabel}>效率</Text>
        <View style={styles.group}>
          <SettingRow
            label="付款页快捷记账"
            value="一键读取付款结果"
            last
            onPress={() => router.push('/screen-capture-settings')}
          />
        </View>
        <Text style={styles.note}>Android 11+ 可开启控制中心磁贴；不需要输入金额也能完成记账。</Text>

        <Text style={styles.sectionLabel}>数据与账号</Text>
        <View style={styles.group}>
          <SettingRow
            label="数据安全"
            value={lastExportAt ? '发起分享 ' + formatLastExportAt(lastExportAt) : '仅在本机'}
            onPress={() => router.push('/data-safety')}
          />
          <SettingRow label="账号与云备份" value="后续版本" />
          <SettingRow label="微信登录" value="暂缓评估" last />
        </View>

        <Text style={styles.sectionLabel}>隐私</Text>
        <View style={styles.group}>
          <View style={[styles.row, styles.analyticsRow]}>
            <View style={styles.analyticsCopy}>
              <Text style={styles.rowLabel}>匿名使用统计</Text>
              <Text style={styles.analyticsHint}>只记录功能次数和账单条数，不含金额、分类、备注或录音。</Text>
            </View>
            <Switch
              accessibilityLabel="匿名使用统计"
              onValueChange={(value) => {
                setAnalyticsEnabledState(value);
                void setAnalyticsEnabled(value);
              }}
              thumbColor={colors.surface}
              trackColor={{ false: colors.surfaceSunken, true: colors.blush }}
              value={analyticsEnabled}
            />
          </View>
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
            value={updateStatusLabel(updates.status)}
            onPress={
              updates.status === 'unsupported'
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
              ? `兼容更新会自动下载；安装包更新需覆盖安装并保留账本。更新通道：${updates.info.channel ?? '未配置'}`
              : 'Expo Go 会直接加载开发服务器；独立安装包支持 OTA 更新。')}
        </Text>

        <Text style={styles.sectionLabel}>关于</Text>
        <View style={styles.aboutCard}>
          <Text style={styles.aboutName}>声账</Text>
          <Text style={styles.aboutTagline}>说一句，就记好。</Text>
          <Text style={styles.aboutVersion}>
            MVP {Constants.expoConfig?.version ?? '0.1.3'} · Expo 58
            {updates.info.channel ? ` · ${updates.info.channel}` : ''}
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
      return 'Expo Go 预览';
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
    fontSize: 10,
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
    color: colors.inkTertiary,
    fontSize: 12,
  },
  rowTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  rowPressed: {
    backgroundColor: colors.canvas,
  },
  analyticsRow: {
    minHeight: 76,
    gap: spacing.lg,
  },
  analyticsCopy: {
    flex: 1,
  },
  analyticsHint: {
    marginTop: 4,
    color: colors.inkTertiary,
    fontSize: 10,
    lineHeight: 16,
  },
  note: {
    marginTop: spacing.sm,
    paddingHorizontal: 4,
    color: colors.inkTertiary,
    fontSize: 10,
    lineHeight: 16,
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
    color: 'rgba(255, 253, 248, 0.46)',
    fontSize: 10,
  },
});

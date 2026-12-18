import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';

import { colors } from '../theme/tokens';

export function LedgerPageFooter({
  loading,
  failed,
  onRetry,
}: {
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  if (loading) {
    return <ActivityIndicator accessibilityLabel="正在加载更多账单" color={colors.blushDeep} style={styles.footer} />;
  }
  if (failed) {
    return (
      <Pressable accessibilityRole="button" onPress={onRetry} style={styles.footer}>
        <Text style={styles.retry}>更多账单未读出，点此重试</Text>
      </Pressable>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  footer: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retry: {
    color: colors.blushDeep,
    fontSize: 12,
    fontWeight: '700',
  },
});

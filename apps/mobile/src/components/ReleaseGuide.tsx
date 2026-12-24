import * as SecureStore from 'expo-secure-store';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing } from '../theme/tokens';

const KEY = 'release-guide-0-3-5';

export function ReleaseGuide() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let active = true;
    void SecureStore.getItemAsync(KEY).then(value => {
      if (active) setVisible(!value);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  if (!visible) return null;
  const dismiss = () => {
    setVisible(false);
    void SecureStore.setItemAsync(KEY, 'seen').catch(() => undefined);
  };
  return <View style={styles.card}>
    <Text style={styles.heading}>声账 0.3.5 · 现在可以问账了</Text>
    <Text style={styles.text}>在搜索里输入「上月打车花了多少」并点搜索。切到「最近记入」，还能找到刚刚补记的账。</Text>
    <Text style={styles.text}>语音有疑点时只需核对标出的行。月度回顾能看分类变化，换机前可在设置里选回备份试恢复。</Text>
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" onPress={() => { dismiss(); router.push('/search'); }} style={styles.action}>
        <Text style={styles.link}>去查账 →</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={dismiss} style={styles.action}><Text style={styles.text}>知道了</Text></Pressable>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  card: { backgroundColor: colors.sageSoft, borderRadius: radii.md, marginTop: spacing.md, padding: spacing.lg, paddingBottom: spacing.xs, gap: spacing.sm },
  heading: { fontSize: 16, fontWeight: '700', color: colors.ink },
  text: { fontSize: 14, lineHeight: 22, color: colors.inkSecondary },
  actions: { flexDirection: 'row', justifyContent: 'space-between' },
  action: { minHeight: 44, minWidth: 64, justifyContent: 'center', alignItems: 'center' },
  link: { color: colors.income, fontSize: 15, fontWeight: '700' },
});

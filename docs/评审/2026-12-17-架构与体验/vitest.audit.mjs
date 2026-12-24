// Explicit aliases keep the observations independent of React Native, the network and device storage.
import { fileURLToPath } from 'node:url';
const doubles = fileURLToPath(new URL('./doubles.mjs', import.meta.url));
export default {
  resolve: {
    alias: [
      { find: /^(react|react-native|expo-audio|ws)$/, replacement: doubles },
      { find: /^\.\.\/\.\.\/(db\/(categoryRepository|DatabaseProvider)|services\/(voiceApi|analytics)|stores\/voiceResultStore)$/, replacement: doubles },
    ],
  },
  test: { globals: true, exclude: ['**/node_modules/**', '**/测试包/**'], include: ['**/voice.probe.test.mjs'], environment: 'node' },
};

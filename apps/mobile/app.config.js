const localAndroidPackage = process.env.SHENGZHANG_LOCAL_ANDROID_PACKAGE?.trim();

module.exports = ({ config }) => ({
  ...config,
  ...(localAndroidPackage ? { name: '声账测试版', scheme: 'shengzhang-test', updates: { enabled: false } } : {}),
  android: {
    ...config.android,
    ...(localAndroidPackage ? { package: localAndroidPackage } : {}),
  },
});

export default {
  expo: {
    name: 'KALAK logística', slug: 'pedidos-stock', version: '1.10.0', scheme: 'pedidosstock', icon: './assets/icon.png',
    orientation: 'default', userInterfaceStyle: 'light', backgroundColor: '#FAF7F0',
    android: { package: 'com.pedidosstock.app', versionCode: 13, adaptiveIcon: { backgroundColor: '#FAF7F0', foregroundImage: './assets/adaptive-icon.png' }, permissions: [], allowBackup: false, predictiveBackGestureEnabled: true },
    web: { bundler: 'metro', name: 'KALAK logística', shortName: 'KALAK logística', themeColor: '#FAF7F0' },
    plugins: ['expo-router', 'expo-sharing', ['expo-image-picker', { photosPermission: 'Permitir seleccionar fotos de mascotas y tickets de compras.', cameraPermission: 'Permitir sacar fotos de tickets y facturas de compras.', microphonePermission: false }], './plugins/withReleaseSigning'],
    experiments: { typedRoutes: true },
  },
};

// electron-builder configuration (design D8, ADR 0005). Unsigned builds:
// see docs/BUILD_RELEASE.md ("Bản chưa ký").
/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.modelbridge.desktop',
  productName: 'ModelBridge',
  executableName: 'ModelBridge',
  copyright: 'ModelBridge contributors',
  directories: { output: 'release', buildResources: 'build' },
  // Main/preload/renderer are bundled by electron-vite; only native deps (package.json "dependencies") ship as node_modules.
  files: ['out/**/*', 'package.json', '!**/*.map'],
  asarUnpack: ['**/*.node', 'out/main/csv-worker.js'],
  npmRebuild: false, // @napi-rs/keyring ships N-API prebuilds
  extraResources: [{ from: 'resources/icons', to: 'icons' }],
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.png',
    extraResources: [{ from: 'resources/bin-win', to: 'bin' }],
  },
  nsis: {
    oneClick: false,
    perMachine: false, // per-user install, no admin rights
    allowElevation: false,
    allowToChangeInstallationDirectory: false,
    createDesktopShortcut: false,
    createStartMenuShortcut: true,
    shortcutName: 'ModelBridge',
    deleteAppDataOnUninstall: false, // user data (DB, artifacts, keychain) is kept
    include: 'build/installer.nsh',
    artifactName: 'ModelBridge-Setup-${version}-win-${arch}.${ext}',
  },
  mac: {
    target: [
      { target: 'dmg', arch: ['arm64'] },
      { target: 'dmg', arch: ['x64'] },
    ],
    category: 'public.app-category.developer-tools',
    icon: 'build/icon.png',
    identity: null, // unsigned (no Developer ID); see BUILD_RELEASE.md
    hardenedRuntime: false,
    extraResources: [{ from: 'resources/bin-mac', to: 'bin' }],
  },
  dmg: { artifactName: 'ModelBridge-${version}-mac-${arch}.${ext}' },
};

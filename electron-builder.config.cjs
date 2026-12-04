// Unsigned portable builds for the stick (ADR 0006, 0009). Signing happens later, locally.
module.exports = {
  appId: 'com.hopit.fieldstick',
  productName: 'FieldStick',
  files: ['src/**', 'package.json'],
  // node-pty loads pty.node, spawn-helper (mac/linux) and conpty files from disk.
  asarUnpack: ['node_modules/node-pty/**'],
  mac: {
    target: 'zip',
    identity: null,
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
  },
  win: { target: 'dir' },
  linux: { target: 'tar.gz', executableName: 'fieldstick' },
};

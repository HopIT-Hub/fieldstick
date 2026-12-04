// Unsigned portable builds for the stick (ADR 0006, 0009). Signing happens later, locally.
module.exports = {
  appId: 'com.hopit.fieldstick',
  productName: 'FieldStick',
  files: ['src/**', 'package.json'],
  // node-pty loads pty.node, spawn-helper (mac/linux) and conpty files from disk.
  asarUnpack: ['node_modules/node-pty/**'],
  // identity: null skips signing, so hardened runtime and entitlements are applied by tools/sign-mac.sh.
  mac: { target: 'zip', identity: null },
  win: { target: 'dir' },
  linux: { target: 'tar.gz', executableName: 'fieldstick' },
};

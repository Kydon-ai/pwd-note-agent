const { version } = require('./package.json');

module.exports = {
  packagerConfig: {
    name: 'Pwd Note',
    icon: 'assets/icon/pwd_note.ico',
    asar: true,
    overwrite: true,
    ignore: [
      '\.git',
      '\.gitignore',
      'node_modules/\.cache',
      'package-lock\.json',
      'assets/source',
    ]
  },
  rebuildConfig: {},
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: {
        name: 'pwd_note',
        authors: 'Kydon',
        description: 'Pwd Note密码记事本',
        setupExe: `PwdNoteSetup-${version}.exe`,
        setupIcon: 'assets/icon/pwd_note.ico',
      },
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['win32', 'darwin', 'linux'],
    },
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-auto-unpack-natives',
      config: {},
    },
  ],
};

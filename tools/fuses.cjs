const path = require('node:path')
module.exports = async function (context) {
  const { flipFuses, FuseVersion, FuseV1Options: F } = await import('@electron/fuses')
  await flipFuses(path.join(context.appOutDir, 'Vela.exe'), {
    version: FuseVersion.V1,
    [F.RunAsNode]: false,
    [F.EnableCookieEncryption]: true,
    [F.EnableNodeOptionsEnvironmentVariable]: false,
    [F.EnableNodeCliInspectArguments]: false,
    [F.OnlyLoadAppFromAsar]: true,
    [F.EnableEmbeddedAsarIntegrityValidation]: true,
    [F.GrantFileProtocolExtraPrivileges]: false,
  })
}

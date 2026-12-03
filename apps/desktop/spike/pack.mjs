// Spike packer: electron dist + app.asar (native .node unpacked) + hardened fuses.
import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync, realpathSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPackageWithOptions } from '@electron/asar';
import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const electronDist = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
const out = path.join(here, 'out', 'ModelBridge');
const stage = path.join(here, 'out', 'stage');
rmSync(path.join(here, 'out'), { recursive: true, force: true });
cpSync(electronDist, out, { recursive: true });
const exe = process.platform === 'win32' ? 'ModelBridge.exe' : 'ModelBridge';
renameSync(path.join(out, process.platform === 'win32' ? 'electron.exe' : 'electron'), path.join(out, exe));
rmSync(path.join(out, 'resources', 'default_app.asar'), { force: true });

mkdirSync(stage, { recursive: true });
writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name: 'modelbridge-spike', main: 'main.cjs' }));
cpSync(path.join(here, 'app-main.cjs'), path.join(stage, 'main.cjs'));
const storageReq = createRequire(path.resolve(here, '../../../packages/storage-local/package.json'));
const keyringDir = realpathSync(path.dirname(storageReq.resolve('@napi-rs/keyring/package.json')));
cpSync(keyringDir, path.join(stage, 'node_modules/@napi-rs/keyring'), { recursive: true, dereference: true });
const platPkg = path.join(keyringDir, '..', `keyring-${process.platform}-${process.arch}${process.platform === 'win32' ? '-msvc' : ''}`);
if (existsSync(platPkg)) cpSync(realpathSync(platPkg), path.join(stage, 'node_modules/@napi-rs', path.basename(platPkg)), { recursive: true, dereference: true });

await createPackageWithOptions(stage, path.join(out, 'resources', 'app.asar'), { unpack: '*.node' });
await flipFuses(path.join(out, exe), {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
});
mkdirSync(path.join(out, 'resources', 'bin'), { recursive: true });
const BS = String.fromCharCode(92);
writeFileSync(path.join(out, 'resources', 'bin', 'modelbridge.cmd'), ['@echo off', '"%~dp0..' + BS + '..' + BS + 'ModelBridge.exe" --cli %*', 'exit /b %ERRORLEVEL%', ''].join('\r\n'));
rmSync(stage, { recursive: true, force: true });
console.log('packed', out);

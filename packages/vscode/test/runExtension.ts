import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '../..');
  const packaged = process.argv[2] && path.resolve(process.argv[2]);
  const expectBusy = !!packaged && process.argv[3] === '--device-busy';
  const scoped = !!packaged && process.argv[3] === '--device-scoped';
  const deviceWorkbench = expectBusy || scoped || !!packaged && process.argv[3] === '--device-workbench';
  const deviceDebug = !!packaged && process.argv[3] === '--device-debug';
  const executable = process.env.VSCODE_EXECUTABLE_PATH || (packaged
    ? await downloadAndUnzipVSCode({ version: '1.95.3', cachePath: path.join(root, 'dist', 'vscode-test'), timeout: 30000 })
    : undefined);
  if (!executable) throw new Error('Set VSCODE_EXECUTABLE_PATH to your installed Code executable.');
  const isolated = await fs.mkdtemp(path.join(root, 'dist', 'extension-host-'));
  await fs.mkdir(path.join(isolated, 'workspace'), { recursive: true });
  await runTests({ vscodeExecutablePath: executable, extensionDevelopmentPath: packaged || root,
    extensionTestsPath: path.join(__dirname, deviceWorkbench ? 'deviceWorkbenchHost.js' : deviceDebug ? 'deviceDebugHost.js' : packaged ? 'packagedExtensionHost.js' : 'extensionHost.js'),
    extensionTestsEnv: {
      // The temporary Git repository and its CLI reader must share the same isolated settings.
      // Electron may drop empty GIT_CONFIG_VALUE_n entries while retaining the parent's count.
      MAESTRO_TEST_SCOPED_SELECTORS: scoped ? '1' : '0',
      GIT_CONFIG_COUNT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(isolated, 'empty.gitconfig'),
      ...(packaged ? { MAESTRO_TEST_PACKAGED_EXTENSION: packaged, MAESTRO_TEST_EXPECT_BUSY: expectBusy ? '1' : '0' } : {}),
    },
    launchArgs: [path.join(isolated, 'workspace'), '--user-data-dir', path.join(isolated, 'user-data'), '--extensions-dir', path.join(isolated, 'extensions'), '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-gpu', '--disable-updates'] });
}
main().catch(error => { console.error(error); process.exitCode = 1; });

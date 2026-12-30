import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { DeviceChoice } from './device-reservation';
import { workbenchPage } from './workbench-page';

/** Native UI belongs to the editor. Only the validated workbench messages cross into the host. */
export const editor = {
  create(context: vscode.ExtensionContext, beside: boolean, receive: (message: unknown) => void) {
    const panel = vscode.window.createWebviewPanel('harmonyosRecorder', 'Maestro HarmonyOS',
      beside ? { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true } : vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')] });
    panel.webview.onDidReceiveMessage(receive);
    const nonce = randomBytes(24).toString('hex');
    panel.webview.html = workbenchPage('vscode', nonce, name => panel.webview.asWebviewUri(
      vscode.Uri.joinPath(context.extensionUri, 'media', name)).toString(), panel.webview.cspSource);
    return panel;
  },
  pickDevice(devices: DeviceChoice[], placeHolder: string) {
    return vscode.window.showQuickPick(devices, {placeHolder});
  },
  async app(current: string, check: () => void) {
    const config = vscode.workspace.getConfiguration('harmonyosRecorder');
    const appId = await vscode.window.showInputBox({ title: '测试应用 bundle 名称', value: current || config.get<string>('appId', ''), ignoreFocusOut: true,
      validateInput: value => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value) ? null : '请输入 bundle 名称，例如 org.example.app' });
    check();
    if (!appId) return;
    const abilityName = await vscode.window.showInputBox({ title: '启动 Ability', value: config.get<string>('abilityName', ''), ignoreFocusOut: true,
      placeHolder: '留空自动查找，也可填写 Ability 名称',
      validateInput: value => !value.trim() || /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value.trim()) ? null : '请输入有效的 Ability 名称' });
    check();
    if (abilityName === undefined) return;
    const moduleName = config.get<string>('moduleName', '').trim() || undefined;
    if (moduleName && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(moduleName)) throw new Error('moduleName 配置无效。');
    return { appId, abilityName: abilityName.trim() || undefined, moduleName };
  },
  async debugFile(root: string) {
    const [uri] = await vscode.window.showOpenDialog({
      defaultUri: vscode.Uri.file(root), canSelectFiles: true, canSelectFolders: false,
      canSelectMany: false, filters: { YAML: ['yaml', 'yml'] }, openLabel: '调试此 Flow',
    }) ?? [];
    return uri;
  },
  save(destination: string) {
    return vscode.window.showSaveDialog({ title: '保存标准 Maestro YAML',
      defaultUri: vscode.Uri.file(destination), filters: { YAML: ['yaml', 'yml'] } });
  },
};

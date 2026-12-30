import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { debugWatches } from './flow-debug';
import { javaLaunch } from './launcher';
import { errorMessage } from './session';
import { WorkbenchProject } from './workbench-project';
import { serveWorkbench } from './web-server';
import { WebSession } from './web-session';

const usage = `Maestro HarmonyOS 本地工作台
  node dist/src/web-workbench.js --root <可信项目目录> --cli <Maestro 目录>
    [--app <bundle>] [--ability <Ability>] [--module <模块>]
    [--device <设备 ID>] [--watch <变量名> ...] [--port <端口>]
    [--java <Java 可执行文件>] [--hdc <HDC 可执行文件>] [--device-state <设备状态目录>]

仅服务本机的一页浏览器。运行的 Flow 和脚本拥有当前用户的权限，请只选择可信项目。
默认使用随机端口。入口 5 分钟内有效，关闭或刷新页面会收尾并退出。`;

export async function main(args: string[]) {
  const text = {type:'string'} as const;
  const { values } = parseArgs({args, strict:true, options:{
    root:text, cli:text, java:text, hdc:text, app:text, ability:text, module:text, device:text,
    'device-state':text, port:text, watch:{type:'string',multiple:true}, help:{type:'boolean',short:'h'},
  }});
  if (values.help) { console.log(usage); return; }
  if (!values.root || !values.cli) throw new Error(usage);
  if (values.port !== undefined && !/^(0|[1-9]\d{0,4})$/.test(values.port) || Number(values.port) > 65535) {
    throw new Error('端口必须在 0～65535 之间。');
  }
  const project = await WorkbenchProject.open(values.root);
  const tools = {
    cliDirectory:path.resolve(values.cli), javaPath:values.java ? path.resolve(values.java) : '',
    hdcPath:values.hdc ? path.resolve(values.hdc) : '',
    deviceStateDirectory:values['device-state'] ? path.resolve(values['device-state']) : undefined,
  };
  await javaLaunch(project.root,tools,['harmonyos-bridge']);
  const watches = debugWatches(values.watch ?? []);
  const settings = { project, tools, appId:values.app, abilityName:values.ability,
    moduleName:values.module, device:values.device, watches };
  const server = await serveWorkbench(Number(values.port ?? 0),send => new WebSession(settings,send));
  const stop = () => { void server.close().catch(() => {}); };
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  try {
    console.log('在本机浏览器打开下方一次性地址，切勿转发。关闭页面或按 Ctrl+C 结束。');
    console.log(server.url);
    await server.closed;
    console.log('本地工作台已关闭。');
  } finally {
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
  }
}

if (require.main === module) void main(process.argv.slice(2)).catch(error => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});

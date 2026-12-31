import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, TestContext } from 'node:test';
import { outputName, WorkbenchProject } from '../src/workbench-project';

async function open(t: TestContext) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(),'maestro-workbench-'));
  t.after(() => fs.rm(base,{recursive:true,force:true}));
  const root = path.join(base,'test-flows');
  await fs.mkdir(root);
  return {root,base,project:await WorkbenchProject.open(root)};
}

test('draft names never cross a directory, target a Windows device or overwrite a Flow', async t => {
  for (const invalid of ['.yaml','..','../case.yml','..\\other.yaml','C:case.yaml','COM1.yaml',
    'file.yaml:shadow.yaml','evil\n.yaml',' c.yaml','NUL.tests.yaml','case.json','a'.repeat(90)+'.yaml']) {
    assert.throws(() => outputName(invalid),String(invalid));
  }
  const {project,root} = await open(t);
  const name = '按钮与选择 01.yml';
  await project.save(name,'original');
  await assert.rejects(project.save(name,'overwritten'),/已存在/);
  assert.equal(await fs.readFile(path.join(root,name),'utf8'),'original');
});

test('inventory skips generated results and checks cross-folder Flow and script contents again before launch',async t => {
  const {project,root} = await open(t);
  await project.ensureArtifacts();
  await fs.mkdir(path.join(root,'.maestro'));
  await fs.mkdir(path.join(root,'parts'));
  await fs.writeFile(path.join(root,'artifacts','recorder','old.yaml'),'ignored');
  await fs.writeFile(path.join(root,'.maestro','main.yaml'),'appId: sample\n---\n- runFlow: ../parts/child.yaml\n');
  const child = path.join(root,'parts','child.yaml');
  await fs.writeFile(child,'appId: sample\n---\n- runScript: test.js\n');
  const script = path.join(root,'parts','test.js');
  await fs.writeFile(script,'output.count = 1');
  assert.deepEqual((await project.inventory()).files.sort(),['.maestro/main.yaml','parts/child.yaml']);
  const plan = await project.inputs('.maestro/main.yaml');
  assert.equal(plan.checkedSource(child), undefined);
  const check = await project.inputs('.maestro/main.yaml', true);
  assert.match(check.checkedSource(child)!, /runScript/);
  assert.equal(check.checkedSource(script), undefined);
  assert.equal(check.checkedSource(path.join(root,'elsewhere.yaml')), undefined);
  await plan.verify();
  await fs.writeFile(script,'output.count = 2');
  await assert.rejects(plan.verify(),/修改/);
  await fs.writeFile(child,'appId: sample\n---\n- back\n');
  await assert.rejects(plan.verify(),/修改/);
  await assert.rejects(project.inputs('artifacts/recorder/old.yaml'),/选择/);
  await assert.rejects(project.inputs(child),/选择/);
});

test('malformed YAML can be diagnosed by the CLI without making it executable',async t => {
  const {project,root} = await open(t);
  await fs.writeFile(path.join(root,'broken.yaml'),'appId: sample\n---\n- tapOn: [\n');
  await project.inventory();
  await assert.rejects(project.inputs('broken.yaml'),/先检查语法/);
  await (await project.inputs('broken.yaml',true)).verify();
});

test('linked output directories and dependencies cannot redirect the workbench',async t => {
  const {project,root,base} = await open(t);
  const other = path.join(base,'sibling');
  await fs.mkdir(other);
  await fs.writeFile(path.join(other,'test.yaml'),'appId: example\n---\n- back');
  for (const dir of ['artifacts','link']) {
    await fs.symlink(other,path.join(root,dir),process.platform === 'win32' ? 'junction' : 'dir');
  }
  await assert.rejects(project.ensureArtifacts(),/链接/);
  const main = path.join(root,'test.yaml');
  for (const ref of ['link/test.yaml','../sibling/test.yaml','${NAME}.yaml']) {
    await fs.writeFile(main,'appId: sample\n---\n- runFlow: '+ref);
    assert.deepEqual((await project.inventory()).files,['test.yaml']);
    await assert.rejects(project.inputs('test.yaml'),/链接|项目|静态路径/);
  }
  assert.deepEqual(await fs.readdir(other),['test.yaml']);
});

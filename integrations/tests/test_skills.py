"""Run with python -B -m unittest discover -s integrations/tests. No device or network required."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SKILLS = ROOT / 'integrations' / 'skills'


class SkillTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.work = Path(folder.name)

    def invoke(self, script, *args, expected=0):
        path = SKILLS / ('maestro-harmonyos-' + script)
        r = subprocess.run([sys.executable, '-B', str(path), *args], cwd=self.work,
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(expected, r.returncode, r.stderr)
        return json.loads(r.stdout) if r.stdout else None

    def write(self, name, **data):
        file = self.work / name
        file.write_text(json.dumps(dict(schemaVersion=1, **data)), encoding='utf-8')
        return file

    def test_paired_statistics_keep_early_failures(self):
        csv = ROOT / 'docs/progress/2026-12-29-batches/final.csv'
        result = self.invoke('benchmark/scripts/paired.py', csv, '--pairs', '20',
                             '--flows', '5', '--devices', '2', '--png', '6')
        a, b = (result['allDispatches'][key] for key in 'AB')
        self.assertEqual((a['n'], a['passed'], a['preflightFailures']), (20, 13, 1))
        self.assertEqual((b['n'], b['passed']), (20, 18))
        self.assertEqual(result['paired']['wallMs']['n'], 13)
        self.assertEqual(result['paired']['wallMs']['medianDropPercent'], 13.52)
        self.assertFalse(result['originalEvidenceVerified'])

    def test_missing_pair_rejected(self):
        csv = ROOT / 'docs/progress/2026-12-29-batches/final.csv'
        self.invoke('benchmark/scripts/paired.py', csv, '--pairs', '21', '--flows', '5',
                    '--devices', '2', '--png', '6', expected=2)

    def test_release_is_independent_of_flow_success(self):
        path = self.write('summary.json', protocol='maestro.harmonyos.shard-result',
                          status='incomplete', plan=dict(protocol='maestro.harmonyos.shard-plan',
                          schemaVersion=1, shards=[dict(index=1, entries=[dict(file='test.yaml')])]),
                          shards=[dict(index=1, status='incomplete', released=False,
                                       flows=[dict(file='test.yaml', status='passed')])])
        report = self.invoke('triage/scripts/read_run.py', path)
        self.assertEqual(report['releaseUnconfirmed'], [1])
        self.assertFalse(report['evidenceVerified'])

    def test_attempt_scope_and_unscoped_log(self):
        protocol = 'maestro.harmonyos.agent'
        result = self.write('result.json', protocol=protocol, kind='runResult',
                            data=dict(runId='run', attemptId='first', status='unknown', failedStepId='s2'))
        entries = [dict(stepId=None, source=None), dict(stepId='s2', status='unknown',
                   source=dict(commandName='tapOn'), error=dict(code='HDC_ERROR'))]
        def index(attempt):
            return self.write('index.json', protocol=protocol, kind='evidenceIndex',
                              data=dict(runId='run', attemptId=attempt, entries=entries))
        script = 'triage/scripts/read_run.py'
        self.invoke(script, result, index('other'), expected=2)
        report = self.invoke(script, result, index('first'))
        self.assertEqual(report['runLevelEntries'], 1)
        self.assertEqual(report['failedEntry']['stepId'], 's2')

    def test_branch_status_does_not_publish_or_switch_branches(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        def git(*args):
            return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=t@example.test',
                                            *args], cwd=self.work, env=env, text=True).strip()
        git('init', '-q', '-b', 'main')
        git('commit', '-q', '--allow-empty', '-m', 'base')
        git('switch', '-q', '-c', 'topic')
        git('commit', '-q', '--allow-empty', '-m', 'change')
        args = ('release/scripts/branch_status.py', '--repo', '.', '--target', 'main', '--candidate', 'topic')
        self.assertFalse(self.invoke(*args, expected=1)['candidateAncestor'])
        git('branch', '-f', 'main', 'topic')
        status = self.invoke(*args)
        self.assertTrue(status['candidateAncestor'])
        self.assertFalse(status['remoteRequested'])
        self.assertEqual(git('branch', '--show-current'), 'topic')


if __name__ == '__main__':
    unittest.main()

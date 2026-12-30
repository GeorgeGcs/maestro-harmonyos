"""Inspect a local integration and optionally read configured remote heads. Never fetch or update refs."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def git(repo, *args, ok=(0,)):
    env = dict(os.environ, GIT_TERMINAL_PROMPT='0', GIT_OPTIONAL_LOCKS='0',
               GIT_NO_LAZY_FETCH='1', GIT_NO_REPLACE_OBJECTS='1')
    for key in ('GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'):
        env.pop(key, None)
    proc = subprocess.run(['git', '-C', str(repo), *args], stdin=subprocess.DEVNULL,
                          capture_output=True, timeout=35, env=env)
    if proc.returncode not in ok:
        raise ValueError('Cannot read Git reference or history')
    return proc.stdout.decode('utf-8', 'replace').strip(), proc.returncode


def ref(repo, area, name):
    if not name or name.startswith('-'):
        raise ValueError('empty name')
    full = 'refs/' + area + '/' + name
    git(repo, 'check-ref-format', full)
    return git(repo, 'rev-parse', '--verify', '--end-of-options', full+'^{commit}')[0]


def contains(repo, commit, head):
    return git(repo, 'merge-base', '--is-ancestor', commit, head, ok=(0, 1))[1] == 0


def inspect(args):
    repo = Path(args.repo).resolve(strict=True)
    if not (repo / '.git').exists():
        raise ValueError('use a worktree root')
    pin = None
    if args.fork_lock:
        path = Path(args.fork_lock)
        if path.stat().st_size > 65536:
            raise ValueError('unexpected lock size')
        lock = json.loads(path.read_text(encoding='utf-8-sig'))
        target, pin = lock['branch'], lock['commit']
        if lock.get('schemaVersion') != 1 or not re.fullmatch('[0-9a-f]{40}', pin):
            raise ValueError('unexpected fork lock')
    else:
        target = args.target
    head = ref(repo, 'heads', target)
    candidate = ref(repo, 'heads', args.candidate)
    shallow = git(repo, 'rev-parse', '--is-shallow-repository')[0] == 'true'
    data = dict(target=target, head=head, candidate=args.candidate, candidateHead=candidate,
                candidateAncestor=contains(repo, candidate, head), shallow=shallow,
                remoteHeads={}, remoteRequested=bool(args.remote))
    ready = data['candidateAncestor']
    if pin:
        data.update(pinned=pin, pinnedAncestor=contains(repo, pin, head), exactlyPinned=(pin == head))
        ready = ready and data['pinnedAncestor']
    if args.tag:
        old = ref(repo, 'tags', args.tag)
        ancestor = contains(repo, old, head)
        count = git(repo, 'rev-list', '--count', old+'..'+head)[0] if ancestor and not shallow else None
        data.update(tag=args.tag, tagCommit=old, tagAncestor=ancestor, commitsSinceTag=int(count) if count else None)
        ready = ready and ancestor
    registered = git(repo, 'remote')[0].splitlines()
    for name in args.remote:
        if name not in registered or not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]*', name):
            raise ValueError('unknown remote')
    for name in dict.fromkeys(args.remote):
        full = 'refs/heads/'+target
        out, code = git(repo, 'ls-remote', '--heads', '--exit-code', name, full, ok=(0, 2))
        values = out.split()
        if code == 0 and (len(values) != 2 or values[1] != full or not re.fullmatch(r'[0-9a-f]{40,64}', values[0])):
            raise ValueError('unexpected response')
        remote = values[0] if code == 0 else None
        data['remoteHeads'][name] = dict(commit=remote, matches=remote == head)
        ready = ready and remote == head
    return data, 0 if ready else 1


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--repo', required=True, help='local repository root')
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument('--target', help='local branch name, e.g. main')
    group.add_argument('--fork-lock', help='path to the adapter source-fork.lock.json, when checking the fork')
    p.add_argument('--candidate', required=True, help='local development branch name')
    p.add_argument('--tag', help='existing release tag on this repository')
    p.add_argument('--remote', action='append', default=[], help='read named configured remote; repeatable')
    args = p.parse_args()
    try:
        data, rc = inspect(args)
    except (OSError, KeyError, TypeError, ValueError, RecursionError, subprocess.SubprocessError) as e:
        print('Check repository, history, branch names, lock or remote access ('+type(e).__name__+')', file=sys.stderr)
        return 2
    print(json.dumps(data, indent=2))
    return rc


if __name__ == '__main__':
    sys.exit(main())

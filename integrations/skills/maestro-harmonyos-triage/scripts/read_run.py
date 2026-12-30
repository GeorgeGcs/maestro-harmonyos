"""Read only explicitly supplied Maestro shard or step records. No device access."""
import argparse
import json
from pathlib import Path
import re
import sys


def check(ok, why):
    if not ok:
        raise ValueError(why)


def unique(items):
    result = {}
    for key, val in items:
        check(key not in result, "duplicate JSON key")
        result[key] = val
    return result


def read(path):
    with Path(path).open('rb') as f:
        raw = f.read(32 * 1024 * 1024 + 1)
    check(len(raw) <= 32 * 1024 * 1024, "record above 32 MiB")
    data = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique)
    check(isinstance(data, dict) and type(data.get('schemaVersion')) is int
          and data["schemaVersion"] == 1, "unsupported schema")
    return data


def label(val):
    if val is None:
        return None
    return val if isinstance(val, str) and re.fullmatch(r"[\w.:-]{1,128}", val) else "[redacted]"


def batch(doc):
    check(doc.get("protocol") == "maestro.harmonyos.shard-result", "expected shard summary")
    runs = doc.get('shards')
    plan = doc['plan']
    check(plan.get("protocol") == "maestro.harmonyos.shard-plan" and plan.get('schemaVersion') == 1
          and isinstance(runs, list) and runs and len(runs) == len(plan['shards']), 'invalid plan')
    items = []
    for i, (r, slot) in enumerate(zip(runs, plan['shards']), 1):
        check(r['index'] == slot['index'] == i and type(r['released']) is bool, 'invalid slot')
        flows = r['flows']
        check(isinstance(flows, list) and flows and
              [f['file'] for f in flows] == [x['file'] for x in slot['entries']], 'unexpected flow list')
        problems = []
        for pos, row in enumerate(flows, 1):
            check(row.get('status') in ('passed', 'failed', 'unknown', 'not-run'), 'bad flow status')
            if row['status'] != 'passed':
                problems.append(dict(position=pos, status=row['status']))
        status = r['status']
        check(status in ('passed', 'failed', 'incomplete'), "bad shard status")
        if status != 'incomplete':
            check(r['released'] and all(x['status'] == 'failed' for x in problems)
                  and bool(problems) == (status == 'failed'), 'inconsistent shard')
        items.append(dict(shard=i, status=status, reportedReleased=r['released'],
                          reason=label(r.get('reason')), nonPassing=problems))
    expected = ('incomplete' if any(i['status'] == 'incomplete' for i in items)
                else 'failed' if any(i['status'] == 'failed' for i in items) else 'passed')
    check(expected == doc.get('status'), 'inconsistent batch status')
    return dict(status=expected, shards=items,
                releaseUnconfirmed=[i["shard"] for i in items if not i["reportedReleased"]])


def agent(doc, kind):
    check(doc.get("protocol") == "maestro.harmonyos.agent" and doc.get("kind") == kind, 'unexpected Agent record')
    data = doc['data']
    for key in ('runId', 'attemptId'):
        check(isinstance(data.get(key), str) and data[key], 'missing run or attempt')
    return data


def error_code(row):
    return label((row.get('error') or {}).get('code'))


def attempt(result, evidence):
    run = agent(result, 'runResult')
    idx = agent(evidence, 'evidenceIndex')
    check(all(run[k] == idx[k] for k in ('runId', 'attemptId')), 'different run or attempt')
    entries = idx['entries']
    check(isinstance(entries, list), 'bad evidence index')
    steps = {}
    unscoped = 0
    issues = []
    for pos, row in enumerate(entries, 1):
        step_id = row['stepId']
        # The CLI also indexes attempt-wide logs without an individual step.
        if step_id is None:
            check(row.get('source') is None, "unidentified step with source")
            unscoped += 1
            continue
        check(isinstance(step_id, str) and step_id and step_id not in steps, 'invalid or repeated stepId')
        source = row.get('source') or {}
        step = dict(entry=pos, stepId=label(step_id), command=label(source.get('commandName')),
                    status=label(row['status']), error=error_code(row))
        steps[step_id] = step
        if row['status'] in ('failed', 'unknown', 'cancelled', 'error') or step['error']:
            issues.append(step)
    target = run.get('failedStepId')
    found = steps.get(target)
    kinds = []
    if found:
        for e in entries[found['entry'] - 1].get('evidence') or []:
            kinds.append(dict(kind=label(e.get('kind')), state=label(e.get('state')), phase=label(e.get('phase'))))
    return dict(status=label(run['status']), error=error_code(run),
                cleanupState=label((run.get('cleanup') or {}).get('state')),
                steps=len(steps), runLevelEntries=unscoped,
                firstProblemInIndex=issues[0] if issues else None,
                failedStepId=label(target), failedEntry=found, failedEntryMissing=bool(target and not found),
                evidence=kinds)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('record', help='summary.json or result.json')
    p.add_argument('index', nargs='?', help='evidence-index.json (required with result.json)')
    args = p.parse_args()
    try:
        doc = read(args.record)
        result = batch(doc) if not args.index else attempt(doc, read(args.index))
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError) as e:
        print('Record unavailable, malformed or inconsistent (' + type(e).__name__ + ')', file=sys.stderr)
        return 2
    print(json.dumps(dict(scope="record-only", evidenceVerified=False, **result), indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

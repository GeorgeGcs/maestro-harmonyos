"""Recalculate paired timing statistics from the Maestro HarmonyOS AB/BA CSV export."""
import argparse
import csv
import json
from math import ceil
import re
from statistics import median
import sys


def require(ok, desc):
    if not ok:
        raise ValueError(desc)


def number(value):
    require(re.fullmatch(r"[0-9]{1,15}", value or ""), "expected unsigned integer")
    return int(value)


def read_rows(source, pairs, flows, devices, png):
    require(0 < pairs <= 10000 and flows > 0 and devices > 0 and png >= 0, "invalid expected counts")
    reader = csv.DictReader(source, strict=True)
    fields = reader.fieldnames or []
    required = ("pair position version wallMs batchMs outsideBatchMs status exitCode flowPassed "
                "cleanAtExit recovery verified png junitCases junitErrorsOrFailures summarySha256").split()
    require(len(fields) == len(set(fields)) and set(required) <= set(fields), "bad CSV header")
    seen = set()
    rows = []
    for i, row in enumerate(reader):
        require(i < pairs * 2 and None not in row and None not in row.values(), "unexpected row or column count")
        version = row["version"]
        require(version == 'ABBA'[i % 4] and number(row['pair']) == i // 2 + 1
                and number(row['position']) == 1 + i % 2, "expected complete alternating AB/BA pairs in run order")
        pre = row['status'] == 'preflight'
        digest = row.get('preflightSha256') if pre else row['summarySha256']
        require(re.fullmatch(r"[0-9a-f]{64}", digest or '') and digest not in seen, "bad or reused digest")
        seen.add(digest)
        wall = number(row['wallMs'])
        rc = number(row['exitCode'])
        values = [number(row[k]) for k in ('flowPassed', 'cleanAtExit', 'png', 'junitCases', 'junitErrorsOrFailures')]
        require(wall > 0 and row['verified'] in ('0', '1') and values[0] <= flows and values[1] <= devices,
                "impossible counts")
        verified = row['verified'] == '1'
        if pre:
            require(not verified and rc and row['recovery'] == 'not-started'
                    and not any(values) and not any(row[k] for k in ('batchMs', 'outsideBatchMs', 'summarySha256')),
                    "inconsistent preflight failure")
            batch = outside = None
        else:
            batch = number(row['batchMs'])
            outside = number(row['outsideBatchMs'])
            require(batch > 0 and wall == batch + outside and not row.get('preflightSha256'), "bad stage times or digest")
            require(row['status'] in ('passed', 'failed', 'incomplete'), "unexpected run status")
            if verified:
                require(row['status'] == 'passed' and rc == 0 and row['recovery'] == 'none'
                        and values == [flows, devices, png, flows, 0], "success conflicts with declared evidence")
        rows.append(dict(version=version, passed=verified, wallMs=wall, batchMs=batch,
                         outsideBatchMs=outside, preflight=pre, recovery=row['recovery']))
    require(len(rows) == 2 * pairs, "missing rows")
    return rows


def drop(a, b):
    return round(100 * (a - b) / a, 2) if a else None


def compare(rows):
    groups = {v: [x for x in rows if x['version'] == v] for v in 'AB'}
    result = {'scope': 'csv-only', 'originalEvidenceVerified': False, 'allDispatches': {}}
    for key, group in groups.items():
        times = sorted(r['wallMs'] for r in group)
        n = len(group)
        success = sum(x['passed'] for x in group)
        result['allDispatches'][key] = dict(n=n, passed=success, passedPercent=round(100*success/n, 2),
            preflightFailures=sum(x['preflight'] for x in group), totalMs=sum(times),
            p95Ms=times[ceil(.95*n)-1] if n >= 20 else None)
    common = [i for i, (a, b) in enumerate(zip(groups['A'], groups['B'])) if a['passed'] and b['passed']]
    result['commonPairIds'] = [i+1 for i in common]
    result['paired'] = {}
    if not common:
        return result
    for field in ('wallMs', 'batchMs', 'outsideBatchMs'):
        a, b = [[groups[v][i][field] for i in common] for v in 'AB']
        differences = [x-y for x, y in zip(a, b)]
        result['paired'][field] = dict(n=len(a), aMedianMs=median(a), bMedianMs=median(b),
            medianDropPercent=drop(median(a), median(b)), savedTotalMs=sum(differences),
            totalDropPercent=drop(sum(a), sum(b)), medianOfDeltasMs=median(differences),
            bFaster=sum(d>0 for d in differences), ties=sum(d==0 for d in differences))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('csv', help='base.csv, control.csv, final.csv or same format')
    for field in ('pairs', 'flows', 'devices', 'png'):
        parser.add_argument('--'+field, required=True, type=int, help='expected '+field)
    args = parser.parse_args()
    try:
        with open(args.csv, 'r', encoding='utf-8-sig', newline='') as f:
            results = compare(read_rows(f, args.pairs, args.flows, args.devices, args.png))
    except (OSError, UnicodeError, ValueError, csv.Error) as error:
        print('Cannot compare: '+(str(error) if type(error) is ValueError else type(error).__name__), file=sys.stderr)
        return 2
    print(json.dumps(results, indent=2))
    return 0 if results['paired'] else 1


if __name__ == '__main__':
    sys.exit(main())

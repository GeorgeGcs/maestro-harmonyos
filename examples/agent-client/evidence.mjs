import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { validateDocument } from './client.mjs';
import { samePath } from '../../scripts/validation/io.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
const terminal = new Set(['passed', 'failed', 'blocked', 'cancelled', 'unknown']);
export const isTerminalStatus = status => terminal.has(status);

// A confirmed process exit says nothing about cleanup or device ownership.
export function runnerCompletionIssue(control) {
  if (control.phase !== 'exited' || control.processExitObserved !== true ||
      control.stdoutComplete !== true || control.stderrComplete !== true)
    return 'Runner termination or output completion was not observed.';
  if (control.terminationRequested !== false || control.stopReason !== null || control.error !== null)
    return 'Runner stop, termination or error prevents confirmation.';
  if (!Number.isInteger(control.processExitCode) || control.wrapperExitCode !== control.processExitCode)
    return 'Expected matching integer processExitCode and wrapperExitCode.';
  if (!isTerminalStatus(control.agentStatus)) return 'Missing terminal agentStatus.';
  if (control.agentStatus === 'unknown' && control.processExitCode === 0)
    return 'Unknown agentStatus requires a nonzero processExitCode.';
  if (control.agentStatus === 'passed' && control.processExitCode !== 0)
    return 'Passed agentStatus requires processExitCode zero.';
  return null;
}

export function matchesRunnerResult(control, status) {
  return isTerminalStatus(status) && control.agentStatus === status;
}

// A recorder step references the generated Flow. Native steps use content-addressed YAML.
export function stepSourceReference(source, flow) {
  if (source == null) return null;
  if (source.flow === 'flow.yaml') {
    if (flow?.path !== source.flow || !hash.test(flow.sha256)) throw new Error('Unregistered recorder flow.yaml.');
    return { path: source.flow, sha256: flow.sha256 };
  }
  const match = typeof source.flow === 'string' && /^sources\/([0-9a-f]{64})\.yaml$/.exec(source.flow);
  if (!match) throw new Error('Step source is not a registered content-addressed snapshot.');
  return { path: source.flow, sha256: match[1] };
}

export function stepSourceReferences(entries, flow) {
  const sources = new Map();
  for (const entry of entries) {
    const ref = stepSourceReference(entry.source, flow);
    if (ref) sources.set(ref.path, ref);
  }
  return sources.values();
}

function contained(base, target) {
  const relative = path.relative(base, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const metadataLimit = 16 * 1024 ** 2;
const evidenceTotalLimit = 2 * 1024 ** 3;

function confinedPath(base, relative) {
  if (typeof relative !== 'string' || !relative || /[\\:\x00-\x1f\x7f]/.test(relative) ||
      relative.startsWith('/') || relative.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid relative artifact path.');
  }
  const root = realpathSync(base);
  const target = realpathSync(path.resolve(root, ...relative.split('/')));
  if (!contained(root, target)) throw new Error('Artifact escapes its attempt directory.');
  return target;
}

export async function confinedFile(base, relative, maxBytes = metadataLimit) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('Invalid artifact read limit.');
  const file = await fs.open(confinedPath(base, relative), 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Artifact is not a regular file.');
    if (info.size > maxBytes) throw new Error('Artifact exceeds the read limit.');
    const bytes = Buffer.alloc(info.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await file.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    const after = await file.stat();
    if (total !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs) {
      throw new Error('Artifact changed during the read.');
    }
    return bytes.subarray(0, total);
  } finally { await file.close(); }
}

/** Disk handoff metadata is produced by a separate CLI process. Bound its shape before parsing. */
export async function readAttemptDocument(root, runId, attemptId, kind) {
  const names = { runResult: 'result.json', evidenceIndex: 'evidence-index.json' };
  if (!uuid.test(runId) || !uuid.test(attemptId) || !Object.hasOwn(names, kind)) throw new Error('Invalid attempt metadata identity.');
  const bytes = await confinedFile(root, `runs/${runId}/${attemptId}/${names[kind]}`, metadataLimit);
  let depth = 0, delimiters = 0, quoted = false, escaped = false;
  for (const byte of bytes) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (byte === 92) escaped = true;
      else if (byte === 34) quoted = false;
    } else if (byte === 34) quoted = true;
    else if (byte === 123 || byte === 91) { depth++; delimiters++; }
    else if (byte === 125 || byte === 93) depth--;
    else if (byte === 44 || byte === 58) delimiters++;
    if (depth > 64 || delimiters > 250_000) throw new Error('Attempt metadata exceeds the structure limit.');
  }
  const document = validateDocument(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), kind);
  if (document.data.runId !== runId || document.data.attemptId !== attemptId) throw new Error('Attempt metadata identifies another invocation.');
  return document;
}

/** Validates concrete references, not just JSON shape. Uses only this attempt's declared output root. */
export async function verifyEvidence(result, index, artifactsRoot, { maxTotalBytes = evidenceTotalLimit } = {}) {
  if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 0 || maxTotalBytes > evidenceTotalLimit) throw new Error('Invalid evidence budget.');
  validateDocument(result, 'runResult'); validateDocument(index, 'evidenceIndex');
  const data = result.data;
  if (!uuid.test(data.runId) || !uuid.test(data.attemptId) || !terminal.has(data.status) ||
      index.data.runId !== data.runId || index.data.attemptId !== data.attemptId || !Array.isArray(index.data.entries)) {
    throw new Error('Result and evidence do not identify the same terminal attempt.');
  }
  const expected = path.resolve(artifactsRoot, 'runs', data.runId, data.attemptId);
  const actual = path.resolve(data.artifacts.baseDir);
  if (!samePath(expected, actual)) throw new Error('Result belongs to an unexpected attempt directory.');
  const root = realpathSync(artifactsRoot);
  const base = realpathSync(expected);
  if (!contained(root, base)) throw new Error('Attempt directory escapes the configured output root.');
  let checkedFiles = 0;
  let remaining = maxTotalBytes;
  async function inspect(relative, limit) {
    const file = await checkedRecordingFile(base, confinedPath(base, relative), Math.min(limit, remaining));
    remaining -= file.size;
    return file;
  }
  async function check(reference, limit = metadataLimit) {
    if (!reference || !hash.test(reference.sha256)) throw new Error('Invalid artifact hash.');
    const file = await inspect(reference.path, limit);
    if (file.sha256 !== reference.sha256) throw new Error(`Artifact hash differs: ${reference.path}`);
    checkedFiles++;
  }
  await check(data.input);
  if (data.flow !== null) await check(data.flow);
  for (const ref of stepSourceReferences(index.data.entries, data.flow)) {
    if (ref.path !== 'flow.yaml') await check(ref);
  }
  const steps = new Set();
  let unavailable = 0;
  for (const entry of index.data.entries) {
    if (entry.stepId !== null) {
      if (!uuid.test(entry.stepId) || steps.has(entry.stepId)) throw new Error('Invalid or duplicate evidence step identity.');
      steps.add(entry.stepId);
    }
    if (!Array.isArray(entry.evidence)) throw new Error('Step evidence must be an array.');
    for (const item of entry.evidence) {
      if (item.state === 'available') {
        const limit = item.kind === 'recording' || item.kind === 'video' ? 1024 ** 3 : 32 * 1024 ** 2;
        await check(item, limit);
      }
      else if (item.state === 'missing' || item.state === 'capture_failed') {
        if (item.path !== null || item.sha256 !== null) throw new Error('Unavailable evidence claims a file.');
        unavailable++;
      } else throw new Error('Unknown evidence availability.');
    }
  }
  if (data.failedStepId !== null && !steps.has(data.failedStepId)) throw new Error('Failed step is absent from the evidence index.');
  if (!Array.isArray(data.artifacts.manifestPaths)) throw new Error('Missing manifest references.');
  for (const reference of data.artifacts.manifestPaths) await inspect(reference, metadataLimit);
  if (data.artifacts.junitPath !== null) await inspect(data.artifacts.junitPath, metadataLimit);
  await inspect(data.artifacts.evidenceIndexPath, metadataLimit);
  return { checkedFiles, unavailable, steps: steps.size };
}

export async function verifyRecoveryReport(document, recoveryRoot) {
  validateDocument(document, 'recoveryReport', [2]);
  const { reportPath, reportSha256 } = document.data;
  if (typeof reportPath !== 'string' || !path.isAbsolute(reportPath) || !hash.test(reportSha256)) throw new Error('Invalid recovery report reference.');
  const root = realpathSync(recoveryRoot);
  const file = realpathSync(reportPath);
  if (!contained(root, file)) throw new Error('Recovery report escapes the explicitly trusted recovery root.');
  const bytes = await confinedFile(root, path.relative(root, file).split(path.sep).join('/'));
  if (createHash('sha256').update(bytes).digest('hex') !== reportSha256) throw new Error('Recovery report hash differs.');
  const audit = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!audit || typeof audit !== 'object' || Array.isArray(audit) || ![1, 2].includes(audit.schemaVersion) ||
      !Array.isArray(audit.issues)) throw new Error('Invalid recovery audit document.');
  for (const key of ['deviceId', 'sessionId', 'state', 'operations', 'pendingOperations', 'temporaryFiles']) {
    if (audit[key] !== document.data[key]) throw new Error(`Recovery audit does not match the response: ${key}`);
  }
  if (audit.state === 'complete' && audit.issues.length !== 0) throw new Error('Complete recovery audit still lists issues.');
  const recording = await verifyRecordingResources(audit, file, root);
  return { checkedFiles: 1 + recording.checkedFiles };
}

function fields(value, expected) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

async function checkedRecordingFile(root, expected, limit, collect = false) {
  const absolute = path.resolve(expected);
  const actual = realpathSync(absolute);
  if (!samePath(absolute, actual) || !contained(root, actual)) throw new Error('Recording evidence path is linked or escapes its owner.');
  const file = await fs.open(actual, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > limit) throw new Error('Recording evidence is not a bounded regular file.');
    const digest = createHash('sha256');
    const chunks = [];
    let size = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      size += chunk.length;
      if (size > limit) throw new Error('Recording evidence exceeded its byte limit.');
      digest.update(chunk);
      if (collect) chunks.push(chunk);
    }
    const after = await file.stat();
    if (size !== before.size || size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error('Recording evidence changed while verifying.');
    }
    return { size, sha256: digest.digest('hex'), bytes: collect ? Buffer.concat(chunks) : null };
  } finally { await file.close(); }
}

/** Internal receipt v2 adds an immutable recorder snapshot; wire protocol versions do not change. */
export async function verifyRecordingResources(audit, reportPath, recoveryRoot) {
  if (audit?.schemaVersion === 1) return { checkedFiles: 0 };
  if (audit?.schemaVersion !== 2 || !uuid.test(audit.recoveryId) || !uuid.test(audit.sessionId) ||
      typeof audit.deviceId !== 'string' || !audit.deviceId || !['complete', 'unknown'].includes(audit.state)) {
    throw new Error('Invalid recording recovery receipt.');
  }
  if (audit.state === 'complete' && (audit.unresolvedRecording !== false || audit.closeFailure !== null ||
      audit.pendingOperations !== 0 || audit.temporaryFiles !== 0 || !Array.isArray(audit.issues) || audit.issues.length !== 0)) {
    throw new Error('Complete recording recovery receipt still has unresolved resources.');
  }
  const root = realpathSync(recoveryRoot);
  const owner = path.resolve(root, createHash('sha256').update(audit.deviceId, 'utf8').digest('hex'), audit.sessionId);
  const expectedReport = path.resolve(owner, 'recoveries', `${audit.recoveryId}.json`);
  if (!samePath(expectedReport, reportPath)) throw new Error('Recording receipt is outside its expected owner directory.');
  const reference = audit.recordingResources;
  const expectedSnapshot = path.resolve(owner, 'recoveries', `${audit.recoveryId}-recordings.json`);
  if (!fields(reference, ['path', 'sha256']) || typeof reference.path !== 'string' || !path.isAbsolute(reference.path) ||
      !samePath(expectedSnapshot, reference.path) || !hash.test(reference.sha256)) {
    throw new Error('Invalid recording snapshot reference.');
  }
  const snapshotFile = await checkedRecordingFile(root, expectedSnapshot, 4 * 1024 * 1024, true);
  if (snapshotFile.sha256 !== reference.sha256) throw new Error('Recording snapshot hash differs.');
  const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshotFile.bytes));
  validateRecordingOwner(snapshot, audit);
  validateRecordingResources(snapshot, audit);
  let checkedFiles = 1;
  for (const resource of snapshot.resources) {
    for (const archive of resource.archives) {
      const original = await checkedRecordingFile(root, path.resolve(owner, 'recording-originals', archive.name), 1024 ** 3);
      if (original.size !== archive.size || original.sha256 !== archive.sha256) throw new Error('Recording original differs from its snapshot.');
      checkedFiles++;
    }
  }
  return { checkedFiles };
}

// Ownership must be established before either reader follows any original file reference.
export function validateRecordingOwner(snapshot, audit) {
  if (!fields(snapshot, ['schemaVersion', 'deviceId', 'ownerId', 'generation', 'remoteRoot', 'resources']) || ![1, 2].includes(snapshot.schemaVersion) ||
      snapshot.deviceId !== audit.deviceId || snapshot.ownerId !== audit.sessionId || !uuid.test(snapshot.generation) ||
      snapshot.remoteRoot !== `/data/local/tmp/maestro-session-${snapshot.generation}` || !Array.isArray(snapshot.resources)) {
    throw new Error('Recording snapshot belongs to another owner or has invalid metadata.');
  }
}

// Separate resource consistency from ownership so archives can retain partial evidence.
export function validateRecordingResources(snapshot, audit) {
  const ids = new Set();
  const remotes = new Set();
  for (const resource of snapshot.resources) {
    const required = ['id', 'fileName', 'remotePath', 'startRequested', 'startAcknowledged', 'ownerPid', 'stopRequested',
      'captureEnded', 'uri', 'archiveName', 'archiveSize', 'archiveSha256', 'mediaRemoved', 'clean', 'failureFingerprint', 'archives'];
    const rejectedStart = Object.hasOwn(resource, 'rejectedStart');
    if (!(fields(resource, required) || snapshot.schemaVersion === 2 && fields(resource, [...required, 'rejectedStart'])) ||
        !uuid.test(resource.id) || ids.has(resource.id) || resource.fileName !== `maestro-recording-${resource.id.replaceAll('-', '')}.mp4` ||
        typeof resource.remotePath !== 'string' || !resource.remotePath.startsWith(`${snapshot.remoteRoot}/files/recording-`) ||
        !/^recording-[0-9a-f-]{36}\.mp4$/.test(path.posix.basename(resource.remotePath)) ||
        path.posix.dirname(resource.remotePath) !== `${snapshot.remoteRoot}/files` || remotes.has(resource.remotePath) ||
        ['startRequested', 'startAcknowledged', 'stopRequested', 'captureEnded', 'mediaRemoved', 'clean'].some(key => typeof resource[key] !== 'boolean') ||
        resource.ownerPid !== null && (!Number.isInteger(resource.ownerPid) || resource.ownerPid <= 0) ||
        resource.failureFingerprint !== null && !hash.test(resource.failureFingerprint) || !Array.isArray(resource.archives)) {
      throw new Error('Invalid recording resource identity or state.');
    }
    ids.add(resource.id); remotes.add(resource.remotePath);
    if (rejectedStart) {
      const rejection = resource.rejectedStart;
      if (!fields(rejection, ['errorCode', 'failureFingerprint', 'firstObservedAt', 'secondObservedAt']) ||
          rejection.errorCode !== 10106102 || rejection.failureFingerprint !== resource.failureFingerprint ||
          !hash.test(rejection.failureFingerprint) || !Number.isFinite(Date.parse(rejection.firstObservedAt)) ||
          !Number.isFinite(Date.parse(rejection.secondObservedAt)) ||
          Date.parse(rejection.secondObservedAt) <= Date.parse(rejection.firstObservedAt) ||
          !resource.startRequested || resource.startAcknowledged || resource.ownerPid !== null ||
          resource.stopRequested || resource.captureEnded || resource.uri !== null ||
          resource.archiveName !== null || resource.archiveSize !== null || resource.archiveSha256 !== null ||
          resource.archives.length !== 0 || resource.mediaRemoved || !resource.clean) {
        throw new Error('Rejected recording start lacks bounded absence evidence or has contradictory state.');
      }
    }
    const nullableText = ['uri', 'archiveName', 'archiveSha256'].every(key => resource[key] === null || typeof resource[key] === 'string');
    const uriSuffix = typeof resource.uri === 'string' ? resource.uri.slice(resource.uri.lastIndexOf('/') + 1) : null;
    if (!nullableText || resource.startAcknowledged && (!resource.startRequested || resource.ownerPid === null) ||
        resource.captureEnded && !resource.startAcknowledged || resource.stopRequested && !resource.startAcknowledged ||
        resource.uri !== null && (!/^file:\/\/media\/Photo\/[0-9]+\/[A-Za-z0-9_.-]+\/maestro-recording-[0-9a-f]{32}\.mp4$/.test(resource.uri) || uriSuffix !== resource.fileName) ||
        resource.mediaRemoved && (!resource.captureEnded || resource.archiveName === null) ||
        resource.clean && resource.startRequested && !resource.mediaRemoved && !rejectedStart || audit.state === 'complete' && !resource.clean) {
      throw new Error('Recording cleanup is unconfirmed or contradictory.');
    }
    const names = new Set();
    for (const archive of resource.archives) {
      const prefix = `${resource.id}-`;
      if (!fields(archive, ['name', 'size', 'sha256']) || typeof archive.name !== 'string' || !archive.name.startsWith(prefix) ||
          !archive.name.endsWith('.mp4') || !uuid.test(archive.name.slice(prefix.length, -4)) || names.has(archive.name) ||
          !Number.isSafeInteger(archive.size) || archive.size < 0 || archive.size > 1024 ** 3 || !hash.test(archive.sha256)) {
        throw new Error('Invalid recording archive identity.');
      }
      names.add(archive.name);
    }
    const last = resource.archives.at(-1);
    if (last ? resource.archiveName !== last.name || resource.archiveSize !== last.size || resource.archiveSha256 !== last.sha256 :
      resource.archiveName !== null || resource.archiveSize !== null || resource.archiveSha256 !== null) {
      throw new Error('Recording latest archive does not match its history.');
    }
  }
}

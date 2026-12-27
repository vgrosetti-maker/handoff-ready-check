#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { readFields } from './check.js';

const MAX_MANIFEST = 64 * 1024;
const MAX_FILES = 64;
const MAX_FILE = 4 * 1024 * 1024;
const MAX_TOTAL = 16 * 1024 * 1024;
const DIGEST = /^[a-f0-9]{64}$/;
const TASK = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const REVIEWER = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;
const sum = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(message); };

function record(text, fields) {
  const entries = readFields(text);
  const out = new Map();
  for (const [key, val] of entries) {
    if (!fields.includes(key)) fail('Unexpected record field.');
    if (out.has(key)) fail('Duplicate record field: ' + key + '.');
    out.set(key, val);
  }
  for (const key of fields) if (!out.has(key)) fail('Missing record field: ' + key + '.');
  return Object.fromEntries(out);
}

// Deliberately use a portable path subset. No alternate streams, drive names,
// traversal, aliases by case, or Windows reserved filename components.
export function safeRelative(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 240 &&
    value.split('/').every(part =>
      /^[A-Za-z0-9_. -]+$/.test(part) && part !== '.' && part !== '..' &&
      !/[. ]$/.test(part) && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part));
}

function checkPaths(paths) {
  if (!paths.length || paths.length > MAX_FILES) fail('Manifest must name 1–64 artifacts.');
  const seen = new Set();
  for (const value of paths) {
    if (!safeRelative(value)) fail('Invalid artifact path. Use a portable relative path without links or traversal.');
    const key = value.toLowerCase();
    if (seen.has(key)) fail('Duplicate artifact path (case-insensitive).');
    seen.add(key);
  }
}

export function parseManifest(bytes, expectedTask) {
  if (!TASK.test(expectedTask)) fail('Invalid expected task ID.');
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_MANIFEST) fail('Manifest exceeds 64 KiB.');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length < 2 || lines.length > MAX_FILES + 1) fail('Manifest must contain a header and 1–64 artifact records.');
  const head = record(lines[0], ['version', 'task_id']);
  if (head.version !== '1' || !TASK.test(head.task_id)) fail('Invalid manifest version or task ID.');
  if (head.task_id !== expectedTask) fail('Manifest task ID does not match the expected task.');
  const artifacts = lines.slice(1).map(line => record(line, ['path', 'sha256']));
  checkPaths(artifacts.map(a => a.path));
  if (artifacts.some(a => !DIGEST.test(a.sha256))) fail('Invalid SHA-256: expected 64 lowercase hex characters.');
  return { task_id: head.task_id, manifest_sha256: sum(bytes), artifacts };
}

function rootDir(input) {
  const root = path.resolve(input);
  if (fs.realpathSync(root) !== root || !fs.lstatSync(root).isDirectory()) fail('Root must be an existing, real directory without symlink ancestors.');
  return root;
}

function target(root, relative) {
  if (!safeRelative(relative)) fail('Invalid artifact path.');
  let current = root;
  for (const component of relative.split('/')) {
    current = path.join(current, component);
    const s = fs.lstatSync(current);
    if (s.isSymbolicLink()) fail('Symlink or junction is not allowed.');
    if (current !== path.join(root, ...relative.split('/')) && !s.isDirectory()) fail('Non-directory artifact ancestor.');
  }
  if (fs.realpathSync(current) !== current) fail('Real path differs: links or aliases are not allowed.');
  return current;
}

function same(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.nlink === b.nlink && a.size === b.size &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

// Read bounded regular files only. Re-check identity and metadata, including the
// path after reading. This is NOT a hostile-filesystem sandbox or atomic snapshot.
function readRegular(filename, limit, collect = false) {
  const first = fs.lstatSync(filename);
  if (!first.isFile() || first.isSymbolicLink() || first.nlink !== 1) fail('Not a single-link regular file.');
  if (first.size > limit) fail('File or total size limit exceeded.');
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
  const fd = fs.openSync(filename, flags);
  try {
    const initial = fs.fstatSync(fd);
    if (!initial.isFile() || initial.nlink !== 1 || !same(first, initial)) fail('File identity changed before read.');
    const hash = createHash('sha256');
    const buf = Buffer.alloc(64 * 1024);
    const parts = [];
    let count = 0;
    while (count < limit) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, limit - count), null);
      if (!n) break;
      count += n;
      if (count > limit) fail('File or total size limit exceeded.');
      const chunk = buf.subarray(0, n);
      hash.update(chunk);
      if (collect) parts.push(Buffer.from(chunk));
    }
    if (count !== initial.size || !same(initial, fs.fstatSync(fd)) || !same(initial, fs.lstatSync(filename))) fail('File changed during read.');
    return { sha256: hash.digest('hex'), bytes: count, data: collect ? Buffer.concat(parts) : undefined };
  } finally { fs.closeSync(fd); }
}

function inspect(root, relative, budget) {
  if (budget < 0) return { path: relative, status: 'unknown', reason: 'Total size limit exceeded.', bytes: 0 };
  let attempted = false;
  const limit = Math.min(MAX_FILE, budget);
  try {
    const filename = target(root, relative);
    attempted = true;
    const result = readRegular(filename, limit);
    if (target(root, relative) !== filename) fail('Path changed during read.');
    return { path: relative, status: 'read', sha256: result.sha256, bytes: result.bytes };
  } catch (e) {
    // Do not expose absolute paths or file contents via OS error messages.
    if (e.code === 'ENOENT') return { path: relative, status: 'missing', reason: 'File or ancestor not found.', bytes: attempted ? limit : 0 };
    return { path: relative, status: 'unknown', reason: e.code ? 'Artifact could not be safely read.' : e.message, bytes: attempted ? limit : 0 };
  }
}

function reviews(bytes, manifest) {
  if (bytes === null) return { status: 'not_provided', identity: 'not_authenticated' };
  try {
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_MANIFEST) fail('Review receipt exceeds 64 KiB.');
    const rec = record(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), ['task_id', 'manifest_sha256', 'reviewer', 'verdict']);
    if (!TASK.test(rec.task_id) || !DIGEST.test(rec.manifest_sha256) || !REVIEWER.test(rec.reviewer) || !['reviewed', 'rejected'].includes(rec.verdict)) fail('Malformed review receipt.');
    if (rec.task_id !== manifest.task_id || rec.manifest_sha256 !== manifest.manifest_sha256) return { status: 'mismatch', identity: 'not_authenticated' };
    return { status: rec.verdict === 'reviewed' ? 'bound_declaration' : 'rejected_declaration', identity: 'not_authenticated' };
  } catch { return { status: 'invalid', identity: 'not_authenticated' }; }
}

export function verifyArtifacts(rootInput, expectedTask, manifestBytes, reviewBytes = null) {
  const manifest = parseManifest(manifestBytes, expectedTask);
  const root = rootDir(rootInput);
  let remaining = MAX_TOTAL;
  const artifacts = [];
  for (const entry of manifest.artifacts) {
    const result = inspect(root, entry.path, remaining);
    remaining -= result.bytes;
    if (result.status === 'read') {
      artifacts.push({ path: result.path, status: result.sha256 === entry.sha256 ? 'match' : 'mismatch', expected_sha256: entry.sha256, observed_sha256: result.sha256 });
    } else artifacts.push({ path: result.path, status: result.status, reason: result.reason });
  }
  const review = reviews(reviewBytes, manifest);
  const allMatch = artifacts.every(a => a.status === 'match');
  return { task_id: manifest.task_id, manifest_sha256: manifest.manifest_sha256, artifacts, all_match: allMatch, review, independent_review_verified: false };
}

export function snapshot(rootInput, task, paths) {
  if (!TASK.test(task)) fail('Invalid task ID.');
  checkPaths(paths);
  const root = rootDir(rootInput);
  let remaining = MAX_TOTAL;
  const records = [{ version: '1', task_id: task }];
  for (const relative of paths) {
    const result = inspect(root, relative, remaining);
    if (result.status !== 'read') fail('Cannot snapshot artifact: ' + relative + ' (' + result.status + ').');
    remaining -= result.bytes;
    records.push({ path: relative, sha256: result.sha256 });
  }
  return records.map(r => JSON.stringify(r)).join('\n') + '\n';
}

const HELP = 'Usage:\n  node bin/receipt.js snapshot ROOT TASK_ID PATH [PATH ...]\n  node bin/receipt.js verify ROOT TASK_ID MANIFEST [REVIEW_RECEIPT] [--json]\n'
  + 'Exit codes: 0 bytes match + bound review declaration; 1 invalid/mismatch/missing; 2 not fully checked; 3 bytes match but review declaration absent/rejected.\n'
  + 'Reviewer identity is not authenticated. No approval is inferred.';

function main(args) {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) { console.log(HELP); return 0; }
  const [command, root, task, ...rest] = args;
  if (!root || !task || !['snapshot', 'verify'].includes(command)) { console.error(HELP); return 2; }
  if (command === 'snapshot') {
    if (!rest.length) { console.error(HELP); return 2; }
    try { process.stdout.write(snapshot(root, task, rest)); return 0; }
    catch (e) { console.error('SNAPSHOT NOT CREATED: ' + (e.code ? 'Input could not be read.' : e.message)); return 2; }
  }
  const json = rest.at(-1) === '--json';
  if (json) rest.pop();
  if (rest.length < 1 || rest.length > 2 || rest.some(a => a.startsWith('--'))) { console.error(HELP); return 2; }
  let manifestBytes, reviewBytes = null;
  try {
    manifestBytes = readRegular(path.resolve(rest[0]), MAX_MANIFEST, true).data;
    if (rest[1]) reviewBytes = readRegular(path.resolve(rest[1]), MAX_MANIFEST, true).data;
  } catch { console.error('NOT CHECKED: manifest or review receipt unreadable, non-regular or too large.'); return 2; }
  let result;
  try { parseManifest(manifestBytes, task); }
  catch { console.error('INVALID MANIFEST: check format, task ID, artifact paths and digests.'); return 1; }
  try { result = verifyArtifacts(root, task, manifestBytes, reviewBytes); }
  catch { console.error('NOT CHECKED: root unavailable or not a real directory.'); return 2; }
  if (json) console.log(JSON.stringify(result));
  else {
    console.log('Task: ' + result.task_id + ' | manifest SHA-256: ' + result.manifest_sha256);
    for (const a of result.artifacts) console.log(a.status.toUpperCase() + ' ' + a.path + (a.reason ? ' — ' + a.reason : ''));
    console.log('Review receipt: ' + result.review.status + ' (identity not authenticated; no approval inferred).');
  }
  if (result.artifacts.some(a => a.status === 'unknown')) return 2;
  if (!result.all_match || ['mismatch', 'invalid'].includes(result.review.status)) return 1;
  return result.review.status === 'bound_declaration' ? 0 : 3;
}

const invokedFile = process.argv[1] ? (() => {
  try { return pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return null; }
})() : null;
if (import.meta.url === invokedFile) process.exitCode = main(process.argv.slice(2));

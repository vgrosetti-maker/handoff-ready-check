#!/usr/bin/env node
import { createReadStream, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REQUIRED = ['task', 'status', 'evidence', 'uncertainty', 'next_action'];
const STATES = ['done', 'needs_review', 'needs_input', 'blocked'];
const MAX_BYTES = 64 * 1024;
const EMPTY_CLAIM = /^(?:none|n\/?a|unknown|not (?:run|checked|tested|verified)|no evidence)[.!]?$/i;

// Parse a deliberately flat JSON object. JSON.parse alone silently accepts
// repeated keys, including escaped aliases. Never interpolate input into errors.
export function readFields(text) {
  const stringToken = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
  const whitespace = /[ \t\r\n]*/y;
  let i = 0;
  const skip = () => { whitespace.lastIndex = i; whitespace.exec(text); i = whitespace.lastIndex; };
  const fail = message => { throw Error(message + ' (character ' + (i + 1) + ').'); };
  const token = expected => { skip(); if (text[i] !== expected) fail('Expected ' + expected); i++; };
  const str = kind => {
    skip();
    stringToken.lastIndex = i;
    const match = stringToken.exec(text);
    if (!match) fail('Expected a JSON string for ' + kind);
    i = stringToken.lastIndex;
    return JSON.parse(match[0]);
  };
  const entries = [];
  token('{'); skip();
  if (text[i] === '}') i++;
  else {
    while (true) {
      const key = str('field name');
      token(':');
      entries.push([key, str('field value')]);
      skip();
      if (text[i] === '}') { i++; break; }
      token(',');
    }
  }
  skip();
  if (i !== text.length) fail('Unexpected trailing content');
  return entries;
}

export function checkHandoff(text) {
  const issues = [];
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) {
    return { valid: false, ready: false, status: null, issues: ['Input must be UTF-8 text at most 64 KiB.'] };
  }
  let entries;
  try { entries = readFields(text); }
  catch (error) { return { valid: false, ready: false, status: null, issues: [error.message] }; }

  const seen = new Map();
  let unknown = 0;
  for (const [key, value] of entries) {
    if (!REQUIRED.includes(key)) { unknown++; continue; }
    if (seen.has(key)) { issues.push('Duplicate field: ' + key + '.'); continue; }
    seen.set(key, value);
  }
  if (unknown) issues.push('Unknown field(s): ' + unknown + '. Use only the five documented fields.');
  for (const key of REQUIRED) {
    if (!seen.has(key)) issues.push('Missing field: ' + key + '.');
    else if (!seen.get(key).trim()) issues.push('Empty field: ' + key + '.');
  }
  const status = seen.get('status');
  if (seen.has('status') && !STATES.includes(status)) issues.push('status must be one of: ' + STATES.join(', ') + '.');
  if (status === 'done' && EMPTY_CLAIM.test(seen.get('evidence')?.trim() ?? '')) {
    issues.push('A done handoff needs evidence, not a no-evidence placeholder.');
  }
  if (status === 'blocked' || status === 'needs_input' || status === 'needs_review') {
    if (/^(?:none|n\/?a|nothing|no uncertainty)[.!]?$/i.test(seen.get('uncertainty')?.trim() ?? '')) {
      issues.push('A non-done status needs an explicit uncertainty, missing input or blocker.');
    }
  }

  const valid = issues.length === 0;
  return { valid, ready: valid && status === 'done', status: STATES.includes(status) ? status : null, issues };
}

async function readInput(file) {
  const stream = file === '-' ? process.stdin : createReadStream(file);
  const parts = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BYTES) return null;
    parts.push(chunk);
  }
  // A fatal UTF-8 decoder avoids silently treating malformed bytes as a valid string.
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(parts));
}

const HELP = 'Usage: node bin/check.js [--json] <handoff.json | ->\n'
  + 'Exit codes: 0 done contract, 1 invalid contract, 2 usage/read failure, 3 valid but not done.\n'
  + 'This check validates structure; evidence is not executed or independently verified.';

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) { console.log(HELP); return 0; }
  let json = false;
  if (args[0] === '--json') { json = true; args = args.slice(1); }
  if (args.length !== 1 || (args[0].startsWith('-') && args[0] !== '-')) {
    console.error(HELP); return 2;
  }
  let input;
  try { input = await readInput(args[0]); }
  catch { console.error('NOT CHECKED: input could not be read as UTF-8.'); return 2; }
  const result = checkHandoff(input);
  if (json) console.log(JSON.stringify(result));
  else if (!result.valid) {
    console.error('INVALID HANDOFF');
    for (const issue of result.issues) console.error('- ' + issue);
  } else if (result.ready) console.log('DONE CONTRACT: structurally valid. Independently verify evidence before acting.');
  else console.log('NOT READY: valid ' + result.status + ' handoff. Review the blocker or missing information.');
  return !result.valid ? 1 : result.ready ? 0 : 3;
}

const invokedFile = process.argv[1] ? (() => {
  try { return pathToFileURL(realpathSync(process.argv[1])).href; } catch { return null; }
})() : null;
if (import.meta.url === invokedFile) {
  process.exitCode = await main(process.argv.slice(2));
}

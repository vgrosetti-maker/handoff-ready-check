import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parseManifest, snapshot, verifyArtifacts, safeRelative } from '../bin/receipt.js';

const hash = s => createHash('sha256').update(s).digest('hex');
const make = (entries, task = 'task-01') => Buffer.from([{version:'1',task_id:task}, ...entries].map(x=>JSON.stringify(x)).join('\n')+'\n');
const receipt = (bytes, overrides = {}) => Buffer.from(JSON.stringify({task_id:'task-01', manifest_sha256:hash(bytes), reviewer:'Test Reviewer', verdict:'reviewed', ...overrides}));
const cli = args => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/receipt.js', import.meta.url)), ...args], {encoding:'utf8'});
function fixture(t) {
  const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'receipt-'));
  t.after(() => fs.rmSync(folder, {recursive:true, force:true}));
  const root = path.join(folder,'workspace');
  fs.mkdirSync(root); fs.writeFileSync(path.join(root,'app.js'),'const x=1;\n');
  return {folder, root, manifest:Buffer.from(snapshot(root,'task-01',['app.js']))};
}
test('snapshot and review bind exact bytes but do not authenticate reviewer', t => {
  const {root,manifest}=fixture(t);
  const r=verifyArtifacts(root,'task-01',manifest,receipt(manifest));
  assert.equal(r.all_match,true); assert.equal(r.artifacts[0].status,'match');
  assert.deepEqual(r.review,{status:'bound_declaration',identity:'not_authenticated'});
  assert.equal(r.independent_review_verified,false);
});
test('artifact mutation, same size and same mtime still mismatches', t => {
  const {root,manifest}=fixture(t), f=path.join(root,'app.js'), st=fs.statSync(f);
  fs.writeFileSync(f,'const x=2;\n'); fs.utimesSync(f,st.atime,st.mtime);
  const r=verifyArtifacts(root,'task-01',manifest,receipt(manifest));
  assert.equal(r.artifacts[0].status,'mismatch'); assert.equal(r.all_match,false);
});
test('actual dirty Git file bytes change while porcelain status stays identical', t => {
  if (spawnSync('git',['--version']).status !== 0) return t.skip('optional Git comparison unavailable');
  const {root}=fixture(t);
  const git=(...a)=>{const r=spawnSync('git',a,{cwd:root,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout;};
  git('init','-q'); git('add','app.js');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','fixture');
  fs.writeFileSync(path.join(root,'app.js'),'const x=2;\n');
  const before=git('status','--porcelain'), manifest=Buffer.from(snapshot(root,'task-01',['app.js']));
  fs.writeFileSync(path.join(root,'app.js'),'const x=3;\n');
  assert.equal(git('status','--porcelain'),before);
  assert.match(before,/ M app\.js/);
  assert.equal(verifyArtifacts(root,'task-01',manifest).artifacts[0].status,'mismatch');
});
test('explicit missing and unknown states distinct',t=>{
  const {root,manifest}=fixture(t); fs.unlinkSync(path.join(root,'app.js'));
  assert.equal(verifyArtifacts(root,'task-01',manifest).artifacts[0].status,'missing');
  fs.mkdirSync(path.join(root,'app.js'));
  assert.equal(verifyArtifacts(root,'task-01',manifest).artifacts[0].status,'unknown');
});
for (const p of ['../outside.txt','nested/../../outside','/etc/passwd','C:/outside','C:thing','x\\y','a//b','a/./b','a/../b','safe:stream','NUL','AUX.txt','a.','a ','']) {
  test('reject unsafe path '+JSON.stringify(p),()=>{
    assert.equal(safeRelative(p),false);
    assert.throws(()=>parseManifest(make([{path:p,sha256:hash('x')}]),'task-01'));
  });
}
test('reject duplicate and case-alias paths',()=>{
  for(const p of ['app.js','APP.js']) assert.throws(()=>parseManifest(make([{path:'app.js',sha256:hash('x')},{path:p,sha256:hash('y')}]),'task-01'),/Duplicate artifact/);
});
test('reject duplicate record keys including escaped aliases',()=>{
  const m=Buffer.from('{"version":"1","task_id":"task-01"}\n{"path":"app.js","p\\u0061th":"other.js","sha256":"'+hash('x')+'"}\n');
  assert.throws(()=>parseManifest(m,'task-01'),/Duplicate record field/);
});
test('reject missing field, extra field, uppercase digest, wrong task and version',()=>{
  assert.throws(()=>parseManifest(make([{path:'app.js'}]),'task-01'));
  assert.throws(()=>parseManifest(make([{path:'app.js',sha256:hash('x'),extra:'x'}]),'task-01'));
  assert.throws(()=>parseManifest(make([{path:'app.js',sha256:hash('x').toUpperCase()}]),'task-01'));
  assert.throws(()=>parseManifest(make([{path:'app.js',sha256:hash('x')}],'other'),'task-01'));
  assert.throws(()=>parseManifest(Buffer.from('{"version":"2","task_id":"task-01"}\n{"path":"app.js","sha256":"'+hash('x')+'"}'),'task-01'));
});
test('review is missing, rejected, wrong task, wrong hash or malformed',t=>{
  const {root,manifest}=fixture(t);
  assert.equal(verifyArtifacts(root,'task-01',manifest).review.status,'not_provided');
  assert.equal(verifyArtifacts(root,'task-01',manifest,receipt(manifest,{verdict:'rejected'})).review.status,'rejected_declaration');
  assert.equal(verifyArtifacts(root,'task-01',manifest,receipt(manifest,{task_id:'other'})).review.status,'mismatch');
  assert.equal(verifyArtifacts(root,'task-01',manifest,receipt(manifest,{manifest_sha256:hash('other')})).review.status,'mismatch');
  assert.equal(verifyArtifacts(root,'task-01',manifest,Buffer.from('{"reviewer":"a","reviewer":"b"}')).review.status,'invalid');
});
test('manifest digest binds exact bytes, including valid whitespace change',t=>{
  const {root,manifest}=fixture(t);
  const altered=Buffer.from(' '+manifest.toString());
  const r=verifyArtifacts(root,'task-01',altered,receipt(manifest));
  assert.equal(r.all_match,true); assert.equal(r.review.status,'mismatch');
});
test('symlink to file outside scope is unknown and snapshot denied',t=>{
  const {root,folder,manifest}=fixture(t);
  fs.unlinkSync(path.join(root,'app.js')); fs.writeFileSync(path.join(folder,'outside.js'),'const x=1;\n');
  try { fs.symlinkSync(path.join(folder,'outside.js'),path.join(root,'app.js'),'file'); } catch(e) { if(e.code==='EPERM')return t.skip('symlink unavailable'); throw e; }
  assert.equal(verifyArtifacts(root,'task-01',manifest).artifacts[0].status,'unknown');
  assert.throws(()=>snapshot(root,'task-01',['app.js']));
});
test('symlinked directory and root rejected', t=>{
  const {root,folder}=fixture(t);
  const external=path.join(folder,'external');fs.mkdirSync(external);fs.writeFileSync(path.join(external,'app.js'),'x');
  try { fs.symlinkSync(external,path.join(root,'nested'),'junction');fs.symlinkSync(root,path.join(folder,'root-link'),'junction'); } catch(e) { if(e.code==='EPERM')return t.skip('symlink unavailable'); throw e; }
  const m=make([{path:'nested/app.js',sha256:hash('x')}]);
  assert.equal(verifyArtifacts(root,'task-01',m).artifacts[0].status,'unknown');
  assert.throws(()=>snapshot(path.join(folder,'root-link'),'task-01',['app.js']));
});
test('hardlinked artifact rejected', t=>{
  const {root,folder,manifest}=fixture(t);
  fs.linkSync(path.join(root,'app.js'),path.join(folder,'hardlink'));
  assert.equal(verifyArtifacts(root,'task-01',manifest).artifacts[0].status,'unknown');
});
test('file, total, record count and manifest byte limits',t=>{
  const {root}=fixture(t);
  fs.writeFileSync(path.join(root,'big'),Buffer.alloc(4*1024*1024+1));
  assert.equal(verifyArtifacts(root,'task-01',make([{path:'big',sha256:hash('x')}])).artifacts[0].status,'unknown');
  const bytes=Buffer.alloc(4*1024*1024), paths=['a','b','c','d','e'];
  paths.forEach(p=>fs.writeFileSync(path.join(root,p),bytes));
  const r=verifyArtifacts(root,'task-01',make(paths.map(p=>({path:p,sha256:hash(bytes)}))));
  assert.deepEqual(r.artifacts.map(a=>a.status),['match','match','match','match','unknown']);
  assert.throws(()=>parseManifest(make(Array.from({length:65},(_,i)=>({path:'x'+i,sha256:hash('x')}))),'task-01'));
  assert.throws(()=>parseManifest(Buffer.alloc(65537),'task-01'));
});
test('CLI snapshot, verify with and without declaration, mismatch and bad root', t=>{
  const {root,folder,manifest}=fixture(t);
  const mf=path.join(folder,'manifest.jsonl'), rf=path.join(folder,'review.json');
  const saved=cli(['snapshot',root,'task-01','app.js']);
  assert.equal(saved.status,0); assert.equal(saved.stdout,manifest.toString());
  fs.writeFileSync(mf,saved.stdout);fs.writeFileSync(rf,receipt(manifest));
  assert.equal(cli(['verify',root,'task-01',mf,rf]).status,0);
  assert.equal(cli(['verify',root,'task-01',mf]).status,3);
  const j=cli(['verify',root,'task-01',mf,rf,'--json']); assert.equal(j.status,0); assert.equal(JSON.parse(j.stdout).independent_review_verified,false);
  assert.equal(cli(['verify',root,'other',mf,rf]).status,1);
  assert.equal(cli(['verify',path.join(folder,'absent'),'task-01',mf,rf]).status,2);
  fs.writeFileSync(path.join(root,'app.js'),'changed');
  assert.equal(cli(['verify',root,'task-01',mf,rf]).status,1);
});

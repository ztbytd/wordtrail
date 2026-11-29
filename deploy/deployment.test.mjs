import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {verifyTree} from './verify-release.mjs';

function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-hashes-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
const line=(name,body)=>createHash('sha256').update(body).digest('hex')+'  '+name+'\n';
test('release manifest accepts complete regular files and detects changes',t=>{
 const root=fixture(t);fs.writeFileSync(path.join(root,'app.js'),'a');fs.writeFileSync(path.join(root,'SHA256SUMS'),line('app.js','a'));
 assert.equal(verifyTree(root,'SHA256SUMS'),1);
 fs.writeFileSync(path.join(root,'app.js'),'changed');assert.throws(()=>verifyTree(root,'SHA256SUMS'),/Hash mismatch/);
});
test('release manifest rejects missing, unlisted and private files',t=>{
 const root=fixture(t);fs.writeFileSync(path.join(root,'SHA256SUMS'),line('missing.js','a'));
 assert.throws(()=>verifyTree(root,'SHA256SUMS'),/missing/);
 fs.writeFileSync(path.join(root,'extra.js'),'a');assert.throws(()=>verifyTree(root,'SHA256SUMS'),/Unlisted/);
 fs.unlinkSync(path.join(root,'extra.js'));fs.writeFileSync(path.join(root,'.env'),'a');fs.writeFileSync(path.join(root,'SHA256SUMS'),line('.env','a'));
 assert.throws(()=>verifyTree(root,'SHA256SUMS'),/Private/);
});
test('release manifest rejects escaping paths, duplicates and symlinks',t=>{
 const root=fixture(t);
 for(const name of ['../escape','/escape','dir/../escape','./escape','dir//escape']){
  fs.writeFileSync(path.join(root,'SHA256SUMS'),line(name,'a'));assert.throws(()=>verifyTree(root,'SHA256SUMS'),/Unsafe/);
 }
 fs.writeFileSync(path.join(root,'SHA256SUMS'),line('app.js','a').repeat(2));assert.throws(()=>verifyTree(root,'SHA256SUMS'),/duplicate/);
 fs.writeFileSync(path.join(root,'target'),'a');
 try{fs.symlinkSync(path.join(root,'target'),path.join(root,'link'));}catch(error){if(error.code==='EPERM'){t.diagnostic('Symlink creation unavailable in this Windows session');return;}throw error;}
 fs.writeFileSync(path.join(root,'SHA256SUMS'),line('target','a')+line('link','a'));assert.throws(()=>verifyTree(root,'SHA256SUMS'),/link/);
});

const deployFile=name=>fs.readFileSync(new URL('./'+name,import.meta.url),'utf8');
test('metrics timer is installed after the API is healthy and only for full releases',()=>{
 const release=deployFile('release.sh');
 const installAt=release.indexOf('install -m 0644 "$release/deploy/wordtrail-metrics.timer"');
 const healthAt=release.indexOf("health_check || fail 'API failed after the frontend switch.'");
 const doneAt=release.indexOf('changed=false\nlog "Published');
 assert.ok(installAt>healthAt&&installAt<doneAt,'timer is installed after health checks and before the release is marked done');
 assert.match(release,/if \[\[ \$frontend_only == false \]\]; then\n  systemctl enable wordtrail-api\.service >\/dev\/null\n[\s\S]*?wordtrail-metrics\.timer[\s\S]*?\nfi\n/);
 assert.match(release,/cp -a -- "\$METRICS_SERVICE" "\$backup\/wordtrail-metrics\.service"/);
 assert.match(release,/cp -a -- "\$METRICS_TIMER" "\$backup\/wordtrail-metrics\.timer"/);
});
test('failed releases and manual rollbacks restore or remove the metrics timer',()=>{
 const release=deployFile('release.sh'),rollback=deployFile('rollback.sh'),common=deployFile('common.sh');
 assert.match(common,/METRICS_SERVICE=\/etc\/systemd\/system\/wordtrail-metrics\.service/);
 assert.match(common,/METRICS_TIMER=\/etc\/systemd\/system\/wordtrail-metrics\.timer/);
 assert.match(release,/timer_was_enabled/);
 assert.match(release,/rm -f -- "\$METRICS_SERVICE"/);
 assert.match(release,/rm -f -- "\$METRICS_TIMER"/);
 assert.match(rollback,/systemctl stop wordtrail-metrics\.timer/);
 assert.match(rollback,/rm -f -- "\$METRICS_SERVICE" "\$METRICS_TIMER"/);
 assert.match(rollback,/\$backup\/wordtrail-metrics\.timer/);
});
test('metrics units run the compute script as the service user at 00:20 China time',()=>{
 const service=deployFile('wordtrail-metrics.service'),timer=deployFile('wordtrail-metrics.timer');
 assert.match(service,/^Type=oneshot$/m);
 assert.match(service,/^User=wordtrail$/m);
 assert.match(service,/^EnvironmentFile=\/etc\/wordtrail\/wordtrail\.env$/m);
 assert.match(service,/^ExecStart=\/opt\/wordtrail\/runtime\/node\/bin\/node \/opt\/wordtrail\/current\/scripts\/compute-metrics\.mjs$/m);
 assert.match(service,/^NoNewPrivileges=true$/m);
 assert.match(timer,/^OnCalendar=\*-\*-\* 16:20:00 UTC$/m);
 assert.match(timer,/^Persistent=true$/m);
 assert.match(timer,/^Unit=wordtrail-metrics\.service$/m);
 assert.match(timer,/^WantedBy=timers\.target$/m);
});

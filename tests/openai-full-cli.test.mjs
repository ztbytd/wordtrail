import test from 'node:test';
import assert from 'node:assert/strict';
import {parseOpenaiArgs} from '../scripts/generate-vocabulary-openai.mjs';

test('CLI keeps safe pilot defaults unless full or unlimited is explicitly requested',()=>{
 const args=parseOpenaiArgs(['--input','fixture.json']);
 assert.equal(args.limit,20);assert.equal(args.maxRequests,8);assert.equal(args.maxTokens,40000);assert.equal(args.maxUsd,.10);assert.equal(args.batchSize,5);assert.equal(args.concurrency,5);
 assert.equal(args.full,false);assert.equal(args.unlimited,false);assert.equal(args.reconcileApprovedCap,false);
});

test('full CLI defaults to the full bounded input/request/token range while retaining the dollar cap',()=>{
 const args=parseOpenaiArgs(['--input','fixture.json','--full']);
 assert.equal(args.full,true);assert.equal(args.limit,20000);assert.equal(args.maxRequests,50000);assert.equal(args.maxTokens,200000000);assert.equal(args.maxUsd,.10);assert.equal(args.unlimited,false);
 for(const argv of [['--full','--limit','25','--max-requests','10','--max-tokens','80000'],['--limit','25','--max-requests','10','--max-tokens','80000','--full']]){
  const small=parseOpenaiArgs(['--input','fixture.json',...argv]);assert.equal(small.limit,25);assert.equal(small.maxRequests,10);assert.equal(small.maxTokens,80000);
 }
});

test('explicit no-cost-cap and reconciliation flags are passed as runner option names',()=>{
 const args=parseOpenaiArgs(['--input','fixture.json','--full','--no-cost-cap','--reconcile-approved-cap','--resume','--ledger','fixture-ledger.json']);
 assert.equal(args.full,true);assert.equal(args.unlimited,true);assert.equal(Object.hasOwn(args,'maxUsd'),false);assert.equal(args.reconcileApprovedCap,true);assert.equal(args.resume,true);assert.equal(args.ledgerFile,'fixture-ledger.json');
 for(const argv of [['--no-cost-cap','--max-usd','50'],['--max-usd','50','--no-cost-cap']])assert.throws(()=>parseOpenaiArgs(['--input','fixture.json',...argv]),/不能与/);
});

test('full mode expands only the requested bounds and never expands batch size or concurrency',()=>{
 for(const [flag,limit] of [['--limit',20000],['--max-requests',50000],['--max-tokens',200000000]]){
  assert.equal(typeof parseOpenaiArgs(['--input','fixture.json','--full',flag,String(limit)]),'object');
  assert.throws(()=>parseOpenaiArgs(['--input','fixture.json','--full',flag,String(limit+1)]));
 }
 for(const argv of [['--limit','101'],['--max-requests','101'],['--max-tokens','1000001'],['--full','--batch-size','6'],['--full','--concurrency','6'],['--full','--max-requests','0']])assert.throws(()=>parseOpenaiArgs(['--input','fixture.json',...argv]));
 assert.throws(()=>parseOpenaiArgs(['--full']),/input/);assert.throws(()=>parseOpenaiArgs(['--input','fixture.json','--unknown']),/未知/);assert.throws(()=>parseOpenaiArgs(['--input','fixture.json','--limit']),/缺值/);
});

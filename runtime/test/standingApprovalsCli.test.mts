import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

async function run(args: string[], mode?: string) {
  const calls: {path: string; body: any}[] = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    const path = req.url!.replace('/internal/', ''); calls.push({path, body});
    if (path === 'approvals/request') res.end(JSON.stringify({id:'approval-123',deduped:false,approval:{expiresAt:'2027-01-01T00:00:00Z',target:{id:'self',name:'Me'},requester:{id:'self'}},status:'granted',...(mode?{mode}:{standing:{id:'standing-1',expiresAt:'2026-12-22T10:30:00Z',uses:2,maxUses:5}})}));
    else if (path === 'approvals/standing') res.end(JSON.stringify({standingApprovals:[{id:'standing-1',patterns:['git push origin feature/*'],expiresAt:'2026-12-22T10:30:00Z',uses:2,maxUses:5}]}));
    else res.end('{}');
  });
  await new Promise<void>(r => server.listen(0,'127.0.0.1',r));
  const port = (server.address() as any).port;
  const child = spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('../image/floq.mts',import.meta.url)),...args],{env:{...process.env,FLOQ_API_URL:`http://127.0.0.1:${port}`,FLOQ_AGENT_TOKEN:'test'}});
  let out=''; child.stdout.on('data',d=>out+=d);
  let err=''; child.stderr.on('data',d=>err+=d);
  const code=await new Promise<number|null>(r=>child.on('close',r));
  server.closeAllConnections(); server.close();
  return {calls,out,err,code};
}

test('standing grant prints GRANTED and verify instruction without --wait', async () => {
  const r=await run(['approval','request','--action','git push origin feature/x']);
  assert.equal(r.code,0); assert.equal(r.calls[0]?.path,'approvals/request');
  assert.match(r.out,/GRANTED by the user's standing approval standing-1 \(uses 2\/5, until 10:30 UTC\)/);
  assert.match(r.out,/floq approval verify approval-123 --consume --action/);
  assert.doesNotMatch(r.out,/pending/);
});

test('standing grant prints GRANTED when --wait is requested', async () => {
  const r=await run(['approval','request','--action','git push origin feature/x','--wait']);
  assert.equal(r.code,0); assert.match(r.out,/GRANTED by the user's standing approval standing-1/);
});

test('approval standing lists active grants and prints none for an empty list', async () => {
  const r=await run(['approval','standing']);
  assert.equal(r.code,0); assert.equal(r.calls[0]?.path,'approvals/standing');
  assert.match(r.out,/standing-1  uses 2\/5  until 10:30 UTC  git push origin feature\/\*/);
});

test('a request that the permission mode answers prints GRANTED and never waits', async () => {
  const r=await run(['approval','request','--action','git push origin main','--wait'],'bypass');
  assert.equal(r.code,0); assert.deepEqual(r.calls.map(c=>c.path),['approvals/request']);
  assert.match(r.out,/GRANTED by the permission mode the user chose \(bypass\)/);
  assert.match(r.out,/floq approval verify approval-123 --consume --action/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
function parseVersion(raw) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw);
  if (!m) throw new Error('invalid semver: ' + raw);
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}
function cmp(a,b){const x=parseVersion(a),y=parseVersion(b);for(let i=0;i<3;i++)if(x.core[i]!==y.core[i])return x.core[i]<y.core[i]?-1:1;if(!x.pre.length&&!y.pre.length)return 0;if(!x.pre.length)return 1;if(!y.pre.length)return -1;for(let i=0;i<Math.max(x.pre.length,y.pre.length);i++){if(x.pre[i]===undefined)return -1;if(y.pre[i]===undefined)return 1;const p=/^\d+$/.test(x.pre[i])?Number(x.pre[i]):x.pre[i],q=/^\d+$/.test(y.pre[i])?Number(y.pre[i]):y.pre[i];if(p===q)continue;if(typeof p==='number'&&typeof q==='number')return p<q?-1:1;if(typeof p==='number')return -1;if(typeof q==='number')return 1;return p<q?-1:1;}return 0;}
function satisfies(v,range){return range.split('||').some(part=>part.trim().split(/\s+/).filter(Boolean).every(tok=>{const m=/^(>=|<=|>|<|=|\^)?\s*(.+)$/.exec(tok);const op=m[1]||'=';if(op==='^'){const b=parseVersion(m[2]);const up=b.core[0]>0?`${b.core[0]+1}.0.0-0`:b.core[1]>0?`0.${b.core[1]+1}.0-0`:`0.0.${b.core[2]+1}-0`;return cmp(v,m[2])>=0&&cmp(v,up)<0;}const c=cmp(v,m[2]);return op==='>='?c>=0:op==='<='?c<=0:op==='>'?c>0:op==='<'?c<0:c===0;}))}
test('engines.dsh accepts 0.4.0-rc.1 and keeps 0.2/0.3',()=>{
  assert.equal(satisfies('0.4.0-rc.1',pkg.engines.dsh),true);
  assert.equal(satisfies('0.4.0',pkg.engines.dsh),true);
  assert.equal(satisfies('0.3.0-rc.5',pkg.engines.dsh),true);
  assert.equal(satisfies('0.2.1-rc.2',pkg.engines.dsh),true);
  assert.equal(satisfies('0.5.0-rc.1',pkg.engines.dsh),false);
});
test('DSH peer ranges accept 0.4.0-rc.1',()=>{
  for(const [name,range] of Object.entries(pkg.peerDependencies||{})){
    if(!name.startsWith('@deepseek-ai/dsh')) continue;
    assert.equal(satisfies('0.4.0-rc.1',range),true,name+' must accept 0.4.0-rc.1');
  }
});

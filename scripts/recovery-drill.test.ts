import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const {inventory,validate} = createRequire(import.meta.url)('./recovery-drill.cjs');
const object = {Bucket:'snapshots',Key:'example/latest.yjs',Body:'AQ==',Metadata:{'fencing-token':'1'}};
const references = ['snapshots/example/latest.yjs'];
const manifest = {references,inventory:inventory([object],references),sql:[{id:'a'}]};

describe('paired recovery cut', () => {
  it('keeps unresolved and candidate uploads protected', () => {
    expect(inventory([object,{...object,Key:'example/candidates/0/node'}],[])).toMatchObject([
      {protected:true,reason:'candidate'}, {protected:true,reason:'unknown'},
    ]);
  });
  it('requires every declared byte, fencing metadata and the matching ledger', () => {
    validate(manifest,[object],['a']);
    expect(()=>validate(manifest,[],['a'])).toThrow(/missing/);
    expect(()=>validate(manifest,[{...object,Body:'Ag=='}],['a'])).toThrow(/object mismatch/);
    expect(()=>validate(manifest,[{...object,Metadata:{}}],['a'])).toThrow(/object mismatch/);
    expect(()=>validate(manifest,[object],['b'])).toThrow(/ledger/);
  });
});

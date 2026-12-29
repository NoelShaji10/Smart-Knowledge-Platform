// Run from the repository root. Inventory committed inputs independently of
// ignored build products, credentials and local modifications.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

function validatePaths(tracked, exported, required) {
  const inventory = new Set(tracked);
  for (const file of tracked) {
    if (/(^|\/)(node_modules|dist|\.next|\.turbo|coverage|\.git)(\/|$)|\.(pem|key|rdb|pfx|tsbuildinfo)$|(^|\/)\.env(?!\.example$)(\.|$)/i.test(file)) {
      throw Error('unsafe release path ' + file);
    }
  }
  for (const file of required) {
    if (!inventory.has(file)) throw Error('missing required source ' + file);
  }
  if (tracked.length !== exported.length || new Set(exported).size !== tracked.length ||
      exported.some(file => !inventory.has(file))) throw Error('export differs from Git tree');
}

function manifest() {
  const run = (cmd, args, input) => execFileSync(cmd, args, { input, maxBuffer: 128 * 1024 * 1024 });
  const git = (...args) => run('git', args);
  const revision = git('rev-parse', 'HEAD').toString().trim();
  const tree = git('ls-tree', '-r', '-z', revision).toString().split('\0').filter(Boolean).map(row => {
    const [meta, path] = row.split('\t');
    const [mode, type, oid] = meta.split(' ');
    if (type !== 'blob' || !mode.startsWith('100')) throw Error('unsupported release entry ' + path);
    return { path, mode, oid };
  });
  const archive = git('-c', 'core.autocrlf=false', 'archive', '--format=tar', revision);
  const exported = run('tar', ['-tf', '-'], archive).toString().split(/\r?\n/).filter(p => p && !p.endsWith('/'));
  validatePaths(tree.map(f => f.path), exported, [
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'turbo.json', '.env.example',
    ...['api-server','collab-server','workers','web'].map(app => 'apps/' + app + '/package.json'),
    ...['0016_committed_recovery','0017_effective_document_permissions','0018_audit_privileges',
      '0019_workspace_access_revision','0020_restore_epoch'].map(id => 'packages/database/migrations/' + id + '.sql'),
    ...['blocked-drain','cluster-node','live-edit','offline-browser','recovery-writer','revocation-node']
      .map(name => 'tests/integration/fixtures/' + name + '.ts'),
    'tests/integration/fixtures/offline-client.tsx'
  ]);
  const sha = data => createHash('sha256').update(data).digest('hex');
  const blobs = run('git', ['cat-file','--batch'], tree.map(f => f.oid + '\n').join(''));
  let offset = 0;
  for (const f of tree) {
    const end = blobs.indexOf(10, offset);
    const [oid, type, size] = blobs.toString('ascii',offset,end).split(' ');
    if (oid !== f.oid || type !== 'blob') throw Error('invalid Git object ' + f.path);
    f.sha256 = sha(blobs.subarray(end + 1,end + 1 + Number(size)));
    offset = end + 2 + Number(size);
  }
  return { revision, sourceDigest: sha(JSON.stringify(tree)), files: tree };
}

module.exports = { validatePaths };
if (require.main === module) process.stdout.write(JSON.stringify(manifest(), null, 2) + '\n');

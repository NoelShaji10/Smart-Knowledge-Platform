import { createCollabServer } from '../../../apps/collab-server/src/server';
import { getRoomCount } from '../../../apps/collab-server/src/room-manager';
const app = createCollabServer();
app.internalServer.listen(Number(process.env.COLLAB_INTERNAL_PORT), '127.0.0.1', () =>
  app.server.listen(0, '127.0.0.1', () => process.send?.(app.server.address())));
const cluster = app.cluster!;
const delayed: [string,string][] = [];
const listener = cluster.sub.listeners('message')[0] as (channel:string, raw:string) => void;
let mode = '';
cluster.sub.off('message',listener);
cluster.sub.on('message',(channel,raw) => {
  if (mode && JSON.parse(JSON.parse(raw)[1]).kind === 'update') {
    if (mode === 'delay') delayed.push([channel,raw]);
    else mode = '';
    return;
  }
  listener(channel,raw);
});
let releasePause: (() => void) | undefined;
process.on('message', async cmd => {
  if (cmd === 'hold-pause') {
    const peer = cluster.peer.bind(cluster);
    cluster.peer = async (...args) => {
      const response = await peer(...args);
      if (args[2].kind === 'pause') {
        cluster.peer = peer;
        await new Promise<void>(resolve => {
          releasePause = resolve;
          process.send?.('paused');
        });
      }
      return response;
    };
  }
  if (cmd === 'resume-pause') releasePause?.();
  if (cmd === 'lose-response') {
    app.internalServer.prependListener('request',(req,res) => {
      if (!req.url?.endsWith('/checkpoint')) return;
      res.end = () => process.exit(73);
    });
  }
  if (cmd === 'offline') { cluster.redis.disconnect(); cluster.sub.disconnect(); }
  if (cmd === 'online') await Promise.all([cluster.redis.connect(),cluster.sub.connect()]);
  if (cmd === 'delay' || cmd === 'drop') mode = cmd;
  if (cmd === 'release') {
    mode = '';
    for (const args of delayed.splice(0)) listener(...args);
  }
  if (cmd !== 'count' && cmd !== 'stop') return process.send?.('ok');
  if (cmd === 'count') return process.send?.(getRoomCount());
  await app.drain();
  process.exit(0);
});
process.on('disconnect', () => process.exit(1));

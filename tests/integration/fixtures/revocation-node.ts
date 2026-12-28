import { createCollabServer } from '../../../apps/collab-server/src/server';

const app = createCollabServer();
app.server.listen(0, '127.0.0.1', () => process.send?.(app.server.address()));
process.on('message', async () => {
  await app.drain();
  process.exit(0);
});
process.on('disconnect', () => process.exit(1));

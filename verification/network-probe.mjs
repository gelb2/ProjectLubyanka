// A reachable host socket gives the denial check a positive control.
import assert from 'node:assert/strict';
import {connect, createServer} from 'node:net';

export async function hostListener() {
  const server = createServer(socket => socket.end());
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const connected = await new Promise((resolve, reject) => {
    const client = connect(port, '127.0.0.1');
    client.once('connect', () => {client.end(); resolve(true);});
    client.once('error', reject);
  });
  assert.equal(connected, true);
  server.unref();
  return port;
}

// Included in the synthetic candidate so that the socket is opened by the confined process.
export function connectionProbe(port) {
  return `new Promise((resolve, reject) => {
    const client = net.connect(${port}, '127.0.0.1');
    client.once('connect', () => { client.destroy(); resolve(false); });
    client.once('error', error => {
      if (['EPERM','EACCES','ECONNREFUSED'].includes(error.code)) resolve(true);
      else reject(error);
    });
    client.setTimeout(3000, () => { client.destroy(); reject(Error('socket probe timed out')); });
  })`;
}

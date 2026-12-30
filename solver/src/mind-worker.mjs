import {parentPort, workerData} from 'node:worker_threads';
import {createMindClient} from './mind-client.mjs';

const send = message => parentPort.postMessage(message);
try {
  const receive = createMindClient(workerData,send);
  parentPort.on('message',receive);
  send({type:'ready'});
} catch {
  // Do not expose the URL, environment or API credentials to the solver.
  send({type:'error',code:'config'});
}

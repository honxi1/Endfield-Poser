// Installed alongside local-solver.mjs, with a private pipe pair per actor.
// The game owns launch, shutdown and microphone / dialogue opt-in.
import {pipeline} from 'node:stream/promises';
import {Companion} from './companion.mjs';
import {createGameSession} from '../engine/game-session.mjs';

const solver=createGameSession(new Companion(undefined,{offers:true}));
async function* replies(input) {
  yield JSON.stringify(solver.hello())+'\n';
  const line=Buffer.alloc(64*1024);
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0;
  for await (const chunk of input) {
    for (let start=0;start<chunk.length;) {
      const lf=chunk.indexOf(10,start);
      const end=lf<0?chunk.length:lf;
      if (size+end-start>line.length) throw Error('line_too_long');
      size+=chunk.copy(line,size,start,end);
      if (lf<0) break;
      const tick=JSON.parse(decoder.decode(line.subarray(0,size)));
      yield JSON.stringify(solver.step(tick))+'\n';
      start=lf+1;
      size=0;
    }
  }
  if(size) throw Error('truncated_tick');
}
try {
  await pipeline(process.stdin,replies,process.stdout);
} catch {
  // Never send input, dialogue settings or diagnostics onto the pose stream.
  process.stderr.write('AwakenCore stopped on invalid input or a broken pipe.\n');
  process.exitCode=1;
} finally {
  solver.close();
}

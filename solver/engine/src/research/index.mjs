import {replay} from './trace.mjs';
export {createRecorder,replay} from './trace.mjs';
export {createTransitionStream} from './transitions.mjs';

export function summarize(take){
  let samples=0, peakTension=0;
  const states=[], modes=[];
  for(const tick of take.ticks){
    for(const frame of tick.samples){
      samples++;
      peakTension=Math.max(peakTension,frame.tension);
      if(states.at(-1)!==frame.state)states.push(frame.state);
      const mode=frame.grip?.guidance.mode??'free';
      if(modes.at(-1)!==mode)modes.push(mode);
    }
  }
  const last=take.ticks.at(-1)?.display;
  return {packets:take.ticks.length,samples,seconds:samples/take.hz,falls:last?.falls??0,
    steps:last?.frame.steps??0,peakTension,states,modes};
}

// Preserve packet boundaries. Commands occur once even with zero or many
// physics samples. The header is sufficient to reconstruct a fresh scene.
export function* datasetRows(take,{split,decision,note,reference}={}){
  if(decision!=='include'||!['train','validation','test'].includes(split)||!note?.trim())
    throw new Error('Review, assign a split and explain the selection before exporting');
  const result=replay(take,{reference});
  if(!result.ok)throw new Error('Replay mismatch at packet '+result.index+' '+result.path);
  const {ticks,...header}=take;
  if(!ticks.some(t=>t.samples.length))throw new Error('No physical samples');
  yield {type:'take',split,note,...header};
  for(const [index,tick] of ticks.entries())yield {type:'packet',scenario:take.scenario,index,...tick};
}

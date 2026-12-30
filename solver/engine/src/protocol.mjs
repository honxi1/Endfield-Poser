import {bones, parents, createSolver, validAnchor} from './index.mjs';
import {validGrab} from './input/grab-controller.mjs';

const maxEvents = 128;
export const validWireGrab = event => event?.v === 1 && event.type === 'grab' && validGrab(event);
function wireEvent(packet) {
  if (validWireGrab(packet)) return {...packet,target:[...packet.target],point:packet.point?.slice(),
    source_to_world:packet.source_to_world?.slice()};
  if (packet?.v!==1) return null;
  const {type,bone,target,rope}=packet;
  const cmd=type==='unpinAll'?[type]:type==='unpin'?[type,bone]:[type,bone,target];
  if (rope!==undefined) cmd.push({rope});
  if (!validAnchor(cmd)) return null;
  if (type==='pin') cmd[2]=[...target];
  return cmd;
}

export function hello(legacyHello=false) {
  return {
    v:1, type:'hello', source:legacyHello ? 'npc-runtime' : 'AwakenCore', version:'1', pair:'000000', rate:60,
    expressions:['blink','surprised','sad','aa','ih','ou','oh'], capabilities:['grab','pin','unpin','unpinAll'],
    skeleton:{id:'vrm-humanoid-21',rest:'normalized',bones:[...bones],parents:[...parents]},
  };
}

// The host can stream individual grab messages before each tick, or attach
// a batch to the tick itself. Only ticks advance time and emit poses.
export function createSession({legacyHello=false, ...options}={}) {
  const solver = createSolver(options);
  let pending = [], closed = false;

  function handle(packet) {
    if (closed) throw new Error('session closed');
    if (packet?.v !== 1) throw new TypeError('invalid version');
    if (packet.type !== 'tick') {
      const event=wireEvent(packet);
      if (!event || pending.length >= maxEvents) throw new TypeError(packet.type==='grab'?'invalid grab':'invalid tick');
      pending.push(event);
      return null;
    }
    const {events=[],commands=[]} = packet;
    if (!Array.isArray(events) || !Array.isArray(commands) ||
        events.length+pending.length+commands.length > maxEvents) throw new TypeError('invalid tick');
    const batch=Array.from(events,wireEvent);
    if (batch.includes(null)) throw new TypeError('invalid tick');
    const result = solver.step({...packet,events:pending.concat(batch)});
    pending = [];
    return {v:1,type:'pose',...result};
  }

  function close() {
    closed = true;
    pending = [];
    solver.close();
  }
  return {hello:()=>hello(legacyHello),handle,close};
}

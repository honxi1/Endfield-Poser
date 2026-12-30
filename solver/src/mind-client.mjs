// Each actor owns one worker. Only short semantic observations cross this
// boundary. Neither API latency nor tool output can drive the physics loop.
const maxBytes = 64*1024;
const maxHistory = 12;
const choices = ['none','nod','wave','offer_hand','withdraw_hand'];
const opportunities = new Map([
  ['approach','你留意到对方靠近了些。'],
  ['recede','你看到对方离你远了些，别把这当成告别。'],
  ['move','你看到对方在走动。'],
  ['return','你又看见了同一个人。刚才没看见，不等于对方离开过。'],
  ['quiet','你安静地待了一会儿。'],
]);
const activities = new Map([
  ['rest','你正放松休息。'],['look_around','你正随意看看周围。'],
  ['check_hand','你在看自己的手。'],['attend','你正在留意身边的动静。'],
]);
const movements = {nod:'点头',wave:'挥手',offer_hand:'伸手邀请',withdraw_hand:'收回手'};

class MindError extends Error {}
function requireValue(ok,code) {
  if (!ok) throw new MindError(code);
}

function bounded(s,limit) {
  return typeof s === 'string' && s.length<=2*limit && s.isWellFormed() && [...s].length<=limit &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s);
}

function endpoint(base) {
  requireValue(bounded(base,2048) && /^https?:\/\/[^/]+/i.test(base) &&
    !/[\\\s?#]/u.test(base) && !base.split('/')[2].includes('@'),'config');
  let url;
  try { url = new URL(base); } catch { throw new MindError('config'); }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  requireValue(!url.username && !url.password &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)),'config');
  const path = url.pathname.replace(/\/+$/,'');
  url.pathname = path.endsWith('/chat/completions') ? path : path+'/chat/completions';
  return url;
}

function turnInput({text,context,actions}) {
  requireValue(bounded(text,1000) && Array.isArray(actions) && actions.length<=choices.length &&
    actions.every(a=>choices.includes(a)) && context && typeof context==='object' &&
    !Array.isArray(context),'input');
  const {events=[],state='unknown',guidance='none',held=null,observer='unknown',facingScreen,offer} = context;
  const {partner,initiative,activity} = context;
  const same = partner==='same_person', visible = observer==='visible';
  text = text.trim();
  requireValue(Array.isArray(events) && events.length<=16 && events.every(e=>bounded(e,200)) &&
    bounded(state,32) && bounded(guidance,32) && (held===null || bounded(held,32)) &&
    ['visible','unseen','unknown'].includes(observer) &&
    (partner==null || (same && observer!=='unknown')) &&
    (initiative==null || (same && !text && opportunities.has(initiative) && (visible || initiative==='quiet'))) &&
    (activity==null || activities.has(activity)) &&
    (offer==null || ['reach','wait','withdraw'].includes(offer)),'input');
  // A glimpse across a blink is sufficient for a direct request, not an
  // unsolicited offer. Ordinary touch reactions still cannot initiate one.
  const recentlySeen = text && observer==='unseen' && context.recentlySeen===true;
  const free = held===null && guidance==='none';
  const idle = free && state==='idle' && !offer;
  const canOffer = idle && (text || initiative) && (visible || recentlySeen);
  const canWithdraw = text && free && state==='offer' && (offer==='reach' || offer==='wait');
  const offeredHand = canWithdraw && actions.includes('withdraw_hand') &&
    ['leftHand','rightHand'].includes(context.offeredHand) && context.offeredHand;
  return {text,context:{events,state,guidance,held,observer,
      ...(same && {partner}),
      ...(initiative && {initiative}),
      ...(activity && {activity}),
      ...(offer && {offer}),
      ...(offeredHand && {offeredHand}),
      ...(canOffer && recentlySeen && actions.includes('offer_hand') && {recentlySeen:true}),
      ...(!same && visible && typeof facingScreen==='boolean' && {facingScreen})},
    actions:choices.filter(a=>a==='none' || (actions.includes(a) && (!initiative || idle) &&
      (a!=='offer_hand' || canOffer) && (a!=='withdraw_hand' || canWithdraw)))};
}

// The body and the offline demo share the original event descriptions.
// Convert them to facts at the model boundary. Never promote an event from a
// browser request to a system instruction or a line for the character to say.
const signals = new Map([
  ['转头后看见了人','发现对方'],['被用力拉着走','用力拉拽'],['正在牵手同行','牵手同行'],
  ['失去平衡，摔倒了','摔倒'],['已重新站稳','站稳'],['接触已结束','松开'],
  ['伸手邀请牵手','我伸手邀请对方牵手'],['伸出的手被牵住了','对方牵住了我伸出的手'],
  ['等了一会儿后收回手','等待后我收回了手'],['收回伸出的手','牵手邀请结束'],
]);
function sensations(events) {
  const facts=[];
  for (const e of events) {
    const hit=/^(左肩|右肩|左手|右手|头|腰|左肘|右肘|左膝|右膝|左脚踝|右脚踝|身体)被碰到，(看到了伸手动作|没看见伸手动作|视野未知)$/.exec(e);
    if (hit) facts.push({kind:'触碰',part:hit[1],sawReach:hit[2]==='视野未知'?null:hit[2]==='看到了伸手动作'});
    else if (signals.has(e)) facts.push({kind:signals.get(e)});
  }
  return facts;
}

function scene(turn,facts,recent) {
  const context={...turn.context,events:facts};
  if (turn.text) {
    // Keep the order and side of earlier touches for a follow-up question.
    // A question must not replay the contact as a new stimulus.
    return recent.length ? {...turn,context,recent} : {...turn,context};
  }
  // There may be many old touches queued from a cooldown. Only the most
  // recent incident is a reason to speak. Keep sight and motion, omit anatomy.
  const start=facts.findLastIndex(e=>e.kind==='触碰' || e.kind==='摔倒');
  // An opportunity to initiate is independent of earlier contacts. Keep
  // their facts for follow-up questions without replaying a stale stimulus.
  context.events=context.initiative ? [] : facts.slice(Math.max(0,start)).map(({part,...event})=>event);
  context.held=!!context.held;
  return {...turn,context};
}

function spokenKey(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
}

// Only catch literal telemetry or a bare play-by-play. Don't censor requests
// such as "别拉我的手" or direct answers, and don't manufacture a replacement.
function report(line) {
  const bare=line.replace(/^(?:嗯|啊|哎呀|哦)?(?:我(?:刚才|刚刚)?(?:感觉到|感到|注意到))?/,'')
    .replace(/(?:看到了伸手动作|没看见伸手动作|视野未知)$/,'');
  return line==='视野未知' ||
    /^你(?:刚刚|刚才|又|轻轻地?)?(?:碰|摸|拍|抓|握)(?:到|住)?了?(?:一下)?(?:我的?)?[左右]?(?:肩膀?|手腕?|头|腰|肘|膝盖?|脚踝|身体)[了啦呢呀]?$/.test(bare) ||
    /^(?:我的?)?[左右]?(?:肩膀?|手腕?|头|腰|肘|膝盖?|脚踝|身体)被你?(?:碰|摸|拍|抓|握)(?:到|住)?了?(?:一下)?[啦呢呀]?$/.test(bare) ||
    /^我?(?:没看见|看到了?|看见了?)你?的?伸手(?:动作)?$/.test(line);
}

function decode(json,turn,key) {
  const choice = json?.choices?.[0], message = choice?.message;
  requireValue(!json?.error && (!choice?.finish_reason || choice.finish_reason==='stop') &&
    !message?.tool_calls && !message?.function_call && typeof message?.content==='string','invalid_reply');
  const raw = message.content.trim();
  let reply = {text:raw,action:'none'};
  // Plain dialogue is inert. Never display a malformed command as dialogue.
  if (/^[{["]/.test(raw)) {
    try { reply = JSON.parse(raw); } catch { throw new MindError('invalid_reply'); }
    requireValue(reply && typeof reply==='object' && !Array.isArray(reply) &&
      Object.keys(reply).length===2 && Object.hasOwn(reply,'text') && Object.hasOwn(reply,'action'),'invalid_reply');
  }
  requireValue(turn.actions.includes(reply.action) && typeof reply.text==='string' &&
    !reply.text.includes('```') && (!key || !reply.text.includes(key)),'invalid_reply');
  requireValue([...reply.text].length<=240,'too_large');
  requireValue(bounded(reply.text,240),'invalid_reply');
  const text = reply.text.replace(/[\r\n\t]+/g,' ').trim();
  requireValue(text || turn.context.initiative || (!turn.text && reply.action==='none') ||
    reply.action==='offer_hand' || reply.action==='withdraw_hand','invalid_reply');
  return {text,action:reply.action};
}

async function complete(url,headers,body,signal) {
  const response = await fetch(url,{method:'POST',headers,body,signal,redirect:'manual'});
  if (!response.ok || Number(response.headers.get('content-length'))>maxBytes) {
    response.body?.cancel().catch(()=>{});
    if (response.ok) throw new MindError('too_large');
    if (response.status===401 || response.status===403) throw new MindError('auth');
    throw new MindError(response.status===429 ? 'rate_limit' : 'http');
  }
  requireValue(response.body,'invalid_reply');
  // Bound the decoded bytes even on chunked or compressed responses.
  const bytes = new Uint8Array(maxBytes);
  let size = 0;
  for await (const chunk of response.body) {
    requireValue(size+chunk.length<=maxBytes,'too_large');
    bytes.set(chunk,size);
    size += chunk.length;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size)));
  } catch { throw new MindError('invalid_reply'); }
}

export function createMindClient(config,send,timeoutMs=15000) {
  const {baseUrl,model,key='',persona='',name=''} = config ?? {};
  const url = endpoint(baseUrl);
  requireValue(bounded(model,256) && model.trim() && bounded(persona,4000) && bounded(name,128) &&
    typeof key==='string' && /^[\x21-\x7e]{0,4096}$/.test(key),'config');
  const headers = {'Content-Type':'application/json'};
  if (key) headers.Authorization = 'Bearer '+key;
  const system = partner => [
    '你是'+(name.trim() || '同行伙伴')+'，正和对方待在一起。按角色卡里的关系、性格和说话习惯，用第一人称和对方说话。',
    persona.trim(),
    '输入为 JSON。只有 text 是对方说的话。context.events 是这段时间的感知，recent 是已经过去的事，按时间从早到晚排列。用这些信息理解当下，别把它们念出来。',
    partner ? '这里只有你们两个人。和你说话、走动、碰你的始终是同一个人。暂时看不见也知道是谁，别当成陌生人或第三个人。sawReach 只表示当时是否看到伸手。observer 为 visible 才表示现在看得到对方。看不见时别猜位置、动作或视线。不要编造记忆或环境。' :
      'sawReach 表示当时是否看到对方伸手。observer 为 visible 才表示现在看得到人。没看清时可以感到触碰，但不要猜是谁、在哪里。不要编造记忆或环境。',
    'guidance 中 hold 是刚牵住，together 是步调一致，pulled 是被拉得跟不上。身体会自己转头、跟步和保持平衡。',
    '只返回 JSON {"text":"一句台词","action":"none"}。action 只能从本次 actions 中选择。nod 是点头，wave 是挥手。',
    '只写能直接说出口的话，不加动作描写、旁白或状态说明。',
  ].filter(Boolean).join('\n');
  const react = '对方没有说话。轻碰或安静同行时，眼神和动作往往就够了，优先返回 {"text":"","action":"none"}。有话想说时，只表达此刻的感受、愿望或请求。别报身体部位，别复述对方做了什么，也不用每次都反问。刚回应过的事可以安静过去。';
  const converse = '对方在和你说话。接住这句话，延续正在聊的话题。只有对方问起细节或确实有必要时才提到触碰的位置和左右。不要因为出现了感知信息就打断谈话。';
  const initiate = '对方没有说话。你有自己的节奏，可以继续做自己的事，完全安静时返回 {"text":"","action":"none"}。也可以只做一个可用动作，text 留空。真想搭话时，按你们的关系和之前的话题说一句短话。别播报动作、状态、时间或输入字段，别催促对方，也不用每次都打招呼或发问。';
  const invite = '对方想牵手、提议一起散步，或你想邀请对方同行时，如果你愿意，选 offer_hand。你会伸出手等对方来牵，也可以只做动作，返回 {"text":"","action":"offer_hand"}。别说已经牵住或走起来。上次没牵住不代表对方拒绝，除非对方再提起，别重复邀请。';
  const waiting = 'context.offer 表示你这次伸手邀请的进展。reach 正在伸手，wait 等对方牵住，withdraw 正在收手。等候不代表已经牵住，没牵住也不代表对方拒绝了你。';
  const history = [];
  const observations = [];
  function remember(role,content) {
    history.push({role,content});
    if (history.length>maxHistory) history.shift();
  }
  let current, pending;
  return async function receive(message) {
    if (message?.type==='accept') {
      if (pending && pending.id===message.id) {
        if (pending.text) {
          remember('assistant',pending.text);
          pending.observation.spoken=spokenKey(pending.text);
        }
        if (pending.motion) pending.observation.motion=pending.motion;
        pending = undefined;
      }
      return;
    }
    if (message?.type!=='turn' && message?.type!=='cancel') return;
    current?.abort();
    current = pending = undefined;
    if (message.type==='cancel') return;
    const id = message.id;
    if (!Number.isSafeInteger(id) || id<0) return send({type:'error',code:'input'});
    const request = current = new AbortController();
    const timer = setTimeout(()=>request.abort(),timeoutMs);
    try {
      const turn = turnInput(message);
      const observation={facts:sensations(turn.context.events)};
      const input=scene(turn,observation.facts,turn.text ? observations.flatMap(o=>o.facts).slice(-8) : []);
      const {partner,activity,initiative,observer,offer,offeredHand,recentlySeen,facingScreen}=turn.context;
      const previous=initiative && observations.findLast(o=>o.motion)?.motion;
      const prompt = [system(partner),turn.text ? converse : initiative ? initiate : react,
        turn.context.state==='idle' && activities.get(activity),opportunities.get(initiative),
        initiative==='quiet' && observer==='visible' && '对方有一阵子没怎么动了。别猜原因。',
        previous && '你最近选过'+previous+'，不用机械地重复。',
        facingScreen != null && 'facingScreen 仅粗略估计对方的脸是否朝向屏幕，无法确定目光落点。',
        recentlySeen && 'recentlySeen 表示刚才看见过对方。',
        turn.actions.includes('offer_hand') && (initiative ?
          '真想邀请对方牵手时才选 offer_hand，伸手等对方来牵。这不代表已经牵住，别反复邀请。' : invite),
        offer && waiting,
        offeredHand && 'offeredHand 是你伸出的手，按你自己的左右。只在被问到时提左右。',
        turn.actions.includes('withdraw_hand') && '对方明确不想牵手或请你收回手时，选 withdraw_hand 收回，可以不说话。普通追问选 none，继续等就好。',
      ].filter(Boolean).join('\n');
      observations.push(observation);
      if (observations.length>4) observations.shift();
      const body = JSON.stringify({model:model.trim(),stream:false,max_tokens:512,messages:[
        {role:'system',content:prompt},...history,{role:'user',content:JSON.stringify(input)},
      ]});
      // The user really spoke even if interrupted. Keep no speculative
      // assistant reply or stale body context in the next request.
      if (turn.text) remember('user',turn.text);
      const result = await complete(url,headers,body,request.signal);
      if (current!==request) return;
      let reply = decode(result,turn,key);
      if (!turn.text && reply.text) {
        const line=spokenKey(reply.text);
        if (!line || report(line) || observations.some(o=>o.spoken===line))
          reply={text:'',action:'none'};
      }
      // A silent gesture is not a line of dialogue. Only a delivered choice
      // may inform the next initiative, and it expires with recent sensations.
      const motion = partner && movements[reply.action];
      if (reply.text || motion) pending = {id,text:reply.text,observation,motion};
      send({type:'reply',id,...reply});
    } catch (error) {
      if (current===request) send({type:'error',id,code:request.signal.aborted ? 'timeout' :
        error instanceof MindError ? error.message : 'network'});
    } finally {
      clearTimeout(timer);
      if (current===request) current = undefined;
    }
  };
}

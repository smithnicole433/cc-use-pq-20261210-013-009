import { lanes, phases, services } from '../intake/service.js';
import { guide } from '../intake/decision.js';
import { authenticate } from './actions.js';
import { correctionLedger,effectiveClaims,history } from './claims.js';
import { placement,taskLane } from './queue.js';
import { entry,integer } from './rules.js';

function title(call) {
  return services[call.category].name;
}

export function customer(state,id,proof) {
  const call=authenticate(state,id,proof);
  const claim=effectiveClaims(state).get(id) ?? null;
  return {
    revision:state.revision,minute:state.minute,id,
    category:title(call),status:phases[call.phase],phase:call.phase,lane:lanes[call.lane],
    reason:call.reason, position:placement(state,call), created:call.created, queued:call.queued,
    claimed:call.claimed,picked:claim?.picked ?? call.claimed,correction:claim?.correction ?? null,
    closed:call.closed,result:call.result,attempts:call.attempts,
    article:call.phase === 'self' ? guide(call.category).article : null,
    latest:call.messages.at(-1),
  };
}

export function desk(state,seat) {
  const { active,waiting,who }=taskLane(state,seat);
  const claim=active ? effectiveClaims(state).get(active.id) ?? null : null;
  const picked=claim?.picked ?? active?.claimed ?? null;
  return {
    revision:state.revision,minute:state.minute,seat,name:who.name,next:waiting[0]?.id ?? null,
    active:active && {
      id:active.id, category:title(active),reason:active.reason,claimed:active.claimed,
      picked,correction:claim?.correction ?? null,
      waited:active.queued === null ? null : picked-active.queued,messages:active.messages,
    },
    waiting:waiting.map(call => ({
      id:call.id,category:title(call),queued:call.queued,priority:call.rank === 0,waited:state.minute-call.queued,
    })),
  };
}

function stats(calls,now) {
  const queued=calls.filter(row => row.queued !== null);
  const attended=calls.filter(row => row.claimSeq !== null);
  const waits=attended.map(row => row.picked-row.queued).sort((a,b) => a-b);
  return {
    total:calls.length,everQueued:queued.length,waiting:calls.filter(row => row.phase === 'queued').length,
    inService:calls.filter(row => row.phase === 'active').length,
    resolved:calls.filter(row => row.phase === 'resolved').length,
    selfClosed:calls.filter(row => row.phase === 'resolved' && row.queued === null).length,
    left:calls.filter(row => row.phase === 'left').length,attended:attended.length,
    p90:waits.length ? waits[Math.ceil(waits.length*.9)-1] : null,
    longestOpen:queued.reduce((max,row) => row.phase === 'queued' ? Math.max(max,now-row.queued) : max,0),
    corrected:attended.filter(row => row.claimSeq !== null && row.picked !== row.claimed).length,
  };
}
function queueAt(calls,lane) {
  return calls.filter(row => row.lane === lane && row.phase === 'queued')
    .sort((a,b) => a.rank-b.rank || a.queued-b.queued || a.serial-b.serial)
    .map(row => row.id);
}
export function supervision(state,version=state.revision) {
  const replay=history(state,version);
  const summary=stats(replay.calls,replay.minute);
  const boards=Object.entries(lanes).map(([id,name]) => ({
    id,name,...stats(replay.calls.filter(row => row.lane === id),replay.minute),
    queued:queueAt(replay.calls,id),
  }));
  return { revision:state.revision,reportRevision:replay.version,minute:replay.minute,summary,boards };
}

export function archive(state,id,version) {
  const frozen=version === undefined ? state.revision : integer(version,'证据版本',0,state.revision);
  const call=entry(state.calls,id,'服务');
  const replay=history(state,frozen).calls.find(row => row.id === id);
  const facts=replay ?? { created:null,queued:null,claimed:null,claimSeq:null,closed:null,
    phase:'self',reason:null,result:null,attempts:0,firstWait:null,closeWait:null };
  const claim=effectiveClaims(state,frozen).get(id) ?? null;
  const corrections=correctionLedger(state,frozen).filter(row => row.call === id);
  return {
    id,title:title(call),status:phases[facts.phase],category:call.category,lane:call.lane,rank:call.rank,
    created:facts.created,queued:facts.queued,claimed:facts.claimed,claimSeq:facts.claimSeq,
    picked:claim?.picked ?? facts.claimed,closed:facts.closed,phase:facts.phase,
    reason:facts.reason,result:facts.result,attempts:facts.attempts,
    firstWait:facts.firstWait,closeWait:facts.closeWait,
    correction:claim?.correction ?? null,corrections,
    trail:state.trail.filter(row => row.id === id && row.seq <= frozen),
    revision:frozen,
  };
}

export function pageFrom(state,params) {
  const version=integer(params.version ?? state.revision,'证据版本',0,state.revision);
  const after=integer(params.after ?? 0,'证据起点',0,version);
  const size=integer(params.size ?? 16,'页长',1,60);
  if (params.id) entry(state.calls,params.id,'服务');
  const select=state.trail.filter(row => row.seq > after && row.seq <= version
    && (!params.id || row.id === params.id));
  const items=select.slice(0,size);
  return { items,version,id:params.id ?? null,next:select.length > size ? items.at(-1).seq : null };
}

// 更正依据按版次返回：旧报告只看当时已经登记的核定，后来的补录不回流。
export function corrections(state,version=state.revision) {
  const frozen=integer(version ?? state.revision,'证据版本',0,state.revision);
  const ledger=correctionLedger(state,frozen);
  const replay=new Map(history(state,frozen).calls.map(row => [row.id,row]));
  const claims=[...effectiveClaims(state,frozen).values()].map(row => ({
    ...row,phase:replay.get(row.call)?.phase ?? null,
  }));
  return {
    revision:state.revision,version:frozen,reportRevision:frozen,
    minute:frozen ? state.trail[frozen-1]?.minute ?? 0 : 0,
    summary:{
      corroborated:claims.length,
      corrected:claims.filter(row => row.correction).length,
      corrections:ledger.length,
      effective:ledger.filter(row => row.effective).length,
      superseded:ledger.filter(row => !row.effective).length,
    },
    claims,corrections:ledger,
  };
}

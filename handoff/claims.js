import { services } from '../intake/service.js';

function categoryName(call) {
  return call ? services[call.category]?.name ?? call.category : null;
}

export function claimEvents(state,version=state.revision) {
  return (state.trail ?? []).filter(event => event.seq <= version && event.action === 'claim');
}

// 同一原领取可能经过多次核定；在某一版次内以最后一次核定为准。
export function ratifiedCorrections(state,version=state.revision) {
  const rows=(state.corrections ?? []).filter(row => row.seq <= version)
    .toSorted((a,b) => a.seq-b.seq);
  return rows.map(row => {
    const later=rows.find(next => next.claimSeq === row.claimSeq && next.seq > row.seq) ?? null;
    return { ...row,effective:!later,supersededBy:later?.id ?? null };
  });
}

export function effectiveClaims(state,version=state.revision) {
  const corrections=new Map();
  for (const row of ratifiedCorrections(state,version)) {
    if (row.effective) corrections.set(row.claimSeq,row);
  }
  const claims=new Map();
  for (const event of claimEvents(state,version)) {
    const correction=corrections.get(event.seq) ?? null;
    const call=state.calls[event.id];
    claims.set(event.id,{
      call:event.id,claimSeq:event.seq,registered:event.minute,
      picked:correction ? correction.picked : event.minute,
      seat:event.seat ?? null,correction:correction?.id ?? null,
      category:categoryName(call),lane:event.lane,
    });
  }
  return claims;
}

export function correctionLedger(state,version=state.revision) {
  return ratifiedCorrections(state,version).map(row => {
    const claim=claimEvents(state,version).find(event => event.seq === row.claimSeq);
    const call=state.calls[row.call];
    return {
      id:row.id,seq:row.seq,call:row.call,claimSeq:row.claimSeq,
      registered:claim?.minute ?? row.registered,
      picked:row.picked,basis:row.basis,source:row.source ?? '',
      recorded:row.recorded,minute:row.minute,
      category:categoryName(call),lane:claim?.lane ?? call?.lane ?? null,
      status:row.effective ? 'effective':'superseded',
      effective:row.effective,supersededBy:row.supersededBy,
      statusReason:row.effective
        ? '同一原领取的最新核定，采用实际接起第 '+row.picked+' 分钟'
        : '已被 '+(row.supersededBy ?? '较晚核定')+' 取代：同一原领取以较晚核定的实际接起时点为准',
    };
  });
}

// 按版次重放班次事件，得出该版下每笔服务的状态；复盘摘要和旧报告都走这条路径。
export function history(state,version=state.revision) {
  const trail=(state.trail ?? []).filter(event => event.seq <= version);
  const claims=effectiveClaims(state,version);
  const grouped=new Map();
  for (const event of trail) {
    if (!grouped.has(event.id)) grouped.set(event.id,[]);
    grouped.get(event.id).push(event);
  }
  const calls=[];
  for (const [id,events] of grouped) {
    const call=state.calls[id];
    const opened=events.find(event => event.action === 'start');
    if (!call || !opened) continue;
    const queued=events.find(event => event.phase === 'queued'
      && ['start','retry','request'].includes(event.action)) ?? null;
    const closed=events.findLast(event => ['closeSelf','abandon','resolve'].includes(event.action)) ?? null;
    const claim=claims.get(id) ?? null;
    const last=events.findLast(event => event.phase !== 'queued'
      || ['start','retry','request'].includes(event.action)) ?? events.at(-1);
    let attempts=0;
    for (const event of events) {
      if (event.action === 'start' && event.phase === 'self') attempts=1;
      if (event.action === 'retry' && event.phase === 'self') attempts++;
    }
    const outcome=closed?.action === 'resolve' ? call.result
      : closed?.action === 'abandon' ? '访客主动离队' : null;
    calls.push({
      id,serial:call.serial,category:call.category,lane:call.lane,rank:call.rank,
      created:opened.minute,queued:queued?.minute ?? null,queueSeq:queued?.seq ?? null,
      claimed:claim?.registered ?? null,claimSeq:claim?.claimSeq ?? null,
      picked:claim?.picked ?? null,seat:claim?.seat ?? null,
      closed:closed?.minute ?? null,phase:last.phase,
      reason:queued ? call.reason : null,attempts,result:outcome,
      firstWait:claim && queued ? claim.picked-queued.minute : null,
      closeWait:closed && queued ? closed.minute-queued.minute : null,
    });
  }
  return { version,minute:trail.at(-1)?.minute ?? 0,calls };
}

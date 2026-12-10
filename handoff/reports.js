import { lanes } from '../intake/service.js';
import { correctionLedger,effectiveClaims } from './claims.js';
import { supervision } from './projections.js';
import { pulse } from './review.js';
import { entry,integer } from './rules.js';

const REQUEST_ACTIONS=new Set(['start','retry','request']);

function describe(state,version,label,snapshot) {
  const ledger=correctionLedger(state,version);
  return {
    version,label,published:snapshot !== null,
    publishedAt:snapshot?.publishedAt ?? null,digest:snapshot?.digest ?? null,
    minute:version ? state.trail[version-1]?.minute ?? 0 : 0,
    corrections:ledger.length,hasCorrections:ledger.length > 0,
    effectiveCorrections:ledger.filter(row => row.effective).length,
  };
}

// 已发布报告是主管汇报时固定下来的版本；之后即使有更正，也必须按原版查证。
// 首条记录是当前核定窗口，其余是已经发布过的版次。
export function listReports(state) {
  const current=describe(state,state.revision,'当前核定窗口',null);
  const published=(state.reports ?? []).filter(row => row.version !== state.revision)
    .toSorted((a,b) => b.version-a.version)
    .map(row => describe(state,row.version,'已发布报告',row));
  return {
    revision:state.revision,minute:state.minute,
    current,
    reports:[current,...published],
  };
}

export function reportMeta(state,version) {
  const frozen=integer(version,'报告版次',0,state.revision);
  const snapshot=(state.reports ?? []).find(row => row.version === frozen) ?? null;
  if (snapshot) return describe(state,frozen,'已发布报告',snapshot);
  return describe(state,frozen,frozen === state.revision ? '当前核定窗口' : '历史版次',null);
}

function eventsThrough(state,version,lane) {
  const claims=effectiveClaims(state,version);
  const rows=[];
  for (const event of state.trail) {
    if (event.seq > version) break;
    if (lane && event.lane !== lane) continue;
    if (event.phase === 'queued' && REQUEST_ACTIONS.has(event.action)) {
      rows.push({ at:event.minute,seq:event.seq,kind:'request',event,claim:null });
    } else if (event.action === 'claim') {
      rows.push({ at:claims.get(event.id)?.picked ?? event.minute,seq:event.seq,
        kind:'claim',event,claim:claims.get(event.id) ?? null });
    } else if (event.action === 'abandon') {
      rows.push({ at:event.minute,seq:event.seq,kind:'leave',event,claim:null });
    }
  }
  return rows.sort((a,b) => a.at-b.at || a.seq-b.seq);
}

// 窗前存量、各段领取和窗口后的待办都按同一核定口径重放，可逐项对照。
function queueWindow(state,version,from,until,lane) {
  const queue=new Map();
  let opening=null;
  const claims=[];
  for (const row of eventsThrough(state,version,lane)) {
    if (row.at < from) {
      if (row.kind === 'request' && !queue.has(row.event.id)) {
        queue.set(row.event.id,{ id:row.event.id,lane:row.event.lane,arrived:row.at });
      }
      if (row.kind !== 'request') queue.delete(row.event.id);
      continue;
    }
    if (opening === null) opening=queue.size;
    if (row.at > until) continue;
    if (row.kind === 'request' && !queue.has(row.event.id)) {
      queue.set(row.event.id,{ id:row.event.id,lane:row.event.lane,arrived:row.at });
    }
    if (row.kind !== 'request') queue.delete(row.event.id);
    if (row.kind === 'claim' && row.claim) {
      const call=state.calls[row.claim.call];
      claims.push({
        id:row.claim.call,claimSeq:row.claim.claimSeq,registered:row.claim.registered,
        picked:row.claim.picked,correction:row.claim.correction,seat:row.claim.seat,
        lane:row.claim.lane,priority:call?.rank === 0,arrived:row.event.minute,
      });
    }
  }
  if (opening === null) opening=queue.size;
  const pending=[...queue.values()].toSorted((a,b) => a.arrived-b.arrived || a.id.localeCompare(b.id))
    .map(row => {
      const call=state.calls[row.id];
      return { id:row.id,lane:row.lane,team:lanes[row.lane],arrived:row.arrived,
        waited:until-row.arrived,priority:call?.rank === 0 };
    });
  return { opening,claims,pending,closing:pending.length };
}

export function reconciliation(state,version,options={}) {
  const through=version ? state.trail[version-1]?.minute ?? 0 : 0;
  if (options.lane) entry(lanes,options.lane,'接待队列');
  const from=integer(options.from ?? 0,'核对起点',0,through);
  const until=integer(options.until ?? through,'核对终点',from,through);
  const values=pulse(state,{ version,from,until,lane:options.lane });
  const window=queueWindow(state,version,from,until,options.lane);
  const totals={
    requests:values.bins.reduce((sum,row) => sum+row.requests,0),
    claims:values.bins.reduce((sum,row) => sum+row.claims,0),
    left:values.bins.reduce((sum,row) => sum+row.left,0),
    resolved:values.bins.reduce((sum,row) => sum+row.resolved,0),
  };
  return {
    version,through,from,until,lane:options.lane ?? null,
    opening:window.opening,bins:values.bins,claims:window.claims,
    pending:window.pending,closing:window.closing,totals,
    consistent:window.opening === values.bins[0]?.waitingBefore
      && window.closing === values.bins.at(-1)?.waitingAfter
      && window.claims.length === totals.claims,
  };
}

export function report(state,version=state.revision,options={}) {
  const frozen=integer(version,'报告版次',0,state.revision);
  const meta=reportMeta(state,frozen);
  const base=supervision(state,frozen);
  const ledger=correctionLedger(state,frozen);
  return {
    ...meta,...base,version:frozen,reportRevision:frozen,
    summary:base.summary,correctionCount:ledger.length,
    hasCorrections:ledger.length > 0,
    // 更正依据按需另取；摘要页只带计数，不传输依据和原据。
    reconciliation:reconciliation(state,frozen,options),
  };
}

function cell(value) {
  return '"' + String(value ?? '').replaceAll('"','""') + '"';
}

// 主管下载时把所选版次和范围写进首行，下载内容与页面上核对的口径一致。
export function exportReconcile(view) {
  const rows=[
    ['证据版本',view.version,'现场区间',view.from+'—'+view.until,'队列',lanes[view.lane] ?? '全站',
      '段首存量',view.opening,'段尾待办',view.closing,'核对结果',view.consistent ? '一致':'待核对'],
    ['时间段起点（分钟）','新入队','领取','离队','人工办结','段首等待','段尾等待'],
    ...view.bins.map(row => [row.start,row.requests,row.claims,row.left,row.resolved,
      row.waitingBefore,row.waitingAfter]),
    [],
    ['本窗领取服务号','原领取版次','登记时点','实际接起','是否核定','岗位'],
    ...view.claims.map(row => [row.id,row.claimSeq,row.registered,row.picked,
      row.correction ? '是':'原登记',row.seat]),
    [],
    ['窗后待办服务号','方向','入队','截至窗尾等待','级别'],
    ...view.pending.map(row => [row.id,row.team,row.arrived,row.waited,row.priority ? '优先':'普通']),
  ];
  return '﻿'+rows.map(row => row.map(cell).join(',')).join('\r\n')+'\r\n';
}

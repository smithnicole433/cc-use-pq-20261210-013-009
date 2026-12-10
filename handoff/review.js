import { lanes } from '../intake/service.js';
import { effectiveClaims } from './claims.js';
import { entry,integer } from './rules.js';

const SCALE=15;
const TRANSFERS={ request:'requests',claim:'claims',abandon:'left',resolve:'resolved' };

function eventsFor(state,version,lane) {
  const claims=effectiveClaims(state,version);
  const rows=[];
  for (const event of state.trail) {
    if (event.seq > version) break;
    if (lane && event.lane !== lane) continue;
    const name=event.phase === 'queued' && ['start','retry'].includes(event.action)
      ? 'requests' : TRANSFERS[event.action];
    if (!name) continue;
    // 领取按核定后的实际接起时点归段；其余动作按发生分钟。
    const at=name === 'claims' ? (claims.get(event.id)?.picked ?? event.minute) : event.minute;
    rows.push({ at,seq:event.seq,name });
  }
  return rows.toSorted((a,b) => a.at-b.at || a.seq-b.seq);
}

export function pulse(state,options) {
  const version=integer(options.version ?? state.revision,'证据版本',0,state.revision);
  const through=version ? state.trail[version-1].minute : 0;
  if (options.lane) entry(lanes,options.lane,'接待队列');
  const from=integer(options.from ?? Math.max(0,through-90),'统计起点',0,through);
  const until=integer(options.until ?? through,'统计终点',from,through);
  const first=Math.floor(from/SCALE)*SCALE;
  const bins=Array.from({ length:Math.floor((until-first)/SCALE)+1 },(_,i) => ({
    start:first+i*SCALE,requests:0,claims:0,left:0,resolved:0,
  }));
  const rows=eventsFor(state,version,options.lane);
  let carrying=0;
  for (const row of rows) {
    if (row.at >= from) break;
    carrying+=row.name === 'requests' ? 1 : row.name === 'claims' || row.name === 'left' ? -1 : 0;
  }
  for (const row of rows) {
    if (row.at < from || row.at > until) continue;
    bins[Math.floor((row.at-first)/SCALE)][row.name]++;
  }
  for (const item of bins) {
    item.waitingBefore=carrying;
    carrying+=item.requests-item.claims-item.left;
    item.waitingAfter=carrying;
  }
  return { version,from,until,through,lane:options.lane ?? null,bins };
}
function outputCell(value) {
  return '"' + String(value ?? '').replaceAll('"','""') + '"';
}
export function exportPulse(values) {
  const rows=[
    ['证据版本',values.version,'现场区间',values.from+'—'+values.until,'队列',lanes[values.lane] ?? '全站'],
    ['时间段起点（分钟）','新入队','领取','离队','人工办结','段首等待','段尾等待'],
    ...values.bins.map(row => [row.start,row.requests,row.claims,row.left,row.resolved,row.waitingBefore,row.waitingAfter]),
  ];
  return '﻿'+rows.map(row => row.map(outputCell).join(',')).join('\r\n')+'\r\n';
}

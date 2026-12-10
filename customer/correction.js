import { link,make,minute,panel,table } from './ui.js';
import { get,qs } from './http-client.js';

const sourceLabels={ supervisor:'主管核定', recording:'通话记录', ticket:'工单回访', desk:'坐席补录' };

export function ledgerRows(rows) {
  return table('核定记录',['更正号','服务号','原领取版次','登记时间','实际接起','依据来源','依据','状态','说明'],
    rows.map(row => [row.id,link(row.call,'/evidence?'+qs({ id:row.call,version:row.seq })),
      row.claimSeq,minute(row.registered),minute(row.picked),
      sourceLabels[row.source] ?? row.source ?? '—',row.basis,
      row.status === 'effective' ? '成立':'已被取代',row.statusReason]));
}
function claimRows(rows) {
  return table('既有领取事实',['服务号','原领取版次','登记时点','实际接起','岗位','是否核定'],
    rows.map(row => [row.call,row.claimSeq,minute(row.registered),minute(row.picked),row.seat,
      row.correction ? '已核定':'原登记']));
}
function ledgerBlock(view) {
  return panel(make('h2',{},'领取更正依据'),
    make('p',{},'第 '+view.version+' 版 · 更正 '+view.summary.corrections+' 条，其中成立 '+
      view.summary.effective+' 条'),
    ledgerRows(view.corrections),claimRows(view.claims));
}

// 只有带更正的报告才读取这一块，未带更正的报告不下载依据数据。
export async function evidence(place,version,signal,isCurrent=() => true) {
  const view=await get('corrections?'+qs({ version }),signal);
  if (!signal.aborted && isCurrent()) place.replaceChildren(ledgerBlock(view));
}


import { button,link,make,minute,panel,stateText,stats,table } from './ui.js';
import { get,qs } from './http-client.js';
import { ledgerRows } from './correction.js';

export async function openCaseFile(main,signal) {
  const params=new URLSearchParams(location.search);
  const id=params.get('id');
  const version=params.get('version');
  const query={ id,...(version === null ? {} : { version }) };
  const evidence=await get('archive?'+qs(query),signal);
  if (signal.aborted) return;
  const journal=table('服务办理事件',['版次','发生时点','动作','岗位'],
    evidence.trail.map(row => [row.seq,minute(row.minute),row.label,row.seat]));
  const show=button('查阅咨询上下文');
  const transcripts=make('div');
  show.addEventListener('click',async () => {
    show.disabled=true;
    try {
      const { unfold }=await import('./transcript.js');
      if (signal.aborted) return;
      await unfold(transcripts,{ id,version:evidence.revision,signal });
      show.hidden=true;
    } catch (error) {
      if (!signal.aborted) transcripts.replaceChildren(stateText(error.message,true));
    } finally { show.disabled=false; }
  });
  const corrected=evidence.corrections.length > 0;
  main.replaceChildren(make('h1',{},evidence.id+' · 受理凭据'),panel(make('p',{},evidence.title+' · '+evidence.status),
    stats([['开始',minute(evidence.created)],['入队',minute(evidence.queued)],['首次人工',minute(evidence.claimed)],
      ['实际接起',minute(evidence.picked)],['首次等待',evidence.firstWait],['办结',minute(evidence.closed)]]),
    evidence.reason && make('p',{},evidence.reason),evidence.result && make('p',{},evidence.result)),
    corrected ? panel(make('h2',{},'领取更正依据'),ledgerRows(evidence.corrections)) : null,
    panel(journal),panel(show,transcripts),link('返回班次复盘','/report'));
}


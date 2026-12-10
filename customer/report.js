import { box,button,field,form,link,make,panel,select,stateText,stats,table } from './ui.js';
import { get,qs,write } from './http-client.js';

function rowValues(data) {
  const manifest=[
    ['全部咨询','total'],['直接或后续入队','everQueued'],['当前等候','waiting'],
    ['正在受理','inService'],['自助办结','selfClosed'],['离开队列','left'],
    ['已人工领取','attended'],['首次等待 P90（分钟）','p90'],['最长仍等待（分钟）','longestOpen'],
    ['采用核定时点','corrected'],
  ];
  return stats(manifest.map(([label,id]) => [label,data[id]]));
}
function laneTable(data) {
  return table('各技能队列',['队列','当前等待','已领取','已办结','已离队','等待号'],
    data.boards.map(row => [row.name,row.waiting,row.attended,row.resolved,row.left,row.queued.join('、')]));
}
function options(listing) {
  return listing.reports.map(row => [String(row.version),
    '第 '+row.version+' 版 · '+row.label+(row.hasCorrections ? ' · 含更正' : '')]);
}
function picker(listing,current,onPick) {
  const choose=select('report',options(listing),String(current));
  choose.setAttribute('aria-label','报告版本');
  choose.addEventListener('change',() => {
    if (/^\d+$/.test(choose.value)) onPick(Number(choose.value));
  });
  return choose;
}
function sealControl(revision,minutes,notice,onSealed) {
  const element=form(button('发布本版报告','submit'),[],async () => {
    notice.replaceChildren();
    try {
      const receipt=await write({ action:'publishReport',revision,minute:minutes });
      notice.replaceChildren(stateText('第 '+receipt.reportVersion+' 版已发布 · '+receipt.digest));
      onSealed();
    } catch (error) {
      notice.replaceChildren(stateText(error.message,true));
    }
  });
  return element;
}
// 主管在复盘页核定：更正只挂在既有领取事实上，保留登记时间、实际接起和依据。
function correctionForm(place,revision,clock,notice,refresh) {
  const element=form(button('核定领取时点','submit'),[
    make('div',{ class:'fields' },
      field('服务号',box('id','',{ required:true,placeholder:'例如 R00001' })),
      field('实际接起分钟',box('picked','',{ type:'number',min:0,max:clock,required:true })),
      field('依据来源',box('source','',{ required:true,maxlength:40,placeholder:'如 通话记录' })),
      field('依据说明',box('basis','',{ required:true,maxlength:240 }))),
  ],async data => {
    notice.replaceChildren();
    try {
      const receipt=await write({ action:'correctClaim',revision,minute:clock,
        id:data.id.trim(),picked:Number(data.picked),source:data.source,basis:data.basis });
      notice.replaceChildren(stateText('第 '+receipt.revision+' 版已核定 · '+receipt.correction));
      refresh();
    } catch (error) {
      notice.replaceChildren(stateText(error.message,true));
    }
  });
  place.append(panel(make('h2',{},'核定领取更正'),element));
}
function trendControl(data,signal) {
  const area=make('div');
  const open=button('查看各时段');
  open.addEventListener('click',async () => {
    open.disabled=true;
    try {
      const { pulseView }=await import('./pulse-view.js');
      await pulseView(area,data.version,data.minute,signal);
      open.hidden=true;
    } catch (error) {
      area.replaceChildren(stateText(error.message,true));
    } finally { open.disabled=false; }
  });
  return make('div',{},make('div',{ class:'actions' },open),area);
}
function waitsControl(data,signal) {
  const area=make('div');
  const open=button('查看当时尚未领取');
  open.addEventListener('click',async () => {
    open.disabled=true;
    try {
      const { openQueue }=await import('./wait-review.js');
      await openQueue(area,data.version,signal);
      open.hidden=true;
    } catch (error) {
      area.replaceChildren(stateText(error.message,true));
    } finally { open.disabled=false; }
  });
  return make('div',{},make('div',{ class:'actions' },open),area);
}
function docketControl(data,signal) {
  const area=make('div');
  const open=button('分页查看班次原据');
  open.addEventListener('click',async () => {
    open.disabled=true;
    try {
      const { expand }=await import('./event-trace.js');
      await expand(area,data.version,signal);
      open.hidden=true;
    } catch (error) {
      area.replaceChildren(stateText(error.message,true));
    } finally { open.disabled=false; }
  });
  return make('div',{},make('div',{ class:'actions' },open),area);
}
function reconcileBlock(data) {
  const row=[
    ['窗前存量',data.reconciliation.opening],
    ['本窗领取',data.reconciliation.totals.claims],
    ['本窗入队',data.reconciliation.totals.requests],
    ['本窗离队',data.reconciliation.totals.left],
    ['窗口后待办',data.reconciliation.closing],
  ];
  return panel(make('h2',{},'窗口对照'),stats(row),
    make('p',{},data.reconciliation.consistent ? '窗前存量、分段领取与窗口后待办互相对得上。'
      : '对照结果需要复核，请核对更正依据。'));
}

export async function show(main,signal) {
  let listing=await get('reports',signal);
  if (signal.aborted) return;
  const requested=new URLSearchParams(location.search).get('version');
  const known=new Set(listing.reports.map(row => row.version));
  let version=/^\d+$/.test(requested ?? '') && known.has(Number(requested))
    ? Number(requested) : listing.revision;

  const heading=make('h1',{},'班次复盘');
  const pickerHost=make('div');
  const caption=make('p');
  const notice=make('div',{ 'aria-live':'polite' });
  const corrections=make('div');
  const formHost=make('div');
  const summary=make('div');
  const download=make('div');
  const trend=make('div');
  const waits=make('div');
  const docket=make('div');
  main.replaceChildren(heading,pickerHost,caption,notice,corrections,formHost,summary,
    panel(download),panel(trend),panel(waits),panel(docket));

  let generation=0;
  // 发布或核定后重读报告档案，当前核定窗口会推进到新版本。
  const refresh=async () => {
    const next=await get('reports',signal);
    if (signal.aborted) return;
    listing=next;
    await load(listing.revision,{ notify:true });
  };
  const rerun=() => { refresh().catch(() => {}); };
  async function load(next,{ notify=false }={}) {
    const turn=++generation;
    version=next;
    if (!notify) {
      const query=new URLSearchParams(location.search);
      query.set('version',String(version));
      history.replaceState(null,'','/report?'+query.toString());
    }
    // 先让主管在刚读到的报告清单里选对版次，再取这一版的摘要。
    const control=picker(listing,version,pick => load(pick).catch(() => {}));
    pickerHost.replaceChildren(field('报告版本',control));
    let data;
    try { data=await get('report?'+qs({ version }),signal); }
    catch (error) {
      if (!signal.aborted && turn === generation) {
        caption.className='error';
        caption.textContent=error.message;
      }
      return;
    }
    if (signal.aborted || turn !== generation) return;
    caption.className='';
    const badge=data.published
      ? '已发布报告 · 发布于第 '+data.publishedAt+' 分钟 · 摘要 '+data.digest : '当前核定窗口';
    caption.textContent='查看第 '+data.version+' 版 · 现场第 '+data.minute+' 分钟 · '+badge;
    summary.replaceChildren(rowValues(data.summary),laneTable(data),reconcileBlock(data));
    summary.dataset.reportVersion=String(data.version);
    // 下载沿用页面上选定的版次和范围，与当前查看的内容一致。
    download.replaceChildren(link('下载本版对照 CSV','/api/reconcile.csv?'+qs({ version:data.version })));
    // 每个控制区自带按钮和展开位置；重新载入时只重建内部内容。
    for (const area of [trend,waits,docket]) area.replaceChildren();
    trend.append(trendControl(data,signal));
    waits.append(waitsControl(data,signal));
    docket.append(docketControl(data,signal));
    corrections.replaceChildren();
    formHost.replaceChildren();
    for (const area of [corrections,formHost]) delete area.dataset.reportVersion;
    corrections.dataset.reportVersion=String(data.version);
    formHost.dataset.reportVersion=String(data.version);
    // 只有带更正的报告才去取更正依据；旧版详情晚回来也不能改写新选版次。
    if (data.hasCorrections) {
      const { evidence }=await import('./correction.js');
      if (signal.aborted || turn !== generation) return;
      // 旧报告晚到的依据不会覆盖新选版次：加载前核对代次，加载后再次核对。
      await evidence(corrections,data.version,signal,() => turn === generation);
      if (signal.aborted || turn !== generation) return;
    }
    if (!data.published) {
      formHost.replaceChildren(sealControl(listing.revision,listing.minute,notice,rerun));
      correctionForm(formHost,listing.revision,listing.minute,notice,rerun);
    }
  }
  await load(version);
}

import { entry,integer,requireWhen,text } from './rules.js';
import { claimEvents } from './claims.js';

// 主管核定只登记既有领取事实旁的更正，不派人、不改队列，也不覆盖原领取事件。
// 依据必须指出一条能对上原领取的可信来源，补录本身不能用来另派一单。
export function checkCorrection(state,raw) {
  const call=entry(state.calls,raw.id,'服务');
  const claim=claimEvents(state).find(event => event.id === call.id);
  requireWhen(claim,'claim','这笔服务还没有人工领取事实，不能更正');
  const claimSeq=integer(raw.claimSeq ?? claim.seq,'原领取版次',1,state.revision);
  requireWhen(claimSeq === claim.seq,'claim','原领取版次不属于这笔服务',409,{ claimSeq:claim.seq });
  // 登记时间就是原领取事件的登记分钟；表单可以重述，但不能改写它。
  const registered=claim.minute;
  requireWhen(raw.registered === undefined || raw.registered === registered,
    'registered','登记时点与既有领取事实不一致',422,{ registered });
  const picked=integer(raw.picked,'实际接起',call.queued ?? 0,registered);
  requireWhen(picked >= call.queued,'words','实际接起不能早于当时入队',422,{ queued:call.queued });
  const replies=(state.trail ?? []).filter(event => event.seq <= state.revision
    && event.id === call.id && event.action === 'reply');
  requireWhen(!replies.some(event => event.minute < picked),'reply',
    '实际接起不能与已经确认的人工答复相矛盾',409,{ reply:replies[0]?.minute ?? null });
  const basis=text(raw.basis,'更正依据',240);
  const source=text(raw.source,'依据来源',40);
  const duplicate=(state.corrections ?? []).find(row => row.claimSeq === claimSeq
    && row.picked === picked && row.source === source && row.basis === basis);
  requireWhen(!duplicate,'duplicate','同一原领取已有相同的核定',409,{ id:duplicate?.id });
  return { call,claim,claimSeq,registered,picked,basis,source };
}

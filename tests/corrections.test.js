import assert from 'node:assert/strict';
import test from 'node:test';
import { scenario } from './scenario.js';
import { checkCorrection } from '../handoff/corrections.js';
import { correctionLedger,effectiveClaims,history } from '../handoff/claims.js';
import { archive,customer,desk,supervision } from '../handoff/projections.js';
import { listReports,reconciliation,report,reportMeta } from '../handoff/reports.js';
import { pulse,exportPulse } from '../handoff/review.js';
import { waitMarks } from '../handoff/wait-marks.js';

function exercise() {
  const app=scenario();
  const a=app.start('complaint','ordinary',0);
  const b=app.start('other','ordinary',5);
  app.step('claim',{ id:a,seat:'G1',minute:10 });
  app.step('reply',{ id:a,seat:'G1',minute:12,summary:'已经复核' });
  app.step('claim',{ id:b,seat:'G2',minute:16 });
  const before=app.read().revision;
  const first=app.step('correctClaim',{ id:a,picked:3,source:'recording',basis:'来电录音显示第 3 分钟接起',minute:20 });
  return { app,a,b,before,first };
}

test('核定只调整既有领取，保留登记时间、实际接起和依据',() => {
  const { app,a,first }=exercise();
  assert.equal(first.reportVersion,undefined);
  const claims=effectiveClaims(app.read());
  assert.deepEqual(claims.get(a),{
    call:a,claimSeq:3,registered:10,picked:3,seat:'G1',correction:first.correction,
    category:'投诉与反馈',lane:'general',
  });
  const replay=history(app.read()).calls.find(row => row.id === a);
  assert.equal(replay.claimed,10);
  assert.equal(replay.picked,3);
  assert.equal(replay.firstWait,3);
  const ledger=correctionLedger(app.read());
  assert.deepEqual(ledger.map(row => [row.id,row.claimSeq,row.registered,row.picked,row.source,row.basis,row.status]),[
    [first.correction,3,10,3,'recording','来电录音显示第 3 分钟接起','effective'],
  ]);
  assert.match(ledger[0].statusReason,/最新核定/);
});

test('实际接起不能早于入队，也不能与已经确认的答复冲突',() => {
  const app=scenario();
  const id=app.start('complaint','ordinary',4);
  app.step('claim',{ id,seat:'G1',minute:9 });
  app.step('reply',{ id,seat:'G1',minute:10,summary:'已答复' });
  app.reject('correctClaim',{ id,picked:3,source:'recording',basis:'录音' },'number',422);
  app.reject('correctClaim',{ id,picked:10,source:'recording',basis:'录音' },'number',422);
  app.reject('correctClaim',{ id,picked:8,source:'recording',basis:'   ' },'words',422);
  app.reject('correctClaim',{ id,picked:8,basis:'录音' },'words',422);
  assert.equal(app.read().corrections.length,0);
  // 答复早于补录的接起时点时，核定不能自相矛盾。
  const crafted=structuredClone(app.read());
  crafted.trail.find(row => row.action === 'reply').minute=6;
  assert.throws(() => checkCorrection(crafted,{ id,picked:8,source:'recording',basis:'录音' }),
    { code:'reply',status:409 });
  app.reject('correctClaim',{ id,picked:8,source:'recording',basis:'录音',minute:9 },'number',422);
  const unclaimed=app.start('other','ordinary',10);
  app.reject('correctClaim',{ id:unclaimed,picked:0,source:'recording',basis:'录音' },'claim',422);
  app.reject('correctClaim',{ id,picked:8,source:'recording',basis:'录音',claimSeq:99 },'number',422);
});

test('同一原领取两次核定能看清哪次成立及原因，并改写领取归段',() => {
  const { app,a,first }=exercise();
  const second=app.step('correctClaim',{ id:a,picked:7,source:'ticket',basis:'工单回访记录第 7 分钟接起',minute:21 });
  const ledger=correctionLedger(app.read());
  assert.deepEqual(ledger.map(row => [row.id,row.status,row.supersededBy]),[
    [first.correction,'superseded',second.correction],
    [second.correction,'effective',null],
  ]);
  assert.ok(ledger[0].statusReason.includes('已被 '+second.correction+' 取代'));
  assert.match(ledger[1].statusReason,/最新核定/);
  assert.equal(effectiveClaims(app.read()).get(a).picked,7);
  assert.equal(effectiveClaims(app.read(),first.revision).get(a).picked,3);
  assert.equal(pulse(app.read(),{ version:first.revision }).bins[0].claims,1);
  assert.equal(pulse(app.read(),{ version:second.revision }).bins[0].claims,1);
  assert.equal(pulse(app.read(),{ version:second.revision }).bins[1].claims,1);
  const now=pulse(app.read(),{ version:app.read().revision });
  assert.equal(now.bins[0].claims,1);
  assert.equal(now.bins[1].claims,1);
});

test('旧报告按原版查证，更正后的版次才带更正依据',() => {
  const { app,before,b }=exercise();
  const old=report(app.read(),before);
  assert.equal(old.hasCorrections,false);
  assert.equal(old.correctionCount,0);
  assert.equal(old.summary.corrected,0);
  const fresh=report(app.read());
  assert.equal(fresh.hasCorrections,true);
  assert.equal(fresh.summary.corrected,1);
  assert.equal(fresh.published,false);
  assert.equal(fresh.label,'当前核定窗口');
  const seal=app.step('publishReport',{});
  assert.ok(seal.reportVersion >= 1);
  const listing=listReports(app.read());
  assert.equal(listing.current.published,false);
  assert.equal(listing.reports.length,2);
  const published=report(app.read(),seal.reportVersion);
  assert.equal(published.published,true);
  assert.equal(published.label,'已发布报告');
  assert.equal(published.publishedAt,published.minute);
  assert.equal(reportMeta(app.read(),seal.reportVersion).published,true);
  const frozen=app.step('correctClaim',{ id:b,picked:14,source:'desk',basis:'坐席补录第 14 分钟接起',minute:22 });
  assert.equal(report(app.read(),seal.reportVersion).summary.corrected,1);
  assert.equal(report(app.read()).summary.corrected,2);
  assert.equal(report(app.read(),frozen.revision).published,false);
});

test('窗前存量、各段领取与窗口后待办互相对照',() => {
  const app=scenario();
  const early=app.start('complaint','ordinary',2);
  const won=app.start('schedule','urgent',11);
  const payment=app.start('privacy','ordinary',14);
  app.step('claim',{ id:won,seat:'G1',minute:19 });
  app.step('reply',{ id:won,seat:'G1',minute:20,summary:'已经核验' });
  app.step('resolve',{ id:won,seat:'G1',minute:24,summary:'已办结' });
  app.step('abandon',{ id:early,minute:30 });
  const before=app.read().revision;
  app.step('claim',{ id:payment,seat:'P1',minute:40 });
  const view=reconciliation(app.read(),before,{ from:12,until:30 });
  assert.equal(view.opening,2);
  assert.equal(view.closing,1);
  assert.equal(view.totals.claims,1);
  assert.deepEqual(view.claims.map(row => [row.id,row.claimSeq,row.picked]),[[won,4,19]]);
  assert.equal(view.consistent,true);
  const corrected=app.step('correctClaim',{ id:payment,picked:15,source:'recording',basis:'回访录音第 15 分钟接起',minute:41 });
  const after=reconciliation(app.read(),app.read().revision,{ from:12,until:40 });
  assert.equal(after.consistent,true);
  assert.deepEqual(after.claims.map(row => [row.id,row.picked]),[[payment,15],[won,19]]);
  const window=reconciliation(app.read(),before,{ from:12,until:30 });
  assert.deepEqual(window.claims.map(row => row.id),[won]);
  const csv=exportPulse(pulse(app.read(),{ version:before,from:12,until:30 }));
  assert.ok(csv.split('\r\n')[0].includes('12—30'));
});

test('旧版仍保留原领取归属，新的核定只在后续版本生效',() => {
  const app=scenario();
  const id=app.start('complaint','ordinary',1);
  app.step('claim',{ id,seat:'G1',minute:8 });
  const frozen=app.read().revision;
  app.step('correctClaim',{ id,picked:2,source:'recording',basis:'录音第 2 分钟接起',minute:9 });
  assert.equal(reconciliation(app.read(),frozen,{ from:0,until:8 }).claims[0].picked,8);
  assert.equal(reconciliation(app.read(),app.read().revision,{ from:0,until:9 }).claims[0].picked,2);
  assert.equal(waitMarks(app.read(),{ version:frozen }).queue.length,0);
  assert.deepEqual(archive(app.read(),id,frozen).trail.map(row => row.action),['start','claim']);
  assert.equal(archive(app.read(),id,frozen).claimed,8);
  assert.deepEqual(archive(app.read(),id,frozen).corrections,[]);
  assert.equal(archive(app.read(),id).claimed,8);
  assert.equal(archive(app.read(),id).picked,2);
  assert.equal(archive(app.read(),id).firstWait,1);
  assert.equal(customer(app.read(),id,app.proof(id)).picked,2);
  assert.equal(supervision(app.read(),frozen).summary.corrected,0);
  assert.equal(supervision(app.read()).summary.corrected,1);
  assert.equal(desk(app.read(),'G1').active.id,id);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { buildPreview, buildApproverPreview, createMonthlyMailer } = require('../monthly-schedule-mail');
const { createSchedule } = require('../schedule-mail-grid');

const at = value => new Date(value + '+09:00');
// 2027년 1월 근무표의 신청 기준일은 2026-12-25(성탄절)가 휴일이라 전 근무일인 2026-12-24(목) 12:00 이다.
// 근무자 사전 안내는 그 24시간 전(12-23 12:00), 담당자 검토 안내는 기준일(12-24 12:00)에 나간다.
function fixture() {
  return {
    employees: ['a', 'b', 'c', 'd'].map((id, phase) => ({ id, name: id === 'a' ? '<A>' : id, phase,
      workType: 'NC', email: `${id}@example.invalid`, startDate: '2026-01-01' })),
    requests: [], scheduleOverrides: {}, scheduleSnapshots: {}, scheduleRanges: [], rotationAnchors: [], settings: {}
  };
}
function leave(submittedAt = '2026-12-24T09:00:00+09:00', status = 'confirmed', startDate = '2027-01-08') {
  return { id: `request-${submittedAt}-${startDate}`, empId: 'a', submittedAt, status, startDate,
    chain: [{ empId: 'a', date: startDate, shift: '휴가', label: '휴가' }, { empId: 'b', date: startDate, shift: '야', label: '대근 투입(야)' }] };
}
function setup(t, state = fixture(), { admins = () => [] } = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let now = at('2026-12-23T11:59:00'), fail = '', enabled = true;
  const sent = [], attempts = [];
  const make = () => createMonthlyMailer({ db, getState: () => ({ state }), policy: '2026-11-27',
    ready: () => enabled, clock: () => now, baseUrl: () => 'http://localhost:8000', admins,
    send: async (...args) => { attempts.push(args); if (args[0] === fail) return { ok: false }; sent.push(args); return { ok: true }; } });
  return { db, state, make, sent, attempts, time: value => { now = at(value); }, fail: email => { fail = email; }, ready: value => { enabled = value; } };
}

test('HTML 근무표: 한 달 전체, 휴가·야/조 대근 색상 및 텍스트, 수동 편집, 이름 이스케이프', () => {
  const state = fixture();
  state.requests.push(leave());
  state.scheduleOverrides['2027-01-09::c'] = { shift: '대일', at: '2026-12-24T01:00:00Z' };
  state.scheduleRanges.push({ empId: 'd', startDate: '2027-01-10', endDate: '2027-01-12', value: '교육' });
  state.rotationAnchors.push({ empId: 'a', startDate: '2027-01-01', startShift: '조' });
  const grid = createSchedule(state, '2026-12-24').monthRows(2027, 0);
  assert.equal(grid.rows.length, 4);
  assert.equal(grid.rows[0].cells.length, 31);
  assert.equal(grid.rows[0].cells[0].shift, '조');
  assert.equal(grid.rows[0].cells[7].kind, 'leave');
  assert.equal(grid.rows[1].cells[7].kind, 'sub');
  assert.equal(grid.rows[2].cells[8].shift, '대일');
  assert.equal(grid.rows[3].cells[11].shift, '교육');
  const mail = buildPreview(state, '2027-01', at('2026-12-24T00:00:00'), 'http://localhost:8000');
  assert.match(mail.subject, /2027년 1월/);
  assert.match(mail.html, /&lt;A&gt;/);
  assert.doesNotMatch(mail.html, /<A>/);
  assert.equal((mail.html.match(/<td class="shift-cell"/g) || []).length, 4 * 31 - 2);
  assert.match(mail.html, /<th colspan="2" rowspan="2"[^>]*>구분/);
  assert.match(mail.html, /<td class="grp" width="38" rowspan="4"[^>]*>NC/);
  assert.match(mail.html, /class="row-date"/);
  assert.match(mail.html, /class="row-week"/);
  assert.match(mail.html, /<table class="grid" width="890"/);
  assert.equal((mail.html.match(/<col width="\d+">/g) || []).length, 33);
  assert.match(mail.html, /bgcolor="#fcefa8"[^>]*>휴가/);
  assert.match(mail.html, /bgcolor="#d3efc2"[^>]*>야/);
  assert.match(mail.html, /bgcolor="#d3efc2"[^>]*>대일/);
  assert.match(mail.html, /bgcolor="#eef3fc"[^>]*>31<\/th>/);
  assert.match(mail.html, /bgcolor="#eef3fc"[^>]*>신정<\/th>/);
  assert.match(mail.html, /colspan="3"/);
  assert.doesNotMatch(mail.html, /#fde4e9|#fcf0d3|#e5e6f8|#f2e5f3/);
  for (const [month, days] of [['2027-02', 28], ['2028-02', 29], ['2027-04', 30], ['2027-01', 31]]) {
    const html = buildPreview(fixture(), month, at('2026-12-24T00:00:00'), 'http://localhost:8000').html;
    assert.match(html, /<table class="grid" width="890"/);
    assert.equal((html.match(/<col width="\d+">/g) || []).length, days + 2);
    assert.equal((html.match(/<td class="shift-cell"/g) || []).length, 4 * days);
  }
});

test('신청 기준일 24시간 전부터 다음 달 안내, 실패한 주소만 재시도 및 재시작 중복 방지', async t => {
  const f = setup(t);
  f.state.employees.push({ id: 'old', name: '퇴사', email: 'old@example.invalid', endDate: '2026-12-20' });
  f.state.employees.push({ id: 'dup', name: '동일 주소', email: 'A@example.invalid', workType: 'TC' });
  const mailer = f.make();
  await mailer.tick();
  assert.equal(f.sent.length, 0);
  f.time('2026-12-23T12:00:00');
  f.fail('b@example.invalid');
  await mailer.tick();
  assert.equal(f.sent.length, 3);
  assert.ok(f.sent.every(args => args.length === 4 && args[1].includes('2027년 1월')));
  f.fail('');
  await f.make().tick();
  assert.equal(f.sent.length, 4);
  await f.make().tick();
  assert.equal(f.sent.length, 4);
});

test('사전 안내 뒤 신청 기준일 전까지 접수된 익월 휴가의 대근 당사자에게만 배정/취소 안내, 이전·이후 신청 제외', async t => {
  const f = setup(t);
  f.time('2026-12-24T13:00:00');
  const mailer = f.make();
  await mailer.tick();
  f.sent.length = 0;
  const request = leave();
  f.state.requests.push(request, leave('2026-12-23T11:59:59+09:00'), leave('2026-12-24T09:00:00+09:00', 'confirmed', '2026-12-30'), leave('2026-12-24T12:00:00+09:00'));
  await mailer.tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][0], 'b@example.invalid');
  assert.match(f.sent[0][1], /대근 배정 안내/);
  assert.match(f.sent[0][2], /대근 배정 안내/);
  assert.match(f.sent[0][3], /대근 배정 안내/);
  assert.match(f.sent[0][3], /배정 완료/);
  assert.match(f.sent[0][2], /야\(대근\)/);
  request.status = 'cancelled';
  f.time('2026-12-26T10:00:00');
  await f.make().tick();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1][1], /배정 해제/);
  await mailer.tick();
  assert.equal(f.sent.length, 2);
});

test('SMTP 미설정은 발송 기록 없음, 복구 시 예정 메일 재개, 승인 상태 순서 유지', async t => {
  const f = setup(t);
  f.time('2026-12-24T10:00:00');
  f.ready(false);
  await f.make().tick();
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM monthly_mail_outbox').get().n, 0);
  f.ready(true);
  await f.make().tick();
  f.sent.length = 0;
  const request = leave(undefined, 'pending');
  f.state.requests.push(request);
  f.fail('b@example.invalid');
  await f.make().tick();
  request.status = 'confirmed';
  await f.make().tick();
  assert.equal(f.sent.length, 0);
  f.fail('');
  await f.make().tick();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[0][1], /승인 대기/);
  assert.match(f.sent[1][1], /대근 배정 안내/);
});

test('24일 서버 중단 후 재개 시 새 근무표 본문을 발송하고 기존 메일은 중복되지 않는다', async t => {
  const f = setup(t);
  f.time('2026-12-25T07:30:00');
  await f.make().tick();
  assert.equal(f.sent.length, 4);
  assert.match(f.sent[0][3], /2026-12-25 07:30/);
  await f.make().tick();
  assert.equal(f.sent.length, 4);
});

test('같은 계산 컨텍스트에서 이전 근무 형태 데이터도 해당 날짜 기준으로 판정한다', () => {
  const state = fixture();
  delete state.employees[0].workType;
  state.employees[0].endDate = '2026-12-31';
  state.employees.push({ id: 'new', name: '신규', phase: 3, startDate: '2027-01-01' });
  const schedule = createSchedule(state, '2026-12-24');
  const jan = schedule.monthRows(2027, 0);
  const row = jan.rows.find(r => r.id === 'new');
  assert.equal(row.type, 'NC');
  assert.equal(schedule.shift('new', '2027-01-05'), row.cells[4].shift);
});

test('신청 기준일 승인담당자 전용 메일: 근무표 아래 휴가·대근·승인 대기 정리, 담당자별 승인 링크, 중복 방지', async t => {
  const f = setup(t);
  f.state.approvers = [{ id: 'manager1', name: '담당1', email: 'manager1@example.invalid' }, { id: 'manager2', name: '담당2', email: 'manager2@example.invalid' }];
  f.state.employees.push({ id: 'tc', name: '상일근', workType: 'TC', email: 'tc@example.invalid' });
  const request = leave(); request.type = 'set'; f.state.requests.push(request);
  f.state.approvals = [{ id: 'approval-1', type: 'monthly', refId: '2027-01', title: '1월 확정 요청', summary: '검토', status: 'pending', approverIds: ['manager1'] },
    { id: 'old-approval', type: 'monthly', refId: '2026-12', title: '지난 달', status: 'pending', approverIds: ['manager1'] }];
  const mailer = f.make();
  f.time('2026-12-24T11:59:59');
  await mailer.tick();
  assert.equal(f.sent.filter(args => args[0].startsWith('manager')).length, 0);
  f.time('2026-12-24T12:00:00');
  f.fail('manager2@example.invalid');
  await mailer.tick();
  assert.equal(f.sent.filter(args => args[0].startsWith('manager')).length, 1);
  f.fail('');
  await f.make().tick();
  const managers = f.sent.filter(args => args[0].startsWith('manager'));
  assert.equal(managers.length, 2);
  const first = managers.find(args => args[0] === 'manager1@example.invalid');
  assert.match(first[1], /확정 검토/);
  assert.match(first[3], /class="grp"[^>]*>TC/);
  assert.equal((first[3].match(/<table[^>]*width="890"/g) || []).length, 4);
  assert.doesNotMatch(first[3], /width:1160px|width="1160"/);
  assert.ok(first[3].indexOf('class="grid"') < first[3].indexOf('휴가 신청 현황'));
  assert.match(first[3], /휴가 신청 현황 \(1건\)/);
  assert.match(first[3], /대근 배정 현황 \(1건\)/);
  assert.match(first[3], /승인 대기 \(1건\)/);
  assert.match(first[3], /\?approve=approval-1/);
  assert.doesNotMatch(first[3], /old-approval/);
  assert.match(managers.find(args => args[0] === 'manager2@example.invalid')[3], /승인 대기 \(0건\)/);
  await f.make().tick();
  assert.equal(f.sent.filter(args => args[0].startsWith('manager')).length, 2);
});

test('신청 기준일이 휴일이면 전 근무일 12:00 로 당겨지고 메일 시점도 함께 당겨진다', async t => {
  // 2027년 10월 근무표: 2027-09-25 가 토요일이라 기준일은 2027-09-24(금) 12:00.
  const f = setup(t);
  f.state.approvers = [{ id: 'manager1', name: '담당1', email: 'manager1@example.invalid' }];
  const mailer = f.make();
  f.time('2027-09-23T11:59:00');
  await mailer.tick();
  assert.equal(f.sent.length, 0);
  f.time('2027-09-23T12:00:00');
  await mailer.tick();
  assert.equal(f.sent.length, 4);
  assert.ok(f.sent.every(args => args[1].includes('2027년 10월') && args[2].includes('9월 24일(금) 12:00')));
  f.time('2027-09-24T11:59:00');
  await mailer.tick();
  assert.equal(f.sent.filter(args => args[0].startsWith('manager')).length, 0);
  f.time('2027-09-24T12:00:00');
  await mailer.tick();
  assert.equal(f.sent.filter(args => args[0].startsWith('manager')).length, 1);
});

test('시스템 관리자(ADMIN_EMAIL)도 담당자 검토 안내를 받고, 승인 대기는 전체를 본다. 담당자와 같은 주소면 한 통', async t => {
  const previous = process.env.ADMIN_EMAIL;
  t.after(() => { if (previous === undefined) delete process.env.ADMIN_EMAIL; else process.env.ADMIN_EMAIL = previous; });
  process.env.ADMIN_EMAIL = 'boss@example.invalid, Manager1@example.invalid, 잘못된주소';
  const f = setup(t, undefined, { admins: require('../notifier').adminEmails });
  f.state.approvers = [{ id: 'manager1', name: '담당1', email: 'manager1@example.invalid' }];
  f.state.approvals = [{ id: 'approval-mine', type: 'monthly', refId: '2027-01', title: '1월 확정 요청', status: 'pending', approverIds: ['manager1'] },
    { id: 'approval-other', type: 'monthly', refId: '2027-01', title: '다른 담당 요청', status: 'pending', approverIds: ['someone'] }];
  f.time('2026-12-24T12:00:00');
  await f.make().tick();
  const boss = f.sent.filter(args => args[0] === 'boss@example.invalid');
  assert.equal(boss.length, 1, '관리자는 근무자용 사전 안내는 받지 않고 검토 안내 한 통만 받는다');
  assert.match(boss[0][1], /확정 검토/);
  assert.match(boss[0][3], /승인 대기 \(2건\)/);
  const manager = f.sent.filter(args => args[0].toLowerCase() === 'manager1@example.invalid');
  assert.equal(manager.length, 1);
  assert.match(manager[0][3], /승인 대기 \(2건\)/, '관리자 주소와 같은 담당자는 관리자용(전체) 내용으로 한 통');
  await f.make().tick();
  assert.equal(f.sent.filter(args => args[0] === 'boss@example.invalid').length, 1);
});

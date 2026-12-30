const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, copyFileSync, rmSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '..');
const password = 'test-admin-password-only';

// 직원 로그인(이름+PIN)과 본인 신청 취소(cancelOwn)를 실제 HTTP 서버로 검증한다.
// 패턴은 test/security.test.js의 fixture()와 동일하다.
function seed() {
  return {
    employees: [{ id: 'e1', name: '직원1' }, { id: 'e2', name: '직원2' }],
    approvers: [{ id: 'a1', name: '담당', pin: '123456', email: 'one@example.invalid' }],
    requests: [
      { id: 'r1', empId: 'e1', startDate: '2026-11-01', chain: [], status: 'pending' },
      { id: 'r2', empId: 'e2', startDate: '2026-11-02', chain: [], status: 'confirmed' }
    ],
    protects: [{ id: 'p1', empId: 'e1', date: '2026-11-05', status: 'approved', needsApproval: false },
      { id: 'p2', empId: 'e1', date: '2026-11-06', status: 'pending', needsApproval: true },
      { id: 'p3', empId: 'e1', date: '2099-03-05', status: 'approved', needsApproval: false }],
    approvals: [{ id: 'ap1', refId: 'r1', type: 'leave', requestedBy: 'e1', approverIds: ['a1'], title: '휴가', summary: '', status: 'pending', decidedBy: null, decidedAt: null, decisionReason: '' }],
    settings: { quotaMax: 3 },
    // 2099-01 은 이미 확정된 달 — 확정된 달도 관리자·담당자가 고칠 수 있는지 본다.
    monthlyApprovals: { '2099-01': { approverId: 'a1', approverName: '담당', at: '2026-01-01T00:00:00.000Z' } }, auditLogs: [], excuses: []
  };
}

async function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nqc-employee-auth-'));
  for (const file of ['server.js', 'excel-export.js', 'my-schedule-mail.js', 'monthly-schedule-mail.js', 'schedule-mail-grid.js', 'schedule-core.js', 'holidays.js', 'db.js', 'security.js', 'activityLog.js', 'employeeNames.js', 'backup.js', 'notifier.js', 'digest.js', 'index.html', 'sbs-logo.png']) {
    copyFileSync(path.join(root, file), path.join(dir, file));
  }
  const initial = seed();
  const db = new DatabaseSync(path.join(dir, 'geunmupyo.db'));
  db.exec('CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
  db.prepare('INSERT INTO kv_store VALUES (?, ?, ?)').run('schedule_state', JSON.stringify(initial), new Date().toISOString());
  db.close();
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: dir, windowsHide: true,
    env: { ...process.env, HOLIDAY_SYNC: 'false', PORT: String(port), ADMIN_PASSWORD: password, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', NODE_PATH: path.join(root, 'node_modules') },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  t.after(async () => {
    if (child.exitCode === null) { const stopped = once(child, 'exit'); child.kill(); await stopped; }
    rmSync(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 300; attempt++) {
    try { if ((await fetch(base + '/api/state')).ok) break; } catch {}
    if (child.exitCode !== null || attempt === 299) throw new Error(output || 'Server startup failed');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  let adminToken = '';
  async function api(url, body, headers = {}) {
    const response = await fetch(base + url, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
    });
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data };
  }
  async function loginAdmin() {
    const response = await api('/api/auth/admin', { password });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    adminToken = response.data.token;
  }
  async function state() { return (await api('/api/state')).data.state; }
  async function setEmployeePin(empId, pin) {
    const current = (await api('/api/state')).data;
    const res = await api('/api/state', { state: current.state, baseRevision: current.revision, employeePins: { [empId]: pin } }, { 'X-Admin-Token': adminToken });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  }
  async function loginEmployee(empId, pin) {
    return api('/api/auth/employee', { empId, pin });
  }
  async function cancel(kind, id, empToken) {
    return api('/api/requests/cancel', { kind, id }, { 'X-Employee-Token': empToken });
  }
  const adminHeaders = () => ({ 'X-Admin-Token': adminToken });
  return { api, loginAdmin, state, setEmployeePin, loginEmployee, cancel, adminHeaders };
}

test('PIN을 정하지 않은 직원은 기본 PIN 0000으로 들어와 PIN부터 바꿔야 한다', async t => {
  const f = await fixture(t);
  assert.equal((await f.loginEmployee('e1', 'anything')).status, 401);
  const first = await f.loginEmployee('e1', '0000');
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.mustChangePin, true);
  const token = first.data.token;
  // 바꾸기 전에는 직원 권한이 없다(잠금 획득·취소 모두 거부).
  assert.equal((await f.api('/api/lock/acquire', {}, { 'X-Employee-Token': token })).status, 401);
  assert.equal((await f.cancel('request', 'r1', token)).status, 401);
  // 너무 짧거나 같은 PIN은 거부, 현재 PIN이 틀려도 거부
  assert.equal((await f.api('/api/auth/employee/pin', { currentPin: '0000', newPin: '1234' }, { 'X-Employee-Token': token })).status, 400);
  assert.equal((await f.api('/api/auth/employee/pin', { currentPin: 'wrong', newPin: 'new-pin-1' }, { 'X-Employee-Token': token })).status, 401);
  assert.equal((await f.api('/api/auth/employee/pin', { currentPin: '0000', newPin: 'new-pin-1' }, { 'X-Employee-Token': token })).status, 200);
  // 같은 세션은 바로 직원 권한을 얻고, 다음 로그인부터는 새 PIN만 통한다.
  assert.equal((await f.api('/api/lock/acquire', {}, { 'X-Employee-Token': token })).status, 200);
  assert.equal((await f.loginEmployee('e1', '0000')).status, 401);
  const again = await f.loginEmployee('e1', 'new-pin-1');
  assert.equal(again.status, 200);
  assert.equal(again.data.mustChangePin, false);
});

test('직원은 로그인한 상태에서 본인 PIN을 바꿀 수 있고, 로그인 없이는 못 바꾼다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  await f.setEmployeePin('e1', 'correct-pin-1');
  assert.equal((await f.api('/api/auth/employee/pin', { currentPin: 'correct-pin-1', newPin: 'changed-pin-1' })).status, 401);
  const login = await f.loginEmployee('e1', 'correct-pin-1');
  assert.equal(login.data.mustChangePin, false);
  assert.equal((await f.api('/api/auth/employee/pin', { currentPin: 'correct-pin-1', newPin: 'changed-pin-1' }, { 'X-Employee-Token': login.data.token })).status, 200);
  assert.equal((await f.loginEmployee('e1', 'correct-pin-1')).status, 401);
  assert.equal((await f.loginEmployee('e1', 'changed-pin-1')).status, 200);
});

test('로그인 성공/실패와 직원별 독립적인 잠금(5회)을 검증한다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  await f.setEmployeePin('e1', 'correct-pin-1');
  await f.setEmployeePin('e2', 'correct-pin-2');

  const ok = await f.loginEmployee('e1', 'correct-pin-1');
  assert.equal(ok.status, 200);
  assert.deepEqual({ empId: ok.data.empId, name: ok.data.name }, { empId: 'e1', name: '직원1' });
  assert.ok(ok.data.token);

  for (let i = 0; i < 5; i++) assert.equal((await f.loginEmployee('e1', 'wrong')).status, 401);
  const locked = await f.loginEmployee('e1', 'correct-pin-1');
  assert.equal(locked.status, 429);

  // e1이 잠긴 동안에도 e2 로그인은 영향받지 않는다(직원별 독립 잠금 키).
  const otherOk = await f.loginEmployee('e2', 'correct-pin-2');
  assert.equal(otherOk.status, 200);
});

test('본인 소유 휴가 신청을 취소하면 상태가 바뀌고 연결된 대기 승인도 정리된다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  await f.setEmployeePin('e1', 'correct-pin-1');
  const login = await f.loginEmployee('e1', 'correct-pin-1');
  const res = await f.cancel('request', 'r1', login.data.token);
  assert.equal(res.status, 200);
  const state = await f.state();
  const request = state.requests.find(r => r.id === 'r1');
  assert.equal(request.status, 'cancelled');
  assert.ok(request.cancelledAt);
  const approval = state.approvals.find(a => a.id === 'ap1');
  assert.equal(approval.status, 'rejected');
  assert.equal(approval.decidedBy, null);
  assert.equal(approval.decisionReason, '신청자 본인 취소');
  assert.equal(state.approvals.filter(a => a.status === 'pending').length, 0);
});

test('타인 명의 취소, 비로그인 취소, 이미 처리된 건 취소는 모두 거부된다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  await f.setEmployeePin('e1', 'correct-pin-1');
  await f.setEmployeePin('e2', 'correct-pin-2');
  const asE2 = await f.loginEmployee('e2', 'correct-pin-2');

  // e2가 e1의 신청을 취소하려 하면 거부된다.
  assert.equal((await f.cancel('request', 'r1', asE2.data.token)).status, 403);
  // 로그인 없이 취소하려 하면 거부된다.
  assert.equal((await f.cancel('request', 'r1', '')).status, 401);

  assert.equal((await f.cancel('request', 'r2', asE2.data.token)).status, 409);

  const asE1 = await f.loginEmployee('e1', 'correct-pin-1');
  assert.equal((await f.cancel('request', 'r1', asE1.data.token)).status, 200);
  // 이미 취소된 건을 다시 취소하려 하면 거부된다.
  assert.equal((await f.cancel('request', 'r1', asE1.data.token)).status, 409);
});

test('확정된 휴가는 취소 신청이 승인함에 올라가고, 승인되면 취소된다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  // 확정 휴가 하나를 미래 날짜로 추가한다(관리자 저장).
  const current = (await f.api('/api/state')).data;
  current.state.requests.push({ id: 'r3', empId: 'e1', type: 'day', startDate: '2099-01-05', submittedAt: '2026-11-01T00:00:00.000Z',
    chain: [{ date: '2099-01-05', empId: 'e1', shift: '휴가', label: '휴가' }, { date: '2099-01-05', empId: 'e2', shift: '대일', label: '대일(일근 대근)' }],
    status: 'pending' });
  current.state.approvals.unshift({ id: 'ap3', type: 'leave', refId: 'r3', requestedBy: 'e1', approverIds: ['a1'], title: '휴가', summary: '', status: 'pending', requestedAt: '2026-11-01T00:00:00.000Z', decidedBy: null, decidedAt: null, decisionReason: '' });
  assert.equal((await f.api('/api/state', { state: current.state, baseRevision: current.revision }, f.adminHeaders())).status, 200);
  const adminDecide = (id, approved, reason = '') => f.api('/api/approvals/decision', { id, approverId: 'a1', approved, reason }, f.adminHeaders());
  assert.equal((await adminDecide('ap3', true)).status, 200);
  await f.setEmployeePin('e1', 'correct-pin-1');
  const login = await f.loginEmployee('e1', 'correct-pin-1');

  const first = await f.cancel('request', 'r3', login.data.token);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.pendingApproval, true);
  let state = await f.state();
  assert.equal(state.requests.find(r => r.id === 'r3').status, 'confirmed');
  const cancelApproval = state.approvals.find(a => a.id === first.data.approvalId);
  assert.equal(cancelApproval.type, 'leave-cancel');
  assert.equal(cancelApproval.status, 'pending');
  assert.deepEqual(cancelApproval.approverIds, ['a1']);
  // 같은 휴가에 취소 신청을 겹쳐 낼 수 없다.
  assert.equal((await f.cancel('request', 'r3', login.data.token)).status, 409);

  // 반려되면 휴가는 그대로 확정이고, 다시 취소 신청할 수 있다.
  assert.equal((await adminDecide(cancelApproval.id, false, '대근자 확보 어려움')).status, 200);
  assert.equal((await f.state()).requests.find(r => r.id === 'r3').status, 'confirmed');
  const second = await f.cancel('request', 'r3', login.data.token);
  assert.equal(second.status, 200);
  assert.equal((await adminDecide(second.data.approvalId, true)).status, 200);
  state = await f.state();
  const request = state.requests.find(r => r.id === 'r3');
  assert.equal(request.status, 'cancelled');
  assert.ok(request.cancelledAt);
});

test('상일근·파견사원의 확정 휴가는 담당자가 있어도 승인 없이 바로 취소되고, 교대근무자는 취소 신청으로 올라간다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  const leave = (id, empId, startDate, others = []) => ({ id, empId, type: 'day', startDate, status: 'confirmed', enteredBy: 'admin', submittedAt: 'x',
    chain: [{ date: startDate, empId, shift: '휴가', label: '휴가' }, ...others.map(o => ({ date: startDate, empId: o, shift: '대일', label: '대일' }))] });
  const current = (await f.api('/api/state')).data;
  Object.assign(current.state.employees.find(e => e.id === 'e1'), { workType: 'TC', workTypeChanges: [{ from: '2099-05-01', workType: 'NC', at: 'x' }] });
  Object.assign(current.state.employees.find(e => e.id === 'e2'), { workType: 'dispatch' });
  current.state.requests.push(leave('tc1', 'e1', '2099-03-10'), leave('nc1', 'e1', '2099-05-10'), leave('sub1', 'e1', '2099-03-11', ['e2']),
    leave('day1', 'e2', '2099-03-12'), leave('old1', 'e2', '2020-03-12'));
  const saved = await f.api('/api/state', { state: current.state, baseRevision: current.revision }, f.adminHeaders());
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  await f.setEmployeePin('e1', 'correct-pin-1');
  await f.setEmployeePin('e2', 'correct-pin-2');
  const e1 = (await f.loginEmployee('e1', 'correct-pin-1')).data.token, e2 = (await f.loginEmployee('e2', 'correct-pin-2')).data.token;
  assert.equal((await f.cancel('request', 'day1', e1)).status, 403);
  assert.equal((await f.cancel('request', 'old1', e2)).status, 409);
  for (const [id, token] of [['tc1', e1], ['day1', e2]]) {
    const res = await f.cancel('request', id, token);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.ok(!res.data.pendingApproval, id);
  }
  // 그 날짜에 교대근무이거나 다른 사람의 대근이 붙어 있으면 기존처럼 담당자 승인을 받는다.
  for (const id of ['nc1', 'sub1']) assert.equal((await f.cancel('request', id, e1)).data.pendingApproval, true, id);
  const state = await f.state(), status = id => state.requests.find(r => r.id === id).status;
  assert.deepEqual(['tc1', 'day1', 'nc1', 'sub1', 'old1'].map(status), ['cancelled', 'cancelled', 'confirmed', 'confirmed', 'confirmed']);
  assert.deepEqual(state.approvals.filter(a => a.type === 'leave-cancel').map(a => a.refId).sort(), ['nc1', 'sub1']);
});

test('지난 날짜의 확정 휴가와 남의 확정 휴가는 취소 신청할 수 없다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  await f.setEmployeePin('e1', 'correct-pin-1');
  await f.setEmployeePin('e2', 'correct-pin-2');
  const asE1 = await f.loginEmployee('e1', 'correct-pin-1');
  const asE2 = await f.loginEmployee('e2', 'correct-pin-2');
  // r2 는 e2 의 확정 휴가(2026-11-02, 지난 날짜)
  assert.equal((await f.cancel('request', 'r2', asE1.data.token)).status, 403);
  const past = await f.cancel('request', 'r2', asE2.data.token);
  assert.equal(past.status, 409);
  assert.match(past.data.error, /지난 휴가/);
  assert.equal((await f.state()).approvals.filter(a => a.type === 'leave-cancel').length, 0);
});

test('승인 담당자: 시스템 관리자와 같은 권한 — 근무표(확정된 달 포함)·설정을 저장하고 잠금을 잡는다. touch 로 로그인이 연장된다', async t => {
  const f = await fixture(t);
  const login = await f.api('/api/auth/approver', { approverId: 'a1', pin: '123456' });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const headers = { 'X-Approver-Token': login.data.token };
  // 편집 잠금: 담당자가 잡으면 근무자는 그동안 잡지 못한다.
  const lock = await f.api('/api/lock/acquire', {}, headers);
  assert.equal(lock.status, 200);
  assert.equal(lock.data.holderName, '담당 담당자');
  // 근무표 수동 편집 저장은 된다 — 2099-01 은 이미 확정된 달이지만 상관없다.
  let current = (await f.api('/api/state')).data;
  assert.ok(current.state.monthlyApprovals['2099-01'], '확정된 달이 준비돼 있어야 한다');
  current.state.scheduleOverrides = { '2099-01-10::e1': { shift: '교육', at: 'x' } };
  assert.equal((await f.api('/api/state', { state: current.state, baseRevision: current.revision }, headers)).status, 200);
  // 시스템 설정·직원 구성도 시스템 관리자처럼 바꿀 수 있다 (2026-11-27 권한 통일).
  current = (await f.api('/api/state')).data;
  current.state.settings.quotaMax = 7;
  current.state.employees[0].name = '직원1-이름변경';
  const allowed = await f.api('/api/state', { state: current.state, baseRevision: current.revision }, headers);
  assert.equal(allowed.status, 200, JSON.stringify(allowed.data));
  current = (await f.api('/api/state')).data;
  assert.equal(current.state.settings.quotaMax, 7);
  assert.equal(current.state.employees[0].name, '직원1-이름변경');
  // 월 확정 도장은 여전히 승인함(decide)으로만 바뀐다.
  current.state.monthlyApprovals = {};
  assert.equal((await f.api('/api/state', { state: current.state, baseRevision: current.revision }, headers)).status, 409);
  // 동작 알림(touch): 살아 있는 세션만 true
  const touched = await f.api('/api/auth/touch', {}, headers);
  assert.deepEqual(touched.data, { ok: true, admin: false, employee: false, approver: true });
  assert.equal((await f.api('/api/auth/touch', {}, { 'X-Approver-Token': 'nope' })).data.approver, false);
  // 잠금을 돌려주면 풀린다.
  assert.equal((await f.api('/api/lock/release', {}, headers)).status, 200);
  assert.equal((await f.api('/api/lock')).data.locked, false);
});

test('확정된 비번 보장은 오늘 이후 날짜만 본인이 승인 없이 바로 취소하고 한도도 돌아온다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  await f.setEmployeePin('e1', 'correct-pin-1');
  await f.setEmployeePin('e2', 'correct-pin-2');
  const asE1 = await f.loginEmployee('e1', 'correct-pin-1');
  const asE2 = await f.loginEmployee('e2', 'correct-pin-2');
  assert.equal((await f.cancel('protect', 'p3', asE2.data.token)).status, 403);
  const past = await f.cancel('protect', 'p1', asE1.data.token);
  assert.equal(past.status, 409);
  assert.match(past.data.error, /지난 비번 보장/);
  const res = await f.cancel('protect', 'p3', asE1.data.token);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(!res.data.pendingApproval);
  assert.equal((await f.cancel('protect', 'p3', asE1.data.token)).status, 409);
  const current = (await f.api('/api/state')).data, state = current.state;
  const cancelled = state.protects.find(p => p.id === 'p3');
  assert.equal(cancelled.status, 'cancelled');
  assert.ok(cancelled.cancelledAt);
  assert.equal(state.protects.find(p => p.id === 'p1').status, 'approved');
  assert.equal(state.approvals.length, 1);
  assert.ok(state.auditLogs.some(l => l.action === '비번 보장 본인 취소' && l.details.id === 'p3'));
  // 한도 3회인 달에 취소분을 빼고 3회까지 승인 없이 다시 신청할 수 있다.
  for (const day of ['05', '09', '13']) state.protects.push({ id: 'new' + day, empId: 'e1', date: '2099-03-' + day, reason: '', status: 'approved', needsApproval: false });
  const saved = await f.api('/api/state', { state, baseRevision: current.revision }, { 'X-Employee-Token': asE1.data.token });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
});

test('승인 대기 비번 보장은 본인이 취소할 수 있다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  await f.setEmployeePin('e1', 'correct-pin-1');
  const login = await f.loginEmployee('e1', 'correct-pin-1');
  assert.equal((await f.cancel('protect', 'p1', login.data.token)).status, 409);
  const res = await f.cancel('protect', 'p2', login.data.token);
  assert.equal(res.status, 200);
  const state = await f.state();
  assert.equal(state.protects.find(p => p.id === 'p1').status, 'approved');
  assert.equal(state.protects.find(p => p.id === 'p2').status, 'cancelled');
});

test('관리자가 employeePins로 설정한 PIN은 평문으로 노출되지 않는다', async t => {
  const f = await fixture(t);
  await f.loginAdmin();
  await f.setEmployeePin('e1', 'super-secret-pin');
  const state = await f.state();
  assert.equal(state.employees.find(e => e.id === 'e1').pinConfigured, true);
  assert.ok(!JSON.stringify(state).includes('super-secret-pin'));
  const login = await f.loginEmployee('e1', 'super-secret-pin');
  assert.equal(login.status, 200);
});

test('승인 담당자로 로그인하면 그 담당자 이름의 승인은 PIN을 다시 묻지 않는다', async t => {
  const f = await fixture(t);
  assert.equal((await f.api('/api/auth/approver', { approverId: 'a1', pin: 'wrong-pin' })).status, 401);
  assert.equal((await f.api('/api/auth/approver', { approverId: 'nobody', pin: '123456' })).status, 400);
  const login = await f.api('/api/auth/approver', { approverId: 'a1', pin: '123456' });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal(login.data.name, '담당');
  // 토큰 없이 PIN도 없으면 거부, 담당자 토큰이 있으면 PIN 없이 처리된다.
  assert.equal((await f.api('/api/approvals/decision', { id: 'ap1', approverId: 'a1', approved: true })).status, 400);
  const decided = await f.api('/api/approvals/decision', { id: 'ap1', approverId: 'a1', approved: true }, { 'X-Approver-Token': login.data.token });
  assert.equal(decided.status, 200, JSON.stringify(decided.data));
  assert.equal((await f.state()).approvals.find(a => a.id === 'ap1').status, 'approved');
});

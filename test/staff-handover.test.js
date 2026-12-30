const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { validateSave } = require('../security');

const html = readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = require('node:fs').readFileSync(path.join(__dirname, '..', 'schedule-core.js'), 'utf8').replace(/\r\n/g, '\n') + '\n' + html.match(/<script>([\s\S]*?)<\/script>/)[1];
function source(name) {
  const start = script.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, name);
  const firstLine = script.indexOf('\n', start);
  if (script.slice(start, firstLine).trimEnd().endsWith('}')) return script.slice(start, firstLine);
  return script.slice(start, script.indexOf('\n  }', start) + 4);
}
const functions = ['fmt', 'stripTime', 'addDays', 'dateInRange', 'dayIndex', 'workTypeChangesOf', 'activeWorkTypeChange', 'workTypeAt',
  'isDispatchedDayWorker', 'dispatchedNameKey', 'dayWorkerName', 'rotationRoleAt', 'isRoutineWorker', 'workTypeOf', 'staffOrderDate', 'getOrderedEmployeeIds', 'getActiveStaff',
  'isEmployeeActiveOnDate', 'getRotationAnchorFor', 'rotationShift', 'getHolidayInfo', 'isWeekendOrHoliday', 'baseShift', 'shiftKey', 'isPastDate',
  'getScheduleRange', 'findChainAssignment', 'calculatedShift', 'tcHolidayOverrideIgnored', 'getShiftForDate', 'effectiveShift', 'snapshotHistoricalSchedule', 'bulkFillValueFor',
  'scheduleGroups', 'excelPayload', 'buildExcelPayload', 'shiftKind', 'isSubstituteShift', 'isStandardShift',
  'wtOrderFor', 'recordStaffDisplayOrder', 'insertLegacyStaffOrder', 'wtRoutineIds', 'wtRoutineNames', 'wtHandoverCandidates', 'staffEventIds', 'staffEventList', 'staffEventsFor', 'laterStaffEvent', 'staffChangeLinked', 'staffEventUndoError', 'legacyAnchorMatches',
  'legacyRepairOptions', 'prepareLegacyRepair', 'removeStaffEventData',
  'withStaffEventRemoved', 'staffAdaptationPeriods', 'staffAdaptationHistory', 'staffNeedsOnboarding', 'staffImpact', 'staffAffectedMonths', 'wtPlan', 'wtApply', 'cancelStaffEvent',
  'isRotationAnchorLinked', 'regularOverridesForRotationCorrection', 'rotationAppliedPreview', 'setStandaloneRotationAnchor', 'removeRotationAnchor', 'wtLabel',
  'applyRotationCorrection', 'applyManualRotationAnchor',
  'isActiveProtection', 'isProtectionApplicable', 'isProtectedOn', 'requestHorizonError', 'protectionRequestError', 'protectCancellable'];
const json = value => JSON.parse(JSON.stringify(value));
function fixture({ extra = true, history = true } = {}) {
  let today = '2026-11-27';
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [today + 'T12:00:00'])); }
    static now() { return new FixedDate().getTime(); }
  }
  const employees = ['a', 'b', 'c', 'd'].map((id, phase) => ({ id, name: id, phase, workType: 'NC', startDate: '2026-01-01' }));
  employees.push({ id: 'tc', name: 'TC', phase: 0, workType: 'TC', startDate: '2026-01-01' },
    { id: 'dispatch', name: '파견', workType: 'dispatch', startDate: '2026-01-01' });
  if (extra) employees.push({ id: 'new', name: '신규', workType: 'NC', onboarding: true, startDate: '2026-12-01', phase: 0 });
  const state = { employees, settings: { quotaMax: 3 }, approvers: [], requests: [], protects: [], approvals: [], excuses: [],
    employeeOrderHistory: history ? [{ month: '2026-01', order: employees.map(e => e.id) }] : [], rotationAnchors: [],
    scheduleOverrides: {}, scheduleSnapshots: {}, scheduleRanges: [], auditLogs: [], monthlyApprovals: {}, versions: [] };
  let ids = 0;
  const c = vm.createContext({ Date: FixedDate, EMPLOYEES: employees, STATE: state, ROUTINE_HEADCOUNT: 4,
    WORK_TYPES: ['NC', 'TC', 'dispatch'], CYCLE: ['일', '야', '조', 'O'], DEFAULT_DAY_WORKER_NAME: '파견', ANCHOR: new FixedDate(2026, 7, 1),
    COMPANY_HOLIDAYS: { '12-24': '창립기념일' }, FIXED_PUBLIC_HOLIDAYS: { '12-25': '성탄절' }, FIXED_PUBLIC_HOLIDAYS_SINCE: {}, LUNAR_HOLIDAYS: {}, stateHolidayMap: {},
    tcHolidayPolicyFrom: '2026-11-27',
    getToday: () => new FixedDate(), getApprovalLines:()=>[], uid: () => `test_${++ids}`, empName: id => c.EMPLOYEES.find(e => e.id === id)?.name || id,
    pendingBulkFills: [], pendingScheduleRanges: [], scheduleEditorEdits: {}, cloneValue: v => v === undefined ? undefined : json(v),
    addAuditLog: (action, details) => state.auditLogs.unshift({ id: `log_${++ids}`, action, details, at: new FixedDate().toISOString() }),
    monthKeysFrom: from => [from.slice(0, 7)], saveEditorChange() {}, requireScheduleEditor: () => true, confirm: () => true,
    alert: m => { throw Error(m); }, renderAll() {}, renderManualEmployeeOptions() {}, populateEmpSelects() {},
    renderScheduleEditor() {}, renderRotationAnchorPreview(){}, renderManualRotationPreview(){}, showToast(){}, settingsEmployeeEditor: { open() {}, isDirty:()=>false, apply:()=>true },
    applyScheduleEditor:()=>0, focusRotationMonth:key=>{c.focusedRotationDate=key;}, manualAnchorValues:()=>c.manualCorrectionValues,
    $: selector=>selector==='#manualAnchorPreview'?c.manualCorrectionPreview:null, manualCorrectionPreview:{}
  });
  vm.runInContext(functions.map(source).join('\n'), c);
  const date = key => new FixedDate(`${key}T00:00:00`);
  const emp = id => c.EMPLOYEES.find(e => e.id === id);
  const routine = key => json(c.wtRoutineIds(c.EMPLOYEES, c.wtOrderFor(key), key));
  const type = (id, key) => c.workTypeAt(emp(id), key);
  const shift = (id, key) => c.getShiftForDate(id, date(key));
  const plan = (id, target, key, partner, action = 'TC', fresh = null) => c.wtPlan(emp(id), target, key, partner, '일', fresh, action);
  return { c, state, date, emp, routine, type, shift, plan, setToday: key => { today = key; } };
}

test('월 이력과 날짜 이력이 호환되고 다음 변경일까지 순서가 유지된다', () => {
  const { c, state, date, routine } = fixture();
  state.employeeOrderHistory.push({ from: '2026-12-15', order: ['d', 'c', 'b', 'a', 'tc'] },
    { month: '2027-02', order: ['b', 'a', 'c', 'd'] });
  assert.deepEqual(routine('2026-12-14'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(routine('2026-12-15'), ['d', 'c', 'b', 'a']);
  assert.deepEqual(routine('2027-01-30'), ['d', 'c', 'b', 'a']);
  assert.deepEqual(routine('2027-02-01'), ['b', 'a', 'c', 'd']);
  assert.ok(!c.getActiveStaff(2026, 10, date('2026-11-30')).some(e => e.id === 'new'));
  assert.ok(c.getActiveStaff(2026, 11, date('2026-12-01')).some(e => e.id === 'new'));
  assert.deepEqual(json(c.getActiveStaff(2026, 11).slice(0, 4).map(e => e.id)), ['a', 'b', 'c', 'd']);
});

test('표시 순서는 예전 근무 형태 없는 직원의 자동대근 자격이나 교대 루틴을 바꾸지 않는다', () => {
  const {c, state, date, emp, routine, shift}=fixture();
  for(const id of ['a','b','c','d','tc']) delete emp(id).workType;
  const key='2099-01-05', before=['a','b','c','d','tc'].map(id=>shift(id,key));
  c.recordStaffDisplayOrder(key,['tc','d','c','b','a','new','dispatch']);
  assert.deepEqual(json(c.getActiveStaff(2099,0,date(key)).map(e=>e.id)),['tc','d','c','b','a','new','dispatch']);
  assert.deepEqual(routine(key),['a','b','c','d']);
  assert.deepEqual(['a','b','c','d','tc'].map(id=>shift(id,key)),before);
  assert.equal(c.workTypeOf(emp('tc'),date(key)),'TC');
  assert.equal(c.isRoutineWorker(emp('a'),date(key)),true);
  assert.equal(c.isRoutineWorker(emp('tc'),date(key)),false);
  assert.equal(state.employeeOrderHistory.at(-1).displayOnly,true);
});

test('이미 예정된 인계 전후 및 같은 날 표시 순서를 바꿔도 자격과 인계, 수정 취소가 유지된다', () => {
  const {c,state,plan,routine,shift,date}=fixture();
  const from='2099-02-10';
  const handover=plan('a','TC',from,'tc');assert.equal(handover.error,'');c.wtApply(handover);
  const saved=json(state), anchor=json(state.rotationAnchors);
  c.recordStaffDisplayOrder('2099-02-01',['d','c','b','a','tc','new','dispatch']);
  assert.deepEqual(json(c.getActiveStaff(2099,1,date(from)).map(e=>e.id)),['d','c','b','tc','a','new','dispatch']);
  assert.deepEqual(routine(from),['tc','b','c','d']);
  c.recordStaffDisplayOrder(from,['new','c','tc','d','b','a','dispatch']);
  assert.deepEqual(routine(from),['tc','b','c','d']);
  assert.equal(shift('tc',from),handover.event.startShift);
  assert.deepEqual(json(state.rotationAnchors),anchor);
  assert.doesNotThrow(()=>validateSave(saved,json(state),true));
  assert.ok(c.cancelStaffEvent(c.staffEventsFor('tc')[0]));
  assert.deepEqual(routine(from),['a','b','c','d']);
  assert.deepEqual(json(c.getActiveStaff(2099,1,date(from)).map(e=>e.id)),['new','c','tc','d','b','a','dispatch']);
  assert.equal(state.employeeOrderHistory.filter(e=>e.displayOnly).length,2);
});

test('한 달에 TC·NC 전환이 여러 번 있어도 날짜별로 정확히 두 행에 분리하고 Excel/PDF와 병합 범위를 맞춘다', () => {
  const {c,state,plan,shift}=fixture();
  c.wtApply(plan('a','TC','2026-12-10','tc'));
  const returnPlan=plan('a','NC','2026-12-20','__extra__');assert.equal(returnPlan.error,'');c.wtApply(returnPlan);
  state.scheduleRanges.push({id:'range',empId:'a',startDate:'2026-12-08',endDate:'2026-12-12',value:'교육'});
  const groups=c.scheduleGroups(c.getActiveStaff(2026,11),2026,11);
  const range=(start,end)=>Array.from({length:end-start+1},(_,i)=>start+i);
  const rows=groups.flatMap(g=>g.staff).filter(r=>r.id==='a');
  assert.equal(rows.length,2);
  assert.deepEqual(json(rows.find(r=>r.scheduleType==='NC').scheduleDays),[...range(1,9),...range(20,31)]);
  assert.deepEqual(json(rows.find(r=>r.scheduleType==='TC').scheduleDays),range(10,19));
  const {payload}=c.buildExcelPayload(2026,11);
  const nc=payload.staff.find(r=>r.name==='a'),tc=payload.tcStaff.find(r=>r.name==='a');
  for(const day of range(1,31)) {
    const values=[nc.shifts[day-1],tc.shifts[day-1]].filter(Boolean);
    assert.deepEqual(values,[shift('a','2026-12-'+String(day).padStart(2,'0'))]);
  }
  assert.deepEqual(json(nc.spans),[{start:8,end:9,label:'교육',kind:'custom'}]);
  assert.deepEqual(json(tc.spans),[{start:10,end:12,label:'교육',kind:'custom'}]);
  assert.equal(payload.dayStaff.length,1);
  assert.equal(c.buildExcelPayload(2026,11,{includeDayWorkers:false}).payload.dayStaff.length,0);
});

test('월 중 신규 투입·전출도 재직한 날짜만 해당 근무 형태 행에 표시한다', () => {
  const {c,plan}=fixture();
  const takeover=plan('a','transfer','2026-12-15','__new__','transfer',{id:'fresh',name:'fresh',startDate:'2026-12-10'});
  assert.equal(takeover.error,'');c.wtApply(takeover);
  const rows=c.scheduleGroups(c.getActiveStaff(2026,11),2026,11).flatMap(g=>g.staff);
  assert.deepEqual(json(rows.find(r=>r.id==='a').scheduleDays),Array.from({length:14},(_,i)=>i+1));
  assert.deepEqual(json(rows.find(r=>r.id==='fresh').scheduleDays),Array.from({length:22},(_,i)=>i+10));
});

test('기존 NC 퇴출 경로: TC와 자리·사이클을 날짜부터 인계하고 양쪽에서 같은 이벤트를 취소한다', () => {
  const { c, state, emp, routine, type, shift, plan, date } = fixture();
  const when = '2026-12-10', before = c.rotationShift(emp('a'), date(when));
  const p = plan('a', 'TC', when, 'tc');
  assert.equal(p.error, '');
  assert.ok(c.wtApply(p));
  assert.deepEqual(routine('2026-12-09'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(routine(when), ['tc', 'b', 'c', 'd']);
  assert.deepEqual(routine('2027-01-05'), ['tc', 'b', 'c', 'd']);
  assert.equal(type('a', '2026-12-09'), 'NC');
  assert.equal(type('a', when), 'TC');
  assert.equal(type('tc', when), 'NC');
  assert.equal(shift('tc', when), before);
  const event = c.staffEventsFor('tc')[0];
  assert.equal(event.id, c.staffEventsFor('a')[0].id);
  assert.equal(state.rotationAnchors[0].eventId, event.id);
  assert.ok(c.cancelStaffEvent(event));
  assert.deepEqual(routine(when), ['a', 'b', 'c', 'd']);
  assert.equal(type('a', when), 'NC');
  assert.equal(type('tc', when), 'TC');
  assert.equal(state.rotationAnchors.length, 0);
  assert.equal(state.staffHandoverEvents.length, 0);
});

test('근무 형태가 없는 이전 직원 데이터도 조회일의 NC/TC 구분으로 인계할 수 있다', () => {
  const { c, emp, plan, date, routine } = fixture();
  for (const id of ['a','b','c','d','tc']) delete emp(id).workType;
  assert.equal(c.workTypeOf(emp('a'), date('2026-12-01')), 'NC');
  assert.equal(c.workTypeOf(emp('tc'), date('2026-12-01')), 'TC');
  const p = plan('tc', 'NC', '2026-12-10', 'a');
  assert.equal(p.error, '');
  c.wtApply(p);
  assert.deepEqual(routine('2026-12-10'), ['tc','b','c','d']);
  c.cancelStaffEvent(c.staffEventsFor('tc')[0]);
  assert.equal(emp('tc').workType, undefined);
});

test('신규 적응 직원 경로: 전출 연동, 기간/사이클 인계, 날짜 수정과 복구가 한 번에 적용된다', () => {
  const { c, state, emp, routine, type, shift, plan, date } = fixture();
  emp('new').adaptationPeriods = [{ id: 'adapt', empId: 'new', startDate: '2026-12-01', endDate: '2026-12-09', pattern: ['일'], holidayOff: true }];
  assert.equal(shift('new', '2026-12-05'), 'O');
  assert.equal(shift('new', '2026-12-07'), '일');
  assert.match(plan('new', 'NC', '2026-12-09', 'b', 'transfer').error, /적응기간/);
  const p = plan('new', 'NC', '2026-12-10', 'b', 'transfer');
  assert.equal(p.error, '');
  assert.equal(p.event.incomingId, 'new');
  assert.equal(p.event.outgoingId, 'b');
  c.wtApply(p);
  assert.equal(emp('b').endDate, '2026-12-09');
  assert.equal(c.isEmployeeActiveOnDate(emp('b'), date('2026-12-10')), false);
  assert.deepEqual(routine('2026-12-10'), ['a', 'new', 'c', 'd']);
  assert.equal(shift('new', '2026-12-10'), c.rotationShift(emp('b'), date('2026-12-10')));
  const old = c.staffEventsFor('b')[0];
  const p2 = c.withStaffEventRemoved(old, () => plan('new', 'NC', '2026-12-20', 'c', 'TC'));
  assert.equal(p2.error, '');
  assert.equal(emp('b').endDate, '2026-12-09', '미리보기는 저장 상태를 건드리지 않는다');
  c.wtApply(p2, old);
  assert.equal(emp('b').endDate, null);
  assert.equal(type('c', '2026-12-20'), 'TC');
  assert.deepEqual(routine('2026-12-19'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(routine('2026-12-20'), ['a', 'b', 'new', 'd']);
  assert.equal(c.staffEventsFor('b').length, 0);
  assert.equal(c.staffEventsFor('new').length, 1);
  c.cancelStaffEvent(c.staffEventsFor('c')[0]);
  assert.equal(emp('new').onboarding, true);
  assert.equal(emp('new').soloDeployment, undefined);
  assert.equal(emp('new').adaptationPeriods.length, 1);
  assert.deepEqual(routine('2026-12-20'), ['a', 'b', 'c', 'd']);
});

test('기존 NC에서 새 사람 직접 등록 가능: 시작일과 단독 투입일 분리 및 취소 시 신규 등록 보존', () => {
  const { c, emp, plan, routine, shift } = fixture({ extra: false, history: false });
  const p = plan('d', 'transfer', '2026-12-15', '__new__', 'transfer', { id: 'fresh', name: '새 사람', email: 'new@example.invalid', startDate: '2026-12-01' });
  assert.equal(p.error, '');
  c.wtApply(p);
  assert.equal(emp('fresh').startDate, '2026-12-01');
  assert.equal(shift('fresh', '2026-12-05'), 'O');
  assert.deepEqual(routine('2026-12-14'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(routine('2026-12-15'), ['a', 'b', 'c', 'fresh']);
  c.cancelStaffEvent(c.staffEventsFor('fresh')[0]);
  assert.ok(emp('fresh'));
  assert.equal(emp('d').endDate, null);
  assert.deepEqual(routine('2026-12-15'), ['a', 'b', 'c', 'd']);
});

test('다른 직원들의 독립된 미래 인계는 서로 취소해도 순서·앵커가 보존된다', () => {
  const { c, state, routine, plan } = fixture();
  c.wtApply(plan('a', 'TC', '2026-12-10', 'tc'));
  const p2 = plan('b', 'TC', '2026-12-20', 'new');
  assert.equal(p2.error, '');
  c.wtApply(p2);
  assert.deepEqual(routine('2026-12-20'), ['tc', 'new', 'c', 'd']);
  c.cancelStaffEvent(c.staffEventsFor('a')[0]);
  assert.deepEqual(routine('2026-12-20'), ['a', 'new', 'c', 'd']);
  assert.equal(state.rotationAnchors.length, 1);
  assert.equal(c.staffEventsFor('new').length, 1);
});

test('중복 인계·적응기간·교대 사이클을 차단하며 4명 미만은 명확한 경고 대상이다', () => {
  const { c, emp, routine, plan } = fixture();
  assert.match(plan('new', 'NC', '2026-12-15', '').error, /기존 NC/);
  assert.equal(plan('tc', 'NC', '2026-12-15', '').error, '');
  assert.match(plan('a', 'TC', '2026-12-15', 'b').error, /중복/);
  assert.match(plan('a', 'TC', '2026-12-15', '__new__', 'TC', { id: 'another', name: '신규', startDate: '2026-12-15' }).error, /이미 등록/);
  c.wtApply(plan('a', 'TC', '2026-12-15', 'tc'));
  assert.match(plan('a', 'TC', '2026-12-13', 'new').error, /다른 인계/);
  assert.match(plan('new', 'NC', '2026-12-13', 'a').error, /다른 인계/);
  c.cancelStaffEvent(c.staffEventsFor('a')[0]);
  const vacancy = plan('a', 'TC', '2026-12-15', '');
  assert.equal(vacancy.error, '');
  assert.equal(vacancy.routineAfter.length, 3);
  c.wtApply(vacancy);
  assert.deepEqual(routine('2026-12-15'), ['b', 'c', 'd']);
  assert.equal(emp('new').soloDeployment, undefined);
});

test('새 교대 자리는 기존 근무와 겹쳐도 추가 인원으로 등록하며 자동대근 공백을 메우지 않는다', () => {
  const { c, emp, date, routine, shift } = fixture();
  const from = '2026-12-15';
  // 이미 NC 1명은 전출한 상태다. 새 자리는 추가 인원이므로 빈 자동대근 자리에 들어가지 않는다.
  emp('a').endDate = '2026-12-14';
  const occupied = c.rotationShift(emp('b'), date(from));
  const vacant = c.rotationShift(emp('a'), date(from));
  const p = c.wtPlan(emp('tc'), 'NC', from, '', occupied);
  assert.equal(p.error, '');
  assert.equal(c.wtPlan(emp('tc'), 'NC', from, '__extra__', vacant).error, '');
  c.wtApply(p);
  assert.equal(c.rotationRoleAt(emp('tc'), from),'extra');
  assert.deepEqual(routine(from),['b','c','d']);
  assert.equal(shift('tc',from),occupied);
  assert.equal(c.isRoutineWorker(emp('tc'), date(from)),false);
});

test('자동대근 4명이 모두 있어도 추가 교대 등록 가능, 순서를 올리거나 공백이 생겨도 제외', () => {
  const { c, state, emp, plan, routine, shift, type, date } = fixture();
  const from = '2026-12-10', p = plan('tc','NC',from,'__extra__');
  assert.equal(p.error,''); assert.equal(p.event.placement,'extra'); assert.equal(p.routineAfter.length,4);
  c.wtApply(p);
  assert.equal(type('tc','2026-12-09'),'TC');
  assert.equal(type('tc',from),'NC');
  assert.equal(shift('tc',from),'일'); assert.equal(shift('tc','2026-12-11'),'야');
  state.employeeOrderHistory.push({from:'2026-12-12',order:['tc','a','b','c','d','new','dispatch']});
  assert.deepEqual(routine('2026-12-12'),['a','b','c','d']);
  emp('a').endDate='2026-12-14';
  assert.deepEqual(routine('2026-12-15'),['b','c','d']);
  assert.equal(c.isRoutineWorker(emp('tc'),date('2026-12-15')),false);
  assert.equal(c.staffNeedsOnboarding(emp('tc'),'2026-12-15'),false);
});

test('신규 적응 직원도 추가 교대 투입 가능하고 이후 정식 자리 인계만 자동대근으로 전환한다', () => {
  const {c, emp, plan, routine, shift, setToday} = fixture();
  const p=plan('new','NC','2026-12-05','__extra__');
  assert.equal(p.error,''); c.wtApply(p);
  assert.equal(emp('new').soloDeployment.from,'2026-12-05');
  assert.equal(shift('new','2026-12-06'),'야');
  assert.equal(c.staffNeedsOnboarding(emp('new'),'2026-12-06'),false);
  assert.deepEqual(routine('2026-12-06'),['a','b','c','d']);
  setToday('2026-12-07');
  const handover=plan('new','NC','2026-12-15','a');
  assert.equal(handover.error,''); assert.equal(handover.event.placement,'routine'); c.wtApply(handover);
  assert.equal(c.rotationRoleAt(emp('new'),'2026-12-14'),'extra');
  assert.equal(c.rotationRoleAt(emp('new'),'2026-12-15'),'routine');
  assert.deepEqual(routine('2026-12-15'),['new','b','c','d']);
  c.cancelStaffEvent(c.staffEventsFor('new').find(e=>e.from==='2026-12-15'));
  assert.equal(c.rotationRoleAt(emp('new'),'2026-12-15'),'extra');
  assert.deepEqual(routine('2026-12-15'),['a','b','c','d']);
});

test('두 일정이 모두 미래여도 TC→추가 교대→기존 NC 자리 인계를 날짜순으로 등록할 수 있다', () => {
  const {c,state,emp,plan,routine,shift,type,date}=fixture();
  const first='2026-12-01', second='2027-01-01';
  const a=plan('tc','NC',first,'__extra__');assert.equal(a.error,'');c.wtApply(a);
  const inherited=c.rotationShift(emp('a'),date(second));
  const b=plan('a','TC',second,'tc');assert.equal(b.error,'');c.wtApply(b);
  assert.equal(type('tc','2026-11-30'),'TC');assert.equal(type('tc',first),'NC');assert.equal(type('tc',second),'NC');
  assert.equal(c.rotationRoleAt(emp('tc'),'2026-12-31'),'extra');assert.equal(c.rotationRoleAt(emp('tc'),second),'routine');
  assert.equal(emp('tc').soloDeployment,undefined,'이미 교대 투입된 직원은 적응 상태로 되돌리지 않는다');
  assert.deepEqual(['2026-12-01','2026-12-02','2026-12-03','2026-12-04'].map(key=>shift('tc',key)),['일','야','조','O']);
  assert.deepEqual(routine('2026-12-31'),['a','b','c','d']);assert.deepEqual(routine(second),['tc','b','c','d']);
  assert.equal(shift('tc',second),inherited);assert.equal(type('a',second),'TC');assert.equal(state.rotationAnchors.length,2);
  assert.match(c.staffEventUndoError(c.staffEventsFor('tc')[0]),/후속 인계/);
  const later=c.staffEventsFor('tc')[1];
  const moved=c.withStaffEventRemoved(later,()=>plan('a','TC','2027-01-10','tc'));
  assert.equal(moved.error,'');c.wtApply(moved,later);
  assert.deepEqual(routine(second),['a','b','c','d']);assert.deepEqual(routine('2027-01-10'),['tc','b','c','d']);
  c.cancelStaffEvent(c.staffEventsFor('tc').find(e=>e.from==='2027-01-10'));
  assert.equal(c.rotationRoleAt(emp('tc'),'2027-01-10'),'extra');assert.deepEqual(routine('2027-01-10'),['a','b','c','d']);
  assert.ok(c.cancelStaffEvent(c.staffEventsFor('tc')[0]));assert.equal(type('tc',first),'TC');
});

test('반대 진입 경로에서도 미래 추가 교대 직원이 나중의 기존 자리를 이어받는다', () => {
  const {c,emp,plan,routine,shift}=fixture();
  c.wtApply(plan('tc','NC','2026-12-01','__extra__'));
  const b=plan('tc','NC','2027-01-01','a');assert.equal(b.error,'');c.wtApply(b);
  assert.equal(c.rotationRoleAt(emp('tc'),'2026-12-10'),'extra');
  assert.equal(shift('tc','2026-12-10'),'야');
  assert.deepEqual(routine('2027-01-01'),['tc','b','c','d']);
});

test('이전 일괄 채우기 감사 기록은 추가 교대 및 후속 자리 인계를 막지 않고 실제 수동 기록은 보존한다', () => {
  const {c,state,emp,plan,routine,shift,date}=fixture();
  const first='2099-01-10', second='2099-02-10';
  for(const id of ['a','tc']) {
    state.auditLogs.push({id:`legacy_fill_${id}`,action:'적응기간 일괄 채우기',at:'2026-11-25T00:00:00Z',
      details:{id:`fill_${id}`,empId:id,startDate:'2099-01-01',endDate:'2099-02-28',pattern:['일'],holidayOff:true}});
  }
  state.scheduleOverrides['2099-02-11::a']={shift:'교육',at:'2026-11-25T00:00:00Z'};
  state.scheduleOverrides['2099-02-12::tc']={shift:'출장',at:'2026-11-25T00:00:00Z'};
  const baseline=json(state);
  assert.equal(c.staffAdaptationPeriods(emp('a')).length,0);
  assert.equal(c.staffAdaptationHistory(emp('a'))[0].legacy,true);
  const extra=plan('tc','NC',first,'__extra__'); assert.equal(extra.error,'');c.wtApply(extra);
  const initial=json(state);assert.doesNotThrow(()=>validateSave(baseline,initial,true));
  const expected=c.rotationShift(emp('a'),date(second));
  const takeover=plan('a','TC',second,'tc');assert.equal(takeover.error,'');assert.equal(takeover.manual,2);c.wtApply(takeover);
  assert.deepEqual(routine(second),['tc','b','c','d']);assert.equal(shift('tc',second),expected);
  assert.equal(shift('a','2099-02-11'),'교육');assert.equal(shift('tc','2099-02-12'),'출장');
  assert.deepEqual(json(state.scheduleOverrides),baseline.scheduleOverrides);
  assert.doesNotThrow(()=>validateSave(initial,json(state),true));
  assert.ok(c.cancelStaffEvent(c.staffEventsFor('tc')[1]));
  assert.deepEqual(json(state.scheduleOverrides),baseline.scheduleOverrides);
  assert.deepEqual(routine(second),['a','b','c','d']);
});

test('실제 적응기간과 대기 중인 입력은 양쪽 직원의 변경일 충돌을 계속 막고 지난 기간은 허용한다', () => {
  const {c,emp,plan}=fixture();
  const period={id:'managed',empId:'new',startDate:'2026-12-01',endDate:'2026-12-15',pattern:['일'],holidayOff:true};
  emp('new').adaptationPeriods=[period];
  assert.match(plan('a','TC','2026-12-15','new').error,/신규.*2026-12-01~2026-12-15/);
  assert.equal(plan('a','TC','2026-12-16','new').error,'');
  c.pendingBulkFills.push({...period,empId:'a'});
  assert.match(plan('a','TC','2026-12-10','tc').error,/a.*대기 중인 적응기간/);
  assert.equal(plan('a','TC','2026-12-16','tc').error,'');
});

test('기존 NC 전환은 대체자 선택을 요구하며 추가 교대 직원을 우선 표시하고 루틴을 그대로 인계한다', () => {
  const {c,state,emp,plan,routine,shift,date}=fixture();
  state.employees.push({id:'tc2',name:'다른 상일근',workType:'TC',phase:1,startDate:'2026-01-01'});
  const first='2026-12-10', second='2027-01-10';
  c.wtApply(plan('tc','NC',first,'__extra__'));
  const candidates=key=>json(c.wtHandoverCandidates('a','TC',key));
  assert.equal(candidates('2026-12-09').list.find(e=>e.id==='tc').note,'TC 상일근');
  assert.deepEqual(candidates(second).list.map(e=>e.id),['tc','new','tc2']);
  assert.equal(candidates(second).list[0].note,'추가 교대 · 기존 자리·루틴 인계');
  assert.match(plan('a','TC',second,null).error,/대체 직원 또는 대체자 없음/);
  assert.equal(plan('a','TC',second,'').error,'');
  assert.deepEqual(json(c.wtHandoverCandidates('tc','transfer',second)),{list:[],replacesRoutine:false});
  const days=Array.from({length:8},(_,i)=>c.fmt(c.addDays(date(second),i)));
  const expected=days.map(key=>shift('a',key));
  const p=plan('a','TC',second,'tc');assert.equal(p.error,'');c.wtApply(p);
  assert.deepEqual(days.map(key=>shift('tc',key)),expected);
  assert.deepEqual(routine(second),['tc','b','c','d']);
  assert.equal(c.rotationRoleAt(emp('tc'),'2027-01-09'),'extra');
});

test('일근↔교대 반복 예정 변경 세 건과 자리 인계도 날짜별로 구분한다', () => {
  const {c,emp,plan,routine,type,shift}=fixture();
  const a=plan('a','TC','2026-12-01','tc');assert.equal(a.error,'');c.wtApply(a);
  const b=plan('a','NC','2027-01-01','__extra__');assert.equal(b.error,'');c.wtApply(b);
  const d=plan('tc','TC','2027-02-01','a');assert.equal(d.error,'');c.wtApply(d);
  assert.equal(type('a','2026-12-15'),'TC');assert.equal(type('a','2027-01-01'),'NC');
  assert.equal(c.rotationRoleAt(emp('a'),'2027-01-01'),'extra');assert.equal(shift('a','2027-01-02'),'야');
  assert.deepEqual(routine('2027-01-31'),['tc','b','c','d']);assert.deepEqual(routine('2027-02-01'),['a','b','c','d']);
  assert.equal(type('tc','2027-02-01'),'TC');assert.equal(c.rotationRoleAt(emp('a'),'2027-02-01'),'routine');
});

test('예정 추가 교대 뒤 전출도 등록 가능하고 자동대근 4명은 그대로 유지한다', () => {
  const {c,emp,plan,routine,date}=fixture();
  c.wtApply(plan('tc','NC','2026-12-01','__extra__'));
  const b=plan('tc','transfer','2027-01-01','');assert.equal(b.error,'');c.wtApply(b);
  assert.equal(emp('tc').endDate,'2026-12-31');assert.equal(c.isEmployeeActiveOnDate(emp('tc'),date('2027-01-01')),false);
  assert.deepEqual(routine('2026-12-15'),['a','b','c','d']);assert.deepEqual(routine('2027-01-01'),['a','b','c','d']);
  c.cancelStaffEvent(c.staffEventsFor('tc')[1]);assert.equal(emp('tc').endDate,null);
});

test('신규 적응→추가 교대→자동대근 예정 투입의 단독 투입일을 덮어쓰지 않는다', () => {
  const {c,emp,plan,routine,shift}=fixture();
  emp('new').adaptationPeriods=[{id:'adapt',empId:'new',startDate:'2026-12-01',endDate:'2026-12-04',pattern:['일'],holidayOff:true}];
  const a=plan('new','NC','2026-12-05','__extra__');assert.equal(a.error,'');c.wtApply(a);
  const b=plan('a','TC','2027-01-05','new');assert.equal(b.error,'');c.wtApply(b);
  assert.equal(emp('new').soloDeployment.from,'2026-12-05');assert.equal(shift('new','2026-12-06'),'야');
  assert.deepEqual(routine('2027-01-04'),['a','b','c','d']);assert.deepEqual(routine('2027-01-05'),['new','b','c','d']);
});

test('같은 날짜 중복·뒤 일정보다 먼저 끼워 넣기·연결되지 않은 미래 변경은 계속 차단한다', () => {
  const {c,emp,plan}=fixture();
  c.wtApply(plan('tc','NC','2026-12-10','__extra__'));
  assert.match(plan('a','TC','2026-12-10','tc').error,/같은 날짜/);
  assert.match(plan('a','TC','2026-12-09','tc').error,/뒤 일정/);
  assert.equal(plan('b','TC','2026-12-10','new').error,'','다른 직원은 같은 날짜 등록 가능');
  emp('new').workTypeChanges=[{from:'2026-12-11',workType:'NC',at:'old'}];
  assert.match(plan('a','TC','2027-01-01','new').error,/연결되지 않은/);
});

test('서버도 순차 미래 인계를 허용하고 동일 날짜 중복 및 후속 인계를 남긴 앞 일정 삭제를 막는다', () => {
  const {c,state,plan}=fixture();const baseline=json(state);
  const first='2099-01-01',second='2099-02-01';
  c.wtApply(plan('tc','NC',first,'__extra__'));const stage1=json(state);
  assert.doesNotThrow(()=>validateSave(baseline,stage1,true));
  const b=plan('a','TC',second,'tc');assert.equal(b.error,'');c.wtApply(b);const stage2=json(state);
  assert.doesNotThrow(()=>validateSave(stage1,stage2,true));assert.doesNotThrow(()=>validateSave(baseline,stage2,true));
  const bad=json(stage2);bad.staffHandoverEvents.shift();
  assert.throws(()=>validateSave(stage2,bad,true),/후속 인계/);
  const sameDate=json(stage2);sameDate.staffHandoverEvents[1].from=first;
  assert.throws(()=>validateSave(baseline,sameDate,true),/같은 날짜/);
  assert.doesNotThrow(()=>validateSave(stage2,stage1,true));assert.doesNotThrow(()=>validateSave(stage1,baseline,true));
});

test('서버에서 반복 전환·추가 교대 뒤 전출·다른 직원의 같은 날 인계도 저장할 수 있다', () => {
  {
    const {c,state,plan}=fixture();let previous=json(state);
    for(const [id,target,from,partner] of [
      ['a','TC','2099-01-01','tc'], ['a','NC','2099-02-01','__extra__'], ['tc','TC','2099-03-01','a']
    ]) {
      const p=plan(id,target,from,partner);assert.equal(p.error,'');c.wtApply(p);
      const next=json(state);assert.doesNotThrow(()=>validateSave(previous,next,true));previous=next;
    }
  }
  {
    const {c,state,plan}=fixture();const baseline=json(state);
    c.wtApply(plan('tc','NC','2099-01-01','__extra__'));
    const p=plan('tc','transfer','2099-02-01','');assert.equal(p.error,'');c.wtApply(p);
    assert.doesNotThrow(()=>validateSave(baseline,json(state),true));
  }
  {
    const {c,state,plan}=fixture();const baseline=json(state);
    c.wtApply(plan('tc','NC','2099-01-01','__extra__'));
    const p=plan('b','TC','2099-01-01','new');assert.equal(p.error,'');c.wtApply(p);
    assert.doesNotThrow(()=>validateSave(baseline,json(state),true));
  }
});

test('예정 추가 교대 수정·취소는 역할 이력과 교대 시작점도 함께 복구한다', () => {
  const {c, state, emp, plan, type, routine}=fixture();
  c.wtApply(plan('tc','NC','2026-12-05','__extra__'));
  const old=c.staffEventsFor('tc')[0];
  const updated=c.withStaffEventRemoved(old,()=>plan('tc','NC','2026-12-10','__extra__'));
  assert.equal(updated.error,'');c.wtApply(updated,old);
  assert.equal(c.rotationRoleAt(emp('tc'),'2026-12-05'),null);
  assert.equal(c.rotationRoleAt(emp('tc'),'2026-12-10'),'extra');
  assert.equal(state.rotationAnchors.length,1);
  c.cancelStaffEvent(c.staffEventsFor('tc')[0]);
  assert.equal(emp('tc').rotationRoleChanges,undefined);assert.equal(type('tc','2026-12-10'),'TC');
  assert.deepEqual(routine('2026-12-10'),['a','b','c','d']);
});

test('교대 루틴 보정은 지정일부터 반복하며 기존 휴가·수동·과거 기록과 다음 보정은 유지한다', () => {
  const {c,state,shift,routine}=fixture();
  state.scheduleSnapshots['2026-11-01::a']='과거';
  state.scheduleOverrides['2026-12-02::a']={shift:'수동',at:'2026-11-01'};
  state.requests.push({id:'r',empId:'a',status:'approved',submittedAt:'2026-11-01',chain:[{empId:'a',date:'2026-12-03',shift:'휴가'}]});
  const set=(startDate,startShift)=>c.setStandaloneRotationAnchor({empId:'a',startDate,startShift},{staffOnly:true,replace:true});
  assert.ok(set('2026-12-01','일'));
  assert.deepEqual(['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05'].map(d=>shift('a',d)),['일','수동','휴가','O','일']);
  assert.ok(set('2026-12-10','야'));
  assert.equal(shift('a','2026-12-10'),'야');
  assert.ok(set('2026-12-10','조'));
  assert.equal(state.rotationAnchors.length,2);assert.equal(shift('a','2026-12-10'),'조');
  assert.ok(c.removeRotationAnchor(state.rotationAnchors.find(a=>a.startDate==='2026-12-10').id,{staffOnly:true}));
  assert.equal(shift('a','2026-12-10'),'야');assert.equal(shift('a','2026-11-01'),'과거');
  assert.deepEqual(routine('2026-12-10'),['a','b','c','d']);
});

test('일일일일로 저장된 일반 근무 입력은 보정 즉시 새 교대가 표시되고 명시적 예외는 보존된다', () => {
  const {c,state,shift}=fixture();
  const initial={shift:'일',at:'2026-11-01T00:00:00Z'};
  for(const day of ['2026-11-26','2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05','2026-12-06','2026-12-07','2026-12-08','2026-12-09','2026-12-10']) {
    state.scheduleOverrides[`${day}::a`]={...initial};
  }
  state.scheduleOverrides['2026-12-04::a']={shift:'교육',at:initial.at};
  state.scheduleOverrides['2026-12-05::a']={shift:'대일',at:initial.at};
  state.scheduleOverrides['2026-12-06::b']={...initial};
  state.scheduleRanges.push({empId:'a',startDate:'2026-12-07',endDate:'2026-12-07',value:'출장'});
  state.requests.push({id:'leave',empId:'a',status:'approved',submittedAt:'2026-11-25T00:00:00Z',chain:[{empId:'a',date:'2026-12-06',shift:'휴가'}]});
  state.rotationAnchors.push({id:'next',empId:'a',startDate:'2026-12-09',startShift:'조',at:initial.at});
  let confirmations=0;c.confirm=()=>{confirmations++;return false;};
  assert.ok(c.setStandaloneRotationAnchor({empId:'a',startDate:'2026-12-01',startShift:'일'},{staffOnly:true,replace:true}));
  assert.equal(confirmations,0,'직원 정보의 적용은 중간 확인 없이 편집 세션에 반영한다');
  assert.deepEqual(['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05','2026-12-06','2026-12-07','2026-12-08'].map(d=>shift('a',d)),['일','야','조','교육','대일','휴가','출장','O']);
  assert.equal(state.scheduleOverrides['2026-12-02::a'],undefined);
  assert.equal(state.scheduleOverrides['2026-12-03::a'],undefined);
  assert.equal(state.scheduleOverrides['2026-11-26::a'].shift,'일');
  assert.equal(state.scheduleOverrides['2026-11-30::a'].shift,'일');
  assert.equal(state.scheduleOverrides['2026-12-06::a'].shift,'일','휴가가 겹치는 수동 기록은 보존한다');
  assert.equal(state.scheduleOverrides['2026-12-06::b'].shift,'일');
  assert.equal(state.scheduleOverrides['2026-12-09::a'].shift,'일','다음 시작점 이후 수동 입력은 보존한다');
  const log=state.auditLogs.find(l=>l.action==='로테이션 시작점 지정');
  assert.ok(log.details.regularOverridesReset.some(x=>x.key==='2026-12-02::a'&&x.previous.shift==='일'));
  assert.match(c.rotationAppliedPreview('a','2026-12-01'),/12\/1 일 · 12\/2 야 · 12\/3 조/);
});

test('같은 날짜 보정을 바로 다시 적용하면 이전 일반 입력값도 새 루틴으로 갱신된다', () => {
  const {c,state,shift}=fixture();
  const set=startShift=>c.setStandaloneRotationAnchor({empId:'a',startDate:'2026-12-10',startShift},{staffOnly:true,replace:true});
  assert.ok(set('일'));
  state.scheduleOverrides['2026-12-10::a']={shift:'일',at:'2026-11-27T01:00:00Z'};
  c.confirm=()=>{throw Error('중간 확인을 띄우면 안 됨');};
  assert.ok(set('야'));assert.equal(shift('a','2026-12-10'),'야');assert.equal(state.rotationAnchors.length,1);
  // 루틴 보정 이후 관리자가 직접 지정한 새로운 값은 그대로 우선한다.
  state.scheduleOverrides['2026-12-11::a']={shift:'O',at:'2026-11-28T01:00:00Z'};
  assert.equal(shift('a','2026-12-11'),'O');
});

test('근무표 편집의 로테이션 시작점 보정도 직원 정보와 같은 즉시 적용 경로를 사용한다', () => {
  const {c,state,shift}=fixture();
  state.scheduleOverrides['2026-12-06::a']={shift:'일',at:'2026-11-01'};
  c.scheduleEditorEdits['2026-12-07::a']='일';
  c.applyScheduleEditor=()=>{
    for(const [key,value] of Object.entries(c.scheduleEditorEdits))state.scheduleOverrides[key]={shift:value,at:'2026-11-27'};
    c.scheduleEditorEdits={};return 1;
  };
  c.manualCorrectionValues={empId:'a',startDate:'2026-12-06',startShift:'야'};
  c.confirm=()=>{throw Error('중간 확인 없이 반영해야 합니다');};
  assert.ok(c.applyManualRotationAnchor());
  assert.deepEqual(['2026-12-06','2026-12-07','2026-12-08','2026-12-09'].map(d=>shift('a',d)),['야','조','O','일']);
  assert.equal(state.scheduleOverrides['2026-12-06::a'],undefined);assert.equal(state.scheduleOverrides['2026-12-07::a'],undefined);
  assert.equal(c.focusedRotationDate,'2026-12-06');
  assert.match(c.manualCorrectionPreview.textContent,/12\/6 야 · 12\/7 조/);
});

test('추가 교대 루틴 보정은 자동대근 역할을 바꾸지 않고 과거 날짜·상일근·예정 인계는 거절한다', () => {
  const {c,emp,plan,shift,routine,setToday}=fixture();
  const set=(id,startDate)=>c.setStandaloneRotationAnchor({empId:id,startDate,startShift:'일'},{staffOnly:true,replace:true});
  assert.throws(()=>set('a','2026-11-26'),/오늘 이후/);
  assert.throws(()=>set('tc','2026-12-01'),/재직 NC/);
  c.wtApply(plan('tc','NC','2026-12-01','__extra__'));
  assert.throws(()=>set('tc','2026-12-10'),/예정된 교대 인계/);
  setToday('2026-12-05');
  assert.ok(set('tc','2026-12-10'));
  assert.equal(shift('tc','2026-12-10'),'일');assert.equal(shift('tc','2026-12-11'),'야');
  assert.equal(c.rotationRoleAt(emp('tc'),'2026-12-10'),'extra');
  assert.deepEqual(routine('2026-12-10'),['a','b','c','d']);
});

test('휴일 O는 기본 근무에만 적용되고 회사 휴일·법정휴일·명시적 기록·과거 스냅샷이 모두 보존된다', () => {
  const { c, state, shift, plan } = fixture();
  state.scheduleOverrides['2026-12-24::a'] = { shift: '수동', at: '2026-11-27T00:00:00Z' };
  state.requests.push({ id: 'leave', empId: 'a', status: 'approved', submittedAt: '2026-11-26T00:00:00Z', chain: [{ empId: 'a', date: '2026-12-25', shift: '휴가' }] });
  state.scheduleSnapshots['2026-11-01::a'] = '과거';
  state.monthlyApprovals['2026-12'] = { versionId: 'old' };
  state.versions.push({ id: 'old', kind: 'monthly-approved' });
  const p = plan('a', 'TC', '2026-12-10', 'tc');
  assert.deepEqual(json(p.confirmed), ['2026-12']);
  assert.equal(p.covers.length, 1);
  assert.equal(p.manual, 1);
  c.wtApply(p);
  assert.equal(shift('a', '2026-12-12'), 'O');
  assert.equal(shift('dispatch', '2026-12-24'), 'O');
  assert.equal(shift('dispatch', '2026-12-25'), 'O');
  assert.equal(shift('a', '2026-12-24'), '수동');
  assert.equal(shift('a', '2026-12-25'), '휴가');
  assert.equal(shift('a', '2026-11-01'), '과거');
  assert.equal(state.versions.length, 1);
  c.cancelStaffEvent(c.staffEventsFor('a')[0]);
  assert.equal(shift('a', '2026-12-24'), '수동');
  assert.equal(shift('a', '2026-12-25'), '휴가');
  assert.equal(shift('a', '2026-11-01'), '과거');
});

test('이미 저장된 TC 전환의 이전 일반 근무는 토·일·회사·법정휴일에 O가 되며 실제 예외와 보정 이전 기록은 유지된다', () => {
  const {c,state,emp,shift,setToday}=fixture();
  emp('a').workTypeChanges=[{from:'2026-11-10',workType:'TC',at:'2026-11-05T12:00:00Z'}];
  const before='2026-11-01T12:00:00Z', after='2026-11-06T12:00:00Z';
  for(const day of ['2026-11-21','2026-11-28','2026-11-29','2026-12-24','2026-12-25','2026-12-26','2026-12-27','2026-12-30']) {
    state.scheduleOverrides[day+'::a']={shift:'일',at:before};
  }
  state.scheduleOverrides['2026-11-29::a'].shift='야';
  state.scheduleOverrides['2026-12-26::a'].shift='교육';
  state.scheduleOverrides['2026-12-27::a'].at=after;
  state.scheduleOverrides['2026-12-30::a'].shift='야';
  state.scheduleOverrides['2026-12-31::a']={shift:'O',at:before};
  state.scheduleSnapshots['2026-11-21::a']='O';
  state.requests.push({id:'cover',empId:'b',status:'confirmed',submittedAt:'2026-10-31T00:00:00Z',chain:[{empId:'a',date:'2026-12-25',shift:'대일'}]});
  state.scheduleRanges.push({id:'range',empId:'a',startDate:'2026-12-12',endDate:'2026-12-13',value:'교육'});
  state.scheduleOverrides['2026-12-12::a']={shift:'일',at:before};
  const raw=json(state.scheduleOverrides);
  assert.equal(shift('a','2026-11-21'),'일','정책 적용 이전 과거 기록 유지');
  for(const day of ['2026-11-28','2026-11-29','2026-12-24']) assert.equal(shift('a',day),'O');
  assert.equal(shift('a','2026-12-25'),'대일','기존 명시적 대근을 되살린다');
  assert.equal(shift('a','2026-12-26'),'교육');
  assert.equal(shift('a','2026-12-27'),'일','전환 등록 후 직접 지정한 예외는 유지한다');
  assert.equal(shift('a','2026-12-30'),'야','평일 수동 입력은 변경하지 않는다');
  assert.equal(shift('a','2026-12-31'),'O');
  assert.equal(shift('a','2026-12-12'),'교육');
  setToday('2026-12-01');c.snapshotHistoricalSchedule();
  assert.equal(shift('a','2026-11-28'),'O','날짜가 지나도 보정된 값은 유지');
  assert.deepEqual(json(state.scheduleOverrides),raw,'저장된 수동 값 원본은 삭제하지 않는다');
});

test('새 TC 인계에서 휴일 O가 미리보기 및 실제 근무표에 반영되고 취소하면 원래 근무로 복구된다', () => {
  const {c,state,emp,plan,shift}=fixture();
  const old={shift:'일',at:'2026-11-01T00:00:00Z'};
  state.scheduleOverrides['2026-12-05::a']={...old};
  state.scheduleOverrides['2026-12-12::a']={...old};
  state.scheduleOverrides['2026-12-13::a']={...old};
  const p=plan('a','TC','2026-12-11','tc');assert.equal(p.error,'');assert.equal(p.holidayResets,2);
  assert.equal(p.rows.find(r=>r.name==='a').cells.find(cell=>cell.key==='2026-12-12').after,'O');
  c.wtApply(p);
  assert.equal(shift('a','2026-12-05'),'일');
  assert.equal(shift('a','2026-12-12'),'O');assert.equal(shift('a','2026-12-13'),'O');
  assert.equal(state.scheduleOverrides['2026-12-12::a'].shift,'일');
  assert.ok(c.cancelStaffEvent(c.staffEventsFor('a')[0]));
  assert.equal(shift('a','2026-12-12'),'일');
});

test('예정 인계 날짜를 수정해도 최초 전환 후 입력한 명시적 휴일 근무 예외는 유지된다', () => {
  const {c,state,emp,plan,shift,setToday}=fixture();
  c.wtApply(plan('a','TC','2026-12-10','tc'));
  const previous=c.staffEventsFor('a')[0];
  state.scheduleOverrides['2026-12-13::a']={shift:'일',at:'2026-11-28T00:00:00Z'};
  assert.equal(shift('a','2026-12-13'),'일');
  setToday('2026-11-29');
  const moved=c.withStaffEventRemoved(previous,()=>c.wtPlan(emp('a'),'TC','2026-12-11','tc','일',null,'TC',previous));
  assert.equal(moved.error,'');c.wtApply(moved,previous);
  assert.equal(shift('a','2026-12-13'),'일');
  assert.equal(moved.event.tcHolidayBeforeAt,previous.tcHolidayBeforeAt);
});

test('이전 월별 인계의 감사 로그가 일치하면 안전하게 취소하고 불명확한 이력은 차단한다', () => {
  const { c, state, emp, routine } = fixture();
  const from = '2026-12-10', at = '2026-11-27T00:00:00Z';
  const changes = [{ empId: 'a', from, workType: 'TC', at }, { empId: 'tc', from, workType: 'NC', at }];
  for (const { empId, ...change } of changes) emp(empId).workTypeChanges = [change];
  const anchor = { id: 'old_anchor', empId: 'tc', startDate: from, startShift: '일', at, inheritFrom: 'a' };
  state.rotationAnchors.push(anchor);
  state.employeeOrderHistory.push({ month: '2026-12', order: ['tc', 'b', 'c', 'd', 'a', 'dispatch', 'new'] });
  state.auditLogs.push({ id: 'old_log', at, action: '직원 구성 편집', details: { from, orderMonth: '2026-12', workTypeChange: changes, anchors: [anchor] } });
  const event = c.staffEventsFor('a')[0];
  assert.equal(c.staffEventUndoError(event), '');
  assert.equal(c.staffEventsFor('tc')[0].id, event.id);
  state.employeeOrderHistory[1].order.reverse();
  assert.match(c.staffEventUndoError(c.staffEventsFor('a')[0]), /겹쳐/);
  state.employeeOrderHistory[1].order.reverse();
  c.cancelStaffEvent(c.staffEventsFor('tc')[0]);
  assert.deepEqual(routine(from), ['a', 'b', 'c', 'd']);
});

function overlappingLegacyFixture() {
  const f = fixture();
  const { state, emp } = f;
  const at = '2026-11-26T00:00:00Z', from = '2026-12-10', secondFrom = '2026-12-15';
  const first = [{empId:'a', from, workType:'TC', at}, {empId:'tc', from, workType:'NC', at}];
  const second = [{empId:'b', from:secondFrom, workType:'TC', at}];
  delete emp('new').onboarding;
  for (const {empId, ...change} of [...first, ...second]) emp(empId).workTypeChanges = [change];
  const firstAnchor = {id:'old_a', empId:'tc', startDate:from, startShift:'야', at, inheritFrom:'a'};
  const secondAnchor = {id:'old_b', empId:'new', startDate:secondFrom, startShift:'조', at, inheritFrom:'b'};
  state.rotationAnchors.push(firstAnchor, secondAnchor);
  state.employeeOrderHistory.push({month:'2026-12', order:['tc','new','c','d','a','dispatch','b']});
  state.auditLogs.push({id:'legacy_a', at, action:'직원 구성 편집', details:{from, orderMonth:'2026-12', workTypeChange:first, anchors:[firstAnchor]}},
    {id:'legacy_b', at, action:'직원 구성 편집', details:{from:secondFrom, orderMonth:'2026-12', workTypeChange:second, anchors:[secondAnchor]}});
  return f;
}

test('같은 달에 겹친 이전 인계는 관련 직원 순서만 복구하고 다른 인계와 과거 기록은 보존한다', () => {
  const { c, state, emp, type, routine } = overlappingLegacyFixture();
  state.scheduleSnapshots['2026-11-01::a'] = '보존';
  state.scheduleOverrides['2026-12-24::a'] = {shift:'수동',at:'2026-11-20'};
  const event = c.staffEventsFor('a')[0];
  assert.equal(event.legacy.ambiguous, true);
  assert.match(c.staffEventUndoError(event), /겹쳐/);
  const choices = c.legacyRepairOptions(event);
  assert.deepEqual(json(choices.current), ['tc','new','c','d','a','dispatch','b']);
  assert.deepEqual(json(choices.restored), ['a','new','c','d','tc','dispatch','b']);
  assert.equal(choices.suggestion, 'restore');
  const repaired = c.prepareLegacyRepair(event, 'restore');
  assert.equal(c.staffEventUndoError(repaired), '');
  assert.ok(c.cancelStaffEvent(repaired));
  assert.equal(type('a','2026-12-20'), 'NC');
  assert.equal(type('tc','2026-12-20'), 'TC');
  assert.equal(type('b','2026-12-20'), 'TC');
  assert.equal(state.rotationAnchors.length, 1);
  assert.equal(state.rotationAnchors[0].id,'old_b');
  assert.deepEqual(routine('2026-12-20'), ['a','new','c','d']);
  assert.ok(state.employeeOrderHistory.some(e => e.month === '2026-12'), '기존 월별 기록을 지우지 않는다');
  assert.equal(state.scheduleSnapshots['2026-11-01::a'],'보존');
  assert.equal(state.scheduleOverrides['2026-12-24::a'].shift,'수동');
  assert.equal(c.staffEventsFor('a').length,0);
  assert.equal(c.staffEventsFor('b').length,1);
});

test('겹친 이전 인계 복구 후 새 날짜로 수정하면 같은 날짜의 새 인계 순서가 복구 순서 다음으로 적용된다', () => {
  const { c, state, plan, routine } = overlappingLegacyFixture();
  const event = c.prepareLegacyRepair(c.staffEventsFor('a')[0], 'restore');
  const p = c.withStaffEventRemoved(event, () => plan('a', 'TC', '2026-12-01', 'tc'));
  assert.equal(p.error, '');
  assert.ok(c.wtApply(p, event));
  assert.deepEqual(routine('2026-12-01'), ['tc','new','c','d']);
  assert.equal(state.rotationAnchors.some(a => a.id === 'old_b'), true);
  assert.equal(state.staffHandoverEvents[0].from,'2026-12-01');
});

test('현재 순서를 선택하면 겹친 월별 이력과 일치하지 않는 로테이션은 수정하지 않는다', () => {
  const { c, state, type } = overlappingLegacyFixture();
  state.rotationAnchors[0] = {...state.rotationAnchors[0], startShift:'O'};
  const before = json(state.employeeOrderHistory);
  const event = c.prepareLegacyRepair(c.staffEventsFor('a')[0], 'keep');
  assert.equal(c.staffEventUndoError(event), '');
  assert.ok(c.cancelStaffEvent(event));
  assert.deepEqual(json(state.employeeOrderHistory), before);
  assert.equal(state.rotationAnchors.find(a => a.id==='old_a').startShift,'O');
  assert.equal(type('a','2026-12-20'),'NC');
  assert.equal(type('b','2026-12-20'),'TC');
});

test('이미 시작된 인계는 수정/취소할 수 없다', () => {
  const { c, plan } = fixture();
  c.wtApply(plan('a', 'TC', '2026-11-27', 'tc'));
  assert.match(c.staffEventUndoError(c.staffEventsFor('a')[0]), /이미 시작/);
});

test('서버는 순서·인계 권한 및 연결 원자성, 미래 기록 취소, 과거 기록 불변성을 검증한다', () => {
  const { c, state, plan } = fixture();
  const baseline = json(state);
  const p = plan('new', 'NC', '2026-12-15', 'a', 'transfer');
  c.wtApply(p);
  // 서버 실제 날짜에 관계없이 유효한 미래 이벤트가 되도록 전체 연결 날짜를 이동한다.
  const linked = json(state);
  const event = linked.staffHandoverEvents[0];
  event.from = '2099-12-15';
  linked.rotationAnchors[0].startDate = event.from;
  linked.employeeOrderHistory.at(-1).from = event.from;
  linked.employees.find(e => e.id === 'a').endDate = '2099-12-14';
  linked.employees.find(e => e.id === 'new').soloDeployment.from = event.from;
  linked.employees.find(e => e.id === 'new').rotationRoleChanges[0].from = event.from;
  assert.doesNotThrow(() => validateSave(baseline, linked, true));
  assert.throws(() => validateSave(baseline, { ...baseline, employeeOrderHistory: linked.employeeOrderHistory }, false, 'a'), e => e.status === 403);
  assert.throws(() => validateSave(baseline, { ...baseline, staffHandoverEvents: linked.staffHandoverEvents }, false, 'a'), e => e.status === 403);
  assert.throws(() => validateSave(baseline, { ...linked, rotationAnchors: [] }, true), /연결/);
  assert.throws(() => validateSave(linked, { ...linked, staffHandoverEvents: [] }, true), /연결/);
  const disconnected = json(linked); delete disconnected.employees.find(e=>e.id==='new').rotationRoleChanges;
  assert.throws(() => validateSave(baseline, disconnected, true), /역할/);
  assert.doesNotThrow(() => validateSave(linked, baseline, true));
  const past = json(linked); past.staffHandoverEvents[0].from = '2000-01-01';
  assert.throws(() => validateSave(past, baseline, true), /이미 시작/);
});

test('직원 구성 날짜별 불러오기는 월 근무표와 독립적이며 인계 양쪽 UI가 연결되어 있다', () => {
  assert.match(html, /id="staffEffectiveDate"/);
  assert.match(html, /class="edit-month" data-for-view="cells"/);
  assert.match(html, /class="staff-date-controls" data-for-view="staff"/);
  assert.match(script, /loadScheduleEditMonthBtn[^\n]+renderScheduleEditor/);
  assert.match(script, /loadStaffDateBtn[^\n]+settingsEmployeeEditor\.load\(\$\('#staffEffectiveDate'\)\.value\)/);
  assert.match(script, /staffEffectiveDate[^\n]+addEventListener\('change'[^\n]+updateDateStatus/);
  assert.match(script, /staffEventControls\(staffEventsFor\(row\.id\)/);
  assert.match(script, /staffNeedsOnboarding\(row, viewDate\)/);
  assert.match(script, /openWorkTypeDialog\(empId, \{ onboarding: true, from: startDate, partnerId: ref \}\)/);
  assert.match(script, /event\.legacy\?\.ambiguous\) openLegacyRepairDialog/);
});

test('교대 예정이 취소되어 상일근(TC)으로 돌아오면 그때 신청한 비번 보장은 적용되지 않는다', () => {
  const { c, state, date, plan } = fixture();
  assert.ok(c.wtApply(plan('tc', 'NC', '2027-01-05', 'a')));
  const protects = ['2027-01-28', '2027-02-13'].map((day, i) => ({ id: 'p' + i, empId: 'tc', date: day, status: 'approved' }));
  state.protects.push(...protects);
  const before = json(state.protects);
  for (const p of protects) assert.equal(c.isProtectedOn('tc', date(p.date)), true, p.date);

  assert.ok(c.cancelStaffEvent(c.staffEventsFor('tc')[0]));
  for (const p of protects) assert.equal(c.isProtectedOn('tc', date(p.date)), false, p.date);
  // 신청 기록은 이력이므로 고치거나 지우지 않는다.
  assert.deepEqual(json(state.protects), before);
});
test('비번 보장은 그 날짜의 근무 형태로 판단해 TC 전환 전 교대 기간의 보장은 유지된다', () => {
  const { c, state, date, plan } = fixture();
  assert.ok(c.wtApply(plan('a', 'TC', '2027-01-05', 'tc')));
  state.protects.push({ id: 'p1', empId: 'a', date: '2027-01-04', status: 'approved' }, { id: 'p2', empId: 'a', date: '2027-01-09', status: 'approved' });
  assert.equal(c.isProtectedOn('a', date('2027-01-04')), true);
  assert.equal(c.isProtectedOn('a', date('2027-01-09')), false);
  assert.equal(c.isProtectionApplicable('deleted', date('2027-01-09')), true);
});
test('상일근·파견사원은 휴일 O 칸에 비번 보장을 신청할 수 없고 교대근무자는 신청할 수 있다', () => {
  const { c, date } = fixture();
  assert.match(c.protectionRequestError('tc', date('2026-12-05')), /교대근무/);
  assert.match(c.protectionRequestError('dispatch', date('2026-12-05')), /교대근무/);
  const off = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].find(day => c.effectiveShift('a', date(day)) === 'O');
  assert.equal(c.protectionRequestError('a', date(off)), '');
});

test('비번 보장 취소 버튼은 대기 중이거나 오늘 이후 확정된 보장에만 나온다', () => {
  const { c } = fixture(); // 오늘 = 2026-11-27
  assert.equal(c.protectCancellable({ status: 'pending', date: '2026-11-01' }), true);
  assert.equal(c.protectCancellable({ status: 'approved', date: '2026-11-27' }), true);
  assert.equal(c.protectCancellable({ status: 'approved', date: '2026-11-26' }), false);
  for (const status of ['rejected', 'cancelled']) assert.equal(c.protectCancellable({ status, date: '2026-12-10' }), false);
});

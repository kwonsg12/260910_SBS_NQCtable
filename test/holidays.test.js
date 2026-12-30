// 서버 휴일 동기화(holidays.js)와 기본 휴일표. 실제 인터넷에는 접속하지 않는다(fetch 를 흉내 낸다).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createHolidaySync } = require('../holidays');
const { createSchedule, applicationDeadline, setHolidayMap } = require('../schedule-mail-grid');

function memoryDb(t) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1)');
  t.after(() => { db.close(); setHolidayMap({}); });
  return db;
}
const state = { settings: { lockDay: 25, holidayApiUrl: 'https://holiday.example/api/' }, employees: [] };
const reply = body => ({ ok: true, json: async () => body });

test('휴일 API 를 받아 저장하고, 서버 근무 계산·신청 기준일에 대체공휴일까지 반영한다', async t => {
  const db = memoryDb(t);
  const urls = [];
  // 2027-01-25(월)을 가짜 대체공휴일로 준다 → 2월 근무표 기준일이 1-22(금) 12:00 으로 당겨져야 한다.
  const fetchImpl = async url => {
    urls.push(url);
    const year = url.match(/\/(\d{4})\/KR$/)[1];
    return reply(year === '2027' ? [{ date: '2027-01-25', localName: '대체공휴일' }, { date: '2027-09-15', localName: '추석' }] : [{ date: `${year}-01-01`, localName: '새해' }]);
  };
  const sync = createHolidaySync({ db, getState: () => ({ state }), fetchImpl, clock: () => new Date('2026-12-30T03:00:00Z') });
  assert.equal(applicationDeadline(state, 2027, 1).date, '2027-01-25', '동기화 전에는 기본 휴일표만 본다');
  assert.equal(await sync.sync(), true);
  assert.deepEqual(urls, ['https://holiday.example/api/2025/KR', 'https://holiday.example/api/2026/KR', 'https://holiday.example/api/2027/KR']);
  assert.equal(sync.get().map['2027-01-25'], '대체공휴일');
  assert.equal(applicationDeadline(state, 2027, 1).date, '2027-01-22');
  assert.equal(new Date(applicationDeadline(state, 2027, 1).at).toISOString(), '2027-01-22T03:00:00.000Z');

  // 다시 켜면(새 sync) 인터넷이 안 돼도 저장해 둔 목록을 쓴다.
  setHolidayMap({});
  const offline = createHolidaySync({ db, getState: () => ({ state }), fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(offline.get().map['2027-01-25'], '대체공휴일');
  assert.equal(applicationDeadline(state, 2027, 1).date, '2027-01-22');
  assert.equal(await offline.sync(), false, '받지 못하면 저장된 목록을 그대로 둔다');
  assert.equal(offline.get().map['2027-01-25'], '대체공휴일');
});

test('일부 해만 받아지면 그 해만 바꾸고, 이상한 값은 버린다', async t => {
  const db = memoryDb(t);
  let round = 0;
  const fetchImpl = async url => {
    const year = url.match(/\/(\d{4})\/KR$/)[1];
    if (round === 0) return reply([{ date: `${year}-03-03`, localName: '옛 값' }]);
    if (year === '2026') return reply([{ date: '2026-05-05', localName: '어린이날' }, { date: 'bad', localName: 'x' }, { date: '2027-01-01', localName: '다른 해' }]);
    return { ok: false };
  };
  const sync = createHolidaySync({ db, getState: () => ({ state }), fetchImpl, clock: () => new Date('2026-12-30T03:00:00Z') });
  await sync.sync();
  round = 1;
  await sync.sync();
  const { map } = sync.get();
  assert.equal(map['2025-03-03'], '옛 값', '못 받은 해는 예전 값을 유지');
  assert.equal(map['2026-03-03'], undefined, '받은 해는 새 목록으로 교체');
  assert.equal(map['2026-05-05'], '어린이날');
  assert.equal(map.bad, undefined);
  assert.equal(map['2027-01-01'], undefined, '요청한 해가 아닌 날짜는 버린다');
});

test('기본 휴일표: 설·추석·부처님오신날 날짜가 맞고, 노동절·제헌절은 2026년부터, 회사 휴일(9/3·11/14)은 해마다 휴일이다', () => {
  setHolidayMap({});
  const tc = { id: 'tc', name: '상일근', workType: 'TC', startDate: '2025-01-01' };
  const schedule = createSchedule({ employees: [tc], settings: {} }, '2026-12-30');
  const shift = date => schedule.shift('tc', date);
  for (const date of ['2027-09-14', '2027-09-15', '2027-09-16', '2027-05-13', '2027-02-09', '2028-01-27', '2026-05-01', '2027-07-19', '2028-07-17',
    '2027-09-03', '2028-11-14', '2031-09-03'])
    assert.equal(shift(date), 'O', date + ' 은 휴일');
  for (const date of ['2027-10-18', '2028-02-24', '2025-05-01', '2025-07-17'])
    assert.equal(shift(date), '일', date + ' 은 평일(예전 표의 틀린 날짜·2026년 전의 노동절/제헌절)');
});

// 서버 휴일 동기화 (2026-12-30 사용자 요청)
//
// 화면과 같은 휴일 API(설정의 holidayApiUrl, 기본 date.nager.at)에서 작년·올해·내년 한국 공휴일을 받아
// SQLite(kv_store 의 'holiday_map')에 저장하고, 서버의 근무 계산(schedule-mail-grid.js — 메일 근무표,
// 신청 기준일, 수시 엑셀 백업)에 넣는다. 대체공휴일·선거일처럼 코드의 기본 휴일표에 없는 날도 이걸로 안다.
//
// · 서버 시작 때 저장해 둔 목록을 먼저 쓰고, 바로 한 번 받아 온 뒤 holidaySyncHours(기본 24시간)마다 다시 받는다.
// · 받아 오지 못하면(인터넷 끊김 등) 마지막으로 저장한 목록과 기본 휴일표(schedule-core.js)로 계속 계산한다.
// · 화면은 /api/holidays 로 이 목록을 받아 쓴다. 인터넷이 막힌 사내 PC 도 서버와 같은 휴일을 보게 된다.

const { setHolidayMap } = require('./schedule-mail-grid');

const KEY = 'holiday_map';
const DEFAULT_URL = 'https://date.nager.at/api/v3/PublicHolidays';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function cleanMap(raw) {
  const map = {};
  for (const [date, name] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    if (DATE.test(date) && typeof name === 'string' && name.trim()) map[date] = name.trim().slice(0, 50);
  }
  return map;
}

function apiUrl(state) {
  const url = String(state?.settings?.holidayApiUrl || DEFAULT_URL).trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(url) ? url : DEFAULT_URL;
}

function createHolidaySync({ db, getState, fetchImpl = globalThis.fetch, clock = () => new Date(), timeoutMs = 10000 }) {
  let map = {};
  let fetchedAt = null;
  const read = () => {
    const row = db.prepare('SELECT value FROM kv_store WHERE key = ?').get(KEY);
    if (!row) return;
    try {
      const saved = JSON.parse(row.value);
      map = cleanMap(saved.map);
      fetchedAt = saved.fetchedAt || null;
    } catch { /* 깨진 값은 무시하고 다음 동기화 때 새로 쓴다 */ }
  };
  const write = () => {
    const value = JSON.stringify({ map, fetchedAt });
    const now = clock().toISOString();
    db.prepare(`INSERT INTO kv_store (key, value, updated_at, revision) VALUES (?, ?, ?, 1)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(KEY, value, now);
  };

  read();
  setHolidayMap(map);

  // 작년·올해·내년을 받는다. 한 해라도 받으면 그 해 목록을 새 값으로 바꾼다(예전 해의 값은 남겨 둔다).
  async function sync() {
    const year = Number(new Date(clock().getTime() + 9 * 3600000).toISOString().slice(0, 4));
    const base = apiUrl(getState()?.state);
    const next = { ...map };
    let loaded = 0;
    for (const y of [year - 1, year, year + 1]) {
      try {
        const res = await fetchImpl(`${base}/${y}/KR`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) continue;
        const list = await res.json();
        if (!Array.isArray(list)) continue;
        const items = list.filter(item => DATE.test(item?.date) && item.date.startsWith(y + '-'));
        if (!items.length) continue;
        for (const date of Object.keys(next)) if (date.startsWith(y + '-')) delete next[date];
        for (const item of items) next[item.date] = String(item.localName || item.name || '공휴일').trim().slice(0, 50);
        loaded++;
      } catch { /* 이 해는 건너뛰고 저장된 값을 쓴다 */ }
    }
    if (!loaded) {
      console.warn('[휴일] 휴일 API 를 받아 오지 못해 저장된 목록과 기본 휴일표로 계산합니다.');
      return false;
    }
    map = cleanMap(next);
    fetchedAt = clock().toISOString();
    write();
    setHolidayMap(map);
    console.log(`[휴일] 휴일 API 동기화 — ${Object.keys(map).length}일`);
    return true;
  }

  return {
    sync,
    get: () => ({ map: { ...map }, fetchedAt }),
    // onSynced: 새 목록을 받은 뒤 호출(메일·수시 엑셀 백업을 새 휴일로 다시 계산하게 한다).
    start(onSynced = () => {}) {
      // .env 의 HOLIDAY_SYNC=false 면 받아 오지 않고 저장된 목록·기본 휴일표만 쓴다(테스트·인터넷 없는 PC).
      if (process.env.HOLIDAY_SYNC === 'false') return;
      const run = () => sync().then(ok => { if (ok) onSynced(); }).catch(() => {});
      run();
      const hours = Math.min(168, Math.max(1, Number(getState()?.state?.settings?.holidaySyncHours) || 24));
      setInterval(run, hours * 3600000).unref?.();
    }
  };
}

module.exports = { createHolidaySync, cleanMap };

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 브라우저와 동일한 계산 파일을 별도의 상태 컨텍스트에서 실행한다.
const core = fs.readFileSync(path.join(__dirname, 'schedule-core.js'), 'utf8');
const calculation = new vm.Script(core + `
  function getToday() { return new Date(today + 'T00:00:00'); }
  function isPastDate(date) { return fmt(date) < today; }
  function shiftOn(id, ymd) { return effectiveShift(id, new Date(ymd + 'T00:00:00')); }
  function monthRows(year, monthIndex) {
    const dates = Array.from({length: new Date(year, monthIndex + 1, 0).getDate()}, (_, i) => new Date(year, monthIndex, i + 1));
    const rows = scheduleGroups(getActiveStaff(year, monthIndex), year, monthIndex).flatMap(group => group.staff.map(emp => ({
      id: emp.id, name: emp.name, type: emp.scheduleType,
      cells: dates.map((date, index) => {
        if (!emp.scheduleDays.includes(date.getDate())) return { shift: '', kind: '' };
        const shift = effectiveShift(emp.id, date) || '';
        const range = getScheduleRange(emp.id, date);
        let span = 1;
        while (range && index + span < dates.length && emp.scheduleDays.includes(index + span + 1) && fmt(dates[index + span]) <= range.endDate) span++;
        return { shift, kind: shiftKind(emp.id, date, shift), span, protected: isProtectedOn(emp.id, date) };
      })
    })));
    const days = dates.map(date => {
      const info = getHolidayInfo(date);
      return { day: date.getDate(), weekday: date.getDay(), holiday: !!info, label: info ? shortHolidayName(info.name) : ['일','월','화','수','목','금','토'][date.getDay()] };
    });
    return { rows, days, holidays: days.map(day => day.holiday) };
  }
`, { filename: 'schedule-core.js' });
// 휴일 API 목록(holidays.js 가 받아서 넣는다). 화면의 stateHolidayMap 과 같은 역할이다.
let holidayMap = {};
function setHolidayMap(map) { holidayMap = { ...(map || {}) }; }
function createSchedule(state, today, tcHolidayPolicyFrom = today) {
  const normalized = { ...state, requests: state.requests || [], protects: state.protects || [], scheduleRanges: state.scheduleRanges || [],
    scheduleOverrides: state.scheduleOverrides || {}, scheduleSnapshots: state.scheduleSnapshots || {} };
  const context = vm.createContext({ STATE: normalized, EMPLOYEES: normalized.employees || [], today,
    tcHolidayPolicyFrom, stateHolidayMap: { ...holidayMap } });
  calculation.runInContext(context);
  return {
    monthRows: (year, monthIndex) => context.monthRows(year, monthIndex),
    shift: (id, ymd) => context.shiftOn(id, ymd),
    // 신청 기준일 { date: 'YYYY-MM-DD', at: ms } — 화면 lockMomentFor 와 같은 규칙(schedule-core.js).
    deadline: (year, monthIndex) => ({ ...context.applicationDeadline(year, monthIndex, Number(normalized.settings?.lockDay) || 25) }),
    // 엑셀 양식 데이터 — 화면 [엑셀] 버튼과 같은 값(schedule-core.js excelPayload).
    excelPayload: (year, monthIndex, options) => JSON.parse(JSON.stringify(context.excelPayload(year, monthIndex, options).payload))
  };
}
// 근무표 달(year, monthIndex)의 신청 기준일. 기본 휴일표 + 휴일 API 목록(holidays.js)으로 계산해 화면과 같다.
// 서버가 API 를 아직 못 받았으면 화면 기준일이 더 이를 수는 있어도 늦지는 않다(서버 검증이 화면보다 엄격해지지 않는다).
function applicationDeadline(state, year, monthIndex) {
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  return createSchedule(state || {}, today).deadline(year, monthIndex);
}
module.exports = { createSchedule, applicationDeadline, setHolidayMap };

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
function createSchedule(state, today, tcHolidayPolicyFrom = today) {
  const normalized = { ...state, requests: state.requests || [], protects: state.protects || [], scheduleRanges: state.scheduleRanges || [],
    scheduleOverrides: state.scheduleOverrides || {}, scheduleSnapshots: state.scheduleSnapshots || {} };
  const context = vm.createContext({ STATE: normalized, EMPLOYEES: normalized.employees || [], today,
    tcHolidayPolicyFrom, stateHolidayMap: {} });
  calculation.runInContext(context);
  return {
    monthRows: (year, monthIndex) => context.monthRows(year, monthIndex),
    shift: (id, ymd) => context.shiftOn(id, ymd)
  };
}
module.exports = { createSchedule };

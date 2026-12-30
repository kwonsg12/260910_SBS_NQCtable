// 브라우저와 서버 메일에서 공유하는 근무 계산.
// STATE, EMPLOYEES, stateHolidayMap, tcHolidayPolicyFrom, getToday, isPastDate는 호출 환경이 제공한다.
  const ROUTINE_HEADCOUNT = 4;

  const WORK_TYPES = ['NC', 'TC', 'dispatch'];

  const DEFAULT_DAY_WORKER_NAME = '이주형';

  const CYCLE = ['일','야','조','O'];

  const ANCHOR = new Date(2026,7,1);

  const FIXED_PUBLIC_HOLIDAYS = {
    '01-01':'신정', '03-01':'삼일절', '05-05':'어린이날', '06-06':'현충일',
    '08-15':'광복절', '10-03':'개천절', '10-09':'한글날', '12-25':'기독탄신일'
  };
  // 2026년부터 공휴일로 쉬는 날(2026-12-30 사용자 결정: 노동절·제헌절도 휴일). 그 전 해에는 적용하지 않는다.
  const FIXED_PUBLIC_HOLIDAYS_SINCE = {
    '05-01': { name: '노동절', from: 2026 }, '07-17': { name: '제헌절', from: 2026 }
  };

  // 회사 휴일: 해마다 같은 날(2026-12-30 사용자 결정). 휴일 API 에는 없으므로 여기서만 정한다. 키는 'MM-DD'.
  const COMPANY_HOLIDAYS = {
    '09-03':'방송의 날',
    '11-14':'창사기념일'
  };

  // 날짜가 해마다 바뀌는 휴일: 설·추석·부처님오신날, 대체공휴일, 선거일·임시공휴일.
  // 휴일 API(date.nager.at)의 2025~2028년 값과 같다(2026-12-30 갱신 — 예전 표는 음력 날짜가 틀려 있었다).
  // 서버·화면 모두 휴일 API 를 받아 더하므로(holidays.js), 이 표는 API 를 못 받을 때의 대비용이다.
  // API 가 주말과 겹친 날은 빼고 실제 쉬는 평일(대체공휴일)을 주므로 여기도 그대로 둔다.
  const LUNAR_HOLIDAYS = {
    '2025-01-27':'임시공휴일', '2025-01-28':'설날', '2025-01-29':'설날', '2025-01-30':'설날', '2025-03-03':'3·1절 대체공휴일',
    '2025-05-06':'부처님오신날 대체공휴일', '2025-06-03':'대통령 선거일', '2025-10-06':'추석', '2025-10-07':'추석', '2025-10-08':'추석 대체공휴일',
    '2026-02-16':'설날', '2026-02-17':'설날', '2026-02-18':'설날', '2026-03-02':'3·1절 대체공휴일',
    '2026-05-25':'부처님오신날 대체공휴일', '2026-06-03':'지방 선거일', '2026-08-17':'광복절 대체공휴일',
    '2026-09-24':'추석', '2026-09-25':'추석', '2026-09-26':'추석', '2026-10-05':'개천절 대체공휴일',
    '2027-02-06':'설날', '2027-02-08':'설날', '2027-02-09':'설날 대체공휴일', '2027-05-03':'노동절 대체공휴일',
    '2027-05-13':'부처님오신날', '2027-07-19':'제헌절 대체공휴일', '2027-08-16':'광복절 대체공휴일',
    '2027-09-14':'추석', '2027-09-15':'추석', '2027-09-16':'추석', '2027-10-04':'개천절 대체공휴일',
    '2027-10-11':'한글날 대체공휴일', '2027-12-27':'성탄절 대체공휴일',
    '2028-01-26':'설날', '2028-01-27':'설날', '2028-01-28':'설날', '2028-04-12':'국회의원 선거일',
    '2028-05-02':'부처님오신날', '2028-10-02':'추석', '2028-10-04':'추석', '2028-10-05':'추석'
  };

  function fmt(date){
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function stripTime(d){ return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

  function dateInRange(dateValue, startDate, endDate){
    return dateValue >= startDate && dateValue <= endDate;
  }

  function dayIndex(date){
    return Math.round((stripTime(date) - ANCHOR) / 86400000);
  }

  // 근무 형태 바꾸기(2026-11-27): 사람마다 "언제부터 무엇으로" 기록을 둔다.
  //   employee.workType        — 처음(바꾸기 전) 근무 형태
  //   employee.workTypeChanges — [{ from: 'YYYY-MM-DD', workType: 'NC'|'TC', at }]
  // 그 날의 근무 형태는 from 이 그 날 이전인 마지막 기록이다. 지난 달은 그대로 남는다.
  function workTypeChangesOf(emp){
    return (Array.isArray(emp?.workTypeChanges) ? emp.workTypeChanges : [])
      .filter(change => change && /^\d{4}-\d{2}-\d{2}$/.test(change.from) && WORK_TYPES.includes(change.workType))
      .slice().sort((a, b) => a.from !== b.from ? (a.from < b.from ? -1 : 1) : (String(a.at) < String(b.at) ? -1 : 1));
  }

  function activeWorkTypeChange(emp, date){
    const key = typeof date === 'string' ? date : fmt(date);
    let hit = null;
    for (const change of workTypeChangesOf(emp)) if (change.from <= key) hit = change;
    return hit;
  }

  function workTypeAt(emp, date){
    if (!emp) return undefined;
    const change = activeWorkTypeChange(emp, date);
    return change ? change.workType : emp.workType;
  }

  // 직원 편집의 [근무 형태](workType)를 따른다. 근무 형태를 정한 적 없는 예전 데이터는 이름으로 판별한다.
  function isDispatchedDayWorker(employee){
    if (!employee) return false;
    if (WORK_TYPES.includes(employee.workType)) return employee.workType === 'dispatch';
    return dispatchedNameKey(employee.name) === dayWorkerName();
  }

  // 이름으로 판별하므로 앞뒤 공백·연속 공백 차이는 무시한다.
  function dispatchedNameKey(name){
    return String(name || '').trim().replace(/\s+/g, ' ');
  }

  // 지금 일근 묶음(파견사원) 이름. 설정이 비었거나 예전 기본값(서예찬)이면 현재 사원(이주형)으로 본다.
  function dayWorkerName(){
    const name = dispatchedNameKey(STATE?.settings?.dayWorkerName);
    return !name || name === '서예찬' ? DEFAULT_DAY_WORKER_NAME : name;
  }

  // 추가 교대 자리는 재직·표 순서와 별개인 날짜별 역할이다. 나중에 기존 NC 자리를
  // 정식으로 이어받을 때까지는 공백이 생겨도 자동대근에 편입하지 않는다.
  function rotationRoleAt(emp, date){
    const key = typeof date === 'string' ? date : fmt(date);
    let latest = null;
    for (const change of emp?.rotationRoleChanges || []) {
      if (change?.from <= key && (!latest || change.from >= latest.from)) latest = change;
    }
    return latest?.role || null;
  }

  // 날짜별 인계 순서(표시 전용 정렬 제외)에서 자동대근 자리를 판단한다.
  function isRoutineWorker(emp, date){
    if (!emp) return false;
    const ref = (date instanceof Date && !Number.isNaN(date.getTime())) ? date : getToday();
    // NC 교대근무 중 위에서부터 4명만 자동대근 대상이다. TC 상일근·파견사원은 순서상 위에 있어도 세지 않는다.
    // (근무 형태를 정한 적 없는 예전 데이터는 NC 후보로 본다 — 예전처럼 순서로 정해진다.)
    // 그 날 근무 중인 사람만 센다(달 중간에 들어오거나 나가는 사람이 그 전·후 날짜에 끼지 않게).
    const key = fmt(ref);
    const top = getActiveStaff(ref.getFullYear(), ref.getMonth(), ref, false)
      .filter(e => (e.startDate || '2026-01-01') <= key && (!e.endDate || e.endDate >= key))
      .filter(e => !isDispatchedDayWorker(e) && (workTypeAt(e, ref) || 'NC') === 'NC' && rotationRoleAt(e, key) !== 'extra'
        && (!e.onboarding || (e.onboardingFrom && key < e.onboardingFrom) || (e.soloDeployment?.from && e.soloDeployment.from <= key))).slice(0, ROUTINE_HEADCOUNT);
    return top.some(e => e.id === emp.id);
  }

  // 그 달의 근무 형태: 'NC'(교대) · 'TC'(상일근) · 'dispatch'(파견사원).
  // 근무 형태를 정한 적 없는 예전 데이터는 예전처럼 순서로 정한다(교대 4명 = NC, 그 밖 = TC).
  function workTypeOf(employee, date){
    if (!employee) return '';
    const typeAt = workTypeAt(employee, date || getToday());
    if (WORK_TYPES.includes(typeAt)) return typeAt;
    if (isDispatchedDayWorker(employee)) return 'dispatch';
    return isRoutineWorker(employee, date) ? 'NC' : 'TC';
  }

  // 해당 연/월에 적용되는 직원 표시 순서를 찾는다. 그 달 이하 월 중 가장 최근에 등록된
  // 이력을 쓴다 — 즉 한 번 특정 월에 순서를 적용하면 다음 이력이 등록되기 전까지 계속 유지된다.
  // 이전 월별 기록은 해당 월 1일로 해석한다. 인계는 순서를 통째로 복사하지 않고
  // 두 자리의 이동만 기록해 별개 인계의 수정/취소가 서로의 순서를 되돌리지 않게 한다.
  function staffOrderDate(entry){ return entry?.from || (entry?.month ? `${entry.month}-01` : ''); }

  function getOrderedEmployeeIds(year, monthIndex, date = null, display = true){
    const target = date ? (typeof date === 'string' ? date : fmt(date)) : fmt(new Date(year, monthIndex, 1));
    const history = (STATE.employeeOrderHistory || []).filter(entry => staffOrderDate(entry) && staffOrderDate(entry) <= target && (display || !entry.displayOnly))
      // 같은 날의 날짜 이력은 등록 순서대로 적용한다. 이전 월별 기준은 날짜 이력보다 먼저 적용한다.
      .slice().sort((a, b) => staffOrderDate(a).localeCompare(staffOrderDate(b)) || Number(!!a.from) - Number(!!b.from));
    let order = null;
    for (const entry of history) {
      if (Array.isArray(entry.order)) order = [...new Set(entry.order)];
      else if (entry.move) {
        if (!order) order = EMPLOYEES.map(e => e.id);
        const { outgoing, incoming } = entry.move;
        if (!order.includes(incoming)) order.push(incoming);
        if (outgoing && !order.includes(outgoing)) order.push(outgoing);
        const a = order.indexOf(outgoing), b = order.indexOf(incoming);
        if (a >= 0 && b >= 0) [order[a], order[b]] = [order[b], order[a]];
        else if (b >= 0) { order.splice(b, 1); order.push(incoming); }
      }
    }
    return order;
  }

  // 월 근무표는 그 달 중 재직한 모든 행을 유지하고, 직원 설정/대근은 특정일만 조회한다.
  function getActiveStaff(year, monthIndex, date = null, display = true){
    const firstDateStr = date ? (typeof date === 'string' ? date : fmt(date)) : fmt(new Date(year, monthIndex, 1));
    const lastDateStr = date ? firstDateStr : fmt(new Date(year, monthIndex + 1, 0));
    const active = EMPLOYEES.filter(emp => (emp.startDate || '2026-01-01') <= lastDateStr && (!emp.endDate || emp.endDate >= firstDateStr));
    const order = getOrderedEmployeeIds(year, monthIndex, date, display);
    if (!order) return active;
    const rank = new Map(order.map((id, index) => [id, index]));
    return active.map((emp, index) => ({ emp, index }))
      .sort((a, b) => (rank.get(a.emp.id) ?? Infinity) - (rank.get(b.emp.id) ?? Infinity) || a.index - b.index)
      .map(entry => entry.emp);
  }

  function isEmployeeActiveOnDate(emp, date){
    if (!emp) return false;
    const dateValue = fmt(date);
    const start = emp.startDate || '2026-01-01';
    const end = emp.endDate || null;
    return dateValue >= start && (!end || dateValue <= end);
  }

  // 로테이션 시작점: "이 날짜부터 이 근무로 시작" 레코드. 해당 날짜 이후는 4일 주기로 자동 반복된다.
  // 같은 직원에 여러 개를 둘 수 있고, 해당 날짜 기준 가장 최근 것이 이긴다(같은 날짜면 나중에 등록한 것).
  function getRotationAnchorFor(empId, date){
    const dateValue = fmt(date);
    const candidates = (STATE.rotationAnchors || []).filter(anchor => anchor.empId === empId && anchor.startDate <= dateValue);
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
      return String(a.at) < String(b.at) ? -1 : 1;
    });
    return candidates[candidates.length - 1];
  }

  // 교대(일→야→조→O) 계산만. 로테이션 시작점이 있으면 그것을, 없으면 phase 를 따른다.
  function rotationShift(emp, date){
    const empId = emp.id;
    const anchor = getRotationAnchorFor(empId, date);
    if (anchor) {
      const startIdx = CYCLE.indexOf(anchor.startShift);
      if (startIdx >= 0) {
        const offset = Math.round((stripTime(date) - new Date(anchor.startDate + 'T00:00:00')) / 86400000);
        return CYCLE[((startIdx + offset) % 4 + 4) % 4];
      }
    }
    const idx = ((dayIndex(date) + (Number(emp.phase) || 0)) % 4 + 4) % 4;
    return CYCLE[idx];
  }

  function getHolidayInfo(date){
    const ymd = fmt(date);
    const monthDate = `${String(date.getMonth() + 1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    if (COMPANY_HOLIDAYS[monthDate]) return { name: COMPANY_HOLIDAYS[monthDate], type: 'company' };
    if (LUNAR_HOLIDAYS[ymd]) return { name: LUNAR_HOLIDAYS[ymd], type: 'legal' };
    if (FIXED_PUBLIC_HOLIDAYS[monthDate]) return { name: FIXED_PUBLIC_HOLIDAYS[monthDate], type: 'legal' };
    const since = FIXED_PUBLIC_HOLIDAYS_SINCE[monthDate];
    if (since && date.getFullYear() >= since.from) return { name: since.name, type: 'legal' };
    if (stateHolidayMap[ymd]) return { name: stateHolidayMap[ymd], type: 'legal' };
    return null;
  }

  // 적응기간(상일근) 동안은 토·일·공휴일을 쉬므로, holidayOff 가 켜진 채우기는 그 날을 O 로 넣는다.
  function isWeekendOrHoliday(date){
    const day = date.getDay();
    return day === 0 || day === 6 || !!getHolidayInfo(date);
  }

  // 신청 기준일(2026-12-30 사용자 결정): 근무표 달의 전달 lockDay일(기본 25일) 12:00(한국 시간).
  // 그날이 토·일·공휴일·회사 휴일이면 그 전 근무일 12:00 이다. 이 시각 전에 낸 휴가는 대근이 바로 확정되고,
  // 이후는 담당자 승인이 필요하다. 화면·서버 검증(security.js)·월간 메일이 모두 이 함수를 쓴다.
  // at 은 한국 시간 정오의 절대 시각(ms)이라 PC 시간대와 상관없다. date 는 'YYYY-MM-DD'.
  const DEADLINE_HOUR_KST = 12;
  function applicationDeadline(year, monthIndex, lockDay = 25){
    const lastDay = new Date(year, monthIndex, 0).getDate();
    const date = new Date(year, monthIndex - 1, Math.min(Math.max(Number(lockDay) || 25, 1), lastDay));
    while (isWeekendOrHoliday(date)) date.setDate(date.getDate() - 1);
    return { date: fmt(date), at: Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), DEADLINE_HOUR_KST - 9) };
  }

  function baseShift(empId, date){
    const emp = EMPLOYEES.find(e => e.id === empId);
    if (!emp) return '';
    // 일근 묶음(파견사원)은 교대 없이 평일 일근, 토·일·공휴일은 O.
    if (isDispatchedDayWorker(emp)) return isWeekendOrHoliday(stripTime(date)) ? 'O' : '일';
    // TC 상일근은 평일 일, 토·일·공휴일 O. 처음부터 TC 인 사람도, [근무 형태 바꾸기]로 TC 가 된 기간도 같다 (2026-11-27).
    if (workTypeAt(emp, date) === 'TC' || (!workTypeAt(emp, date) && !isRoutineWorker(emp, date))) return isWeekendOrHoliday(stripTime(date)) ? 'O' : '일';
    // 적응 근무는 기본 근무에만 적용: 휴가·대근·수동 덮어쓰기·과거 스냅샷이 우선한다.
    const key = fmt(date);
    if (emp.onboarding && (!emp.onboardingFrom || emp.onboardingFrom <= key) && (!emp.soloDeployment?.from || key < emp.soloDeployment.from)) {
      const period = (emp.adaptationPeriods || []).find(item => item.startDate <= key && key <= item.endDate);
      if (period) return bulkFillValueFor(period, date);
      return isWeekendOrHoliday(stripTime(date)) ? 'O' : '일';
    }
    return rotationShift(emp, date);
  }

  function shiftKey(empId, date){ return `${fmt(date)}::${empId}`; }

  function getScheduleRange(empId, date){
    const dateValue = fmt(date);
    return STATE.scheduleRanges.find(range => range.empId === empId && dateInRange(dateValue, range.startDate, range.endDate));
  }

  // 휴가/대근 체인에서 이 사람의 이 날짜 배정을 찾는다 (신청 시각도 같이 돌려준다)
  function findChainAssignment(empId, date){
    const key = fmt(date);
    for(const r of STATE.requests){
      if(r.status === 'cancelled') continue;
      for(const ov of r.chain){
        if(ov.date === key && ov.empId === empId) return { shift: ov.shift, at: r.submittedAt };
      }
    }
    return null;
  }

  function calculatedShift(empId, date){
    const assignment = findChainAssignment(empId, date);
    if (assignment) return assignment.shift;
    return baseShift(empId, date);
  }

  // TC 전환 전에 남은 일반 근무칸은 전환 이후 휴일 기본 근무(O)를 덮어쓰지 않는다.
  // 원래 기록은 지우지 않으므로 인계 취소·다음 근무 형태 변경 및 명시적 예외 입력은 독립적이다.
  function tcHolidayOverrideIgnored(emp, date, override){
    if (!emp || !override || !['일','야','조'].includes(override.shift) || fmt(date) < tcHolidayPolicyFrom || !isWeekendOrHoliday(date)) return false;
    const change = activeWorkTypeChange(emp, date);
    if (change?.workType !== 'TC') return false;
    const transitionAt = Date.parse(change.tcHolidayBeforeAt || change.at || '');
    const editedAt = Date.parse(override.at || '');
    return Number.isFinite(transitionAt) && (!Number.isFinite(editedAt) || editedAt <= transitionAt);
  }

  function getShiftForDate(empId, date){
    const key = shiftKey(empId, date);
    const range = getScheduleRange(empId, date);
    if (range) return range.value;
    const override = STATE.scheduleOverrides[key];
    if (override && !tcHolidayOverrideIgnored(EMPLOYEES.find(e => e.id === empId), date, override)) {
      // 수동으로 입력한 근무값과 휴가/대근 배정이 같은 칸에 겹칠 때는 "나중에 내린 결정"이 이긴다.
      // (수동 입력이 항상 이기면, 근무를 손으로 넣은 직원은 휴가를 내도 계속 근무로 표시된다)
      const assignment = findChainAssignment(empId, date);
      if (assignment && String(assignment.at) > String(override.at || '')) return assignment.shift;
      return override.shift;
    }
    if (isPastDate(date) && STATE.scheduleSnapshots[key] !== undefined) return STATE.scheduleSnapshots[key];
    return calculatedShift(empId, date);
  }

  function effectiveShift(empId, date){
    return getShiftForDate(empId, date);
  }

  function bulkFillValueFor(fill, date){
    if (fill.holidayOff && isWeekendOrHoliday(date)) return 'O';
    const offset = Math.round((stripTime(date) - new Date(fill.startDate + 'T00:00:00')) / 86400000);
    const idx = ((offset % fill.pattern.length) + fill.pattern.length) % fill.pattern.length;
    return fill.pattern[idx];
  }

  // 한 달에 근무 형태가 바뀐 직원은 NC/TC에 각각 한 줄을 만든다. 날짜마다 해당 줄에만 근무를 표시한다.
  // 같은 형태로 다시 돌아오는 경우에도 같은 줄을 쓰고, 각 줄의 마지막 근무일 표시 순서로 정렬한다.
  function scheduleGroups(staff, year, monthIndex){
    const groups = { NC: { label:'NC', staff:[], pdfIgnore:false }, TC: { label:'TC', staff:[], pdfIgnore:false }, dispatch: { label:'일근', staff:[], pdfIgnore:true } };
    const dates = Array.from({ length:new Date(year, monthIndex + 1, 0).getDate() }, (_, i) => new Date(year, monthIndex, i + 1));
    const ranks = new Map();
    const rank = row => {
      const day = row.scheduleDays.at(-1);
      if (!ranks.has(day)) {
        const order = [...(getOrderedEmployeeIds(year, monthIndex, dates[day - 1]) || [])];
        staff.forEach(emp => { if (!order.includes(emp.id)) order.push(emp.id); });
        ranks.set(day, new Map(order.map((id, i) => [id, i])));
      }
      return ranks.get(day).get(row.id) ?? Infinity;
    };
    for (const emp of staff) {
      const rows = {};
      for (const date of dates) {
        if (!isEmployeeActiveOnDate(emp, date)) continue;
        const type = workTypeOf(emp, date);
        if (!groups[type]) continue;
        if (!rows[type]) {
          rows[type] = { ...emp, scheduleType:type, scheduleDays:[] };
          groups[type].staff.push(rows[type]);
        }
        rows[type].scheduleDays.push(date.getDate());
      }
    }
    return Object.values(groups).filter(group => group.staff.length).map(group => {
      group.staff.sort((a, b) => rank(a) - rank(b) || a.scheduleDays[0] - b.scheduleDays[0]);
      return group;
    });
  }

  // 엑셀 양식에 넣을 한 달 근무. [엑셀] 버튼과 월 확정 요청 스냅샷이 함께 쓴다.
  // 확정이 승인되면 서버가 이 값으로 엑셀을 만들어 서버 PC의 backups/monthly 에 보관한다(backup.js).
  // 칸 색 종류(엑셀·PDF 공통): 휴가 노랑, 대일·대근(야/조) 초록, 경조휴가 같은 수동 입력 회색.
  function shiftKind(empId, date, sh){
    if (sh === '휴가') return 'leave';
    if (sh === '대일' || sh === '대근') return 'sub';
    if ((sh === '야' || sh === '조') && isSubstituteShift(empId, date)) return 'sub';
    return !sh || isStandardShift(sh) ? '' : 'custom';
  }

  // 엑셀 양식(excel-export.js)에 넣을 한 달 근무. [엑셀] 버튼·월 확정 스냅샷(화면)과
  // 수시 엑셀 백업(서버 backup.js)이 같은 데이터를 쓰도록 여기 둔다. includeDayWorkers=false 이면 일근 줄을 뺀다(PDF).
  function excelPayload(year, monthIndex, { includeDayWorkers = true, approvalNames = [] } = {}){
    const groups = { NC: [], TC: [], dispatch: [] };
    scheduleGroups(getActiveStaff(year, monthIndex), year, monthIndex).forEach(group => { groups[group.pdfIgnore ? 'dispatch' : group.label] = group.staff; });
    if (groups.NC.length > 20) throw new Error('NC 교대근무 인원이 너무 많습니다(최대 20명). 직원 구성을 확인해 주세요.');
    const dates = Array.from({length:new Date(year, monthIndex + 1, 0).getDate()}, (_, i) => new Date(year, monthIndex, i + 1));
    const row = emp => {
      const shifts = [], kinds = [], spans = [];
      dates.forEach((date, i) => {
        if (!emp.scheduleDays.includes(date.getDate())) { shifts.push(''); kinds.push(''); return; }
        const sh = effectiveShift(emp.id, date) || '';
        const kind = shiftKind(emp.id, date, sh);
        shifts.push(sh); kinds.push(kind);
        // 범위 병합(경조휴가 등)은 엑셀에서도 한 칸으로 합친다.
        const range = getScheduleRange(emp.id, date);
        if (!range) return;
        const last = spans[spans.length - 1];
        if (last && last.range === range && last.end === i) last.end = i + 1;
        else spans.push({ range, start: i + 1, end: i + 1, label: sh, kind: kind || 'custom' });
      });
      return { name: emp.name, shifts, kinds, spans: spans.map(({ range, ...span }) => span) };
    };
    return {
      payload: {year, month:monthIndex + 1, holidays:dates.map(date => !!getHolidayInfo(date)),
        staff:groups.NC.map(row), tcStaff:groups.TC.map(row), dayStaff:includeDayWorkers ? groups.dispatch.map(row) : [],
        approvalNames:approvalNames.slice(0, 2).map(name => String(name || ''))},
      excluded: includeDayWorkers ? 0 : groups.dispatch.length
    };
  }

  function isSubstituteShift(empId, date){
    const key = fmt(date);
    for(const r of STATE.requests){
      if(r.status === 'cancelled') continue;
      const match = r.chain.some(ov => ov.date === key && ov.empId === empId && (ov.label.includes('대근') || ov.label.includes('대일')));
      if(match) return true;
    }
    return false;
  }

  function isStandardShift(value){
    return ['일', '야', '조', 'O', '휴가', '대일', '대근'].includes(value);
  }

  // 그 날 비번 보장이 걸려 있는가. 보장의 목적 자체가 "이 날은 대근 못 선다"를 미리 못 박는 것이라
  // 승인(approved)뿐 아니라 승인 대기(pending)도 대근 후보에서 제외한다. 반려/취소된 건은 제외 대상이 아니다.
  function isActiveProtection(protection){
    return protection.status !== 'rejected' && protection.status !== 'cancelled';
  }
  // 비번 보장은 교대근무(NC)에만 뜻이 있다. 상일근(TC)·파견사원은 대근에 배정되지 않는다.
  // 교대 예정일 때 신청해 둔 보장은 인계 취소·TC 전환 뒤에도 기록으로 남으므로, 그 날짜의 근무 형태로 적용 여부를 판단한다.
  function isProtectionApplicable(empId, date){
    const employee = EMPLOYEES.find(e => e.id === empId);
    // 완전 삭제된 직원은 근무 형태를 알 수 없으므로 지난 기록을 그대로 보여 준다.
    return !employee || workTypeOf(employee, date) === 'NC';
  }
  function isProtectedOn(empId, date){
    const value = fmt(date);
    return STATE.protects.some(p => p.empId === empId && p.date === value && isActiveProtection(p)) && isProtectionApplicable(empId, date);
  }

  // 요일 줄 칸이 좁아서 긴 휴일 이름은 줄여 쓴다(마우스를 올리면 원래 이름이 보인다).
  // 이름은 기본 목록과 휴일 API(localName) 두 곳에서 오므로 띄어쓰기를 빼고 맞춘다.
  const HOLIDAY_SHORT_NAMES = { '기독탄신일': '성탄절', '크리스마스': '성탄절', '부처님오신날': '석탄일', '석가탄신일': '석탄일', '임시공휴일': '임시휴일' };
  function shortHolidayName(name){
    const key = String(name || '').replace(/\s+/g, '');
    if (HOLIDAY_SHORT_NAMES[key]) return HOLIDAY_SHORT_NAMES[key];
    if (key.includes('대체')) return '대체휴일';
    if (key.includes('선거')) return '선거일';
    return key;
  }

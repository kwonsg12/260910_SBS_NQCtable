const { createSchedule, applicationDeadline } = require('./schedule-mail-grid');
const { sendMail, isMailConfigured, getBaseUrl, adminEmails } = require('./notifier');
const { employeeName } = require('./employeeNames');

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
// index.html의 table.grid와 같은 격자 색. 메일은 가로 폭을 줄여 한 달 전체를 표시한다. 메일에서는 CSS 변수와 가상 요소 대신 인라인 스타일로 표시한다.
const WEB = {
  text: '#24190f', muted: '#5e4e44', faint: '#76655a', frame: '#d9c8b6', rule: '#efe6dc',
  head: '#faf5ef', weekend: '#eef3fc', accent: '#a5603d', accentText: '#86492b', accentSoft: '#f8e9de',
  leave: '#fcefa8', leaveText: '#6b5300', sub: '#d3efc2', subText: '#2c5e14', custom: '#e3e3e3',
  blue: '#2b58a3', red: '#be4358', green: '#2e7d5e', greenBg: '#ddf3e8',
  amber: '#866400', amberBg: '#fcf1c7'
};
const MAIL_WIDTH = 890;
const GROUP_WIDTH = 38;
const NAME_WIDTH = 76;
const font = "'Inter','Noto Sans KR','Malgun Gothic',Arial,sans-serif";
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DAY_MS = 24 * 60 * 60 * 1000;
const kst = date => new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const nextMonth = today => new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 7);
const emailOf = emp => typeof emp?.email === 'string' && EMAIL.test(emp.email.trim()) ? emp.email.trim() : '';
const active = (emp, today, month) => (!emp.startDate || emp.startDate.slice(0, 7) <= month) && (!emp.endDate || emp.endDate >= today);
const style = 'padding:0;text-align:center;vertical-align:middle;';
const td = style + 'border-right:1px solid ' + WEB.rule + ';border-bottom:1px solid ' + WEB.rule + ';';
const label = cell => cell.kind === 'sub' && !['대일', '대근'].includes(cell.shift) ? cell.shift + '(대)' : cell.shift;
const footer = url => '<p style="margin-top:18px;"><a style="color:' + WEB.accentText + ';" href="' + escapeHtml(url) + '">최신 근무표 확인하기</a></p>';
const wrap = html => '<div style="font-family:' + font + ';font-size:14px;color:' + WEB.text + ';line-height:1.5;max-width:' + MAIL_WIDTH + 'px;">' + html + '</div>';

function dayBackground(day) {
  return day.holiday || day.weekday === 0 || day.weekday === 6 ? WEB.weekend : '#ffffff';
}
function dayColor(day, fallback) {
  return day.holiday || day.weekday === 0 ? WEB.red : day.weekday === 6 ? WEB.blue : fallback;
}
function chip(cell, background) {
  const shift = escapeHtml(cell.shift);
  if (!shift) return '&nbsp;';
  let color = cell.shift === '야' ? '#3b3e8f' : cell.shift === '조' ? '#7a3f80' : cell.shift === 'O' ? '#a8998c' : WEB.text;
  let fill = '', size = 12.5;
  if (cell.kind === 'leave') { fill = WEB.leave; color = WEB.leaveText; size = 11; }
  if (cell.kind === 'sub') { fill = WEB.sub; color = WEB.subText; if (cell.shift === '대일') size = 11; }
  if (cell.kind === 'custom') { fill = WEB.custom; size = 10.5; }
  if (cell.protected) color = WEB.accentText;
  const border = cell.protected ? '1.5px solid ' + WEB.accent : '0';
  if (fill || cell.protected) {
    const bg = cell.protected ? background : fill;
    // Outlook에서도 배경이 남도록 셀의 bgcolor를 쓰고 브라우저에서는 둥근 칩으로 표시.
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:0;"><tr><td bgcolor="' + bg + '" style="text-align:center;vertical-align:middle;background-color:' + bg + ';border:' + border + ';border-radius:6px;height:28px;line-height:28px;font-size:' + size + 'px;color:' + color + ';font-weight:700;">' + shift + '</td></tr></table>';
  }
  return '<span style="font-size:12.5px;color:' + color + ';font-weight:' + (cell.shift === 'O' ? 500 : 700) + ';">' + shift + '</span>';
}

function legend() {
  const swatch = (bg, name, border = WEB.frame) => '<span style="display:inline-block;margin-right:16px;white-space:nowrap;"><span style="display:inline-block;vertical-align:-2px;width:20px;height:14px;background-color:' + bg + ';border:1px solid ' + border + ';border-radius:4px;margin-right:5px;">&nbsp;</span>' + name + '</span>';
  return '<p style="font-size:12.5px;color:' + WEB.faint + ';margin:12px 0 16px;">' + swatch(WEB.weekend, '주말·휴일') + swatch(WEB.leave, '휴가') + swatch(WEB.sub, '대일·대근') + swatch('#ffffff', '비번 보장', WEB.accent) + '<span style="color:' + WEB.blue + ';font-weight:600;margin-right:16px;">토요일</span><span style="color:' + WEB.red + ';font-weight:600;">일요일·휴일</span></p>';
}

function renderSchedule(state, month, now, policy, includeAll = false) {
  const [year, number] = month.split('-').map(Number);
  const timestamp = kst(now);
  const { rows, days } = createSchedule(state, timestamp.slice(0, 10), policy).monthRows(year, number - 1);
  const staff = includeAll ? rows : rows.filter(row => row.type === 'NC');
  // 기존 웹 23일 열 정도의 폭 안에 구분·이름과 1~말일을 모두 표시한다.
  const width = Math.floor((MAIL_WIDTH - GROUP_WIDTH - NAME_WIDTH) / days.length);
  const headCell = (day, dateRow) => {
    const bg = dayBackground(day) === WEB.weekend ? WEB.weekend : WEB.head;
    return '<th width="' + width + '" height="' + (dateRow ? 28 : 24) + '" bgcolor="' + bg + '" style="' + td + 'width:' + width + 'px;height:' + (dateRow ? 28 : 24) + 'px;background-color:' + bg + ';color:' + (dateRow ? dayColor(day, WEB.text) : WEB.faint) + ';font-size:' + (dateRow ? 12.5 : 10.5) + 'px;font-weight:' + (dateRow ? 700 : 500) + ';' + (!dateRow ? 'border-bottom-color:' + WEB.frame + ';letter-spacing:-0.04em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' : '') + '">' + escapeHtml(dateRow ? day.day : day.label) + '</th>';
  };
  const headings = '<thead><tr class="row-date"><th colspan="2" rowspan="2" bgcolor="' + WEB.head + '" style="' + td + 'width:' + (GROUP_WIDTH + NAME_WIDTH) + 'px;background-color:' + WEB.head + ';color:' + WEB.faint + ';border-color:' + WEB.frame + ';font-size:12px;font-weight:600;">구분</th>' + days.map(day => headCell(day, true)).join('') + '</tr><tr class="row-week">' + days.map(day => headCell(day, false)).join('') + '</tr></thead>';
  const body = staff.map((row, index) => {
    const groupStart = index === 0 || staff[index - 1].type !== row.type;
    const groupCount = staff.filter(item => item.type === row.type).length;
    const groupLabel = row.type === 'dispatch' ? '일근' : row.type;
    const group = groupStart ? '<td class="grp" width="' + GROUP_WIDTH + '" rowspan="' + groupCount + '" bgcolor="' + WEB.accentSoft + '" style="' + td + 'width:' + GROUP_WIDTH + 'px;background-color:' + WEB.accentSoft + ';color:' + WEB.accentText + ';font-size:12px;font-weight:800;">' + escapeHtml(groupLabel) + '</td>' : '';
    const name = '<td class="name" width="' + NAME_WIDTH + '" bgcolor="#ffffff" style="' + td + 'width:' + NAME_WIDTH + 'px;color:' + WEB.text + ';border-right-color:' + WEB.frame + ';font-weight:700;font-size:12.5px;padding:0 2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(row.name) + '</td>';
    let cells = '';
    for (let i = 0; i < days.length;) {
      const cell = row.cells[i], span = cell.span || 1, bg = dayBackground(days[i]);
      const padded = cell.kind || cell.protected ? 'box-sizing:border-box;padding:3px 1px;' : '';
      cells += '<td class="shift-cell" height="36"' + (span > 1 ? ' colspan="' + span + '"' : ' width="' + width + '"') + ' bgcolor="' + bg + '" style="' + td + 'height:36px;background-color:' + bg + ';' + padded + '">' + chip(cell, bg) + '</td>';
      i += span;
    }
    return '<tr>' + group + name + cells + '</tr>';
  }).join('');
  const table = '<table class="grid" width="' + MAIL_WIDTH + '" cellpadding="0" cellspacing="0" style="width:' + MAIL_WIDTH + 'px;table-layout:fixed;border-collapse:separate;border-spacing:0;border:1px solid ' + WEB.frame + ';border-radius:14px;overflow:hidden;font-family:' + font + ';font-size:12.5px;white-space:nowrap;background-color:#ffffff;"><colgroup><col width="' + GROUP_WIDTH + '"><col width="' + NAME_WIDTH + '">' + ('<col width="' + width + '">').repeat(days.length) + '</colgroup>' + headings + '<tbody>' + body + '</tbody></table>';
  const title = year + '년 ' + number + '월 근무표';
  const text = title + '\n' + timestamp + ' (한국 시간) 기준\n' + staff.map(row => row.name + ': ' + row.cells.map((cell, i) => (i + 1) + '일 ' + (label(cell) || '-')).join(' · ')).join('\n');
  const html = '<h2 style="margin:0 0 4px;font-size:24px;font-weight:700;">' + title + '</h2><p style="color:' + WEB.faint + ';margin:0 0 14px;font-size:12.5px;">' + timestamp + ' (한국 시간) 기준</p>' + table + legend();
  return { title, text, html };
}

// 신청 기준일(전달 25일 12:00, 휴일이면 전 근무일 12:00)을 '1월 25일(월) 12:00' 처럼 적는다.
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
function deadlineText(deadline) {
  const [y, m, d] = deadline.date.split('-').map(Number);
  return m + '월 ' + d + '일(' + WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] + ') 12:00';
}
function monthDeadline(state, month) {
  return applicationDeadline(state, +month.slice(0, 4), +month.slice(5, 7) - 1);
}

function buildPreview(state, month, now, baseUrl, policy) {
  const grid = renderSchedule(state, month, now, policy);
  const note = '신청 기준일(' + deadlineText(monthDeadline(state, month)) + ') 전후로 휴가·대근 및 근무표가 변경될 수 있습니다. 최신 근무표를 확인해 주세요.';
  return { subject: '[NQC 근무표] ' + grid.title + ' 사전 안내',
    text: grid.text + '\n' + note + '\n' + baseUrl,
    html: wrap(grid.html + '<p>' + note + '</p>' + footer(baseUrl)) };
}

function summaryTable(headers, rows, width = 540) {
  if (!rows.length) return '<p style="color:' + WEB.faint + ';">해당 내역이 없습니다.</p>';
  const cell = 'border:1px solid ' + WEB.rule + ';padding:8px 12px;text-align:left;vertical-align:middle;overflow-wrap:anywhere;word-break:break-word;';
  return '<table width="' + width + '" cellpadding="0" cellspacing="0" style="width:' + width + 'px;table-layout:fixed;border-collapse:collapse;border:1px solid ' + WEB.frame + ';font-size:13px;background-color:#fff;"><thead><tr>' + headers.map(header => '<th bgcolor="' + WEB.head + '" style="' + cell + 'background-color:' + WEB.head + ';">' + escapeHtml(header) + '</th>').join('') + '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map(value => '<td style="' + cell + '">' + value + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
}
const section = title => '<h3 style="font-size:16px;margin:20px 0 8px;color:' + WEB.text + ';">' + title + '</h3>';

// approverIds 가 null 이면 시스템 관리자용: 승인 대기를 담당자 구분 없이 전부 보여 준다.
function buildApproverPreview(state, month, now, baseUrl, policy, approverIds) {
  const grid = renderSchedule(state, month, now, policy, true);
  const inMonth = date => String(date).startsWith(month + '-');
  const requests = (state.requests || []).filter(r => inMonth(r.startDate) || (r.chain || []).some(c => inMonth(c.date)));
  const requestIds = new Set(requests.map(r => r.id));
  const protectIds = new Set((state.protects || []).filter(p => inMonth(p.date)).map(p => p.id));
  const pending = (state.approvals || []).filter(a => a.status === 'pending' && (!approverIds || (a.approverIds || []).some(id => approverIds.includes(id)))
    && ((a.type === 'monthly' && a.refId === month) || (['leave', 'leave-cancel'].includes(a.type) && requestIds.has(a.refId)) || (a.type === 'protect' && protectIds.has(a.refId))));
  const statusLabel = { confirmed: '확정', pending: '승인 대기', cancelled: '취소·반려' };
  const statusBadge = value => {
    const tone = value === '확정' ? [WEB.greenBg, WEB.green] : value.includes('대기') ? [WEB.amberBg, WEB.amber] : [WEB.head, WEB.muted];
    return '<span style="display:inline-block;padding:3px 8px;border-radius:8px;background-color:' + tone[0] + ';color:' + tone[1] + ';font-weight:600;white-space:nowrap;">' + escapeHtml(value) + '</span>';
  };
  const withStatusBadge = rows => rows.map(row => [...row.slice(0, -1).map(escapeHtml), statusBadge(String(row.at(-1) || ''))]);
  const name = id => employeeName(state, id, id);
  const leaveStatus = r => r.status === 'confirmed' && (state.approvals || []).some(a => a.type === 'leave-cancel' && a.refId === r.id && a.status === 'pending') ? '확정 (취소 승인 대기)' : statusLabel[r.status] || r.status;
  const leaveRows = requests.map(r => {
    const chain = (r.chain || []).filter(c => c.empId === r.empId && inMonth(c.date));
    const dates = chain.map(c => c.date).join(', ') || r.startDate;
    return [dates, name(r.empId), r.type === 'day' ? '일근 휴가' : r.type === 'set' ? '야·조 휴가' : '휴가', leaveStatus(r)];
  });
  const coverRows = requests.filter(r => r.status !== 'cancelled').flatMap(r => (r.chain || []).filter(c => c.empId !== r.empId && inMonth(c.date)).map(c => [c.date, name(c.empId), c.label || c.shift, name(r.empId), leaveStatus(r)]));
  const pendingRows = pending.map(a => [escapeHtml(a.title || '승인 요청'), escapeHtml(a.summary || ''), '<a style="color:' + WEB.accentText + ';" href="' + escapeHtml(baseUrl + '/?approve=' + encodeURIComponent(a.id)) + '">승인함 열기</a>']);
  const summary = section('휴가 신청 현황 (' + leaveRows.length + '건)') + summaryTable(['일자', '신청자', '종류', '상태'], withStatusBadge(leaveRows), MAIL_WIDTH)
    + section('대근 배정 현황 (' + coverRows.length + '건)') + summaryTable(['일자', '대근자', '변경 근무', '휴가자', '상태'], withStatusBadge(coverRows), MAIL_WIDTH)
    + section('승인 대기 (' + pending.length + '건)') + summaryTable(['요청', '내용', '처리'], pendingRows, MAIL_WIDTH);
  return { subject: '[NQC 근무표] ' + grid.title + ' 확정 검토 안내',
    text: grid.text + '\n\n휴가 신청 현황\n' + leaveRows.map(row => row.join(' | ')).join('\n') + '\n\n대근 배정 현황\n' + coverRows.map(row => row.join(' | ')).join('\n') + '\n\n승인 대기 ' + pending.length + '건\n' + pending.map(a => (a.title || '') + ' ' + baseUrl + '/?approve=' + encodeURIComponent(a.id)).join('\n') + '\n' + baseUrl,
    html: wrap(grid.html + '<p style="color:' + WEB.green + ';background-color:' + WEB.greenBg + ';box-sizing:border-box;width:' + MAIL_WIDTH + 'px;padding:10px 14px;border-radius:12px;">익월 근무표의 신청 기준일이 지났습니다. 아래 현황을 검토하고 근무표 시스템에서 확정 및 승인 여부를 확인해 주세요.</p>' + summary + footer(baseUrl)) };
}

function buildChange(request, employee, entries, state, today, baseUrl, policy) {
  const status = { pending: '승인 대기', confirmed: '배정 완료', cancelled: '대근 배정 해제' }[request.status];
  const notice = { pending: '대근 승인 대기 안내', confirmed: '대근 배정 안내', cancelled: '대근 배정 해제 안내' }[request.status];
  const without = createSchedule({ ...state, requests: state.requests.filter(r => r.id !== request.id) }, today, policy);
  const changes = entries.map(c => {
    const original = without.shift(employee.id, c.date) || '-';
    const assigned = c.shift === '대일' ? '일(대근)' : c.shift === '대근' ? '대근' : c.shift + '(대근)';
    return { date: c.date, from: request.status === 'cancelled' ? assigned : original, to: request.status === 'cancelled' ? original : assigned };
  });
  const title = employee.name + '님 ' + notice;
  const badge = request.status === 'pending' ? [WEB.amberBg, WEB.amber] : request.status === 'cancelled' ? [WEB.head, WEB.muted] : [WEB.sub, WEB.subText];
  const rows = changes.map(row => [escapeHtml(row.date), escapeHtml(row.from), '<strong style="color:' + badge[1] + ';background-color:' + badge[0] + ';border-radius:8px;padding:5px 8px;">' + escapeHtml(row.to) + '</strong>']);
  return { subject: '[NQC ' + notice + '] ' + entries[0].date,
    text: title + '\n' + changes.map(row => row.date + '  ' + row.from + ' → ' + row.to).join('\n') + '\n' + baseUrl,
    html: wrap('<h2 style="margin:0 0 10px;font-size:22px;">' + escapeHtml(title) + '</h2><p><strong style="background-color:' + badge[0] + ';color:' + badge[1] + ';padding:5px 10px;border-radius:999px;">' + status + '</strong></p>' + summaryTable(['대근 일자', '기존 근무', '변경 근무'], rows) + footer(baseUrl)) };
}
// 메일별로 SQLite에 대기/성공 상태를 저장한다. 같은 메일을 동시에 처리하지 않고
// 재시작 후에도 실패한 메일을 재시도한다. SMTP 성공 직후 DB 기록 전 장애는 재발송될 수 있다.
function createMonthlyMailer({ db, getState, policy, send = sendMail, ready = isMailConfigured, baseUrl = getBaseUrl, clock = () => new Date(), admins = adminEmails }) {
  db.exec(`CREATE TABLE IF NOT EXISTS monthly_mail_outbox (
    id INTEGER PRIMARY KEY, event_key TEXT UNIQUE NOT NULL, recipient TEXT NOT NULL,
    subject TEXT NOT NULL, text TEXT NOT NULL, html TEXT NOT NULL, sent_at TEXT)`);
  const enqueue = db.prepare('INSERT OR IGNORE INTO monthly_mail_outbox(event_key, recipient, subject, text, html) VALUES (?, ?, ?, ?, ?)');
  const exists = db.prepare('SELECT 1 FROM monthly_mail_outbox WHERE event_key = ?');
  const add = (key, to, msg) => enqueue.run(key, to, msg.subject, msg.text, msg.html);
  let running = false, rerun = false;
  function collect(now = clock()) {
    if (!ready()) return;
    const state = getState()?.state;
    if (!state?.employees?.length) return;
    const today = kst(now).slice(0, 10);
    const month = nextMonth(today);
    const url = baseUrl();
    // 발송 시점은 익월 근무표의 신청 기준일(2026-12-30): 근무자 사전 안내는 기준일 24시간 전(보통 24일 12:00),
    // 담당자·관리자 검토 안내는 기준일(보통 25일 12:00). 기준일이 휴일로 당겨지면 메일도 함께 당겨진다.
    const deadline = monthDeadline(state, month).at;
    if (now.getTime() >= deadline - DAY_MS && process.env.MONTHLY_PREVIEW_MAIL !== 'false') {
      let message;
      for (const emp of state.employees.filter(e => active(e, today, month))) {
        const to = emailOf(emp);
        const key = `preview:${month}:${to.toLowerCase()}`;
        if (!to || exists.get(key)) continue;
        message ||= buildPreview(state, month, now, url, policy);
        add(key, to, message);
      }
    }
    if (now.getTime() >= deadline && process.env.MONTHLY_APPROVER_MAIL !== 'false') {
      const recipients = new Map();
      const recipient = to => {
        const key = 'approver:' + month + ':' + to.toLowerCase();
        if (!recipients.has(key)) recipients.set(key, { to, ids: [], admin: false });
        return recipients.get(key);
      };
      for (const approver of state.approvers || []) {
        const to = emailOf(approver);
        if (to) recipient(to).ids.push(approver.id);
      }
      // 시스템 관리자(.env ADMIN_EMAIL)도 같은 검토 안내를 받는다. 승인 대기는 전체를 보여 준다.
      for (const to of admins()) recipient(to).admin = true;
      for (const [key, r] of recipients) {
        if (!exists.get(key)) add(key, r.to, buildApproverPreview(state, month, now, url, policy, r.admin ? null : r.ids));
      }
    }
    if (process.env.LATE_SUBSTITUTE_MAIL === 'false') return;
    // 사전 안내 메일(기준일 24시간 전)이 나간 뒤, 기준일 전까지 들어온 익월 휴가로 대근이 생기면 대근자에게 따로 알린다.
    const deadlines = new Map();
    const deadlineOf = target => {
      if (!deadlines.has(target)) deadlines.set(target, monthDeadline(state, target).at);
      return deadlines.get(target);
    };
    for (const request of state.requests || []) {
      const submitted = new Date(request.submittedAt);
      if (!Number.isFinite(submitted.getTime()) || submitted > now) continue;
      if (!['pending', 'confirmed', 'cancelled'].includes(request.status) || !/^\d{4}-\d{2}-\d{2}$/.test(String(request.startDate))) continue;
      // 재시작 시에도 해당 익월의 변경을 복구하되, 지난 달의 신청은 새로 알리지 않는다.
      const target = request.startDate.slice(0, 7);
      if (target < today.slice(0, 7)) continue;
      const due = deadlineOf(target);
      if (submitted.getTime() < due - DAY_MS || submitted.getTime() >= due) continue;
      const byEmployee = new Map();
      for (const c of request.chain || []) {
        if (c.empId === request.empId || !String(c.date).startsWith(target + '-')) continue;
        if (!byEmployee.has(c.empId)) byEmployee.set(c.empId, []);
        byEmployee.get(c.empId).push(c);
      }
      for (const [id, entries] of byEmployee) {
        const emp = state.employees.find(e => e.id === id);
        const to = emailOf(emp);
        if (!to) continue;
        const prefix = `sub:${encodeURIComponent(request.id)}:${encodeURIComponent(id)}:`;
        const key = prefix + request.status;
        if (exists.get(key)) continue;
        const previouslyQueued = exists.get(prefix + 'pending') || exists.get(prefix + 'confirmed');
        if (request.status === 'cancelled' && !previouslyQueued) continue;
        // 최초 설치 또는 긴 중단 후 이미 지난 대근은 새로 알리지 않는다.
        const relevant = previouslyQueued ? entries : entries.filter(c => c.date >= today);
        if (!relevant.length) continue;
        add(key, to, buildChange(request, emp, relevant, state, today, url, policy));
      }
    }
  }
  async function tick() {
    // collect는 동기적으로 처리하므로 메일 발송 도중에도 새 변경을 내구성 있게 기록한다.
    collect();
    if (!ready()) return;
    if (running) { rerun = true; return; }
    running = true;
    try {
      const blocked = new Set();
      for (const row of db.prepare('SELECT * FROM monthly_mail_outbox WHERE sent_at IS NULL ORDER BY id').all()) {
        const substitute = row.event_key.startsWith('sub:');
        const setting = substitute ? 'LATE_SUBSTITUTE_MAIL' : row.event_key.startsWith('approver:') ? 'MONTHLY_APPROVER_MAIL' : 'MONTHLY_PREVIEW_MAIL';
        if (process.env[setting] === 'false') continue;
        const group = substitute ? row.event_key.slice(0, row.event_key.lastIndexOf(':')) : row.event_key;
        if (blocked.has(group)) continue;
        try {
          const result = await send(row.recipient, row.subject, row.text, row.html);
          if (result.ok) db.prepare('UPDATE monthly_mail_outbox SET sent_at = ? WHERE id = ?').run(clock().toISOString(), row.id);
          else {
            blocked.add(group);
            console.warn('[근무표 메일] 발송 실패, 다음 점검 때 재시도:', row.id);
          }
        } catch (err) {
          blocked.add(group);
          console.warn('[근무표 메일] 발송 실패:', row.id, err.message);
        }
      }
    } finally {
      running = false;
      if (rerun) { rerun = false; wake(); }
    }
  }
  const wake = () => { tick().catch(err => console.error('[근무표 메일] 처리 실패:', err.message)); };
  return { collect, tick, wake, start() { wake(); setInterval(wake, 60000).unref(); } };
}
module.exports = { buildPreview, buildApproverPreview, buildChange, createMonthlyMailer };

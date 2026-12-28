const { createSchedule } = require('./schedule-mail-grid');
const { sendMail, isMailConfigured, getBaseUrl } = require('./notifier');

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const colors = { '일': ['#fcf0d3', '#7a5300'], '야': ['#e5e6f8', '#3b3e8f'], '조': ['#f2e5f3', '#7a3f80'],
  '휴가': ['#fde4e9', '#b23a52'], sub: ['#dcf2e6', '#2e7d5e'], custom: ['#eef0f3', '#343434'] };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const kst = date => new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const nextMonth = today => new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 7);
const emailOf = emp => typeof emp?.email === 'string' && EMAIL.test(emp.email.trim()) ? emp.email.trim() : '';
const active = (emp, today, month) => (!emp.startDate || emp.startDate.slice(0, 7) <= month) && (!emp.endDate || emp.endDate >= today);
const td = 'border:1px solid #c8c4bf;padding:5px 2px;text-align:center;white-space:nowrap;';
const label = cell => cell.kind === 'sub' && !['대일', '대근'].includes(cell.shift) ? `${cell.shift}(대)` : cell.shift;
const footer = url => `<p><a href="${escapeHtml(url)}">최신 근무표 확인하기</a></p>`;

function buildPreview(state, month, now, baseUrl, policy) {
  const [year, number] = month.split('-').map(Number);
  const timestamp = kst(now);
  const { rows, holidays } = createSchedule(state, timestamp.slice(0, 10), policy).monthRows(year, number - 1);
  const staff = rows.filter(row => row.type === 'NC');
  const headers = holidays.map((holiday, i) => {
    const day = new Date(Date.UTC(year, number - 1, i + 1)).getUTCDay();
    const color = holiday || day === 0 ? '#b23a52' : day === 6 ? '#315c99' : '#343434';
    return `<th style="${td}background:#f4f2ef;color:${color};min-width:24px;">${i + 1}<br>${['일','월','화','수','목','금','토'][day]}</th>`;
  }).join('');
  const body = staff.map(row => `<tr><th style="${td}background:#f4f2ef;padding:5px 8px;">${escapeHtml(row.name)}</th>${row.cells.map(cell => {
    const type = cell.kind === 'sub' ? 'sub' : cell.kind === 'leave' ? '휴가' : cell.kind === 'custom' ? 'custom' : cell.shift;
    const [bg, fg] = Object.hasOwn(colors, type) ? colors[type] : ['#fff', '#343434'];
    return `<td style="${td}background:${bg};color:${fg};">${escapeHtml(label(cell))}</td>`;
  }).join('')}</tr>`).join('');
  const title = `${year}년 ${number}월 근무표`;
  const note = '25일 00시 신청 기준일 전후로 휴가·대근 및 근무표가 변경될 수 있습니다. 최신 근무표를 확인해 주세요.';
  return { subject: `[NQC 근무표] ${title} 사전 안내`,
    text: `${title}\n${timestamp} (한국 시간) 기준\n${staff.map(row => `${row.name}: ${row.cells.map((cell, i) => `${i + 1}일 ${label(cell) || '-'}`).join(' · ')}`).join('\n')}\n${note}\n${baseUrl}`,
    html: `<div style="font-family:'Malgun Gothic',Arial,sans-serif;font-size:13px;color:#343434;"><h2>${title}</h2><p>${timestamp} (한국 시간) 기준</p><table cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:12px;"><thead><tr><th style="${td}background:#f4f2ef;">이름</th>${headers}</tr></thead><tbody>${body}</tbody></table><p>휴가: 분홍 · 대근(대일·야(대)·조(대)): 초록</p><p>${note}</p>${footer(baseUrl)}</div>` };
}

function buildChange(request, employee, entries, state, today, baseUrl, policy) {
  const status = { pending: '승인 대기', confirmed: '확정', cancelled: '대근 배정 해제' }[request.status];
  const without = createSchedule({ ...state, requests: state.requests.filter(r => r.id !== request.id) }, today, policy);
  const rows = entries.map(c => {
    const original = without.shift(employee.id, c.date) || '-';
    const assigned = c.shift === '대일' ? '일(대근)' : c.shift === '대근' ? '대근' : `${c.shift}(대근)`;
    return `${c.date}  ${request.status === 'cancelled' ? `${assigned} → ${original}` : `${original} → ${assigned}`}`;
  });
  const title = `${employee.name}님 대근 ${status} 안내`;
  return { subject: `[NQC 대근 알림] ${entries[0].date} ${status}`,
    text: `${title}\n${rows.join('\n')}\n${baseUrl}`,
    html: `<div style="font-family:'Malgun Gothic',Arial,sans-serif;font-size:14px;"><h2>${escapeHtml(title)}</h2><p>상태: ${status}</p><table cellspacing="0" style="border-collapse:collapse;">${rows.map(row => `<tr><td style="${td}padding:10px;background:${request.status === 'cancelled' ? '#eef0f3' : '#dcf2e6'};">${escapeHtml(row)}</td></tr>`).join('')}</table>${footer(baseUrl)}</div>` };
}

// 메일별로 SQLite에 대기/성공 상태를 저장한다. 같은 메일을 동시에 처리하지 않고
// 재시작 후에도 실패한 메일을 재시도한다. SMTP 성공 직후 DB 기록 전 장애는 재발송될 수 있다.
function createMonthlyMailer({ db, getState, policy, send = sendMail, ready = isMailConfigured, baseUrl = getBaseUrl, clock = () => new Date() }) {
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
    if (+today.slice(8) >= 24 && process.env.MONTHLY_PREVIEW_MAIL !== 'false') {
      let message;
      for (const emp of state.employees.filter(e => active(e, today, month))) {
        const to = emailOf(emp);
        const key = `preview:${month}:${to.toLowerCase()}`;
        if (!to || exists.get(key)) continue;
        message ||= buildPreview(state, month, now, url, policy);
        add(key, to, message);
      }
    }
    if (process.env.LATE_SUBSTITUTE_MAIL === 'false') return;
    for (const request of state.requests || []) {
      const submitted = new Date(request.submittedAt);
      if (!Number.isFinite(submitted.getTime()) || submitted > now) continue;
      const day = kst(submitted).slice(0, 10);
      if (!day.endsWith('-24') || !['pending', 'confirmed', 'cancelled'].includes(request.status)) continue;
      // 재시작 시에도 해당 익월의 변경을 복구하되, 지난 달의 신청은 새로 알리지 않는다.
      const target = nextMonth(day);
      if (target < today.slice(0, 7) || !String(request.startDate).startsWith(target + '-')) continue;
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
        if (substitute ? process.env.LATE_SUBSTITUTE_MAIL === 'false' : process.env.MONTHLY_PREVIEW_MAIL === 'false') continue;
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
module.exports = { buildPreview, buildChange, createMonthlyMailer };

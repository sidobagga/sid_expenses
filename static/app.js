// === Sid's Budget — Main Application ===

const API = '';
let currentMonth = '';
let summaryData = null;
let allTransactions = [];
let txnPage = 0;
const TXN_PAGE_SIZE = 100;

// ---- Init ----
document.addEventListener('DOMContentLoaded', async () => {
  initTabs();
  initUpload();
  initStickyNotes();
  initTheme();
  initAssistanceForm();
  initTxnEditForm();
  await loadMonths();
  await refreshAll();
  seedAssistanceIfEmpty();
});

// ---- Theme ----
function initTheme() {
  const saved = localStorage.getItem('budget-theme');
  if (saved === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
}
function toggleTheme() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (isDark) {
    document.documentElement.removeAttribute('data-theme');
    localStorage.setItem('budget-theme', 'light');
  } else {
    document.documentElement.setAttribute('data-theme', 'dark');
    localStorage.setItem('budget-theme', 'dark');
  }
}

// ---- Tabs ----
function initTabs() {
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('panel-' + btn.dataset.tab).classList.add('active');
    });
  });
}

// ---- Month selector ----
async function loadMonths() {
  const months = await fetch(API + '/api/months').then(r => r.json());
  const sel = document.getElementById('month-select');
  sel.innerHTML = '<option value="">All Time</option>';
  months.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = formatMonth(m);
    sel.appendChild(opt);
  });
  // Default to current month if available
  const now = new Date();
  const cur = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  if (months.includes(cur)) {
    sel.value = cur;
    currentMonth = cur;
  }
  sel.addEventListener('change', () => {
    currentMonth = sel.value;
    refreshAll();
  });
}

function formatMonth(m) {
  if (!m) return 'All Time';
  const [y, mo] = m.split('-');
  const d = new Date(parseInt(y), parseInt(mo)-1);
  return d.toLocaleString('en-US', { month: 'short', year: 'numeric' });
}

// ---- Refresh all views ----
async function refreshAll() {
  const monthParam = currentMonth ? `?month=${currentMonth}` : '';
  const [summary, txnData, household, assistance] = await Promise.all([
    fetch(API + '/api/summary' + monthParam).then(r => r.json()),
    fetch(API + '/api/transactions' + monthParam + (monthParam ? '&' : '?') + 'limit=2000').then(r => r.json()),
    fetch(API + '/api/household' + monthParam).then(r => r.json()),
    fetch(API + '/api/assistance').then(r => r.json()),
  ]);

  summaryData = summary;
  allTransactions = txnData.transactions;

  renderDashboard(summary);
  renderTransactions(txnData);
  renderHobbies(summary, allTransactions);
  renderHousehold(household);
  renderAssistance(assistance);

  const sub = currentMonth ? formatMonth(currentMonth) : 'All Time Overview';
  document.getElementById('header-sub').textContent = sub;
}

// ---- Dashboard ----
function renderDashboard(s) {
  const fmt = n => '$' + Math.abs(n).toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0});

  document.getElementById('stat-income').textContent = fmt(s.income);
  document.getElementById('stat-expenses').textContent = fmt(s.expenses);

  const netEl = document.getElementById('stat-net');
  netEl.textContent = (s.net >= 0 ? '+' : '-') + fmt(s.net);
  netEl.className = 'stat-value ' + (s.net >= 0 ? 'accent' : 'negative');
  document.getElementById('stat-net-sub').textContent = s.net >= 0 ? 'Positive cash flow' : 'Spending exceeds income';

  const totalTxns = allTransactions.length;
  document.getElementById('stat-txn-count').textContent = totalTxns.toLocaleString();

  // Category bars
  const cats = s.by_category.filter(c => c.total < 0 && !c.category.startsWith('financial:'));
  const maxAbs = Math.max(...cats.map(c => Math.abs(c.total)), 1);
  const barsEl = document.getElementById('category-bars');
  barsEl.innerHTML = cats.map(c => {
    const pct = (Math.abs(c.total) / maxAbs * 100).toFixed(1);
    const color = getCategoryColor(c.category);
    return `<div class="cat-bar-row">
      <span class="cat-bar-label"><span class="tag tag-${c.category.split(':')[0]}">${c.category}</span></span>
      <div class="cat-bar-track"><div class="cat-bar-fill" style="width:${pct}%;background:${color}"></div></div>
      <span class="cat-bar-amount">$${Math.abs(c.total).toLocaleString(undefined,{minimumFractionDigits:0,maximumFractionDigits:0})}</span>
    </div>`;
  }).join('');

  // Monthly chart
  renderMonthlyChart(s.monthly);
}

function renderMonthlyChart(monthly) {
  const el = document.getElementById('monthly-chart');
  if (!monthly.length) { el.innerHTML = '<p class="text-muted text-center">No data yet</p>'; return; }

  const maxVal = Math.max(...monthly.map(m => Math.max(m.income, Math.abs(m.expenses))), 1);

  el.innerHTML = `
    <div class="chart-bars">
      ${monthly.map(m => {
        const incH = Math.max(1, (m.income / maxVal) * 100);
        const expH = Math.max(1, (Math.abs(m.expenses) / maxVal) * 100);
        return `<div class="chart-bar-group">
          <div class="chart-bar chart-bar-income" style="height:${incH}%" title="Income: $${m.income.toLocaleString()}"></div>
          <div class="chart-bar chart-bar-expense" style="height:${expH}%" title="Expenses: $${Math.abs(m.expenses).toLocaleString()}"></div>
          <span class="chart-bar-label">${m.month.slice(5)}</span>
        </div>`;
      }).join('')}
    </div>
    <div class="chart-legend">
      <span class="chart-legend-item"><span class="chart-legend-dot" style="background:var(--accent)"></span> Income</span>
      <span class="chart-legend-item"><span class="chart-legend-dot" style="background:var(--red);opacity:.5"></span> Expenses</span>
    </div>
  `;
}

// ---- Transactions ----
function renderTransactions(data) {
  // Populate category filter
  const cats = [...new Set(allTransactions.map(t => t.category))].sort();
  const catSel = document.getElementById('txn-category-filter');
  const curVal = catSel.value;
  catSel.innerHTML = '<option value="">All Categories</option>';
  cats.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = c;
    catSel.appendChild(opt);
  });
  catSel.value = curVal;

  renderTxnTable(allTransactions);
  setupTxnFilters();
}

function renderTxnTable(txns) {
  const body = document.getElementById('txn-body');
  const start = txnPage * TXN_PAGE_SIZE;
  const page = txns.slice(start, start + TXN_PAGE_SIZE);
  const totalPages = Math.ceil(txns.length / TXN_PAGE_SIZE);

  body.innerHTML = page.map(t => {
    const isPos = t.amount >= 0;
    const people = (t.people || ['sid']).map(p =>
      `<span class="tag-person tag-person-${p}">${p}</span>`
    ).join(' ');
    return `<tr>
      <td style="white-space:nowrap;font-size:12px;color:var(--muted)">${t.date}</td>
      <td class="clickable" onclick="editTransaction(${t.id})" title="Click to edit">${escHtml(t.description)}${t.notes ? `<br><span style="font-size:10px;color:var(--muted);font-style:italic">${escHtml(t.notes)}</span>` : ''}</td>
      <td><span class="tag tag-${t.category.split(':')[0]}">${t.category}</span></td>
      <td>${people}</td>
      <td class="text-right"><span class="amount ${isPos ? 'amount-pos' : 'amount-neg'}">${isPos ? '+' : '-'}$${Math.abs(t.amount).toLocaleString(undefined,{minimumFractionDigits:2})}</span></td>
      <td style="font-size:11px;color:var(--muted)">${t.source}</td>
    </tr>`;
  }).join('');

  // Store filtered txns for pagination
  window._filteredTxns = txns;

  document.getElementById('txn-footer').innerHTML = totalPages > 1
    ? `<div style="display:flex;align-items:center;justify-content:center;gap:12px">
        <button class="btn btn-sm" onclick="txnPageNav(-1)" ${txnPage === 0 ? 'disabled' : ''}>Prev</button>
        <span>Page ${txnPage + 1} of ${totalPages} (${txns.length} transactions)</span>
        <button class="btn btn-sm" onclick="txnPageNav(1)" ${txnPage >= totalPages - 1 ? 'disabled' : ''}>Next</button>
       </div>`
    : `${txns.length} transactions`;
}

function txnPageNav(dir) {
  const txns = window._filteredTxns || allTransactions;
  const totalPages = Math.ceil(txns.length / TXN_PAGE_SIZE);
  txnPage = Math.max(0, Math.min(totalPages - 1, txnPage + dir));
  renderTxnTable(txns);
}

function setupTxnFilters() {
  const search = document.getElementById('txn-search');
  const catFilter = document.getElementById('txn-category-filter');
  const personFilter = document.getElementById('txn-person-filter');
  const sourceFilter = document.getElementById('txn-source-filter');

  const handler = () => {
    txnPage = 0;
    let filtered = allTransactions;
    const q = search.value.toLowerCase();
    if (q) filtered = filtered.filter(t => t.description.toLowerCase().includes(q) || (t.notes||'').toLowerCase().includes(q));
    if (catFilter.value) filtered = filtered.filter(t => t.category.startsWith(catFilter.value));
    if (personFilter.value) filtered = filtered.filter(t => (t.people||[]).includes(personFilter.value));
    if (sourceFilter.value) filtered = filtered.filter(t => t.source === sourceFilter.value);
    renderTxnTable(filtered);
  };

  // Remove old listeners by replacing elements
  [search, catFilter, personFilter, sourceFilter].forEach(el => {
    const clone = el.cloneNode(true);
    el.parentNode.replaceChild(clone, el);
  });

  document.getElementById('txn-search').addEventListener('input', handler);
  document.getElementById('txn-category-filter').addEventListener('change', handler);
  document.getElementById('txn-person-filter').addEventListener('change', handler);
  document.getElementById('txn-source-filter').addEventListener('change', handler);
}

// ---- Edit Transaction ----
function editTransaction(id) {
  const txn = allTransactions.find(t => t.id === id);
  if (!txn) return;
  document.getElementById('edit-txn-id').value = id;
  document.getElementById('edit-txn-category').value = txn.category || '';
  document.getElementById('edit-txn-people').value = (txn.people || []).join(', ');
  document.getElementById('edit-txn-hobby').value = txn.hobby || '';
  document.getElementById('edit-txn-notes').value = txn.notes || '';
  document.getElementById('txn-modal').classList.remove('hidden');
}
function closeTxnModal() { document.getElementById('txn-modal').classList.add('hidden'); }

function initTxnEditForm() {
  document.getElementById('txn-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('edit-txn-id').value;
    const body = {
      category: document.getElementById('edit-txn-category').value,
      people: document.getElementById('edit-txn-people').value.split(',').map(s => s.trim()).filter(Boolean),
      hobby: document.getElementById('edit-txn-hobby').value || null,
      notes: document.getElementById('edit-txn-notes').value || null,
    };
    await fetch(API + `/api/transactions/${id}`, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    });
    closeTxnModal();
    await refreshAll();
  });
}

// ---- Hobbies ----
function renderHobbies(summary, txns) {
  const hobbies = summary.hobbies || [];
  const hobbyTxns = txns.filter(t => t.hobby);

  // Cards
  const cardsEl = document.getElementById('hobby-cards');
  if (!hobbies.length) {
    cardsEl.innerHTML = '<div class="card"><p class="text-muted text-center">No hobby transactions tagged yet. Edit transactions to add hobby tags.</p></div>';
  } else {
    cardsEl.innerHTML = hobbies.map(h => `
      <div class="card stat-card">
        <p class="stat-label">${capitalize(h.hobby)}</p>
        <p class="stat-value">${h.total < 0 ? '-' : ''}$${Math.abs(h.total).toLocaleString(undefined,{maximumFractionDigits:0})}</p>
        <p class="stat-sub">${h.count} transaction${h.count !== 1 ? 's' : ''}</p>
      </div>
    `).join('');
  }

  // Table
  const body = document.getElementById('hobby-body');
  body.innerHTML = hobbyTxns.map(t => `
    <tr>
      <td style="font-size:12px;color:var(--muted)">${t.date}</td>
      <td>${escHtml(t.description)}</td>
      <td><span class="tag tag-hobby">${t.hobby}</span></td>
      <td class="text-right"><span class="amount amount-neg">-$${Math.abs(t.amount).toLocaleString(undefined,{minimumFractionDigits:2})}</span></td>
    </tr>
  `).join('');
}

// ---- Household ----
function renderHousehold(data) {
  const summaryEl = document.getElementById('household-summary');
  const cats = data.categories || [];
  const totalContrib = cats.reduce((s, c) => s + Math.abs(c.total), 0);

  summaryEl.innerHTML = `
    <div class="hh-row" style="font-weight:600;">
      <span>Total Household Contribution</span>
      <span class="hh-amount" style="color:var(--accent)">$${totalContrib.toLocaleString(undefined,{maximumFractionDigits:0})}</span>
    </div>
    ${cats.map(c => `
      <div class="hh-row">
        <span class="hh-cat"><span class="tag tag-${c.category.split(':')[0]}">${c.category}</span> <span class="hh-count">(${c.count})</span></span>
        <span class="hh-amount">$${Math.abs(c.total).toLocaleString(undefined,{maximumFractionDigits:0})}</span>
      </div>
    `).join('')}
  `;

  // Monthly chart
  const monthly = data.monthly || [];
  const chartEl = document.getElementById('household-chart');
  if (!monthly.length) { chartEl.innerHTML = '<p class="text-muted text-center">No data</p>'; return; }
  const maxVal = Math.max(...monthly.map(m => Math.abs(m.total)), 1);
  chartEl.innerHTML = `
    <div class="chart-bars">
      ${monthly.map(m => {
        const h = Math.max(2, (Math.abs(m.total) / maxVal) * 100);
        return `<div class="chart-bar-group">
          <div class="chart-bar" style="height:${h}%;background:var(--warm)" title="$${Math.abs(m.total).toLocaleString()}"></div>
          <span class="chart-bar-label">${m.month.slice(5)}</span>
        </div>`;
      }).join('')}
    </div>
  `;
}

// ---- Assistance Programs ----
function renderAssistance(programs) {
  const el = document.getElementById('assistance-list');
  if (!programs.length) {
    el.innerHTML = '<p class="text-muted text-center" style="padding:20px">No items yet. Add stipends, reimbursements, or money owed to you.</p>';
    return;
  }
  el.innerHTML = programs.map(p => `
    <div class="assist-item">
      <div class="assist-info">
        <div class="assist-name">${escHtml(p.name)} <span class="status-badge status-${p.status}" onclick="cycleAssistStatus(${p.id},'${p.status}')">${p.status.replace('_',' ')}</span></div>
        ${p.description ? `<div class="assist-desc">${escHtml(p.description)}</div>` : ''}
        ${p.notes ? `<div class="assist-notes">${escHtml(p.notes)}</div>` : ''}
      </div>
      <div class="assist-meta">
        <div class="assist-amount">$${p.amount_owed.toLocaleString()}</div>
        ${p.deadline ? `<div class="assist-deadline">Due: ${p.deadline}</div>` : ''}
        ${p.amount_received > 0 ? `<div style="font-size:10px;color:var(--accent)">Received: $${p.amount_received.toLocaleString()}</div>` : ''}
        <div class="assist-actions">
          <button class="btn btn-sm" onclick="editAssistance(${p.id})">Edit</button>
          <button class="btn btn-sm btn-danger" onclick="deleteAssistance(${p.id})">Del</button>
        </div>
      </div>
    </div>
  `).join('');
}

async function cycleAssistStatus(id, current) {
  const order = ['pending', 'in_progress', 'received', 'cancelled'];
  const next = order[(order.indexOf(current) + 1) % order.length];
  await fetch(API + `/api/assistance/${id}`, {
    method: 'PUT',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({status: next}),
  });
  refreshAll();
}

function showAddAssistance() {
  document.getElementById('assistance-modal-title').textContent = 'Add Item';
  document.getElementById('assist-id').value = '';
  document.getElementById('assistance-form').reset();
  document.getElementById('assistance-modal').classList.remove('hidden');
}

function closeAssistanceModal() {
  document.getElementById('assistance-modal').classList.add('hidden');
}

async function editAssistance(id) {
  const programs = await fetch(API + '/api/assistance').then(r => r.json());
  const p = programs.find(x => x.id === id);
  if (!p) return;
  document.getElementById('assistance-modal-title').textContent = 'Edit Item';
  document.getElementById('assist-id').value = id;
  document.getElementById('assist-name').value = p.name;
  document.getElementById('assist-desc').value = p.description || '';
  document.getElementById('assist-amount').value = p.amount_owed;
  document.getElementById('assist-deadline').value = p.deadline || '';
  document.getElementById('assist-status').value = p.status;
  document.getElementById('assist-notes').value = p.notes || '';
  document.getElementById('assistance-modal').classList.remove('hidden');
}

async function deleteAssistance(id) {
  if (!confirm('Delete this item?')) return;
  await fetch(API + `/api/assistance/${id}`, {method: 'DELETE'});
  refreshAll();
}

function initAssistanceForm() {
  document.getElementById('assistance-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('assist-id').value;
    const body = {
      name: document.getElementById('assist-name').value,
      description: document.getElementById('assist-desc').value,
      amount_owed: parseFloat(document.getElementById('assist-amount').value) || 0,
      deadline: document.getElementById('assist-deadline').value || null,
      status: document.getElementById('assist-status').value,
      notes: document.getElementById('assist-notes').value,
    };
    if (id) {
      await fetch(API + `/api/assistance/${id}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body),
      });
    } else {
      await fetch(API + '/api/assistance', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body),
      });
    }
    closeAssistanceModal();
    refreshAll();
  });
}

async function seedAssistanceIfEmpty() {
  const programs = await fetch(API + '/api/assistance').then(r => r.json());
  if (programs.length > 0) return;
  const seeds = [
    { name: 'Acalanes Coaching Stipend', description: 'Fall 2025 coaching stipend — paperwork incomplete', amount_owed: 2500, status: 'pending', notes: 'Need to finish and submit paperwork ASAP' },
    { name: 'CAIS Remaining Payment', description: 'Last couple days of work not yet paid', amount_owed: 680, status: 'pending', notes: 'Ask CAIS about outstanding payment' },
    { name: 'DoorDash DashPass Refund', description: 'DashPass should be free with Chase card — 3 months charged $9.99', amount_owed: 29.97, status: 'pending', notes: 'Cancel current DashPass and activate Chase benefit. Consider requesting refund for Jan-Mar 2026.' },
  ];
  for (const s of seeds) {
    await fetch(API + '/api/assistance', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(s),
    });
  }
  refreshAll();
}

// ---- Upload ----
function initUpload() {
  const zone = document.getElementById('upload-zone');
  const input = document.getElementById('file-input');

  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', async (e) => {
    e.preventDefault();
    zone.classList.remove('dragover');
    await uploadFiles(e.dataTransfer.files);
  });
  zone.addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') input.click();
  });
  input.addEventListener('change', async () => {
    await uploadFiles(input.files);
    input.value = '';
  });
}

async function uploadFiles(files) {
  const resultEl = document.getElementById('upload-result');
  resultEl.classList.remove('hidden');
  resultEl.innerHTML = 'Uploading...';

  const results = [];
  for (const file of files) {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(API + '/api/upload', { method: 'POST', body: fd });
    const data = await res.json();
    results.push({ file: file.name, ...data });
  }

  resultEl.innerHTML = results.map(r => {
    if (r.error) return `<p style="color:var(--red)">${escHtml(r.file)}: ${escHtml(r.error)}</p>`;
    return `<p style="color:var(--accent)">${escHtml(r.file)}: ${r.inserted} new, ${r.skipped} duplicates (${r.source})</p>`;
  }).join('');

  await refreshAll();
}

async function reclassify() {
  const el = document.getElementById('classify-result');
  el.textContent = 'Re-classifying...';
  const res = await fetch(API + '/api/upload/classify', { method: 'POST' });
  const data = await res.json();
  if (data.error) {
    el.innerHTML = `<span style="color:var(--red)">${escHtml(data.error)}</span>`;
  } else {
    el.innerHTML = `<span style="color:var(--accent)">Updated ${data.updated} transactions. ${data.not_found} not found.</span>`;
    await refreshAll();
  }
}

// ---- Sticky Notes ----
const STICKY_COLORS = ['sticky-yellow','sticky-green','sticky-blue','sticky-pink','sticky-purple','sticky-orange'];
let stickyNotes = [];
let stickyMaxZ = 100;
let stickiesVisible = true;

function initStickyNotes() {
  const saved = localStorage.getItem('budget-sticky-notes');
  if (saved) { try { stickyNotes = JSON.parse(saved); } catch {} }
  const savedZ = localStorage.getItem('budget-sticky-z');
  if (savedZ) { try { stickyMaxZ = JSON.parse(savedZ); } catch {} }
  renderAllStickies();
}

function persistStickies() {
  localStorage.setItem('budget-sticky-notes', JSON.stringify(stickyNotes));
  localStorage.setItem('budget-sticky-z', JSON.stringify(stickyMaxZ));
}

function toggleStickies() {
  stickiesVisible = !stickiesVisible;
  document.getElementById('sticky-layer').classList.toggle('hidden', !stickiesVisible);
  document.querySelector('.sticky-add-btn').classList.toggle('hidden', !stickiesVisible);
}

function addStickyNote() {
  stickyMaxZ++;
  const note = {
    id: Math.random().toString(36).slice(2, 9),
    title: 'New Note',
    items: [{ text: '', done: false }],
    color: STICKY_COLORS[stickyNotes.length % STICKY_COLORS.length],
    x: 20 + (stickyNotes.length % 4) * 40,
    y: 80 + (stickyNotes.length % 3) * 40,
    z: stickyMaxZ,
  };
  stickyNotes.push(note);
  persistStickies();
  renderAllStickies();
}

function renderAllStickies() {
  const layer = document.getElementById('sticky-layer');
  layer.innerHTML = '';
  stickyNotes.forEach(note => {
    layer.appendChild(createStickyEl(note));
  });
}

function createStickyEl(note) {
  const el = document.createElement('div');
  el.className = `sticky-note ${note.color}`;
  el.style.left = note.x + 'px';
  el.style.top = note.y + 'px';
  el.style.zIndex = note.z;

  const doneCount = note.items.filter(i => i.done).length;

  el.innerHTML = `
    <div class="sticky-header">
      <input class="sticky-title-input" value="${escAttr(note.title)}" data-field="title">
      <button class="sticky-close" data-action="delete">&times;</button>
    </div>
    ${note.items.length > 1 ? `<div class="sticky-progress">${doneCount}/${note.items.length} done</div>` : ''}
    <div class="sticky-items">
      ${note.items.map((item, i) => `
        <div class="sticky-item" data-idx="${i}">
          <div class="sticky-checkbox ${item.done ? 'checked' : ''}" data-action="toggle">${item.done ? '✓' : ''}</div>
          <input class="sticky-item-input ${item.done ? 'done' : ''}" value="${escAttr(item.text)}" placeholder="To do..." data-field="item-text">
          <button class="sticky-item-remove" data-action="remove-item">&times;</button>
        </div>
      `).join('')}
    </div>
    <button class="sticky-add-item" data-action="add-item">+ Add item</button>
  `;

  // Events
  el.querySelector('[data-field="title"]').addEventListener('input', (e) => {
    note.title = e.target.value;
    persistStickies();
  });
  el.querySelector('[data-field="title"]').addEventListener('click', e => e.stopPropagation());

  el.querySelector('[data-action="delete"]').addEventListener('click', () => {
    stickyNotes = stickyNotes.filter(n => n.id !== note.id);
    persistStickies();
    renderAllStickies();
  });

  el.querySelectorAll('[data-action="toggle"]').forEach(cb => {
    cb.addEventListener('click', () => {
      const idx = parseInt(cb.closest('.sticky-item').dataset.idx);
      note.items[idx].done = !note.items[idx].done;
      persistStickies();
      renderAllStickies();
    });
  });

  el.querySelectorAll('[data-field="item-text"]').forEach(inp => {
    const idx = parseInt(inp.closest('.sticky-item').dataset.idx);
    inp.addEventListener('input', () => {
      note.items[idx].text = inp.value;
      persistStickies();
    });
    inp.addEventListener('click', e => e.stopPropagation());
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        note.items.splice(idx + 1, 0, { text: '', done: false });
        persistStickies();
        renderAllStickies();
        // Focus new item
        const newItems = document.querySelectorAll(`[data-field="item-text"]`);
        // This is approximate but functional
      }
      if (e.key === 'Backspace' && inp.value === '' && note.items.length > 1) {
        e.preventDefault();
        note.items.splice(idx, 1);
        persistStickies();
        renderAllStickies();
      }
    });
  });

  el.querySelectorAll('[data-action="remove-item"]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.closest('.sticky-item').dataset.idx);
      if (note.items.length <= 1) { note.items = [{ text: '', done: false }]; }
      else { note.items.splice(idx, 1); }
      persistStickies();
      renderAllStickies();
    });
  });

  el.querySelector('[data-action="add-item"]').addEventListener('click', () => {
    note.items.push({ text: '', done: false });
    persistStickies();
    renderAllStickies();
  });

  // Drag
  const header = el.querySelector('.sticky-header');
  let dragging = false, ox = 0, oy = 0;
  header.addEventListener('mousedown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
    dragging = true;
    ox = e.clientX - note.x;
    oy = e.clientY - note.y;
    stickyMaxZ++;
    note.z = stickyMaxZ;
    el.style.zIndex = note.z;

    const onMove = (e) => {
      if (!dragging) return;
      note.x = e.clientX - ox;
      note.y = e.clientY - oy;
      el.style.left = note.x + 'px';
      el.style.top = note.y + 'px';
    };
    const onUp = () => {
      dragging = false;
      persistStickies();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  return el;
}

// ---- Helpers ----
function getCategoryColor(cat) {
  const prefix = cat.split(':')[0];
  const colors = {
    income: 'var(--accent)', housing: 'var(--blue)', household: 'var(--warm)',
    transport: 'var(--cyan)', food: 'var(--orange)', sub: 'var(--purple)',
    hobby: 'var(--pink)', health: 'var(--red)', personal: '#ec4899',
    financial: '#9ca3af', other: '#9ca3af',
  };
  return colors[prefix] || '#9ca3af';
}

function escHtml(s) {
  if (!s) return '';
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

function escAttr(s) {
  return (s || '').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }

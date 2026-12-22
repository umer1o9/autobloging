const app = document.querySelector('#app'), modal = document.querySelector('#modal');
const pagePaths = { automation: '/automation', overview: '/overview', websites: '/websites', topics: '/topics', review: '/articles', calendar: '/calendar', activity: '/activity', api: '/delivery-api', mcp: '/mcp-connection', relay: '/relay-publishing', explore:'/knowledge', newsroom:'/newsroom' };
function routeFromPath(path = typeof location === 'undefined' ? '/' : location.pathname) {
  const article = path.match(/^\/articles\/([^/]+)$/);
  if (article) return { page: 'article', articleId: decodeURIComponent(article[1]) };
  const match = Object.entries(pagePaths).find(([, value]) => value === path);
  return { page: match?.[0] || 'automation', articleId: null };
}
const initialRoute = routeFromPath();
let data, page = initialRoute.page, selectedSite = '', register = true, toastTimer, refreshTimer, editingArticle, viewingArticle, articleReturnPage = 'review';
let deliveryResources, deliveryLoadError = '', relayView;
async function loadDeliveryDocs() {
  if (deliveryResources) return;
  try { deliveryResources = await api('/api/delivery-documentation'); deliveryLoadError = ''; }
  catch (error) { deliveryLoadError = error.message; }
}
let calendarMonth = '', calendarDate = '', expandedDays = new Set(), filterWorkspace;
const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const calendarTimezone = () => data?.sites.find(site => site.id === selectedSite)?.timezone || browserTimezone();
function dateKey(value, timeZone = calendarTimezone()) {
  if (!value || Number.isNaN(new Date(value).getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value));
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '') || Number(value.slice(0, 4)) < 1000) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function validMonth(value) { return validDate(`${value}-01`); }
function filterKey() { return `autoblog:calendar:v1:${data.user.workspace || data.user.id || data.user.email || 'local'}`; }
function readViewState(fromUrl = true) {
  let saved = {};
  try { const value = JSON.parse(localStorage.getItem(filterKey()) || '{}'); if (value && typeof value === 'object' && !Array.isArray(value)) saved = value; } catch { /* Storage may be unavailable. */ }
  const params = typeof URLSearchParams !== 'undefined' ? new URLSearchParams(typeof location === 'undefined' ? '' : location.search) : null;
  const get = (key, fallback) => fromUrl && params?.has(key) ? params.get(key) : fallback;
  selectedSite = get('site', saved.site || '');
  if (!data.sites.some(site => site.id === selectedSite)) selectedSite = '';
  const month = get('month', saved.month), day = get('date', saved.date);
  calendarDate = validDate(day) ? day : '';
  calendarMonth = fromUrl && params?.has('date') && !params.has('month') && calendarDate ? calendarDate.slice(0, 7) : validMonth(month) ? month : calendarDate ? calendarDate.slice(0, 7) : dateKey(new Date()).slice(0, 7);
  if (calendarDate && !calendarDate.startsWith(calendarMonth)) calendarDate = '';
  const expanded = get('expanded', Array.isArray(saved.expanded) ? saved.expanded.join(',') : '');
  expandedDays = new Set(String(expanded || '').split(',').filter(validDate));
  const returnPage = get('return', saved.returnPage);
  articleReturnPage = Object.hasOwn(pagePaths, returnPage) ? returnPage : 'review';
  filterWorkspace = filterKey();
}
function saveViewState() {
  if (!data) return;
  try { localStorage.setItem(filterKey(), JSON.stringify({ site: selectedSite, month: calendarMonth, date: calendarDate, expanded: [...expandedDays], returnPage: articleReturnPage })); } catch { /* URL still preserves state. */ }
}
function syncViewUrl(replace = true) {
  saveViewState();
  if (typeof history !== 'undefined') history[replace ? 'replaceState' : 'pushState']({}, '', routeUrl(page, viewingArticle?.id));
}
function selectWebsite(value) {
  selectedSite = data.sites.some(site => site.id === value) ? value : '';
  syncViewUrl(false); render();
}
const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format((cents || 0) / 100);
const siteName = id => data.sites.find(s => s.id === id)?.name || 'Website';
const activityTime = job => {
  const site = data.sites.find(item => item.id === job.siteId), value = job.completedAt || job.createdAt;
  if (!value || Number.isNaN(new Date(value).getTime())) return '<span class="muted">—</span>';
  const timeZone = site?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = new Date(value), label = job.completedAt ? 'Finished' : 'Started';
  const day = date.toLocaleDateString('en-US', { timeZone, year: 'numeric', month: 'short', day: 'numeric' });
  const time = date.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  return `<div class="activity-time"><strong>${e(day)}</strong><small>${label} ${e(time)} · ${e(timeZone)}</small></div>`;
};
const filtered = records => selectedSite ? records.filter(r => r.siteId === selectedSite) : records;
const badge = status => `<span class="badge ${e(status)}">${e(status)}</span>`;
const btn = (action, label, id = '', klass = '') => `<button class="${klass}" data-action="${action}" data-id="${e(id)}">${label}</button>`;
async function api(path, method = 'GET', payload) {
  const response = await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-autoblog-client': 'admin' }, ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}) });
  let result;
  try {
    result = await response.json();
  } catch {
    const requestId = response.headers.get('x-request-id');
    throw new Error(`The server returned an empty or invalid response for ${path} (HTTP ${response.status}). Reload and try again. If it continues, check the server runtime logs.${requestId ? ` Request ID: ${requestId}.` : ''}`);
  }
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
function toast(message) { clearTimeout(toastTimer); const node = document.querySelector('#toast'); node.textContent = message; node.classList.add('visible'); toastTimer = setTimeout(() => node.classList.remove('visible'), 5000); }
function routeUrl(nextPage, articleId) {
  const path = nextPage === 'article' ? `/articles/${encodeURIComponent(articleId)}` : pagePaths[nextPage] || pagePaths.automation;
  if (typeof URLSearchParams === 'undefined') return path;
  const params = new URLSearchParams();
  params.set('site', selectedSite);
  if (calendarMonth) params.set('month', calendarMonth);
  if (calendarDate) params.set('date', calendarDate);
  if (expandedDays.size) params.set('expanded', [...expandedDays].join(','));
  if (nextPage === 'article') params.set('return', articleReturnPage);
  return `${path}?${params}`;
}
function navigatePage(nextPage, articleId, replace = false) {
  page = nextPage; viewingArticle = nextPage === 'article' ? viewingArticle : null;
  saveViewState();
  if (typeof history !== 'undefined') history[replace ? 'replaceState' : 'pushState']({}, '', routeUrl(nextPage, articleId));
  render();
}
async function restoreRoute(replace = false) {
  const route = routeFromPath(); page = route.page; viewingArticle = null;
  readViewState();
  if (page === 'api') await loadDeliveryDocs();
  if (route.articleId) ({ article: viewingArticle } = await api(`/api/articles/${route.articleId}`));
  syncViewUrl(true);
  render();

}
function openDialog(title, body, wide = false) { modal.className = wide ? 'dialog-wide' : ''; modal.innerHTML = `<div class="dialog-head"><h2>${e(title)}</h2>${btn('close', '✕')}</div><div class="dialog-body">${body}<div id="dialog-error" class="error hidden" role="alert"></div></div>`; if (!modal.open) modal.showModal(); }
function errorInDialog(error) { const node = document.querySelector('#dialog-error'); if (node) { node.textContent = error.message; node.classList.remove('hidden'); } else toast(error.message); }
const field = (label, name, value = '', type = 'text', extra = '') => `<label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" value="${e(value)}" ${extra}>`;
const area = (label, name, value = '', help = '') => `<label for="${name}">${label}</label><textarea id="${name}" name="${name}">${e(value)}</textarea>${help ? `<span class="help">${help}</span>` : ''}`;
const studioLogo = '<img class="brand" src="/autoblog-logo.png" alt="AutoBlog Studio" width="640" height="213">';
const studioCredit = 'Developed by <a class="studio-credit" href="https://snapkodex.com/" target="_blank" rel="noopener noreferrer">SnapKodex</a>';
function authScreen() {
  clearInterval(refreshTimer);
  app.innerHTML = `<div class="auth"><section class="auth-story">${studioLogo}<p class="brand-credit">${studioCredit}</p><h1>Good content.<br>Every website.<br>One workspace.</h1><p>Move from a promising idea to a reviewed article, then deliver it to any website through one simple API.</p><div class="auth-flow"><div>01 &nbsp; Plan content for each website</div><div>02 &nbsp; Research, write, and review</div><div>03 &nbsp; Publish on your schedule</div></div><footer>Set your themes. Choose your review policy. Automate publishing.</footer></section><section class="auth-form"><div class="auth-form-inner"><div class="mobile-brand">${studioLogo}<p class="brand-credit">${studioCredit}</p></div><div class="eyebrow">Your content operations, together</div><h2>${register ? 'Create your workspace' : 'Welcome back'}</h2><p class="subtext">${register ? 'Start with your first website. Add more whenever you’re ready.' : 'Sign in to continue your publishing workflow.'}</p><form id="auth-form">${register ? field('Workspace name', 'name', '', 'text', 'required placeholder="e.g. Acme content team" maxlength="100"') : ''}${field('Email address', 'email', '', 'email', 'required autocomplete="email" placeholder="you@company.com"')}${field('Password', 'password', '', 'password', `required minlength="12" maxlength="256" autocomplete="${register ? 'new-password' : 'current-password'}"`)}<span class="help">At least 12 characters.</span><div id="auth-error" class="error hidden" role="alert"></div><button class="primary" type="submit">${register ? 'Create workspace →' : 'Sign in →'}</button></form><div class="auth-toggle">${register ? 'Already have a workspace?' : 'New to AutoBlog?'} ${btn('toggle-auth', register ? 'Sign in' : 'Create workspace', '', 'ghost')}</div></div></section></div>`;
}
async function refresh() { data = await api('/api/dashboard'); if (page === 'api') await loadDeliveryDocs(); if (filterWorkspace !== filterKey()) readViewState(); if (selectedSite && !data.sites.some(s => s.id === selectedSite)) { selectedSite = ''; syncViewUrl(); } render(); }
function startPolling() { clearInterval(refreshTimer); refreshTimer = setInterval(async () => { if (modal.open || ['relay','newsroom','explore'].includes(page)) return; try { await refresh(); } catch { /* Keep current view during temporary connection failures. */ } }, 10000); }
function heading(title, description, actions = '') { return `<div class="page-heading"><div><div class="eyebrow">Content operations</div><h1>${title}</h1><p class="subtext">${description}</p></div><div class="actions">${actions}</div></div>`; }
function empty(icon, title, description, action = '') { return `<div class="empty"><div class="empty-icon">${icon}</div><h3>${title}</h3><p>${description}</p>${action}</div>`; }
function articleTable(articles) {
  if (!articles.length) return empty('▤', 'Your next article starts with an idea', 'Add a topic, prepare a draft, and bring it here for review.', btn('topic', '+ Add topic', '', 'primary'));
  return `<div class="table-wrap"><table><thead><tr><th>Article</th><th>Website</th><th>Status</th><th></th></tr></thead><tbody>${articles.map(a => `<tr><td class="row-title">${e(a.title)}<small>Revision ${a.revision}</small></td><td>${e(siteName(a.siteId))}</td><td>${badge(a.status)}</td><td><div class="actions">${btn('view-article', 'View full page', a.id, 'primary')}${btn('edit-article', 'Review / edit', a.id)}${a.status === 'published' ? btn('unpublish', 'Unpublish', a.id, 'danger') : ''}</div></td></tr>`).join('')}</tbody></table></div>`;
}
function analyticsDashboard() {
  const sites = selectedSite ? data.sites.filter(site => site.id === selectedSite) : data.sites;
  const siteIds = new Set(sites.map(site => site.id));
  const articles = data.articles.filter(article => siteIds.has(article.siteId));
  const jobs = data.jobs.filter(job => siteIds.has(job.siteId));
  const count = status => articles.filter(article => article.status === status).length;
  const published = count('published'), scheduled = count('scheduled'), approved = count('approved');
  const drafts = articles.filter(article => ['draft', 'rejected'].includes(article.status)).length;
  const activeJobs = jobs.filter(job => ['queued', 'running'].includes(job.status)).length;
  const failed = jobs.filter(job => job.status === 'failed').length;
  const inProgress = activeJobs + scheduled + approved, attention = failed + count('rejected');
  const rows = [
    ['Published', published, 'published'], ['Scheduled', scheduled, 'scheduled'], ['Approved', approved, 'approved'],
    ['Draft / review', drafts, 'draft'], ['Active AI jobs', activeJobs, 'active'], ['Failed jobs', failed, 'failed']
  ];
  const maximum = Math.max(1, ...rows.map(row => row[1]));
  const monthKey = (value, timeZone) => {
    if (!value) return '';
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(new Date(value));
    return `${parts.find(part => part.type === 'year')?.value}-${parts.find(part => part.type === 'month')?.value}`;
  };
  const siteRows = sites.map(site => {
    const records = articles.filter(article => !article.news && article.siteId === site.id), currentMonth = monthKey(new Date(), site.timezone);
    const done = records.filter(article => article.status === 'published' && monthKey(article.publishedAt, site.timezone) === currentMonth).length;
    const working = jobs.filter(job => !job.news && job.siteId === site.id && ['queued', 'running'].includes(job.status)).length;
    const target = Math.max(1, site.monthlyVolume), percent = Math.min(100, Math.round(done / target * 100));
    return `<div class="site-progress"><div><strong>${e(site.name)}</strong><span>${done} this month · ${records.length} total · ${working} active</span></div><div class="progress-track" role="img" aria-label="${e(site.name)} published ${done} of monthly target ${target}"><span style="width:${percent}%"></span></div><small>${percent}% of monthly target (${done}/${target})</small></div>`;
  }).join('');
  return `<section class="analytics"><div class="analytics-kpis">${[
    ['Connected websites', sites.length, 'Configured publishing destinations'],
    ['Published', published, `${articles.length} total article${articles.length === 1 ? '' : 's'}`],
    ['In progress', inProgress, `${activeJobs} AI job${activeJobs === 1 ? '' : 's'} active`],
    ['Needs attention', attention, `${failed} failed job${failed === 1 ? '' : 's'}`]
  ].map(([label, value, note]) => `<div class="analytics-kpi"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`).join('')}</div><div class="analytics-charts"><section class="panel chart-panel"><div class="panel-head"><h2>Content pipeline</h2><span class="badge">Live totals</span></div><div class="chart-bars">${rows.map(([label, value, klass]) => `<div class="chart-row"><div><span>${label}</span><strong>${value}</strong></div><div class="chart-track" role="img" aria-label="${label}: ${value}"><span class="${klass}" style="width:${value ? Math.max(8, Math.round(value / maximum * 100)) : 0}%"></span></div></div>`).join('')}</div></section><section class="panel chart-panel"><div class="panel-head"><h2>Website production</h2><span class="badge">Monthly target</span></div><div class="site-progress-list">${siteRows || '<p class="subtext">Add a website to begin tracking production.</p>'}</div></section></div></section>`;
}
function overview() {
  const articles = filtered(data.articles), topics = filtered(data.topics), sites = selectedSite ? data.sites.filter(s => s.id === selectedSite) : data.sites;
  const reserved = sites.reduce((n, s) => n + s.reservedCents, 0), budget = sites.reduce((n, s) => n + s.monthlyBudgetCents, 0);
  return heading('Your publishing workspace', 'A clear view of your websites, content, and what comes next.', btn('site', '+ Add website', '', '') + btn('topic', '+ New topic', '', 'primary')) +
    `<div class="stats">${[['Connected websites', sites.length, 'Independent settings for every site'], ['Awaiting review', articles.filter(a => ['draft', 'rejected'].includes(a.status)).length, 'Your editorial attention starts here'], ['Published articles', articles.filter(a => a.status === 'published').length, 'Available through the delivery API'], ['Budget reserved', usd(reserved), `${usd(budget)} total monthly allowance`]].map(([label, value, note]) => `<div class="stat"><div class="stat-label">${label}</div><div class="stat-number">${value}</div><div class="stat-note">${note}</div></div>`).join('')}</div>` +
    (!data.sites.length ? `<div class="notice"><span>↗</span><div><strong>A home for every website’s content</strong>Add your first website to set its audience, approved links, publishing timezone, and operating limits.</div></div>` : !data.provider.ready ? `<div class="notice warning"><span>○</span><div><strong>AI setup is incomplete.</strong>Add your Gemini API key in .env and enable generation, then start the flow from Automation.</div></div>` : '') +
    `<div class="split"><div><section class="panel"><div class="panel-head"><h2>Editorial pipeline</h2><span class="badge">Review policy per website</span></div><div class="workflow">${['Topic', 'Research', 'Draft', 'Review', 'Publish'].map((s, i) => `${i ? '<span class="arrow">→</span>' : ''}<div class="workflow-step"><b>${i + 1}</b>${s}</div>`).join('')}</div></section><section class="panel"><div class="panel-head"><h2>Recent articles</h2>${btn('nav-review', 'View all →', '', 'ghost')}</div>${articleTable(articles.slice(0, 5))}</section></div><div><section class="panel"><div class="panel-head"><h2>Get your studio ready</h2><span class="muted">↗</span></div><div class="panel-body"><ul class="checklist">${[[data.sites.length > 0, 'Add a website', 'Give every site its own voice and limits.'], [data.sites.some(s => s.approvedLinks.length >= 3), 'Set approved internal links', 'Include three links and at least one service page.'], [topics.length > 0, 'Create your first topic', 'Start with a question your audience asks.'], [articles.some(a => a.status === 'published'), 'Review and publish', 'Approved content becomes available through your API.']].map(([done, title, text]) => `<li><span class="checkmark">${done ? '✓' : '○'}</span><div>${title}<small>${text}</small></div></li>`).join('')}</ul></div></section><section class="panel"><div class="panel-body"><div class="eyebrow">Built for any website</div><h2>Your content. Your frontend.</h2><p class="subtext">Deliver published articles to Node.js, PHP, Python, or any website that can read a REST API.</p><br>${btn('nav-api', 'Explore the delivery API →', '', 'ghost')}</div></section></div></div>`;
}
function dailySummary(site, jobs) {
  const daily = site.automation?.daily;
  if (!daily) return '';
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: site.timezone });
  const today = day.format(new Date());
  const published = data.articles.filter(a => !a.news && a.siteId === site.id && a.status === 'published' && a.publishedAt && day.format(new Date(a.publishedAt)) === today);
  const latest = jobs.filter(j => j.status === 'failed').sort((a,b) => b.createdAt.localeCompare(a.createdAt))[0];
  return `<p><strong>Today · ${published.length} published · goal 3</strong><br>${e(daily.times.join(' · '))} · ${e(site.timezone)}</p>
    <p class="help">Missed slot recovery ${daily.recover ? 'on · previous two days' : 'off'}</p>
    ${latest ? `<details><summary>Last failure · ${e(latest.dailySlot || day.format(new Date(latest.createdAt)))}</summary><p>${e(latest.error || latest.stage)}</p>${failureDetails(latest)}</details>` : ''}`;
}
function automationPage() {
  const sites = selectedSite ? data.sites.filter(s => s.id === selectedSite) : data.sites;
  return heading('Automatic publishing', 'Set up once. Let the studio prepare and deliver articles on a steady schedule.', btn('site', '+ Add website')) + analyticsDashboard() +
    `<section class="panel"><div class="panel-body"><h2>Your automatic flow</h2><div class="workflow">${['Inspect website', 'Find topic', 'Google research', 'Write & check', 'Publish to API'].map((label, i) => `${i ? '<span class="arrow">→</span>' : ''}<div class="workflow-step"><b>${i + 1}</b>${label}</div>`).join('')}</div><p class="subtext">The studio inspects the website, avoids existing topics, researches reliable sources with Google, writes the article, checks every required rule, and publishes it automatically. Optional themes can guide topic selection but are never required.</p><p class="help">The Node.js server must stay running. Your website must connect to the Delivery API to display articles.</p></div></section>
    <div class="notice ${data.provider.ready ? '' : 'warning'}"><div><strong>${data.provider.ready ? 'AI is ready' : 'One-time setup: add your Gemini API key'}</strong>${data.provider.ready ? `Research: ${e(data.provider.models.research)} · Writing: ${e(data.provider.models.writing)} · Repair fallback: ${e(data.provider.models.repair)}` : 'In the project .env file, set GEMINI_API_KEY and ALLOW_PAID_GENERATION=true, then restart the server. Flash-Lite is selected by default. Keep your key private.'}</div></div>` +
    (sites.length ? `<div class="site-grid">${sites.map(site => {
      const config = site.automation || {}, jobs = data.jobs.filter(j => !j.news && j.siteId === site.id), active = jobs.find(j => ['queued', 'running'].includes(j.status));
      const review = data.articles.filter(a => !a.news && a.siteId === site.id && ['draft', 'rejected'].includes(a.status) && (config.mode !== 'automatic' || a.automationGenerated)).length;
      return `<section class="panel site-card"><div class="eyebrow">${config.enabled ? 'AUTOMATION ON' : 'AUTOMATION PAUSED'}</div><h3>${e(site.name)}</h3>${dailySummary(site, jobs)}<p class="subtext">${site.monthlyVolume} articles / month · ${usd(site.monthlyBudgetCents)} monthly reservation limit</p><p><strong>${e(active ? `Working: ${active.stage}` : config.message || 'Ready to inspect the website and choose a topic.')}</strong></p><p class="help">${config.mode === 'automatic' ? 'Hands-off publishing is enabled. Articles publish only after research and all structural checks pass.' : 'One human approval, then automatic publication.'}</p>${review ? `<p>${review} automated article(s) awaiting attention. ${btn('nav-review', 'Open articles')}</p>` : ''}<div class="actions">${btn('automation-settings', config.enabled ? 'Change settings' : 'Set up / Resume', site.id, 'primary')}${config.enabled ? btn('automation-run', 'Run now', site.id, 'primary') + btn('automation-pause', 'Pause', site.id) : ''}${btn('site', 'Website settings', site.id)}</div>${config.enabled ? '<p class="help">Each click queues one article. Monthly limits, budget, and review capacity apply.</p>' : ''}</section>`;
    }).join('')}</div>` : `<section class="panel">${empty('▷', 'Add your first website', 'Set its audience, links, volume and budget, then start automation.', btn('site', 'Add website', '', 'primary'))}</section>`) +
    `<p class="help">Daily schedules continue after failed jobs. Interval schedules wait for you to inspect Activity and resume. Budget reservations limit job admission; actual Google charges are not yet reconciled or hard-capped by this app.</p>`;
}
function automationDialog(id) {
  const site = data.sites.find(s => s.id === id), config = site.automation || {};
  const times = config.daily?.times || ['08:00', '14:00', '20:00'];
  openDialog('Automate ' + site.name, `<form id="automation-form" data-id="${e(id)}">${area('Optional topic guidance', 'themes', (config.themes || []).join('\n'), 'Leave blank for complete website-driven topic discovery. Add one hint per line only when you want to steer the subjects.')}<label for="automation-mode">Publishing mode</label><select name="mode" id="automation-mode"><option value="automatic" ${config.mode !== 'review' ? 'selected' : ''}>Fully automatic — no human input</option><option value="review" ${config.mode === 'review' ? 'selected' : ''}>Require one approval before publishing</option></select><p class="help">Fully automatic mode inspects the website, discovers and researches a topic, validates the generated article, and publishes without human factual review. A failed research or validation step stops that article instead of publishing it.</p><fieldset><legend>Daily publishing schedule</legend>
    <label><input type="checkbox" name="daily" ${config.daily ? 'checked' : ''}> Publish three articles per day</label>
    <div class="actions">${times.map((time,i) => `<div>${field('Slot ' + (i+1), 'slot' + i, time, 'time')}</div>`).join('')}</div>
    <p class="help">${e(site.timezone)} · Preparation begins up to one hour early. Publication waits for checks and any required approval.</p>
    <label><input type="checkbox" name="recover" ${config.daily?.recover !== false ? 'checked' : ''}> Recover missed slots automatically</label>
    <p class="help">Includes the previous two days after activation. Fully automatic jobs retry after 10 minutes. A second failure queues one fresh draft with the same title, subject to budget. Catch-up can exceed three posts today. Automatic posts stay at least one hour apart.</p></fieldset>
    <p>Without daily scheduling, jobs start about every ${Math.round(30 * 24 / site.monthlyVolume * 10) / 10} hours. Both modes allow ${site.monthlyVolume} distinct generation topics per month, including failures. Reservation limit · ${usd(site.monthlyBudgetCents)}.</p><div class="dialog-foot">${btn('close', 'Cancel')}<button type="submit" class="primary">Save & start hands-off flow</button></div></form>`);
}
function websiteActions(site) {
  return `<div class="actions">${site.automation?.enabled ? btn('automation-run', 'Generate article now', site.id, 'primary') : btn('automation-settings', 'Set up automation', site.id, 'primary')}${btn('site', 'Website settings', site.id)}${btn('open-relay', 'Relay publishing', site.id)}${btn('key', site.hasApiKey ? 'Rotate API key' : 'Create API key', site.id)}</div>`;
}
function knowledgePanel(site) {
  const k = site.knowledge || { status: 'not_synced', indexedPages: 0 };
  return `<section class="panel knowledge-panel"><div class="panel-head"><div><h2>Website knowledge</h2><p class="help">Saved public pages help the AI understand this website before choosing and writing articles.</p></div>${badge(k.status)}</div><div class="panel-body"><p><strong>${k.indexedPages || 0} indexed pages</strong>${k.lastSyncedAt ? ` · Last synced ${e(new Date(k.lastSyncedAt).toLocaleString())}` : ' · No completed sync yet'}</p>${['queued','running'].includes(k.status) ? `<p class="help">${k.pageCount || 0} saved this run · ${k.processed || 0} URLs processed · ${k.pending || 0} pending. Your cron/worker processes the sync in batches.</p>` : ''}${k.error || k.warning ? `<p class="${k.error ? 'error' : 'knowledge-warning'}">${e(k.error || k.warning)}</p>` : ''}<div class="actions">${btn('knowledge-sync', ['queued','running'].includes(k.status) ? 'Sync in progress' : 'Resync website', site.id, 'primary')}${btn('knowledge', 'View saved pages', site.id)}${k.indexedPages ? btn('knowledge-download', 'Download Markdown', site.id) : ''}</div><p class="help">Public HTML only · Up to 200 pages · MySQL storage with local text-vector retrieval. Full details and exclusions are available in View saved pages.</p></div></section>`;
}
async function knowledgeDialog(id) {
  const { knowledge: k, pages } = await api(`/api/sites/${id}/knowledge`);
  const sitemapDetails = k.sitemaps?.length ? `<details><summary>${k.sitemaps.reduce((total, map) => total + map.entries, 0).toLocaleString()} sitemap URL entries</summary><ul>${k.sitemaps.map(map => `<li>${e(new URL(map.url).pathname)} · ${map.entries.toLocaleString()} entries</li>`).join('')}</ul></details>` : '';
  openDialog('Website knowledge · ' + siteName(id), `<p>${badge(k.status)} · ${k.indexedPages || 0} indexed pages · ${k.pageCount || 0} saved in current run · ${k.pending || 0} URLs pending</p><p class="help">${e(k.indexType || '')}. The latest completed/partial snapshot is used by the AI; an in-progress resync keeps the previous snapshot available. Taaweel articles can cite relevant saved pages alongside independent sources.</p>${sitemapDetails}${k.error || k.warning ? `<div class="notice warning">${e(k.error || k.warning)}</div>` : ''}<div class="actions">${btn('knowledge', 'Refresh status', id)}${btn('knowledge-sync', 'Resync website', id)}${pages.length ? btn('knowledge-download', 'Download all Markdown', id) : ''}</div><div class="knowledge-search"><label for="knowledge-query">Find relevant website passages</label><input id="knowledge-query" maxlength="500" placeholder="e.g. services, target audience, software integrations">${btn('knowledge-search', 'Search saved content', id)}<div id="knowledge-search-results" aria-live="polite"></div></div><div class="table-wrap"><table><thead><tr><th>Saved page</th><th>Details</th><th></th></tr></thead><tbody>${pages.map(page => `<tr><td><strong>${e(page.title || page.url)}</strong><p class="help">${e(page.url)}</p></td><td>${page.headings.length} headings · ${page.textLength} characters<p class="help">${e(new Date(page.fetchedAt).toLocaleString())}</p></td><td><button data-action="knowledge-document" data-id="${e(id)}" data-url="${e(page.url)}">View Markdown</button></td></tr>`).join('') || '<tr><td colspan="3">No saved pages yet. Queue a resync and check again after the worker runs.</td></tr>'}</tbody></table></div>${k.errors?.length ? `<details><summary>Skipped or failed URLs (${k.errors.length} recent)</summary><ul>${k.errors.map(item => `<li><strong>${e(item.url)}</strong><br>${e(item.error)}</li>`).join('')}</ul></details>` : ''}<div class="dialog-foot">${btn('close', 'Close')}</div>`, true);
}
const socialLabels = { facebook: 'Facebook Page', instagram: 'Instagram professional account', linkedin: 'LinkedIn', reddit: 'Reddit subreddit', tiktok: 'TikTok (manual posting)', youtube: 'YouTube channel' };
function relayOptions(selected, accounts, platform) {
  return `<option value="">${platform === 'facebook' ? 'Choose a Facebook Page' : 'Choose a LinkedIn account'}</option>` + accounts.map(account =>
    `<option value="${e(account.id)}" ${selected === account.id ? 'selected' : ''}>${e(account.label)}</option>`).join('');
}
const relayViewKey = siteId => data.user.workspace + ':' + siteId;
async function loadRelayPublishing(siteId, keepForm = false) {
  const key = relayViewKey(siteId);
  const state = relayView?.key === key ? relayView : { key };
  relayView = state;
  try {
    state.result = await api(`/api/sites/${siteId}/relay`);
    state.error = '';
  } catch (error) {
    state.error = error.message;
  }
  if (page !== 'relay' || relayView !== state || selectedSite !== siteId) return;
  const history = document.getElementById('relay-history');
  if (keepForm && history && !state.error) history.innerHTML = relayHistory(state.result.posts);
  else render();
  if (!state.error && state.result.relayConfigured && !state.accounts && !state.accountsRequest) await refreshRelayAccounts(siteId, state);
}

function relayHistory(posts) {
  const rows = posts.map(post => `<tr><td class="row-title">${e(post.title)}<small>${e(socialLabels[post.platform] || post.platform)}${post.destinationName ? ' · ' + e(post.destinationName) : ''}${post.relayAccountId ? '' : ' · Previous integration'}</small></td>
    <td><strong>${e(post.status.replaceAll('_', ' '))}</strong>${post.error ? `<p class="help">${e(post.error)}</p>` : ''}</td>
    <td><div class="actions">${btn('relay-post', 'View post', post.id)}${post.postUrl ? `<a href="${e(post.postUrl)}" target="_blank" rel="noopener noreferrer">Open post</a>` : ''}</div></td></tr>`).join('');
  return rows ? `<div class="table-wrap"><table><thead><tr><th>Article and destination</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<div class="panel-body"><p class="subtext">Posts will appear here as articles are prepared for Relay.</p></div>';
}

function relayConnection(siteId, configured) {
  const keyForm = `<form id="relay-key-form" data-id="${e(siteId)}">
    ${field('Relay API key', 'apiKey', '', 'password', 'required maxlength="256" autocomplete="new-password" spellcheck="false"')}
    <div class="dialog-foot"><button type="submit" class="primary">${configured ? 'Verify and replace key' : 'Verify and save key'}</button></div>
  </form>`;
  return `<p class="subtext">${configured ? 'A Relay key is configured for this workspace.' : 'Enter your Relay API key to load accounts for this workspace.'}</p>
    ${configured ? `${btn('relay-accounts', 'Check Relay connection', siteId)}<details><summary>Replace Relay API key</summary>${keyForm}</details>` : keyForm}
    <p id="relay-connection-status" class="help" aria-live="polite">${e(relayView.connectionStatus || '')}</p>`;
}

function relayAccountOptions(platform, selected, available, savedLabel) {
  const accounts = available?.filter(account => account.provider === platform) || [];
  if (selected && !accounts.some(account => account.id === selected)) {
    accounts.push({ id: selected, label: savedLabel + (available ? ' (unavailable)' : '') });
  }
  return relayOptions(selected, accounts, platform);
}

function showRelayAccounts(state, accounts) {
  state.accounts = accounts;
  const form = document.getElementById('relay-form');
  if (relayView !== state || !form?.isConnected) return;
  for (const platform of ['facebook', 'linkedin']) {
    const select = form.elements.namedItem('relay-' + platform);
    const label = select.selectedOptions[0]?.textContent.replace(/ \(unavailable\)$/, '') || select.value;
    select.innerHTML = relayAccountOptions(platform, select.value, accounts, label);
  }
}

function relayConnectionStatus(state, message) {
  state.connectionStatus = message;
  const status = document.getElementById('relay-connection-status');
  if (relayView === state && status) status.textContent = message;
}

function applyRelayAccounts(state, accounts) {
  const facebook = accounts.filter(account => account.provider === 'facebook').length;
  const linkedin = accounts.filter(account => account.provider === 'linkedin').length;
  showRelayAccounts(state, accounts);
  relayConnectionStatus(state, accounts.length ? `${facebook} Facebook ${facebook === 1 ? 'Page' : 'Pages'} · ${linkedin} LinkedIn ${linkedin === 1 ? 'account' : 'accounts'}` : 'Connect a Facebook Page or LinkedIn account in Relay, then check again.');
}

async function refreshRelayAccounts(siteId, state) {
  const request = {};
  state.accountsRequest = request;
  relayConnectionStatus(state, 'Loading Relay accounts…');
  try {
    const { accounts } = await api(`/api/sites/${siteId}/relay/accounts`);
    if (state.accountsRequest === request) applyRelayAccounts(state, accounts);
  } catch (error) {
    if (state.accountsRequest === request) relayConnectionStatus(state, `Could not load Relay accounts. ${error.message}`);
  } finally {
    if (state.accountsRequest === request) state.accountsRequest = null;
  }
}

function relayPublishing() {
  const site = data.sites.find(item => item.id === selectedSite);
  const intro = heading('Relay publishing', 'Send article captions and links to your accounts through Relay MCP.');
  if (!site) {
    return intro + `<section class="panel"><div class="panel-body"><label for="relay-website">Website</label>
      <select id="relay-website"><option value="">Choose a website</option>${data.sites.map(item => `<option value="${e(item.id)}">${e(item.name)}</option>`).join('')}</select></div></section>`;
  }
  if (relayView?.key !== relayViewKey(site.id)) {
    void loadRelayPublishing(site.id);
    return intro + '<p class="loading">Loading Relay settings…</p>';
  }
  if (relayView.error) return intro + `<p class="error" role="alert">${e(relayView.error)}</p>` + btn('refresh-relay', 'Try again', site.id);
  if (!relayView.result) return intro + '<p class="loading">Loading Relay settings…</p>';
  const { settings, relayConfigured, posts } = relayView.result;
  const accountFields = ['facebook', 'linkedin'].map(platform => {
    const target = settings.relayTargets[platform];
    return `<div><label for="relay-${platform}">${socialLabels[platform]}</label>
      <select id="relay-${platform}" name="relay-${platform}">${relayAccountOptions(platform, target?.id, relayView.accounts, target?.label)}</select></div>`;
  }).join('');
  return intro + `<div class="relay-layout">
    <section class="panel"><div class="panel-head"><h2>Destinations · ${e(site.name)}</h2></div><div class="panel-body">
      <form id="relay-form" data-id="${e(site.id)}">
        <div class="form-grid">${accountFields}</div>
        ${field('Public article path', 'path', settings.path || '/blog/{slug}', 'text', 'placeholder="/blog/{slug}"')}
        <label><input type="checkbox" name="enabled" ${settings.enabled ? 'checked' : ''}> Publish automatically when the article is live</label>
        <div class="dialog-foot"><button class="primary" type="submit">Save destinations</button></div>
      </form>
    </div></section>
    <section class="panel"><div class="panel-head"><h2>MCP connection</h2></div><div class="panel-body" id="relay-connection">${relayConnection(site.id, relayConfigured)}</div></section></div>
    <section class="panel"><div class="panel-head"><h2>Publishing history</h2>${btn('refresh-relay', 'Refresh history', site.id)}</div>
      <div id="relay-history">${relayHistory(posts)}</div></section>`;
}

function relayPostDialog(post) {
  const editable = post.relayAccountId && !post.relayAttempted && ['draft', 'needs_attention'].includes(post.status);
  const actions = btn('close', 'Close') + btn('relay-copy', 'Copy caption', post.id);
  const content = editable ? `<form id="relay-post-form" data-site="${e(post.siteId)}" data-id="${e(post.id)}">
    ${area('Caption', 'text', post.text)}
    <label><input type="checkbox" name="queue"> Queue for Relay if the article is published</label>
    <div class="dialog-foot">${actions}<button class="primary" type="submit">Save caption</button></div>
  </form>` : `<pre>${e(post.text)}</pre><div class="dialog-foot">${actions}</div>`;
  openDialog(post.title, `<p class="subtext">${e(socialLabels[post.platform] || post.platform)} · ${e(post.status.replaceAll('_', ' '))}</p>
    <p><a href="${e(post.articleUrl)}" target="_blank" rel="noopener noreferrer">Open public article</a></p>
    ${post.error ? `<p class="help">${e(post.error)}</p>` : ''}${content}`, true);
}

function websites() {
  const site = data.sites.find(item => item.id === selectedSite);
  const summary = site ? `<div class="website-summary"><div><h2>${e(site.name)}</h2><p class="subtext">${e(site.url)}</p><p class="help">${site.monthlyVolume} articles / month · ${usd(site.monthlyBudgetCents)} monthly budget · ${site.reviewCapacity} review limit · ${e(site.timezone)} · ${site.publicationPaused ? 'Publication paused' : 'Publication enabled'}</p></div><div>${websiteActions(site)}<p class="help">${site.automation?.enabled ? 'Queues one article per click. Follow each request in Activity.' : 'Enable automation once to generate articles.'}</p></div></div>` : `<div class="website-summary"><div><h2>All connected websites</h2><p class="subtext">${data.sites.length} websites · ${data.articles.length} articles</p></div><div><label for="website-summary-select">Manage a website</label><select id="website-summary-select"><option value="">Choose a website…</option>${data.sites.map(item => `<option value="${e(item.id)}">${e(item.name)}</option>`).join('')}</select></div></div>`;
  return heading('Websites', 'Your connected websites and article calendar.', btn('site', '+ Add website', '', 'primary')) + (!data.sites.length ? `<section class="panel">${empty('⌘', 'Connect your first website', 'Add its URL to start planning articles.', btn('site', 'Add a website', '', 'primary'))}</section>` : `<section class="panel">${summary}</section>${site ? knowledgePanel(site) : ''}${monthCalendar()}`);
}
function topicsPage() {
  const topics = filtered(data.topics).filter(t=>!t.news);
  return heading('Topic queue', 'Turn audience questions into an organized editorial plan.', btn('topic', '+ Add topic', '', 'primary')) + `<section class="panel">${topics.length ? `<div class="table-wrap"><table><thead><tr><th>Topic / brief</th><th>Website</th><th>Priority</th><th>Status</th><th>Next step</th></tr></thead><tbody>${topics.map(t => `<tr><td class="row-title">${e(t.title)}<small>${e(t.group)}${t.brief ? ` · ${e(t.brief.slice(0, 85))}` : ''}</small></td><td>${e(siteName(t.siteId))}</td><td>${['', 'High', 'Normal', 'Low'][t.priority]}</td><td>${badge(t.status)}</td><td><div class="actions">${t.articleId ? btn('edit-article', 'Review draft', t.articleId) : t.status === 'generating' ? '<span class="muted">Processing…</span>' : btn('manual', 'Write manually', t.id) + btn('generate', t.status === 'failed' ? 'Retry AI' : 'Generate with AI', t.id, 'primary')}</div></td></tr>`).join('')}</tbody></table></div>` : empty('≡', 'Make room for your next idea', 'Add a question, a short brief, and the website it belongs to.', btn('topic', 'Create first topic', '', 'primary'))}</section>`;
}
function calendarEntries() {
  const articles = filtered(data.articles), articleTopics = new Set(data.articles.map(article => article.topicId));
  const entries = articles.map(article => ({ ...article, kind: 'article', day: dateKey(article.status === 'published' ? article.publishedAt : article.status === 'scheduled' ? article.scheduledAt : null) || dateKey(article.createdAt) }));
  for (const job of filtered(data.jobs)) {
    if (!['queued', 'running', 'failed'].includes(job.status) || job.articleId || articleTopics.has(job.topicId) || data.topics.some(topic => topic.id === job.topicId && topic.articleId)) continue;
    entries.push({ ...job, kind: 'job', title: data.topics.find(topic => topic.id === job.topicId)?.title || 'Article generation', day: dateKey(job.createdAt) });
  }
  return entries.filter(entry => entry.day).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));
}
function monthCells(month) {
  const first = new Date(`${month}-01T12:00:00Z`), start = new Date(first);
  start.setUTCDate(first.getUTCDate() - (first.getUTCDay() + 6) % 7);
  const last = new Date(first); last.setUTCMonth(last.getUTCMonth() + 1); last.setUTCDate(0);
  const weeks = Math.ceil(((first.getUTCDay() + 6) % 7 + last.getUTCDate()) / 7);
  return Array.from({ length: weeks * 7 }, (_, index) => { const day = new Date(start); day.setUTCDate(start.getUTCDate() + index); return day.toISOString().slice(0, 10); });
}
function calendarSocialBadge(platform, label, icon, connected, published) {
  const status = `${label} ${connected ? 'connected' : 'disconnected'} · ${published ? 'Posted to ' + label : 'No confirmed post'}`;
  return {
    status,
    html: `<span class="calendar-social-badge calendar-${platform}${connected ? ' is-connected' : ''}" title="${status}" aria-hidden="true">${icon}${published ? `<span class="calendar-social-check calendar-${platform}-check">✓</span>` : ''}</span>`,
  };
}
function generationFailureTag(record, article = false) {
  if (article) return record.status === 'rejected' ? {label:'Editorial rejection', reason:record.rejectionReason || 'No rejection reason recorded.'} : null;
  if (record.status !== 'failed' && !(record.status === 'queued' && record.error)) return null;
  const failure = record.failure || {};
  const labels = {duplicate:'Duplicate topic', editorial:'Editorial rejection', rejection:'Editorial rejection', validation:'Validation failed', provider:'Provider error', interrupted:'Worker interrupted', technical:'Technical failure', unknown:'Needs review'};
  const codes = {duplicate:'Duplicate topic', editorial_rejection:'Editorial rejection', draft_validation:'Draft validation rejected', discovery_format:'Discovery format error', provider_timeout:'Provider timeout', provider_temporary:'Temporary provider error', interrupted:'Worker interrupted', unknown:'Needs review'};
  const label = codes[failure.code] || labels[failure.category] || (failure.category ? String(failure.category).replaceAll('_',' ') : 'Needs review');
  const message = failure.message || record.error || 'No failure reason recorded.';
  const detail = Array.isArray(failure.details) ? failure.details.find(item => typeof item === 'string' && item !== message) : '';
  const reason = detail ? message + ' · ' + detail : message;
  return {label,reason,retryable:failure.retryable};
}
function generationFailureMarkup(record, article = false) {
  const failure = generationFailureTag(record, article);
  return failure ? `<span class="badge failed failure-tag" title="${e(failure.reason)}">${e(failure.label)}</span><small class="failure-tag-reason">${e(failure.reason)}</small>` : '';
}
function calendarEntryCard(entry) {
  const isArticle = entry.kind === 'article';
  const site = data.sites.find(site => site.id === entry.siteId);
  const socialBadges = isArticle ? [
    calendarSocialBadge('linkedin', 'LinkedIn', 'in', site?.linkedinActive, entry.linkedinPublished),
    calendarSocialBadge('facebook', 'Facebook', 'f', site?.facebookActive, entry.facebookPublished),
  ] : [];
  const socialStatus = socialBadges.map(badge => '; ' + badge.status).join('');
  const socialIcons = isArticle ? `<span class="calendar-social-badges">${socialBadges.map(badge => badge.html).join('')}</span>` : '';

  return `<button class="calendar-entry status-${e(entry.status)}" data-action="${isArticle ? 'view-article' : 'job'}" data-id="${e(entry.id)}"
    title="${e(entry.title)}" aria-label="${isArticle ? 'View article' : 'View job details'}: ${e(entry.title)}; ${e(entry.status)}; ${e(siteName(entry.siteId))}${socialStatus}">
    <span class="calendar-entry-title">${e(entry.title)}</span>
    <span class="calendar-entry-status-row"><span class="calendar-entry-meta">${e(entry.status)}${isArticle ? '' : ' · ' + e(entry.stage)}</span>${socialIcons}</span>
    ${generationFailureMarkup(entry,isArticle)}
    ${!selectedSite ? `<span class="calendar-entry-site">${e(siteName(entry.siteId))}</span>` : ''}
    <span class="calendar-entry-action">${isArticle ? 'View article →' : 'View job details →'}</span>
  </button>`;
}
function monthCalendar() {
  if (!validMonth(calendarMonth)) calendarMonth = dateKey(new Date()).slice(0, 7);
  const entries = calendarEntries(), grouped = new Map();
  for (const entry of entries) { if (!grouped.has(entry.day)) grouped.set(entry.day, []); grouped.get(entry.day).push(entry); }
  const today = dateKey(new Date()), monthLabel = new Date(`${calendarMonth}-01T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const visible = entries.filter(entry => entry.day.startsWith(calendarMonth));
  const statusLabels = ['published', 'scheduled', 'draft', 'review', 'approved', 'queued', 'running', 'failed', 'rejected'];
  return `<section class="panel month-calendar"><div class="calendar-toolbar"><div><h2>${e(monthLabel)}</h2><p class="help">${visible.filter(entry => entry.kind === 'article').length} articles · ${visible.filter(entry => entry.kind === 'job').length} pending / failed jobs · ${e(calendarTimezone())}</p></div><div class="calendar-controls">${btn('calendar-prev', '← Previous month')}${btn('calendar-today', 'Today')}${btn('calendar-next', 'Next month →')}<div><label for="calendar-date">Go to date</label><input type="date" id="calendar-date" min="1000-01-01" max="9999-12-31" value="${e(calendarDate || calendarMonth + '-01')}"></div></div></div><div class="calendar-legend" aria-label="Status legend">${statusLabels.map(status => `<span class="calendar-status status-${status}">${status}</span>`).join('')}</div><div class="calendar-scroll" tabindex="0" aria-label="Monthly article calendar; scroll horizontally on small screens"><div class="month-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => `<div class="weekday">${day}</div>`).join('')}${monthCells(calendarMonth).map(day => {
    if (!day.startsWith(calendarMonth)) return '<div class="calendar-day outside-month" aria-hidden="true"></div>';
    const records = grouped.get(day) || [], expanded = expandedDays.has(day), shown = expanded ? records : records.slice(0, 4), articleCount = records.filter(entry => entry.kind === 'article').length;
    return `<section class="calendar-day ${day === calendarDate ? 'selected-day' : ''} ${day === today ? 'today' : ''}" aria-label="${day}"><div class="calendar-day-head"><time datetime="${day}">${Number(day.slice(-2))}</time>${day === today ? '<span>Today</span>' : ''}</div>${records.length ? `<p class="day-count">${articleCount} article${articleCount === 1 ? '' : 's'} · ${records.length - articleCount} job${records.length - articleCount === 1 ? '' : 's'}</p>` : '<p class="day-count">No articles</p>'}<div class="day-entries">${shown.map(calendarEntryCard).join('')}</div>${records.length > 4 ? `<button class="day-more" data-action="calendar-expand" data-id="${day}" aria-expanded="${expanded}">${expanded ? 'Show less' : `Show ${records.length - 4} more`}</button>` : ''}</section>`;
  }).join('')}</div></div>${!visible.length ? '<p class="calendar-empty">No articles or generation jobs this month. Choose another month or website.</p>' : ''}</section>`;
}
function calendar() { return heading('Publishing calendar', 'Browse articles and generation progress by date.') + monthCalendar(); }
function jobsPage() {
  const jobs = filtered(data.jobs);
  return heading('Generation activity', 'Follow research, writing, validation, and failures for each job.') + `<div class="notice warning"><div><strong>Reservations are not actual charges</strong>Job allowances stay reserved for the month, including failed attempts. Billing reconciliation and provider-enforced spend caps are not implemented in this local milestone.</div></div><section class="panel">${jobs.length ? `<div class="table-wrap"><table><thead><tr><th>Topic</th><th>Stage</th><th>Status</th><th>Date &amp; time</th><th>Last message</th><th>Reserved</th><th></th></tr></thead><tbody>${jobs.map(j => `<tr><td class="row-title">${e(data.topics.find(t => t.id === j.topicId)?.title)}<small>${e(siteName(j.siteId))}</small></td><td>${e(j.stage)}</td><td>${badge(j.status)}</td><td>${activityTime(j)}</td><td>${generationFailureMarkup(j) || e(j.error || (j.retryAt ? `Next retry: ${new Date(j.retryAt).toLocaleString()}` : 'No error'))}</td><td>${usd(j.reservedCents)}</td><td>${btn('job', 'Details', j.id)}</td></tr>`).join('')}</tbody></table></div>` : empty('↻', 'No generation jobs yet', 'AI jobs appear here after you configure a provider and generate a topic.')}</section>`;
}
function failureDetails(job) {
  const details = Array.isArray(job.failure?.details) ? job.failure.details : typeof job.failure?.details === 'string' ? [job.failure.details] : [];
  const issues = [...new Set([...details, job.finalReview?.reason, job.providerError?.message, ...(job.validation?.errors || []), job.lastWritingError].filter(issue => typeof issue === 'string' && issue))];
  return issues.length ? `<strong>Recorded issues</strong><ul>${issues.map(issue => `<li>${e(issue)}</li>`).join('')}</ul>` : '';
}
function generationDetails(job) {
  const message = job.error || job.providerError?.message ||
    (job.status === 'failed' ? 'No error message was recorded for this job.' : '');
  const summary = message ? `<section class="error generation-error" aria-labelledby="generation-error-title">
    <h3 id="generation-error-title">${job.status === 'failed' ? 'Article generation failed' : 'Latest generation error'}</h3>
    <p>${e(message)}</p>${generationFailureMarkup(job)}${job.failure && typeof job.failure.retryable === 'boolean' ? `<p>${job.failure.retryable ? 'Technical failure: eligible for a controlled retry.' : 'Not eligible for automatic retry; review the reason.'}</p>` : ''}${failureDetails(job)}
    ${job.retryAt ? `<p>Retry due · ${e(new Date(job.retryAt).toLocaleString())}</p>` : ''}
    ${job.rewriteId ? '<p>A fresh job was queued for this topic. See Activity for its progress.</p>' : ''}
    ${job.stage ? `<p>Stage · ${e(job.stage)}</p>` : ''}
    ${job.status === 'failed' && job.failure?.retryable && !job.rewriteId && !job.news ? `<div class="actions">${btn('retry-technical','Retry technical failure',job.id,'primary')}</div>` : ''}
  </section>` : '';
  return openDialog('Generation details', `${summary}<h3>Job response</h3><pre>${e(JSON.stringify(job, null, 2))}</pre>`, true);
}
function siteDeliveryDocumentation(site) {
  const base = location.origin, endpoint = `${base}/api/v1/sites/${encodeURIComponent(site.id)}/articles`;
  const slug = data.articles.find(article => article.siteId === site.id && article.status === 'published' && article.slug)?.slug || 'ARTICLE_SLUG';
  const listing = `${endpoint}?limit=12&offset=0`, detail = `${endpoint}/${encodeURIComponent(slug)}`;
  const environment = `AUTOBLOG_BASE_URL=${base}\nAUTOBLOG_SITE_ID=${site.id}\nAUTOBLOG_API_KEY=YOUR_WEBSITE_DELIVERY_KEY`;
  const example = url => `const response = await fetch(\n  ${JSON.stringify(url)},\n  { headers: { Authorization: \`Bearer \${process.env.AUTOBLOG_API_KEY}\` } }\n);\nif (!response.ok) throw new Error(\`AutoBlog HTTP \${response.status}\`);\nconst result = await response.json();`;
  const snippets = { listing, detail, environment, 'listing-code': example(listing), 'detail-code': example(detail) };
  const guide = deliveryResources ? `# ${site.name} — API Integration\n\nReceiving website: ${site.url}\nWebsite ID: ${site.id}\n\n` + deliveryResources.guide.replaceAll('https://autoblogging.snaprytr.com', base).replaceAll('YOUR_WEBSITE_ID', site.id).replaceAll('how-to-plan-a-software-development-roadmap', slug) : '';
  const openapi = deliveryResources ? JSON.parse(JSON.stringify(deliveryResources.openapi)) : null;
  if (openapi) {
    openapi.info.title = `${site.name} — Article Delivery API`;
    openapi.servers = [{ url: base, description: 'AutoBlog API host' }];
    for (const path of Object.values(openapi.paths)) for (const operation of Object.values(path)) {
      for (const parameter of operation.parameters || []) {
        if (parameter.name === 'siteId') parameter.schema = { ...parameter.schema, default: site.id, example: site.id };
        if (parameter.name === 'slug') parameter.schema = { ...parameter.schema, example: slug };
      }
    }
  }
  return { snippets, guide, openapi, slug };
}
function mcpIntegration() {
  return heading('MCP connection', 'Connect AI assistants with separate read and management permissions.') + `<section class="panel"><div class="panel-head"><h2>MCP connection for AI assistants</h2>${btn('download-mcp-guide', 'Download MCP setup guide')}</div><div class="panel-body"><p>Endpoint: <code>${e(location.origin)}/mcp</code></p><p>Account ID for <code>MCP_USER_ID</code>: <code>${e(data.user.id)}</code></p><p class="subtext">Configure separate <code>MCP_READ_TOKEN</code> and <code>MCP_MANAGE_TOKEN</code> secrets in hosting. Read access includes drafts and progress; management also queues articles, resyncs websites and controls publication. Both follow this account’s workspace permissions. Optionally restrict website IDs with <code>MCP_SITE_IDS</code>.</p><p class="help">Connect with Streamable HTTP and an Authorization: Bearer header. Download the guide for tools, environment settings and client examples. These credentials are separate from website delivery keys.</p></div></section>` + `<section class="panel"><div class="panel-body"><h2>Connecting a website?</h2><p class="subtext">Use the REST delivery APIs for published article listings and full article pages. Both integrations are available independently with their own credentials.</p>${btn('nav-api', 'Open REST API documentation')}</div></section>`;
}
function integration() {
  const site = data.sites.find(item => item.id === selectedSite);
  const selector = `<section class="panel"><div class="api-site-picker"><div><label for="api-documentation-site">Documentation for website</label><select id="api-documentation-site"><option value="">Select a website…</option>${data.sites.map(item => `<option value="${e(item.id)}" ${item.id === selectedSite ? 'selected' : ''}>${e(item.name)} · ${e(item.url)}</option>`).join('')}</select></div><p class="subtext">Choose a connected website to get its own endpoints, examples and downloadable documentation. Your selection is saved.</p></div></section>`;
  const title = heading('Delivery API documentation', 'REST APIs for your website: article listing and full article details.') + `<section class="panel"><div class="panel-body"><h2>REST API integration</h2><p class="subtext">Use your existing website delivery key and endpoints below. MCP is an additional connection option for AI assistants.</p>${btn('nav-mcp', 'Open MCP connection')}</div></section>`;
  if (!data.sites.length) return title + `<section class="panel">${empty('⤴', 'Add a website first', 'Each website has its own delivery ID and API key.', btn('site', '+ Add website', '', 'primary'))}</section>`;
  if (!site) return title + selector + `<section class="panel">${empty('⤴', 'Choose a website above', 'Listing and detail documentation will use the selected website’s ID. No website is selected automatically.')}</section>`;
  const docs = siteDeliveryDocumentation(site), slug = docs.slug, snippet = (key, label) => `<div class="api-example"><div class="api-example-head"><strong>${label}</strong>${btn('copy-api-snippet', 'Copy', key)}</div><pre>${e(docs.snippets[key])}</pre></div>`;
  return title + selector + (deliveryLoadError ? `<div class="notice warning"><div><strong>Full guide temporarily unavailable</strong>${e(deliveryLoadError)} ${btn('reload-api-docs', 'Retry loading guide')}</div></div>` : '') + `<section class="panel"><div class="panel-head"><div><h2>${e(site.name)} integration</h2><p class="help">${e(site.url)} · Website ID: <code>${e(site.id)}</code></p></div><div class="actions">${btn('copy-api-guide', 'Copy full guide', site.id)}${btn('download-api-guide', 'Download guide (.md)', site.id)}${btn('download-api-openapi', 'Download OpenAPI', site.id)}</div></div><div class="panel-body"><h3>Authentication</h3><p class="subtext">Call both APIs from your receiving website’s backend with <code>Authorization: Bearer YOUR_WEBSITE_DELIVERY_KEY</code>. Keep the key private. These documentation exports contain placeholders, never your real key.</p><div class="actions api-key-actions">${btn('key', site.hasApiKey ? 'Rotate delivery key' : 'Create delivery key', site.id, 'primary')}</div>${snippet('environment', 'Receiving website environment')}</div></section>
  <div class="api-endpoint-grid"><section class="panel"><div class="panel-head"><h2>1. Article listing</h2><span class="badge">GET</span></div><div class="panel-body"><p class="subtext">Use for your website’s blog listing and article cards.</p>${snippet('listing', 'Listing endpoint')}${snippet('listing-code', 'Backend JavaScript example')}<h3>Pagination</h3><p class="subtext"><code>limit</code>: 1–100 (default 20). <code>offset</code>: 0 or greater (default 0). For page two with 12 articles, use <code>offset=12</code>.</p><h3>Response</h3><pre>${e(JSON.stringify({ articles: ['ARTICLE_OBJECT'], total: 25, offset: 0, limit: 12 }, null, 2))}</pre><p class="help">Newest publications first. Each entry currently includes full content and HTML. Use title, slug, excerpt, coverImage and publishedAt for your cards.</p></div></section>
  <section class="panel"><div class="panel-head"><h2>2. Article details</h2><span class="badge">GET</span></div><div class="panel-body"><p class="subtext">Use for a complete article page on your website.</p>${snippet('detail', 'Article details endpoint')}${snippet('detail-code', 'Backend JavaScript example')}<h3>Which article?</h3><p class="subtext">Use <code>slug</code> from the listing, not the article ID. ${docs.snippets.detail.endsWith('/ARTICLE_SLUG') ? 'Replace ARTICLE_SLUG with a published article slug.' : 'The example uses a published article from this website.'}</p><h3>Response</h3><pre>${e(JSON.stringify({ article: { title: 'Article title', slug, html: '<article>Complete article HTML</article>', sections: [], coverImage: { url: 'IMAGE_URL', alt: 'Image description' } } }, null, 2))}</pre><p class="help">Abbreviated example. Full responses also include FAQs, references, author profile, visual summary, comparison table, tags and metadata.</p></div></section></div>
  <section class="panel"><div class="panel-head"><h2>Render and troubleshoot</h2></div><div class="panel-body api-reference"><div><h3>Rendering</h3><p>Use <code>article.html</code> for the complete article fragment, or build your own components from <code>sections</code>. The HTML already includes its title, cover and inline images. Load /article.css from this API host for cover images, visual summaries, FAQs and related links. Add your website metadata, canonical URL and sitemap entries.</p></div><div><h3>Publication and images</h3><p>Only published articles are delivered. Drafts and future scheduled articles are excluded. Image URLs are absolute; allow the API host in your image configuration and display images only when their URLs are present.</p></div><div><h3>Errors</h3><p><strong>400:</strong> invalid pagination. <strong>401:</strong> incorrect, rotated or mismatched website key. <strong>404:</strong> wrong slug or unpublished article. <strong>500:</strong> backend failure—save the request ID. Handle empty/non-JSON hosting errors separately.</p></div></div></section>
  <section class="panel"><details class="api-full-guide"><summary>Complete integration guide for ${e(site.name)} — JavaScript, PHP, cURL, fields and checklist</summary><pre>${e(docs.guide || 'The full guide could not be loaded. Use the endpoint documentation above and retry loading the guide.')}</pre></details></section>`;
}
function downloadApiFile(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type })), link = document.createElement('a');
  link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
}
async function openFullArticle(id, pushRoute = true) {
  const { article } = await api(`/api/articles/${id}`);
  articleReturnPage = page === 'article' ? articleReturnPage : page;
  viewingArticle = article;
  page = 'article';
  saveViewState();
  if (pushRoute && typeof history !== 'undefined') history.pushState({}, '', routeUrl('article', id));
  render();
}
function fullArticleView() {
  if (!viewingArticle) return empty('▤', 'Article unavailable', 'Return to the article library and select an article.', btn('nav-review', 'Back to article library', '', 'primary'));
  const article = viewingArticle, site = data.sites.find(item => item.id === article.siteId);
  const published = article.publishedAt ? new Date(article.publishedAt).toLocaleString('en', { timeZone: site?.timezone }) : null;
  return `<div class="reader-toolbar">${btn('back-article', '← Back')}<div class="actions">${badge(article.status)}${btn('copy-article', 'Copy article', article.id)}${btn('download-article', 'Download Word', article.id, 'primary')}${btn('edit-article', article.status === 'published' ? 'Article details' : 'Review / edit', article.id)}${article.status === 'published' ? btn('unpublish', 'Unpublish', article.id, 'danger') : ''}</div></div><section class="reader-page"><header class="reader-hero"><div class="eyebrow">${e(site?.name || 'Article')}${article.content.category ? ` · ${e(article.content.category)}` : ''}</div><h1>${e(article.content.title)}</h1><p>${e(article.content.excerpt)}</p><div class="reader-meta">By ${e(article.content.author)} · Revision ${article.revision}${published ? ` · Published ${e(published)} ${e(site?.timezone || '')}` : ''}${article.content.tags?.length ? ` · ${article.content.tags.map(e).join(', ')}` : ''}</div></header><div class="reader-content">${article.html}</div>${article.research?.sources?.length ? `<footer class="reader-sources"><h2>Research sources</h2><ol>${article.research.sources.map(source => `<li><a href="${e(source.url)}" target="_blank" rel="noopener noreferrer">${e(source.title)}</a></li>`).join('')}</ol></footer>` : ''}</section>`;
}
function articleExportHtml(article, site) {
  const published = article.publishedAt ? new Date(article.publishedAt).toLocaleString('en', { timeZone: site?.timezone }) : '';
  const articleBody = article.html.replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/i, '').replace(/<p\b[^>]*class=["']byline["'][^>]*>[\s\S]*?<\/p>/i, '');
  const sources = article.research?.sources?.length ? `<h2>Research sources</h2><ol>${article.research.sources.map(source => `<li><a href="${e(source.url)}">${e(source.title)}</a></li>`).join('')}</ol>` : '';
  return `<h1>${e(article.content.title)}</h1><p><strong>${e(article.content.excerpt)}</strong></p><p>By ${e(article.content.author)} · ${e(site?.name || 'Article')} · Revision ${article.revision}${published ? ` · Published ${e(published)} ${e(site?.timezone || '')}` : ''}</p>${articleBody}${sources}`;
}
function exportDocument(article, site) {
  const body = articleExportHtml(article, site);
  return `<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><title>${e(article.content.title)}</title><style>@page{margin:1in}body{font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.55;color:#1d2c26}h1{font-size:26pt;margin-bottom:12pt}h2{font-size:18pt;margin-top:24pt}h3{font-size:14pt;margin-top:18pt}p{margin:0 0 10pt}.direct-answer{background:#edf5ef;border-left:4pt solid #167255;padding:12pt}table{border-collapse:collapse;width:100%;margin:16pt 0}th,td{border:1pt solid #b9c8c0;padding:7pt;text-align:left}a{color:#12664d}</style></head><body>${body}</body></html>`;
}
function exportPlainText(html) {
  const node = document.createElement('div'); node.innerHTML = html;
  return node.innerText || node.textContent || '';
}
async function copyArticle(article, site) {
  const html = articleExportHtml(article, site), text = exportPlainText(html);
  if (navigator.clipboard?.write && globalThis.ClipboardItem) {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
  } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
  else throw new Error('Clipboard access is unavailable in this browser.');
}
function downloadArticle(article, site) {
  const documentHtml = exportDocument(article, site);
  const blob = new Blob(['\ufeff', documentHtml], { type: 'application/msword;charset=utf-8' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = `${article.content.slug || 'article'}.doc`;
  document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
}

let deskState;
function deskSite() {
  return data.sites.find(s=>s.url?.startsWith('https://taaweel.snapkodex.com/') && (!selectedSite || selectedSite===s.id));
}
function deskPage() {
  const site=deskSite();
  const header=page==='explore'
    ? heading('Knowledge explorer','Find source passages, inspect incoming links and plan a new article.',site?btn('knowledge','Sync and inspect',site.id):'')
    : heading('Newsroom','Investigate an event, review the evidence and schedule one analysis with three perspectives.',site?btn('news-new','+ Investigate an event',site.id,'primary'):'');
  return header+(site?'<div id="desk-content" class="desk" aria-live="polite">Loading Taaweel…</div>':empty('◎','Choose Taaweel','Select the Taaweel website from the workspace menu.'));
}
const resourceLink=(url,title)=>`<a href="${e(url)}" target="_blank" rel="noopener noreferrer">${e(title)}</a>`;
async function loadDesk(query='') {
  const node=document.getElementById('desk-content'), site=deskSite(), view=page;
  if (!node || !site) return;
  const state={id:site.id};
  deskState=state;
  try {
    const result=await api(`/api/sites/${site.id}/${view}?q=${encodeURIComponent(query)}`);
    if (state!==deskState || !node.isConnected) return;
    Object.assign(state,result);
    node.innerHTML=view==='explore'?knowledgeExplorer(result,query):newsroomView(site,result);
  } catch(error) { node.textContent=error.message; }
}
function knowledgeExplorer({groups,passages,opportunities,capabilities},query) {
  const total=key=>groups.reduce((sum,row)=>sum+Number(row[key]||0),0).toLocaleString();
  return `<section class="panel"><div class="panel-head"><h2>Taaweel · public index</h2><span>${total('indexed')} readable · ${total('discovered')} discovered · ${total('failed')} unavailable</span></div>
    <form id="desk-search" class="actions"><input name="query" aria-label="Find passages" placeholder="Try qalb, mercy or counting rules" maxlength="500" value="${e(query)}"><button class="primary" type="submit">Find passages</button></form>
    ${query && !passages.length?'<p>No matching indexed passages yet.</p>':''}
    ${passages.map(p=>`<details><summary>${e(p.title)} · ${e(p.score)}</summary>${resourceLink(p.url,p.url)}<p>${e(p.text)}</p></details>`).join('')}
    <details><summary>Coverage by topic cluster</summary>${groups.map(g=>`<p>${e(g.cluster)} · ${Number(g.indexed)} of ${Number(g.discovered)} indexed</p>`).join('')}</details>
    <details><summary>How the writer chooses links</summary>${capabilities.map(c=>`<p>${resourceLink(c.url,c.cluster)} · ${e(c.action)} · ${c.gated?'sign-in action only':e(c.role)}</p>`).join('')}</details></section>
    <section class="panel"><h2>Content opportunities</h2><p class="help">Incoming links count indexed pages. Review the suggested angle before adding it to the queue.</p>
    ${opportunities.map((o,i)=>`<div class="desk-row"><div><strong>${resourceLink(o.url,o.title||o.url)}</strong><p class="help">${e(o.cluster)} · ${o.inbound} incoming · ${o.covered?'similar article exists':'check coverage'}</p>
      <p>${e(o.angle)}</p><small>${e(o.headings.join(' · '))}</small></div>${btn('plan-source','Plan article',i)}</div>`).join('')||'<p>Sync website knowledge to discover article ideas.</p>'}</section>`;
}
function newsroomView(site,{dailyTime,automatic,dailyStatus,leads=[],feeds=[],checkedAt,errors=[],voices}) {
  const articles=data.articles.filter(a=>a.news && a.siteId===site.id);
  const jobs=data.jobs.filter(j=>j.news && j.siteId===site.id && j.status!=='completed');
  return `<section class="panel"><div class="panel-head"><h2>Editorial review · ${e(site.name)}</h2>${btn('desk-refresh','Refresh')}</div>
    <p class="help">${automatic ? (dailyTime ? 'Daily News · automatic from '+e(automatic.start)+' · '+e(dailyTime)+' PKT. Research starts at noon. Only verified stories are released. '+e(dailyStatus||'') : 'Daily News automation paused.') : 'Human approval is required.'} Your blog schedule stays unchanged.</p>
    <details><summary>${dailyTime?'Daily News release · '+e(dailyTime)+' · '+e(site.timezone):'Manual scheduling · Set a daily News release'}</summary>
    <form id="release-form" data-id="${e(site.id)}">${field('Daily News release in '+e(site.timezone),'time',dailyTime||'','time')}
    <p class="help">${automatic?'Daily stories require two independent reports and a final evidence check. Manual drafts still need approval.':'After this time the worker releases one article approved within the last 24 hours, unless News already has a release today.'} Leave blank to schedule stories manually.</p>
    <button type="submit">Save release time</button></form></details>
    ${jobs.map(job=>`<div class="desk-row"><div>${badge(job.status)} ${e(data.topics.find(t=>t.id===job.topicId)?.title)}<p>${e(job.error||job.stage)}</p></div><div class="actions">${btn('job','Evidence and job',job.id)}${job.status==='failed'?btn('news-retry','Revise sources',job.id):''}</div></div>`).join('')}
    ${articles.map(a=>`<div class="desk-row"><div>${badge(a.status)} ${e(a.title)}</div>${btn('edit-article',a.status==='published'?'View or correct':'Review story',a.id)}</div>`).join('')}
    ${!articles.length && !jobs.length?'<p>No news stories yet. Start with an event or choose a feed item below.</p>':''}</section>
    <section class="panel"><div class="panel-head"><h2>News discovery</h2><div class="actions">${btn('news-feeds','Manage feeds')}${feeds.length?btn('news-scan','Check now'):''}</div></div>
    <p class="help">${feeds.length} feeds · ${checkedAt?'Last checked '+e(new Date(checkedAt).toLocaleString()):'Add public RSS or Atom feeds for hourly checks.'} ${automatic && dailyTime ? 'Up to four daily attempts within the existing shared budget.' : 'No paid jobs start from a feed alone.'}</p>
    ${errors.map(url=>`<p>Could not read ${e(url)}</p>`).join('')}
    ${leads.map((l,i)=>`<div class="desk-row"><div>${resourceLink(l.url,l.title)}<div class="help">${e(l.date?.slice(0,10))} · ${1+l.alternates.length} source links</div></div>${btn('news-lead','Investigate',i)}</div>`).join('')}</section>
    <section class="panel"><h2>Editorial voices</h2>${voices.map(v=>`<details><summary>${e(v.name)}</summary><p>${e(v.brief)}</p></details>`).join('')}</section>`;
}
function investigate({title='',desk='',sources=''}={}) {
  openDialog('Investigate an event',`<form id="news-form" data-id="${e(deskState.id)}">${field('Event title','title',title,'text','required maxlength="200"')}
    <label>News desk<select name="desk">${deskState.desks.map(d=>`<option ${desk===d?'selected':''}>${e(d)}</option>`).join('')}</select></label>
    <p>Use public HTML sources. Include independent reports, the Qur’an with translator and a named tafsir. Check the edition and grading for any hadith.</p>
    <pre>report | https://…\nreport | https://…\nquran | https://… | 49:6 and translator\ntafsir | https://… | Scholar and edition</pre>
    ${area('Evidence sources','sources',sources,'One per line. Other types include official and hadith. Use up to 10 links.')}
    <p class="help">Queues a paid fact check and three independent writing calls if evidence checks pass. One job allowance is reserved. Charges may differ.</p>
    <div class="dialog-foot">${btn('close','Cancel')}<button class="primary" type="submit">Queue investigation</button></div></form>`);
}
function newsEditor(article,published) {
  const {news,content}=article;
  const citation=entry=>`<p>${resourceLink(news.sources[entry.id-1].url,'['+entry.id+'] '+news.sources[entry.id-1].title)} · ${e(news.sources[entry.id-1].record)}<br>“${e(entry.quote)}” ${e(entry.note)}</p>`;
  return `<details open><summary>Evidence review · ${e(news.desk)}</summary>
    <p>These are machine assessments. Check original reporting, independence and religious context before approval.</p>
    ${news.packet.claims.map(c=>`<section>${badge(c.status)} ${e(c.text)}${c.evidence.map(citation).join('')}</section>`).join('')}
    <strong>Religious references</strong>${news.packet.scriptural.map(citation).join('')}</details>
    <form id="article-fields"><fieldset ${published?'disabled':''}>
    ${field('Headline','news-title',content.title)}${field('URL slug','news-slug',content.slug)}
    ${area('Summary','news-excerpt',content.excerpt)}${area('Search description','news-meta',content.metaDescription)}
    ${content.sections.map((s,i)=>`<h3>${['Report','Burhān','Hikmah','Basīrah','Verification'][i]}</h3>${field('Heading','news-heading-'+i,s.heading)}${area('Paragraphs','news-body-'+i,s.paragraphs.join('\n\n'),'Separate paragraphs with a blank line. Keep [ref:1] citation markers.') }`).join('')}
    ${news.correctionRequired?area('Public correction note','news-correction','','Explain what changed and why. At least 10 characters.'):''}</fieldset></form>`;
}


function render() {
  const pages = [['automation', '▷', 'Automation'], ['overview', '◫', 'Overview'], ['websites', '⌘', 'Websites'], ['topics', '≡', 'Topic queue'], ['review', '▤', 'Article library'], ['calendar', '▦', 'Calendar'], ['explore','◎','Knowledge'], ['newsroom','◩','Newsroom'], ['relay', '↗', 'Relay publishing'], ['activity', '↻', 'Activity'], ['api', '⤴', 'Delivery API'], ['mcp', '⌘', 'MCP connection']];
  const views = { automation: automationPage, overview, websites, topics: topicsPage, review: () => heading('Article library', 'Review the evidence, refine the draft, and approve the exact version you read.') + `<section class="panel">${articleTable(filtered(data.articles))}</section>`, calendar, explore:deskPage, newsroom:deskPage, relay: relayPublishing, activity: jobsPage, api: integration, mcp: mcpIntegration, article: fullArticleView };
  const pageLabel = page === 'article' ? 'Full article' : pages.find(item => item[0] === page)?.[2];
  app.innerHTML = `<div class="shell"><aside class="sidebar">${studioLogo}<p class="brand-credit">${studioCredit}</p><div class="workspace-label">WORKSPACE</div><div class="workspace-card">${e(data.user.name)}<small>Multi-website publishing</small></div><nav>${pages.map(([id, icon, label]) => `<button data-action="nav-${id}" class="${page === id ? 'active' : ''}"><span class="nav-icon">${icon}</span>${label}${id === 'review' && data.articles.filter(a => a.status === 'draft').length ? `<span class="nav-count">${data.articles.filter(a => a.status === 'draft').length}</span>` : ''}</button>`).join('')}</nav><div class="sidebar-bottom"><div class="local-badge"><span class="dot"></span> Local development · v0.2</div>${btn('logout', 'Sign out', '', 'ghost')}</div></aside><main class="main"><header class="topbar"><div>Workspace &nbsp; / &nbsp; ${e(pageLabel || '')}</div><div class="topbar-right"><select id="site-filter" aria-label="Filter by website"><option value="">All websites</option>${data.sites.map(s => `<option value="${s.id}" ${selectedSite === s.id ? 'selected' : ''}>${e(s.name)}</option>`).join('')}</select><div class="avatar" title="${e(data.user.email)}">${e(data.user.name.slice(0, 2).toUpperCase())}</div></div></header><div class="content ${page === 'article' ? 'reader-layout' : ''}">${views[page]() }</div></main></div>`;
  if (['explore','newsroom'].includes(page)) void loadDesk();
}
const websiteSuggestionFields = ['audience', 'brandVoice', 'imageStyle', 'approvedLinks'];
const websiteSuggestionState = new WeakMap();
const formatApprovedLinks = (links = []) => links.map(link => `${link.url} | ${link.title}${link.service ? ' | service' : ''}`).join('\n');

async function loadWebsiteSuggestions(form, explicit = false) {
  const state = websiteSuggestionState.get(form);
  const urlField = form.elements.namedItem('url');
  const url = urlField.value.trim();
  const status = form.querySelector('#website-suggestions-status');
  if (!url || !urlField.validity.valid) {
    state.request++;
    state.pending = null;
    status.textContent = explicit ? 'Enter the public website URL first.' : '';
    return;
  }
  if (state.pending && state.url === url) return state.pending;
  if (url !== state.url) {
    for (const [name, value] of state.filled) {
      const field = form.elements.namedItem(name);
      if (!state.touched.has(name) && field.value === value) field.value = '';
    }
    state.filled.clear();
  }
  const blanks = websiteSuggestionFields.filter(name => {
    const field = form.elements.namedItem(name);
    return !field.value.trim() && (!state.touched.has(name) || explicit);
  });
  if (!blanks.length) {
    if (explicit) status.textContent = 'Clear any field you want to refill, then look up suggestions again.';
    return;
  }
  const request = ++state.request;
  state.url = url;
  status.textContent = 'Reading the website for suggestions…';
  const pending = (async () => {
    try {
      const { suggestions } = await api('/api/site-settings/suggestions', 'POST', { url });
      if (!form.isConnected || state.request !== request || urlField.value.trim() !== url) return;
      const items = { ...suggestions, approvedLinks: formatApprovedLinks(suggestions.approvedLinks) };
      let filled = 0;
      for (const name of blanks) {
        const field = form.elements.namedItem(name);
        if (field.value.trim() || !items[name] || state.editedAt.get(name) === request) continue;
        field.value = items[name];
        state.filled.set(name, items[name]);
        filled++;
      }
      status.textContent = filled
        ? 'Website suggestions added. Review or edit them before saving.'
        : 'The website did not provide suggestions for the empty fields.';
    } catch (error) {
      if (form.isConnected && state.request === request && urlField.value.trim() === url) status.textContent = error.message;
    }
  })();
  state.pending = pending;
  await pending;
  if (state.pending === pending) state.pending = null;
}

function siteDialog(id) {
  const site = data.sites.find(s => s.id === id);
  const image = site?.imageGeneration || {}, available = data.provider.images || { configured: {}, defaults: {}, models: {} };
  const defaultProvider = image.provider || (available.configured.gemini ? 'gemini' : available.configured.openai ? 'openai' : 'none');
  const defaultModel = image.model || available.defaults[defaultProvider] || '';
  const modelOptions = Object.values(available.models || {}).flat().map(model => `<option value="${e(model.id)}">${e(model.label)}</option>`).join('');
  openDialog(site ? 'Website settings' : 'Add a website', `<form id="site-form" data-id="${e(id || '')}">${field('Website name', 'name', site?.name, 'text', 'required maxlength="100" placeholder="e.g. Acme Insights"')}${field('Website URL', 'url', site?.url, 'url', 'required placeholder="https://example.com"')}<div class="form-grid"><div>${field('Publishing timezone', 'timezone', site?.timezone || 'Asia/Karachi', 'text', 'required')}</div><div>${field('Monthly article target', 'monthlyVolume', site?.monthlyVolume || 12, 'number', 'min="1" max="10000" required')}</div><div>${field('Monthly AI budget (USD)', 'monthlyBudget', site ? site.monthlyBudgetCents / 100 : 25, 'number', 'min="0" step="0.01" required')}</div><div>${field('Reserved allowance per job (USD)', 'jobBudget', site ? site.jobBudgetCents / 100 : 1, 'number', 'min="0" step="0.01" required')}</div><div>${field('Maximum drafts awaiting review', 'reviewCapacity', site?.reviewCapacity || 5, 'number', 'min="1" max="1000" required')}</div></div><span class="help">Budget reservations control whether a job starts. Actual provider charges are not yet reconciled.</span><div class="actions website-suggestions"><button type="button" data-action="website-suggestions">Look up website suggestions</button></div><p id="website-suggestions-status" class="help" aria-live="polite"></p>${area('Target audience', 'audience', site?.audience, '')}${area('Brand voice and editorial guidance', 'brandVoice', site?.brandVoice)}${area('Approved internal links', 'approvedLinks', formatApprovedLinks(site?.approvedLinks), 'One per line: URL | Label | service (mark at least one service link). Add 3–5 links on this website’s origin before generating.')}<details open><summary>Article images</summary><div class="form-grid"><div><label for="imageProvider">Image provider</label><select id="imageProvider" name="imageProvider"><option value="none" ${defaultProvider === 'none' ? 'selected' : ''}>No automatic images</option><option value="gemini" ${defaultProvider === 'gemini' ? 'selected' : ''}>Gemini${available.configured.gemini ? ' · ready' : ' · key required'}</option><option value="openai" ${defaultProvider === 'openai' ? 'selected' : ''}>OpenAI${available.configured.openai ? ' · ready' : ' · key required'}</option></select></div><div>${field('Image model', 'imageModel', defaultModel, 'text', 'list="image-model-options" placeholder="Model ID"')}<datalist id="image-model-options">${modelOptions}</datalist></div><div><label for="imageQuality">Image quality</label><select id="imageQuality" name="imageQuality"><option value="low" ${image.quality !== 'medium' && image.quality !== 'high' ? 'selected' : ''}>Low · economical</option><option value="medium" ${image.quality === 'medium' ? 'selected' : ''}>Medium</option><option value="high" ${image.quality === 'high' ? 'selected' : ''}>High</option></select></div><div>${field('Images inside each article', 'inlineImageCount', image.inlineImageCount ?? 2, 'number', 'min="0" max="4" required')}</div></div>${area('Website image style', 'imageStyle', image.style, 'Optional. Example: clean editorial vector diagrams, warm white background, navy forms, muted green accent, no gradients. The same direction is applied to every article image.')}<label><input type="checkbox" name="autoGenerateImages" ${image.autoGenerate ? 'checked' : ''}>Automatically generate one cover image and the selected number of useful article images</label><span class="help">The system selects sections where a diagram or explanatory visual adds the most value. Model IDs remain editable so any supported small or large image model can be selected. Generated files are stored by this installation and delivered with the article. Provider charges are currently unreconciled.</span></details>${site ? `<label><input type="checkbox" name="generationPaused" ${site.generationPaused ? 'checked' : ''}>Pause new AI generation</label><label><input type="checkbox" name="publicationPaused" ${site.publicationPaused ? 'checked' : ''}>Pause scheduled publication</label>` : ''}<div class="dialog-foot">${btn('close', 'Cancel')}<button class="primary" type="submit">${site ? 'Save settings' : 'Add website'}</button></div></form>`);
  const form = modal.querySelector('#site-form');
  if (!form) return;
  websiteSuggestionState.set(form, { url: site?.url || '', request: 0, touched: new Set(), filled: new Map(), editedAt: new Map() });
  if (site && !site.editorialReviewed) void loadWebsiteSuggestions(form);
}
function topicDialog() {
  if (!data.sites.length) return siteDialog();
  openDialog('Add a topic', `<form id="topic-form"><label for="topic-site">Website</label><select name="siteId" id="topic-site">${data.sites.map(s => `<option value="${s.id}" ${s.id === selectedSite ? 'selected' : ''}>${e(s.name)}</option>`).join('')}</select>${field('Question or article title', 'title', '', 'text', 'required minlength="5" maxlength="200" placeholder="What does your audience want to know?"')}${area('Brief', 'brief', '', 'Describe the reader’s question and what the article should add. For Taaweel, paste links to specific pages you want researched.')}<div class="form-grid"><div>${field('Content group', 'group', 'General')}</div><div><label for="priority">Priority</label><select id="priority" name="priority"><option value="1">High</option><option value="2" selected>Normal</option><option value="3">Low</option></select></div></div><div class="dialog-foot">${btn('close', 'Cancel')}<button type="submit" class="primary">Add to queue</button></div></form>`);
}
async function articleDialog(id) {
  const { article } = await api(`/api/articles/${id}`); editingArticle = article;
  const report = article.validation, published = article.status === 'published';
  openDialog('Article review', `<p class="subtext">${e(siteName(article.siteId))} · Revision ${article.revision} · ${badge(article.status)}</p><div class="validation"><strong>${report.valid ? '✓ Structural checks pass' : `${report.errors.length} checks need attention`} · ${report.bodyWords} body words · ${report.score}/100 structure score</strong>${report.errors.length ? `<ul>${report.errors.map(x => `<li>${e(x)}</li>`).join('')}</ul>` : ''}${report.warnings.map(w => `<p>${e(w)}</p>`).join('')}<span class="help">Formatting checks cannot verify factual accuracy. Review each source and its evidence before approval.</span></div>${article.rejectionReason ? `<div class="notice warning">${e(article.rejectionReason)}</div>` : ''}<div class="editor-layout"><div><label>Article editor</label><span class="help">Save to refresh the preview and checks. Saving changes clears approval and scheduling.</span>${article.news ? newsEditor(article,published) : articleEditor(article.content, published)}${published ? '' : btn('save-article', 'Save & validate', article.id, 'primary')}${article.research ? `<details><summary>Research memo and sources</summary><pre>${e(article.research.memo)}</pre><ul>${article.research.sources.map(s => `<li><a href="${e(s.url)}" target="_blank" rel="noopener noreferrer">${e(s.title)}</a>${s.kind === 'first_party' ? ' · Taaweel source' : ''}</li>`).join('')}</ul></details>` : ''}</div><div><label>Reader preview · last saved revision</label><div class="preview">${article.html}</div></div></div><div class="dialog-foot">${btn('view-article', 'View full page', article.id, 'primary')}${['draft', 'rejected'].includes(article.status) ? btn('reject', 'Reject with reason', article.id) + btn('approve', 'Review & approve', article.id, 'primary') : ''}${['approved', 'scheduled'].includes(article.status) ? btn('reject', 'Return for changes', article.id) + btn('schedule', 'Schedule publication', article.id, 'primary') : ''}${published ? btn('unpublish', 'Unpublish', article.id, 'danger') : ''}${btn('close', 'Close')}</div>`, true);
}
function articleEditor(content, published) {
  const record = data.sites.find(s => s.id === editingArticle.siteId);
  const site = {...record, approvedLinks:[...record.approvedLinks,...(editingArticle.contextLinks||[]).filter(l=>!l.gated)]};
  const summary = content.visualSummary || { steps: [] }, author = content.authorBio || {}, cta = content.callToAction || {};
  return `<form id="article-fields"><fieldset ${published ? 'disabled' : ''}>${field('Title', 'article-title', content.title)}${field('URL slug', 'article-slug', content.slug)}<div class="form-grid"><div>${field('Category', 'article-category', content.category)}</div><div>${field('Author attribution', 'article-author', content.author)}</div></div>${area('Quick answer', 'article-answer', content.directAnswer, 'Displayed in a highlighted answer block near the top of the article.')}<details open><summary>Cover image</summary>${imageFields(content.coverImage, 'cover', 'Cover image', 'cover', 0, published)}</details><details open><summary>Article sections and subsections</summary><div id="section-fields">${content.sections.map((s, i) => sectionFields(s, i, published)).join('')}</div>${published ? '' : btn('add-section', '+ Add section')}</details><details open><summary>Visual step summary</summary>${field('Summary title', 'visual-summary-title', summary.title)}${area('Summary description', 'visual-summary-description', summary.description)}${area('Steps (one per line: title | description)', 'visual-summary-steps', (summary.steps || []).map(step => `${step.title} | ${step.description}`).join('\n'))}${field('Summary caption', 'visual-summary-caption', summary.caption)}</details><details><summary>Search metadata</summary>${area('Excerpt', 'article-excerpt', content.excerpt)}${area(new URL(site.url).hostname === 'taaweel.snapkodex.com' ? 'Meta description' : 'Meta description (150–160 characters)', 'article-description', content.metaDescription)}${field('Primary keyword', 'article-keyword', content.primaryKeyword)}${field('Search intent', 'article-intent', content.searchIntent)}${field('Tags, separated by commas', 'article-tags', content.tags.join(', '))}</details><details><summary>Comparison table</summary>${field('Table title', 'article-table-title', content.table.title)}${area('Table introduction', 'article-table-intro', content.table.intro)}${field('Column headings, separated by |', 'article-headers', content.table.headers.join(' | '))}${area('Table rows (one row per line, separate columns with |)', 'article-rows', content.table.rows.map(r => r.join(' | ')).join('\n'))}</details><details><summary>Frequently asked questions</summary><div id="faq-fields">${content.faqs.map((f, i) => faqFields(f, i)).join('')}</div>${published ? '' : btn('add-faq', '+ Add FAQ')}</details><details open><summary>Sources and evidence</summary><div id="source-fields">${content.references.map((r, i) => sourceFields(r, i)).join('')}</div>${published ? '' : btn('add-source', '+ Add source')}</details><details open><summary>Approved internal links</summary>${site.approvedLinks.length ? site.approvedLinks.map((l, i) => `<label><input type="checkbox" name="internal-link" value="${i}" ${content.internalLinks.some(x => x.url === l.url) ? 'checked' : ''}>${e(l.title)}${l.service ? ' · Service' : ''}<span class="help">${e(l.url)}</span></label>`).join('') : '<p class="help">Add approved links in Website settings first.</p>'}</details><details open><summary>Author profile</summary>${field('Profile name', 'author-bio-name', author.name)}${area('Author biography', 'author-bio-text', author.bio, 'Use verified or neutral information. Do not invent credentials or experience.')}</details><details open><summary>Closing call to action</summary>${field('CTA heading', 'cta-heading', cta.heading)}${area('CTA description', 'cta-description', cta.description)}${field('CTA button label', 'cta-label', cta.label)}${field('CTA approved URL', 'cta-url', cta.url, 'url', 'placeholder="https://…"')}</details></fieldset></form>`;
}
function imageFields(image = {}, prefix, label, target, index, published) { return `${image.url ? `<img class="editor-image-preview" src="${e(image.url)}" alt="${e(image.alt)}">` : ''}${field(`${label} URL`, `${prefix}-image-url`, image.url, 'url', 'placeholder="https://…"')}${field('Alternative text', `${prefix}-image-alt`, image.alt)}${field('Caption (optional)', `${prefix}-image-caption`, image.caption)}${area('AI image prompt', `${prefix}-image-prompt`, image.prompt, 'Save the article before generating. Image generation is a paid provider call.')} ${published ? '' : `<button type="button" data-action="generate-image" data-id="${e(editingArticle.id)}" data-target="${target}" data-index="${index}" data-prompt-id="${prefix}-image-prompt">Generate this image</button>`}`; }
function subsectionFields(sub = {}, sectionIndex, subIndex) { return `<div class="article-subsection">${field(`Subsection ${subIndex + 1} heading`, `section-${sectionIndex}-subsection-${subIndex}-heading`, sub.heading)}${area('Subsection paragraphs (separate with a blank line)', `section-${sectionIndex}-subsection-${subIndex}-paragraphs`, (sub.paragraphs || []).join('\n\n'))}${area('Subsection list items (one per line, optional)', `section-${sectionIndex}-subsection-${subIndex}-bullets`, (sub.bullets || []).join('\n'))}</div>`; }
function sectionFields(s, i, published = false) { return `<div class="article-section" data-section-index="${i}">${field(`Section ${i + 1} heading`, `section-${i}-heading`, s.heading)}${area('Paragraphs (separate with a blank line)', `section-${i}-paragraphs`, s.paragraphs.join('\n\n'))}${area('List items (one per line, optional)', `section-${i}-bullets`, s.bullets.join('\n'))}<details><summary>Section image</summary>${imageFields(s.image, `section-${i}`, `Section ${i + 1} image`, 'section', i, published)}</details><details><summary>Nested subsections</summary><div class="subsection-fields">${(s.subsections || []).map((sub, subIndex) => subsectionFields(sub, i, subIndex)).join('')}</div>${published ? '' : `<button type="button" data-action="add-subsection" data-section="${i}">+ Add subsection</button>`}</details></div>`; }
function faqFields(f, i) { return `<div class="article-faq">${field(`Question ${i + 1}`, `faq-${i}-question`, f.question)}${area('Answer', `faq-${i}-answer`, f.answer)}</div>`; }
function sourceFields(r, i) { return `<div class="article-source">${field(`Source ${i + 1} title`, `source-${i}-title`, r.title)}${field('Source URL', `source-${i}-url`, r.url, 'url')}${area('Which claims does this source support?', `source-${i}-evidence`, r.evidence)}</div>`; }
function readArticleFields() {
  const value = id => document.getElementById(id).value.trim();
  if (editingArticle.news) return {...editingArticle.content,title:value('news-title'),slug:value('news-slug'),excerpt:value('news-excerpt'),metaDescription:value('news-meta'),
    sections:editingArticle.content.sections.map((s,i)=>({...s,heading:value('news-heading-'+i),paragraphs:value('news-body-'+i).split(/\n\s*\n/).filter(Boolean)}))};
  const record = data.sites.find(s => s.id === editingArticle.siteId);
  const site = {...record, approvedLinks:[...record.approvedLinks,...(editingArticle.contextLinks||[]).filter(l=>!l.gated)]};
  const image = prefix => ({ url: value(`${prefix}-image-url`), alt: value(`${prefix}-image-alt`), caption: value(`${prefix}-image-caption`), prompt: value(`${prefix}-image-prompt`) });
  const summarySteps = value('visual-summary-steps').split('\n').filter(Boolean).map(line => { const [title, ...description] = line.split('|'); return { title: title.trim(), description: description.join('|').trim() }; });
  return { title: value('article-title'), slug: value('article-slug'), category: value('article-category'), author: value('article-author'), directAnswer: value('article-answer'), excerpt: value('article-excerpt'), metaDescription: value('article-description'), primaryKeyword: value('article-keyword'), searchIntent: value('article-intent'), tags: value('article-tags').split(',').map(s => s.trim()).filter(Boolean), coverImage: image('cover'),
    sections: [...document.querySelectorAll('#section-fields > .article-section')].map((sectionNode, i) => ({ heading: value(`section-${i}-heading`), paragraphs: value(`section-${i}-paragraphs`).split(/\n\s*\n/).filter(Boolean), bullets: value(`section-${i}-bullets`).split('\n').filter(Boolean), subsections: [...sectionNode.querySelectorAll('.article-subsection')].map((_, subIndex) => ({ heading: value(`section-${i}-subsection-${subIndex}-heading`), paragraphs: value(`section-${i}-subsection-${subIndex}-paragraphs`).split(/\n\s*\n/).filter(Boolean), bullets: value(`section-${i}-subsection-${subIndex}-bullets`).split('\n').filter(Boolean) })).filter(sub => sub.heading || sub.paragraphs.length || sub.bullets.length), image: image(`section-${i}`) })).filter(s => s.heading || s.paragraphs.length || s.bullets.length || s.subsections.length),
    visualSummary: { title: value('visual-summary-title'), description: value('visual-summary-description'), steps: summarySteps, caption: value('visual-summary-caption') },
    table: { title: value('article-table-title'), intro: value('article-table-intro'), headers: value('article-headers').split('|').map(s => s.trim()), rows: value('article-rows').split('\n').filter(Boolean).map(r => r.split('|').map(s => s.trim())) },
    faqs: [...document.querySelectorAll('.article-faq')].map((_, i) => ({ question: value(`faq-${i}-question`), answer: value(`faq-${i}-answer`) })).filter(f => f.question || f.answer),
    references: [...document.querySelectorAll('.article-source')].map((_, i) => ({ title: value(`source-${i}-title`), url: value(`source-${i}-url`), evidence: value(`source-${i}-evidence`) })).filter(r => r.title || r.url || r.evidence), authorBio: { name: value('author-bio-name'), bio: value('author-bio-text') }, callToAction: { heading: value('cta-heading'), description: value('cta-description'), label: value('cta-label'), url: value('cta-url') },
    internalLinks: [...document.querySelectorAll('input[name=internal-link]:checked')].map(node => { const { title, url } = site.approvedLinks[Number(node.value)]; return editingArticle.content.internalLinks.find(l=>l.url===url) || { title, url }; }) };
}
document.addEventListener('input', event => {
  if (event.target.closest('#article-fields')) editingArticle.dirty = true;
  const form = event.target.closest('#site-form');
  if (form && websiteSuggestionFields.includes(event.target.name)) {
    const state = websiteSuggestionState.get(form);
    state.touched.add(event.target.name);
    state.editedAt.set(event.target.name, state.request);
    state.filled.delete(event.target.name);
  }
});
document.addEventListener('change', event => {
  if (event.target.id === 'url' && event.target.form?.id === 'site-form') void loadWebsiteSuggestions(event.target.form);
  if (['site-filter', 'website-summary-select', 'api-documentation-site', 'relay-website'].includes(event.target.id)) selectWebsite(event.target.value);
  if (event.target.id === 'calendar-date' && validDate(event.target.value)) {
    calendarDate = event.target.value; calendarMonth = calendarDate.slice(0, 7); syncViewUrl(false); render();
  }
});
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]'); if (!button) return;
  event.preventDefault(); const action = button.dataset.action, id = button.dataset.id;
  button.disabled = true;
  try {
    if (action === 'desk-refresh') return await refresh();
    if (action === 'news-new') { if (!deskState?.desks) throw new Error('Wait for the newsroom to finish loading.'); return investigate(); }
    if (action === 'news-lead') {
      const lead=deskState.leads[Number(id)];
      return investigate({title:lead.title,sources:[lead.url,...lead.alternates].map(url=>'report | '+url).join('\n')});
    }
    if (action === 'news-retry') {
      const {job}=await api('/api/jobs/'+id);
      const topic=data.topics.find(t=>t.id===job.topicId);
      return investigate({title:topic.title,desk:topic.group,sources:job.sources.map(s=>[s.kind,s.url,s.record].filter(Boolean).join(' | ')).join('\n')});
    }
    if (action === 'news-feeds') return openDialog('News discovery',`<form id="feeds-form" data-id="${e(deskState.id)}">${area('Public RSS or Atom feeds','feeds',(deskState.feeds||[]).join('\n'),'One public HTTPS URL per line, up to eight. Leave empty to stop monitoring. Do not include secrets. Saving clears old leads.')}<div class="dialog-foot"><button type="submit" class="primary">Save feeds</button></div></form>`);
    if (action === 'news-scan') { await api('/api/sites/'+deskState.id+'/newsroom/scan','POST',{}); return await loadDesk(); }
    if (action === 'plan-source') {
      const item=deskState.opportunities[Number(id)];
      return openDialog('Plan an article',`<form id="topic-form"><input type="hidden" name="siteId" value="${e(deskState.id)}"><input type="hidden" name="priority" value="2">${field('New reader question','title','','text','required minlength="5" maxlength="200"')}${field('Cluster','group',item.cluster)}${area('Brief and source','brief',item.angle+'\n'+item.url+'\n'+item.headings.join(' · '))}<button type="submit" class="primary">Add to topic queue</button></form>`);
    }
    if (action === 'calendar-expand') {
      if (expandedDays.has(id)) expandedDays.delete(id); else expandedDays.add(id);
      syncViewUrl(false); render(); document.querySelector(`[data-action="calendar-expand"][data-id="${id}"]`)?.focus?.(); return;
    }
    if (['calendar-prev', 'calendar-next', 'calendar-today'].includes(action)) {
      if (action === 'calendar-today') { calendarDate = dateKey(new Date()); calendarMonth = calendarDate.slice(0, 7); }
      else {
        const date = new Date(`${calendarMonth}-01T12:00:00Z`); date.setUTCMonth(date.getUTCMonth() + (action === 'calendar-prev' ? -1 : 1));
        const month = date.toISOString().slice(0, 7); if (validMonth(month)) { calendarMonth = month; calendarDate = ''; }
      }
      syncViewUrl(false); render(); document.querySelector(`[data-action="${action}"]`)?.focus?.(); return;
    }
    if (action.startsWith('nav-')) { if (action === 'nav-api') await loadDeliveryDocs(); navigatePage(action.slice(4)); return; }
    if (action === 'reload-api-docs') { await loadDeliveryDocs(); render(); return; }
    if (action === 'download-mcp-guide') {
      const { guide } = await api('/api/mcp-documentation');
      downloadApiFile('autoblog-mcp-setup.md', guide, 'text/markdown;charset=utf-8'); return;
    }
    if (['copy-api-snippet', 'copy-api-guide', 'download-api-guide', 'download-api-openapi'].includes(action)) {
      const site = data.sites.find(item => item.id === selectedSite);
      if (!site) throw new Error('Select a website first.');
      await loadDeliveryDocs();
      if (action !== 'copy-api-snippet' && !deliveryResources) throw new Error(deliveryLoadError || 'Full guide is unavailable.');
      const docs = siteDeliveryDocumentation(site);
      const filename = `autoblog-${site.id}`;
      if (action === 'download-api-guide') { downloadApiFile(`${filename}-guide.md`, docs.guide, 'text/markdown;charset=utf-8'); return toast('Website integration guide downloaded.'); }
      if (action === 'download-api-openapi') { downloadApiFile(`${filename}-openapi.json`, JSON.stringify(docs.openapi, null, 2), 'application/json'); return toast('Website OpenAPI specification downloaded.'); }
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable in this browser.');
      await navigator.clipboard.writeText(action === 'copy-api-guide' ? docs.guide : docs.snippets[id]);
      return toast('Website documentation copied.');
    }
    if (action === 'view-article') { if (modal.open) modal.close(); await openFullArticle(id); return; }
    if (action === 'back-article') { navigatePage(articleReturnPage || 'review'); return; }
    if (action === 'copy-article') { if (!viewingArticle) throw new Error('Open an article before copying it.'); await copyArticle(viewingArticle, data.sites.find(site => site.id === viewingArticle.siteId)); return toast('Article copied. You can paste it into Microsoft Word or another editor.'); }
    if (action === 'download-article') { if (!viewingArticle) throw new Error('Open an article before downloading it.'); downloadArticle(viewingArticle, data.sites.find(site => site.id === viewingArticle.siteId)); return toast('Microsoft Word file downloaded.'); }
    if (action === 'close') return modal.close();
    if (action === 'add-section') { const node = document.querySelector('#section-fields'); node.insertAdjacentHTML('beforeend', sectionFields({ heading: '', paragraphs: [], bullets: [] }, node.children.length)); return; }
    if (action === 'add-subsection') { const sectionIndex = Number(button.dataset.section), node = document.querySelectorAll('#section-fields > .article-section')[sectionIndex].querySelector('.subsection-fields'); node.insertAdjacentHTML('beforeend', subsectionFields({}, sectionIndex, node.children.length)); return; }
    if (action === 'generate-image') { if (editingArticle.dirty) throw new Error('Save the article before generating an image.'); const prompt = document.getElementById(button.dataset.promptId).value.trim(); await api(`/api/articles/${id}/images`, 'POST', { revision: editingArticle.revision, target: button.dataset.target, sectionIndex: Number(button.dataset.index), prompt }); await refresh(); await articleDialog(id); return toast('Image generated and added to the article.'); }
    if (action === 'add-faq') { const node = document.querySelector('#faq-fields'); node.insertAdjacentHTML('beforeend', faqFields({ question: '', answer: '' }, node.children.length)); return; }
    if (action === 'add-source') { const node = document.querySelector('#source-fields'); node.insertAdjacentHTML('beforeend', sourceFields({ title: '', url: '', evidence: '' }, node.children.length)); return; }
    if (action === 'toggle-auth') { register = !register; return authScreen(); }
    if (action === 'logout') { await api('/api/auth/logout', 'POST', {}); data = null; relayView = undefined; return authScreen(); }
    if (action === 'automation-settings') return automationDialog(id);
    if (action === 'automation-run') { await api(`/api/sites/${id}/automation/run`, 'POST', {}); await refresh(); return toast('Article queued. Check Activity to follow its progress.'); }
    if (action === 'automation-pause') { const config = data.sites.find(s => s.id === id).automation; await api(`/api/sites/${id}/automation`, 'POST', { ...config, enabled: false }); await refresh(); return toast('Automation paused. A paid call already running may finish.'); }
    if (action === 'site') return siteDialog(id);
    if (action === 'topic') return topicDialog();
    if (action === 'manual') { const { article } = await api(`/api/topics/${id}/draft`, 'POST', {}); await refresh(); return articleDialog(article.id); }
    if (action === 'edit-article') return await articleDialog(id);
    if (action === 'save-article') {
      const content = readArticleFields();
      await api(`/api/articles/${id}`, 'PUT', { revision: editingArticle.revision, content, correction:editingArticle.news ? document.getElementById("news-correction")?.value : undefined }); await refresh(); await articleDialog(id); return toast('Saved. Approval and scheduling have been cleared.');
    }
    if (action === 'generate') { await api(`/api/topics/${id}/generate`, 'POST', {}); await refresh(); return toast('Generation queued. Follow progress in Activity.'); }
    if (action === 'key') {
      openDialog('Website delivery key', `<p>This key allows read access to published articles for <strong>${e(siteName(id))}</strong>. Rotating it immediately invalidates the previous key.</p><div class="dialog-foot">${btn('close', 'Cancel')}${btn('confirm-key', 'Generate new key', id, 'primary')}</div>`); return;
    }
    if (action === 'confirm-key') {
      const result = await api(`/api/sites/${id}/key`, 'POST', {}); await refresh();
      return openDialog('Save your delivery key', `<p class="subtext">Shown only once. Store it in the consuming website’s server environment.</p><pre class="key-box">${e(result.key)}</pre><p class="help">Website ID: ${e(id)}</p><div class="dialog-foot">${btn('close', 'I’ve saved the key', '', 'primary')}</div>`);
    }
    if (action === 'knowledge') return knowledgeDialog(id);
    if (action === 'knowledge-sync') {
      await api(`/api/sites/${id}/knowledge/sync`, 'POST', {});
      await refresh();
      if (modal.open) await knowledgeDialog(id);
      return toast('Website sync queued. The worker will fetch public pages in the background.');
    }
    if (action === 'knowledge-search') {
      const query = document.getElementById('knowledge-query').value.trim();
      if (!query) throw new Error('Enter a subject to search.');
      const result = await api(`/api/sites/${id}/knowledge/search?q=${encodeURIComponent(query)}`);
      document.getElementById('knowledge-search-results').innerHTML = result.passages.map(passage => `<section><strong>${e(passage.title)}</strong><p class="help">${e(passage.url)} · relevance ${passage.score}</p><pre>${e(passage.text)}</pre></section>`).join('') || '<p>No indexed passages yet.</p>';
      return;
    }
    if (['knowledge-document', 'knowledge-download'].includes(action)) {
      const url = button.dataset.url || '';
      const { markdown } = await api(`/api/sites/${id}/knowledge/document${url ? '?url=' + encodeURIComponent(url) : ''}`);
      if (action === 'knowledge-download') return downloadApiFile(`${id}-website-knowledge.md`, markdown, 'text/markdown;charset=utf-8');
      return openDialog('Saved website page', `<pre class="knowledge-markdown">${e(markdown)}</pre><div class="dialog-foot"><button data-action="knowledge-download" data-id="${e(id)}" data-url="${e(url)}">Download page Markdown</button>${btn('knowledge', 'Back to saved pages', id)}${btn('close', 'Close')}</div>`, true);
    }
    if (action === 'website-suggestions') return await loadWebsiteSuggestions(button.form, true);
    if (action === 'open-relay') {
      selectedSite = id;
      navigatePage('relay');
      return;
    }
    if (action === 'refresh-relay') return await loadRelayPublishing(id, true);
    if (action === 'relay-accounts') {
      return await refreshRelayAccounts(id, relayView);
    }
    if (action === 'relay-post' || action === 'relay-copy') {
      const post = relayView?.result?.posts.find(item => item.id === id);
      if (!post) return;
      if (action === 'relay-post') return relayPostDialog(post);
      await navigator.clipboard.writeText(post.text);
      return toast('Caption copied.');
    }
    if (action === 'retry-technical') { await api(`/api/jobs/${id}/retry-technical`,'POST',{}); if(modal.open) modal.close(); await refresh(); return toast('Eligible technical failure queued for retry.'); }
    if (action === 'job') { const { job } = await api(`/api/jobs/${id}`); return generationDetails(job); }
    if (action === 'approve') {
      if (editingArticle.dirty) throw new Error('Save your changes and review the updated preview before approval.');
      if (!editingArticle.validation.valid) throw new Error('Resolve the validation issues and save before approval.');
      openDialog('Approve this revision', `<form id="transition-form" data-action="approve" data-id="${id}"><p>Approval applies to revision ${editingArticle.revision}. Later edits will require another review.</p><label><input type="checkbox" name="evidenceReviewed" required>I checked material claims against the listed sources, reviewed the author attribution, and found no unresolved critical issues.</label>${editingArticle.news?'<label><input type="checkbox" required name="newsReviewed">I authorize release under the News schedule and checked independent reporting, current facts, all three perspectives, exact verse wording, translator, tafsir and any hadith grading. Uncertainties are clearly marked.</label>':''}<div class="dialog-foot">${btn('close', 'Cancel')}<button class="primary" type="submit">Approve revision</button></div></form>`); return;
    }
    if (action === 'reject') return openDialog('Return article for changes', `<form id="transition-form" data-action="reject" data-id="${id}">${area('Reason for rejection', 'reason')}<div class="dialog-foot">${btn('close', 'Cancel')}<button type="submit" class="primary">Save rejection</button></div></form>`);
    if (action === 'schedule') { if (editingArticle.dirty) throw new Error('Save your changes and obtain approval again before scheduling.'); return openDialog('Schedule publication', `<form id="transition-form" data-action="schedule" data-id="${id}">${field('Publication date and time', 'scheduledAt', '', 'datetime-local', 'required')}<p class="help">Enter time in your browser timezone (${e(Intl.DateTimeFormat().resolvedOptions().timeZone)}). The calendar displays the website’s configured timezone. Publication makes the article available in the REST API.</p><div class="dialog-foot">${btn('close', 'Cancel')}<button type="submit" class="primary">Schedule article</button></div></form>`); }
    if (action === 'unpublish') {
      const reopenReview = modal.open && editingArticle?.id === id;
      const { article } = await api(`/api/articles/${id}`);
      await api(`/api/articles/${id}/unpublish`, 'POST', { revision: article.revision });
      await refresh();
      if (page === 'article' && viewingArticle?.id === id) await openFullArticle(id, false);
      if (reopenReview) await articleDialog(id);
      return toast('Article unpublished and kept as a draft. Removed from the delivery API.');
    }
  } catch (error) { if (modal.open) errorInDialog(error); else toast(error.message); }
  finally { button.disabled = false; }
});
document.addEventListener('submit', async event => {
  event.preventDefault(); const form = event.target, fields = Object.fromEntries(new FormData(form)), button = form.querySelector('button[type=submit]');
  if (button) button.disabled = true;
  try {
    if (form.id === 'release-form') {
      try {
        await api('/api/sites/'+form.dataset.id+'/newsroom/schedule','PUT',fields);
        await loadDesk(); toast('News release time saved.');
      } catch (error) { toast(error.message); }
      return;
    }
    if (form.id === 'desk-search') return await loadDesk(fields.query);
    if (['news-form','feeds-form'].includes(form.id)) {
      const feeds=form.id==='feeds-form';
      await api('/api/sites/'+form.dataset.id+'/newsroom'+(feeds?'/feeds':''),feeds?'PUT':'POST',fields);
      modal.close(); await refresh(); return toast(feeds?'Feed settings saved.':'Investigation queued for the worker.');
    }
    if (form.id === 'auth-form') { await api(`/api/auth/${register ? 'register' : 'login'}`, 'POST', fields); await refresh(); await restoreRoute(typeof location !== 'undefined' && location.pathname === '/'); startPolling(); return; }
    if (form.id === 'automation-form') { await api(`/api/sites/${form.dataset.id}/automation`, 'POST', { enabled: true, mode: fields.mode, daily: fields.daily ? { times: [fields.slot0, fields.slot1, fields.slot2], recover: !!fields.recover } : null, themes: fields.themes.split('\n') }); modal.close(); await refresh(); return toast('Automation saved. The status card will show the next step.'); }
    if (form.id === 'relay-form') {
      const siteId = form.dataset.id;
      const result = await api(`/api/sites/${siteId}/relay`, 'PUT', {
        path: fields.path, enabled: fields.enabled === 'on',
        relayTargets: { facebook: fields['relay-facebook'], linkedin: fields['relay-linkedin'] },
      });
      if (form.isConnected) {
        relayView.result = result;
        render();
        toast('Relay destinations saved.');
      }
      return;
    }
    if (form.id === 'relay-key-form') {
      const { accounts } = await api('/api/relay/connection', 'PUT', { apiKey: fields.apiKey });
      if (form.isConnected) {
        form.reset();
        relayView.result.relayConfigured = true;
        document.getElementById('relay-connection').innerHTML = relayConnection(form.dataset.id, true);
        relayView.accountsRequest = null;
        applyRelayAccounts(relayView, accounts);
        toast('Relay key verified and saved.');
      }
      return;
    }
    if (form.id === 'relay-post-form') {
      await api(`/api/sites/${form.dataset.site}/relay/posts/${form.dataset.id}`, 'PUT', { text: fields.text, queue: fields.queue === 'on' });
      modal.close();
      await loadRelayPublishing(form.dataset.site, true);
      return toast('Relay caption saved.');
    }
    if (form.id === 'site-form') {
      await websiteSuggestionState.get(form)?.pending;
      if (!form.isConnected) return;
      Object.assign(fields, Object.fromEntries(new FormData(form)));
      const approvedLinks = fields.approvedLinks.split('\n').filter(l => l.trim()).map(line => { const [url, title, type] = line.split('|').map(s => s.trim()); return { url, title: title || url, service: type === 'service' }; });
      const payload = { ...fields, editorialReviewed: true, monthlyVolume: Number(fields.monthlyVolume), monthlyBudget: Number(fields.monthlyBudget), jobBudget: Number(fields.jobBudget), reviewCapacity: Number(fields.reviewCapacity), inlineImageCount: Number(fields.inlineImageCount), approvedLinks, autoGenerateImages: fields.autoGenerateImages === 'on', generationPaused: fields.generationPaused === 'on', publicationPaused: fields.publicationPaused === 'on' };
      await api(`/api/sites${form.dataset.id ? `/${form.dataset.id}` : ''}`, form.dataset.id ? 'PUT' : 'POST', payload); modal.close(); await refresh(); return toast('Website settings saved.');
    }
    if (form.id === 'topic-form') { await api(`/api/sites/${fields.siteId}/topics`, 'POST', { ...fields, priority: Number(fields.priority) }); modal.close(); await refresh(); navigatePage('topics'); return toast('Topic added to the queue.'); }
    if (form.id === 'transition-form') {
      const payload = { ...fields, revision: editingArticle.revision, evidenceReviewed: fields.evidenceReviewed === 'on', newsReviewed: fields.newsReviewed === 'on' };
      if (fields.scheduledAt) payload.scheduledAt = new Date(fields.scheduledAt).toISOString();
      await api(`/api/articles/${form.dataset.id}/${form.dataset.action}`, 'POST', payload); modal.close(); await refresh(); return toast('Article updated.');
    }
  } catch (error) {
    if (form.id === 'auth-form') { const node = document.querySelector('#auth-error'); node.textContent = error.message; node.classList.remove('hidden'); }
    else errorInDialog(error);
  } finally { if (button) button.disabled = false; }
});

if (typeof window !== 'undefined') window.addEventListener('popstate', () => { if (data) restoreRoute().catch(error => toast(error.message)); });
try { await refresh(); await restoreRoute(typeof location !== 'undefined' && location.pathname === '/'); startPolling(); } catch { authScreen(); }

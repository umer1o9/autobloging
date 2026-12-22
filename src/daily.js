import { recordedFailure } from './generation-failure.js';
// Calendar keys use the website's wall clock. Repeated DST hours share one slot.
export function localClock(timeZone) {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return value => formatter.format(new Date(value)).replace(' ', 'T');
}
export const defaultTimes = ['08:00', '14:00', '20:00'];
export function dayOffset(day, delta) {
  return new Date(Date.parse(day) + delta * 86400000).toISOString().slice(0, 10);
}

export function dailyPlan(site, articles, jobs, at) {
  const { times, recover, start } = site.automation.daily;
  const clock = localClock(site.timezone);
  const current = clock(at), today = current.slice(0, 10);
  const occupied = new Set();
  const unassigned = [];
  let last = 0;
  for (const a of articles) {
    if (a.status === 'published' && a.publishedAt) last = Math.max(last, Date.parse(a.publishedAt));
    if (a.status === 'rejected') continue;
    if (a.dailySlot) occupied.add(a.dailySlot);
    else if (a.status === 'published' || a.status === 'scheduled') {
      const date = a.publishedAt || a.scheduledAt;
      if (date) unassigned.push(clock(date).slice(0, 10));
    }
  }
  for (const day of unassigned) {
    const free = times.map(time => day + 'T' + time).find(key => !occupied.has(key));
    if (free) occupied.add(free);
  }
  const failures = new Map();
  for (const job of jobs) {
    if (!job.dailySlot) continue;
    if (['queued', 'running'].includes(job.status)) occupied.add(job.dailySlot);
    if (job.rewriteBlocked || (job.status === 'failed' && (job.rewriteOf || recordedFailure(job)?.retryable === false))) occupied.add(job.dailySlot);
    if (job.status === 'failed') failures.set(job.dailySlot, (failures.get(job.dailySlot) || 0) + 1);
  }
  const ahead = clock(at.getTime() + 3600000);
  const slots = [];
  for (let i = recover ? -2 : 0; i <= 1; i++) {
    const day = dayOffset(today, i);
    for (const time of times) {
      const key = day + 'T' + time;
      if (key < start || occupied.has(key)) continue;
      if ((failures.get(key) || 0) >= (recover ? 2 : 1)) continue;
      slots.push(key);
    }
  }
  // Give today's regular runs priority over older catch-up work.
  const next = slots.find(key => key.startsWith(today) && key <= ahead) || slots[0];
  const due = next && next <= ahead && at.getTime() - last >= 3600000;
  return { current, next, slot: due ? next : null };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyPlan, defaultTimes, localClock } from '../src/daily.js';

const site = { timezone: 'Asia/Karachi', automation: {daily: { times: defaultTimes, recover: true, start: '2026-12-16T00:00' }}};
const plan = (articles, hour) => dailyPlan(site, articles, [], new Date('2026-12-17T' + hour + ':00Z'));
test('uses Karachi dates and recovers only the missing slot after counting legacy publications', () => {
  const articles = ['2026-12-16T05:00Z','2026-12-16T11:00Z','2026-12-16T23:30Z'].map(publishedAt => ({status:'published', publishedAt}));
  assert.equal(plan(articles,'04:00').slot, '2026-12-16T20:00');
  assert.equal(plan(articles,'08:01').slot, '2026-12-17T14:00');
  articles.push({status:'published', publishedAt:'2026-12-17T04:00Z', dailySlot:'2026-12-16T20:00'});
  assert.equal(plan(articles,'05:01').slot, null);
  assert.equal(plan(articles,'14:00').slot, '2026-12-17T14:00');
});
test('three distinct slots, no burst, no early fourth job', () => {
  const articles = defaultTimes.map(time => ({status:'draft', dailySlot:'2026-12-16T'+time}));
  for(const [i,time] of ['03:00','09:00','15:00'].entries()) {
    const key = plan(articles,time).slot;
    assert.equal(key,'2026-12-17T'+defaultTimes[i]);
    articles.push({status:'published',dailySlot:key,publishedAt:'2026-12-17T'+time+'Z'});
    assert.equal(plan(articles,time).slot,null);
  }
  assert.equal(plan(articles,'17:00').slot,null);
});
test('clock repeats the same slot across DST fallback', () => {
  const clock = localClock('America/New_York');
  assert.equal(clock('2026-11-01T05:30Z'),clock('2026-11-01T06:30Z'));
});

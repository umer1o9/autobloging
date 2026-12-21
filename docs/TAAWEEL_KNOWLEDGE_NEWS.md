# Taaweel Knowledge Engine and Newsroom

These views apply to websites whose origin is `https://taaweel.snapkodex.com`. Select Taaweel in AutoBlog Studio. Access and stored records are scoped to the current workspace and website.

## Prepare the deployment

1. Back up MySQL. Update the web process and worker together. The web entry point applies migration 007 at startup with a migration account that can create the tables and full-text index. For a separate migration step, run `npm run db:migrate` before starting the worker. Check the migration and worker logs.
2. Run the existing embedded worker or cron. Go to **Websites → Website knowledge** and request a sync to get started immediately. Check **Knowledge** for progress. Discovery can finish well before the last page is fetched.
3. News uses the existing Gemini research and writing configuration. Enable paid generation only after reviewing the shared website budget. A successful investigation makes four model calls under one job reservation. Reservations do not measure actual charges.
4. Connect the receiving website's backend to the [Delivery API](DELIVERY_API_INTEGRATION.md). Set up public `/news` and `/news/{slug}` routes with `channel=news`. The existing article list defaults to blog. A separate website deployment may be needed. Confirm the public article title renders at that URL before enabling automatic Relay delivery. Publishing to the API can trigger the website's existing social settings.

## Build a blog post from the index

Search **Knowledge** for a topic, Arabic term or verse such as `49:6`. Review the matched text and open its source. Browse **Content opportunities** for headings, other articles with similar titles and the count of indexed pages linking to each resource. **Plan article** starts an editable topic brief. Choose a new reader question or a worked example. Similarity checks are heuristics, so check the existing coverage.

| Reader need | Link choice |
| --- | --- |
| Examine a passage or term | Open the exact verse, search, concept or ontology entry. |
| Reproduce a result | Link the tool, numerical analysis or relevant manual section. |
| Examine a finding | Link a paper and check the underlying evidence. |
| Explore a perspective | Label Insights, blog and News as commentary. Use the forum for discussion. |
| Start or continue private research | Offer a sign-in action for the dashboard, reports, chats, audits or dashboard numerics. Private pages supply no evidence. |

The original Markdown export retains its 200-page limit. The additional MySQL index records eligible public URLs across up to 100 sitemap files and follows public internal links. It reads up to five additional pages per idle maintenance pass. The worker checks for a new sync daily. Public content is due for refresh after seven days, bulk verse and count pages after 21 days, and failures after a day. A newer sitemap modification date advances the refresh. Index searches skip unavailable documents and documents older than 30 days.

The engine ranks candidates with MySQL full-text search, linked pages, Arabic and English vocabulary, headings, concept labels and locally computed word vectors. It reuses unchanged passages. It spends no paid embedding calls. A saved map of 114 surahs and 6,236 verse locations helps find exact URLs. A URL alone supplies no quoted evidence. The writer gets a short catalog and a passage budget of about 12,000 characters. Public content must be readable as HTML and pass crawl checks. Client-rendered pages may need server-rendered text.

## Daily automatic News on Taaweel

The production Taaweel site uses a separate daily News schedule starting December 22, 2026. Newsroom shows the current status. Clear the release time to pause automatic research and publication. The one-time setup preserves later pauses, time changes and feed edits. The default release time is 19:00 Asia/Karachi. Keep the worker running every minute.

From noon PKT the worker matches reports published in the past 36 hours from different outlets in the configured allowlist in `src/daily-news.js`. It checks that both sources are readable before queuing work. The source check, three perspectives and final editorial check use up to five model calls per attempt. There are at most four automatic job reservations per day, shared with the existing website budget. Retries select another event after at least 15 minutes. Reservations are not provider billing caps.

Only a verified, unedited daily revision can publish without a person. The checks compare cited passages against downloaded sources and ask the model to assess independence, accuracy, recency, interpretation and safety. These checks can miss errors. A same-day scheduled or published News item fills the slot. A delayed worker may publish later that day. Failed checks, exhausted budgets or an unavailable provider can leave the day empty. Daily automated News goes to the website only. Manual drafts retain both review confirmations.

## Investigate an event manually

Under **Newsroom**, choose **Investigate an event** or **Manage feeds**. Add up to eight public HTTPS RSS or Atom feeds, one per line. The worker checks enabled feeds approximately hourly, groups similar headlines and keeps up to 60 leads. A lead alone does not start a paid investigation. Select a desk and provide 4–10 public HTML sources. Replace each placeholder below with real source details.

```text
report | https://publisher.example/event
official | https://institution.example/statement
quran | https://reader.example/49/6 | 49:6 Translator and edition
tafsir | https://commentary.example/49/6 | Scholar, work and edition
```

Use independent reporting. A second `report` can replace `official`. A press release repeated by a newspaper counts as one underlying source. An optional `hadith` line requires the URL and a description identifying the collection, number, grade and grading authority. Public links and source labels can appear in the published references. Never submit credentials, signed URLs or private material.

The worker checks bounded text from each source, compares excerpts against those pages and holds stories without a corroborated central event. It records claim assessments and a religious context check. The three writing calls use the same checked evidence. **Burhān** examines methods and uncertainty, **Hikmah** traces assumptions and consequences, and **Basīrah** explores effects on people. The result is one AI-assisted News draft with a shared report and discussion note.

## Review and release

1. Refresh the Newsroom and open a draft. Check each claim against the original source, including dates, independence, quoted text and uncertainty. Confirm translation, tafsir context, hadith grading and any medical or other specialist claims with qualified reviewers. Matching text cannot establish truth, source independence or religious authenticity.
2. Correct or reject unsupported material. Keep the numbered `[ref:1]` markers. If verification failed, use the failed job to revise the evidence before retrying. No unattended generation retry runs for News.
3. Approve the exact revision after both review confirmations. Publish manually, schedule a date, or opt into one daily News release in the website timezone. The daily release selects an approved revision reviewed in the past 24 hours after the specified local time. It skips days with a scheduled or published News story. Clear the time for manual scheduling. News does not count toward the daily blog target. Both use the same worker, monthly budget and publication pause.
4. For a correction, unpublish, edit, add a public correction note and approve the new revision. Recheck the public page and any previously sent social posts separately.

## Sandbox verification

Use a dedicated local test database as described in the project README. Run `npm run check` and `npm test`. The Knowledge and News tests use the saved sitemap inventory, synthetic web pages and simulated provider responses. They exercise indexing, retrieval, source rejection, all three voices, review, corrections and channel separation without sending a live story.

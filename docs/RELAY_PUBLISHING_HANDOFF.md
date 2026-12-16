# AutoBlog Studio and Relay publishing

**Status as of December 4, 2026**

The dedicated [Relay Publishing page](https://autoblogging.snaprytr.com/relay-publishing) is live on Hostinger from commit `aff3dfb`. The release passed 106 tests and the deployed page, frontend assets, and app health were verified. The public posting test for the article shown in the calendar still needs to be confirmed in production.

## What changed

- AutoBlog Studio uses Relay's MCP endpoint at `https://smm.snapkodex.com/mcp` for new Facebook Page and LinkedIn posts. It sends the caption and public article URL to the selected account. The social platform determines how the link preview renders.
- The Relay Publishing page replaces the previous social settings. It lets you verify a key, choose one account per supported platform, configure the article URL path, and inspect publishing history. Existing post history remains visible. The worker cancels queued direct posts as it encounters them.
- The **MCP connection** panel accepts a Relay API key. The server verifies the key and stores it encrypted for the signed-in workspace. The same workspace key is available to its websites. Each website has its own account selections.
- The worker checks that the public article renders its title before it submits the post. If a request times out, automatic retries reuse the same submission key and payload. Once Relay returns a submission ID, the worker checks Relay History for the outcome. A social check mark appears after confirmed publication.

## Check whether an article reached Relay

1. Open **Relay publishing**, select **SnapKodex**, and click **Refresh history**. Look for the article title and the platform or account below it.
2. In the [Relay dashboard](https://smm.snapkodex.com/), open **History** and look for the same article URL, caption, or destination. An entry there confirms Relay recorded a submission. If AutoBlog Studio shows **Open post**, open it to verify the result on the social platform.
3. Use the calendar's Facebook or LinkedIn check mark as a quick confirmation. The calendar's **Published** label applies to the article itself. In the screenshot for **How to Structure Technical Documentation for Dev…**, neither social icon shows a check mark. A read-only lookup in the local SnapKodex workspace did not find that article. Its production Relay status was not independently checked.

| Publishing history status | Meaning |
| --- | --- |
| `draft` | A caption was prepared and is waiting to be queued. |
| `queued` | The worker is scheduled to try. It may be waiting for the public article or retrying a timed-out request. Read the detail under the status. |
| `sending` | A worker has claimed the job and is attempting the send. |
| `pending` | Relay returned a submission ID and confirmation is still pending. |
| `published` | Relay confirmed publication and supplied an external post ID. |
| `needs attention` or `uncertain` | Read the status detail, then check Relay History before submitting again. |

If the article shows a Relay draft, open **View post**, select **Queue for Relay if the article is published**, then save the caption. This requires a saved and enabled destination and the current published article revision. If the article has no row, confirm that you selected the correct website and that a Relay destination was saved when the article went live. Saving destinations does not create a social row for older articles.

## Accounts and remaining picker work

Relay reported four supported accounts. The screenshot showed **Doston ki Baithak**, **S-Tech Force**, and **Top Look alike Getups** for Facebook, plus **Umer Rasheed** for LinkedIn. The **SnapKodex Facebook Page** was absent from the Relay account list. Connect it under **Manage accounts** in Relay before using it as a destination.

Click **Check Relay connection**, open the relevant dropdown, choose the account, and click **Save destinations**. Configured workspaces load accounts automatically. Use the check button to refresh the list.

## Test publishing without AI

1. Choose one Relay destination and enable automatic publishing for the website.
2. In **Topic queue**, add a topic and choose **Write manually**. Save, validate, approve, and schedule the article.
3. Confirm that the public website serves the article from the same AutoBlog Studio installation and that the worker is running. Follow the post in **Publishing history** and **Relay History**.

The manual flow passed a test with a simulated Relay endpoint and AI disabled. That test did not create a real public post.

## Production configuration

- Enter the Relay API key in the app's **MCP connection** panel. The app uses the signed-in workspace ID.
- The web app and cron worker need the same stable `RELAY_ENCRYPTION_KEY` to read the saved key across deployments. Hostinger File Manager denied access to `hbuilds`. Set the web app variable through the Node.js dashboard and check the actual `--env-file` path used by the cron job. Whether the worker has the matching value has not been verified.
- The [Relay setup guide](SOCIAL_PUBLISHING.md) describes the key and destination setup. The [Hostinger cron guide for this project](HPANEL_CRON.md) describes the worker configuration.

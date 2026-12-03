# Relay publishing

Create a dedicated key in **Relay → API & MCP**. In AutoBlog Studio, open **Relay publishing**, choose a website, then enter the key under **MCP connection** and click **Verify and save key**. AutoBlog Studio verifies the key, stores it encrypted for the signed-in workspace, and loads the supported Relay accounts.

1. Select one account for each platform you want Relay to publish to. Enable automatic publishing and save the destinations.
2. Publish a new article. After its public URL is live, check **Publishing history**, **Relay History**, and the selected social account. The calendar check appears when Relay confirms publication.

Local installs keep their encryption key in `data/relay-encryption.key`. On hosts that replace the application directory on deploy, give the web process and worker the same stable `RELAY_ENCRYPTION_KEY`, a base64url-encoded random 32-byte value. Existing environment-provided Relay credentials still work for workspaces without a saved key.

Relay sends text with the public article URL. Link previews depend on the receiving platform. Jobs with an uncertain response retry with the original submission key and payload. Once Relay returns a submission ID, AutoBlog Studio checks Relay History for confirmation. If an outcome remains uncertain, review Relay History before posting again. Previous integration posts remain in Publishing history. Unsent direct jobs are cancelled as the worker encounters them.

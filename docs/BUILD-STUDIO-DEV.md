# Build Studio on an isolated Dev bot

Use the same versioned Platform and SDK artifacts as the website. Serve the website's built canonical renderer on loopback. Its trusted ESM launcher exports `createStudioRenderer({ origin, modulePath })`. ToolsBot requires Node 22.12 or later to load this synchronous ESM launcher. The launcher uses the website's installed Playwright browser, isolated network policy, fonts, assets, and renderer.

`BUILD_STUDIO_DEV_ENABLED=1` opts into both the guild command and the outbound website delivery worker. Leave it unset on existing deployments.

| Setting | Value |
| --- | --- |
| `BUILD_STUDIO_DEV_APPWRITE_PROJECT_ID` | Isolated project. Must match `APPWRITE_PROJECT_ID` and differ from `BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID`. |
| `BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID`, `BUILD_STUDIO_DEV_DISCORD_GUILD_ID` | Match `DEV_CLIENT_ID` and `DEV_GUILD_ID`. Must differ from `CLIENT_ID` and `GUILD_ID` for the existing instance. |
| `BUILD_STUDIO_FUNCTION_URL`, `BUILD_STUDIO_FUNCTION_TOKEN` | Isolated snapshot Function URL and its server-only bot bearer token. |
| `BUILD_STUDIO_SITE_URL` | Matching website origin for share URLs. |
| `BUILD_STUDIO_RENDERER_MODULE` | Absolute trusted local `.mjs` launcher path. |
| `BUILD_STUDIO_RENDER_ORIGIN`, `BUILD_STUDIO_RENDER_ASSET_PATH` | Loopback website origin and exact emitted `/assets/*.js` canonical renderer. |
| `BUILD_STUDIO_DELIVERY_DIRECTORY` | Dedicated persistent absolute path on the one active bot host. Retain send markers across restarts. |
| `BUILD_STUDIO_SDK_VERSION` | Exact SDK version used by the canonical renderer. |

Optional `BUILD_STUDIO_DEV_EXPORT_READ_KEY` needs `users.read` and `documents.read` in the isolated project. It reads only the exact linked user's opt-in `cloud-saves/tracker_latest_export` document. The Bridge stores one backup per linked account across devices. The command loads an attachment or offers the retained export's own presets. `BUILD_STUDIO_EXPORT_MAX_AGE_HOURS` defaults to 24 hours. Use the attachment option if the backup source is unavailable.

After approval and isolated project setup, register using the normal Dev command. With Build Studio enabled, registration is limited to the configured Dev guild. The poller starts after gateway ready and verified application/guild match. The website must publish explicitly before selecting a Discord destination. The bot checks share ownership and current member/bot permissions, uses the saved PNG cover, and preserves the short link for link-only publication. A failed or uncertain Discord send retains its reservation to avoid duplicate posts.

For local browser parity, run only `src/commands/build.test.ts` with `BUILD_STUDIO_FIXTURE_RENDERER`, `BUILD_STUDIO_FIXTURE_RENDER_ORIGIN`, and `BUILD_STUDIO_FIXTURE_RENDER_ASSET` pointing at the trusted launcher, loopback website, and built renderer asset. The fixture uses synthetic data and a fake Discord transport. It compares the canonical renderer's PNG to the exact command's previewed, finalized, and sent PNG after the source changes.

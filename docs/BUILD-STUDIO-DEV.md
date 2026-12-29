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

## Local checkpoint artifacts

This candidate pins `artifacts/tmrxjd-platform-0.2.9-buildstudio.20261229.9.tgz`, `artifacts/thetowersdk-0.14.2-buildstudio.20261229.tgz` and languages `0.1.23`. The legacy Platform 0.2.7 patch was retired after its BattlePayload/Battle Conditions source changes were ported and its 17 affected tests passed against these archives. `ensure-local-platform` retains an exact archive pin instead of silently swapping another checkout into it.

Website source/checkpoint: `D:/Projects/build-studio-bounded-20261229`. Current local preview is 5213; see its docs/BUILD-STUDIO-FIRST-VISIT-20261229.md and exact artifact manifest. The trusted standalone renderer is `temp/local-artifacts/renderer-chrome-final2`, served only at `http://127.0.0.1:5215` for local checks. Use its own launcher, compiled assets, fonts and pinned Playwright 1.51.0 together. The isolated installed-archive consumer passed 12 command/job cases, including actual Chromium preview/finalized/sent pixel equality. A separate whole-account website-versus-renderer image also matched every decoded pixel. No live Discord or provider operation was used.

A normal clean frozen offline install passed in D:/Projects/toolsbot-firstvisit-final-20261229 with no .env files or dependency junctions, including @napi-rs/canvas 0.1.97. The changed latest-export/outbound-job files passed 15 tests, source types and scoped lint. The actual command/canonical PNG case passed against renderer .12. Preserve existing optional script/TypeScript peer warnings; no allowlist or peer constraint was loosened.

The current command editing shell starts one board; a canonical renderer result may contain multiple board images. Website shares reopen every frozen board, while queued website delivery posts the selected canonical cover and full share link. Draft edits invalidate prior preview state. An edited title changes the caption, not the original preset identity or history scope.

No registration, provisioning, push or deployment is authorized by this checkpoint. After exact-candidate approval, configure a genuinely isolated Appwrite project and separate Discord application/guild, use the reviewed private queue/Function setup and normal Dev runner, then perform the scoped registration. Test actual destination permissions and revoke behavior there. The static website URL is not proven to unfurl; use the Function's real public `/preview/<code>` URL for the initial OG/X HTML until branded routing is verified. No formal user approval is recorded on the user's behalf.

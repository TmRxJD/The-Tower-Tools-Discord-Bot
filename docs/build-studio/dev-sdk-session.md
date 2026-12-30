# Local Dev execution adapter

Status: local implementation only. No live credentials, permissions, runner, command registration or post is created by this change. Canonical Platform model and renderer stay at 0.2.10; production retains its direct transport.

Explicit BUILD_STUDIO_MODE=dev and BUILD_STUDIO_DEV_SDK_ONLY=true select normal Appwrite SDK execution. Omit BUILD_STUDIO_FUNCTION_URL. Configure the fixed BUILD_STUDIO_DEV_FUNCTION_ID=build-studio-dev-links, approved BUILD_STUDIO_DEV_SERVICE_USER_ID, private local BUILD_STUDIO_DEV_FUNCTION_SESSION, and BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT=https://appwrite.the-tower-run-tracker.com/v1. Existing exact Dev project, distinct Discord application/guild, local renderer/delivery directory and independent BUILD_STUDIO_FUNCTION_TOKEN guards remain required.

Account.get verifies the normal service identity. Synchronous Functions.createExecution forwards only the fixed Function ID, bot-only commands and independent bot bearer. No setKey, QA browser session, arbitrary Function route or invented owner is used. Incomplete/oversized responses fail closed; uncertain execution is not retried automatically. SDK media is owner-checked before and after fetching, with exact origin/API path/project/Dev bucket/code/token URL checks and PNG limits. Captions use the canonical website code URL, without a fabricated Function preview.

## Required live authorizations

1. Reuse a proven narrowly scoped Dev service account, or create exactly one dedicated account/session. Grant Role.user(service-id) only on the isolated Function. Keep publication owners restricted to disposable QA. Do not issue a project-wide execution.write API key.
2. Configure the independent bot bearer and existing Dev queue/application fields. The current authoritative Discord identity lookup needs users.read on the Function; additional scope needs explicit approval. The tester must link its real Dev Discord identity.
3. Sidecar owns a dedicated JD-PC runner proposal: exact non-main branch/development environment, separate cwd/data/process, verified Dev app/guild, private .env.dev, registry/artifact checks, command-only entry, bounded 15-minute acceptance, guild-only /build registration. No production credentials/process, main push, global reset, unrelated AI/outbox startup or persistent PM2 service.
4. Approve the exact Dev branch/source push and disposable channel test. Start with an uploaded fictional export. Optional latest-export access needs its own authorized read credential; absence asks for an attachment.

Focused local tests cover session/bearer separation, wrong/expired identity, forbidden owner commands, config isolation, response caps, image address boundaries, owner/revocation rechecks and existing job permissions. Actual provider session execution and Discord delivery remain unproven until narrow live authorization.

## Local handoff evidence

Task: parent Build Studio delegation on 2026-12-30, SDK-only Dev transport using an ordinary scoped service session; no remote writes. Checkout: D:/Projects/toolsbot-glass-fit-20261230, exact non-main branch platform-registry-check/build-studio-dev-20261230, base d63ce305a1131afc5fa88a81b82212799f915cc5. Platform remains exact registry 0.2.10 and SDK 0.14.4. Owned changes are the execution adapter/tests, Function transport, runtime config/tests, owner-aware job media call, this handoff and changelog; no unrelated dirty files.

- node node_modules/vitest/vitest.mjs run src/services/build-studio-function-execution.test.ts src/services/build-studio-runtime-config.test.ts src/services/build-studio-jobs.test.ts: 25/25 pass.
- Targeted TypeScript program covering the changed transport/runtime/jobs and their tests: pass (temp/build-studio-sdk-tsconfig.json).
- ESLint on the six changed TypeScript files: pass, zero warnings.
- No actual service account/session/provider execution, command registration, Discord send or runner startup occurred.

The local adapter is ready for sidecar integration; ownership of runner/identity provisioning stays with the parent and assigned sidecar. Do not infer live /build acceptance from transport-only local tests. Existing custom uploads and attachment/render size policies are unchanged.

## Bounded guest acceptance override (2026-12-30)

For the approved 15-minute sandbox only, BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY=1 plus SDK_ONLY and the shared BUILD_STUDIO_DEV_GUEST_UNTIL select credential-free execution. No Account call, session, project key or latest-export key is allowed. Exact project 68190de700097b8f59df, Function build-studio-dev-links, Dev application 1442568481227673666 and guild 1442569793948352574 are pinned. The dedicated JD-PC runner, exact safe branch, self-hosted Windows context and deadline are checked before every execution. Normal-session and production paths remain available and unchanged. This override alone permits missing production guild IDs; it still requires distinct verified production/Dev application IDs.

The integrated sidecar workflow prepares the pinned canonical renderer, waits up to five minutes for the independent ephemeral bearer/approved actor/owner/deadline, and then serves only /build in #dev-announcements (1469298903508717628) until that deadline. It runs no website poller or unrelated scheduler. The Function independently denies anonymous reads and the temporary bearer at expiry; verified owner operations continue. On rollback, restore owner-only Function execute ACL before clearing the temporary-mode flag/deadline. A mode flag must never be cleared while guest execute access is still enabled.

Focused guest/normal transport, runner guards, existing job permissions and runtime-config checks: 49 pass. New runner preparer syntax and targeted TypeScript/lint are checked locally. No runner start, permission change, Appwrite call, registration or Discord send is part of this checkpoint.

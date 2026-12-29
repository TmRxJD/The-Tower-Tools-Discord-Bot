# ToolsBot Build Studio checkpoint

The Discord adapter uses the Platform draft for import, preset and card selection, and the Platform publication session for preview, edits and confirmation. The configured canonical renderer supplies measurement and images. Discord handles private controls, destination checks and sending those same bytes.

## Local verification

From this worktree, with sibling `build-studio-delivery-20261229` and the existing dependencies:

```powershell
node node_modules/vitest/vitest.mjs run --config .agents/build-studio/vitest.config.mts
node node_modules/typescript/bin/tsc -p .agents/build-studio/tsconfig.json
```

The fixtures import a fictional official export through Platform, prepare a private snapshot with a fixture PNG, and exercise both current and cross-server mocked Discord destinations. Canonical browser rendering and decoded-pixel parity live in the website worktree.

## Runtime prerequisites

- Pin a reviewed Platform build exposing `@tmrxjd/platform/tools/build-studio` in its runtime exports and Node-style TypeScript declarations. Pin its matching SDK with the build-1330 readers. The existing production pins do not have this contract.
- Wire `configureBuildCommand` at controlled startup to the canonical prepare/render client, an authenticated owner-bound snapshot backend and an atomic durable reservation. The optional latest provider must establish ownership and export freshness. An upload is available when that provider is absent.
- Use a dedicated persistent directory for the included single-host reservation implementation. For replicated workers, provide one shared atomic reservation store. Retain reservations for at least the session and Discord nonce retry window. A reservation or ambiguous send triggers no automatic retry.
- Use separate approved Discord test application and guild configuration before any Dev registration or live transport verification. Private threads are available through **This channel**, subject to fresh membership and parent permissions.
- A send that fails after publication may leave the link published. The adapter reports uncertainty and does not repost. Publication, revocation and draft expiration belong to the shared backend.

This isolated callback-driven command remains disabled until the runtime is configured.

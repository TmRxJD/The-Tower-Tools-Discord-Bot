# Native Build Attachments — Local Candidate

The bot requests `render(snapshot, code, artwork, {includeNativePng:true})` only for the existing final canonical capture. Media selection uses optional local native bytes when the current interaction's `attachmentSizeLimit` and conservative total request budget allow; missing limits use 8 MiB, local per-file cap is 20 MiB, and 64 KiB remains for request envelope overhead. No second capture or lossy image conversion is added. Finalization sends only the small cover.

Existing saved builds and website-queued deliveries have only a bounded cover. They continue to use that image without rerendering. The existing website 1x/2x download regenerates a high-resolution image from the immutable saved facts. Fast screenshot preview behavior is preserved; when a canonical native image is already present, the same media path prefers it.

The canonical implementation is in the local Josh-owned Tracker-Platform checkout. This bot commit depends on its new `selectStudioAttachmentImages` export, optional `nativePng` type, publication-copy handling and renderer option. The package manifest/lock still name the current public release intentionally: before rollout, assign and publish one approved new Platform version, then pin it here normally. Tests use the ignored local alias config rather than mislabel a public registry release or commit a file dependency. No push, publication, deployment, Appwrite update, or live post is part of this task.

Validation: focused command/adapter native cases plus existing changed-file command tests; local Platform alias typecheck; changed adapter/command ESLint. Core tests prove cover-only backend upload, defensive copies and total byte budgets. Installed renderer fictional Tournament proof retains a 1360x3085 / 2,195,719-byte original and 850x1928 / 1,070,226-byte cover; repeat call 5 ms without another render. See canonical `docs/fixes/native-discord-attachments.md` and ignored `temp/native-attachment-proof/results.json`.


## Prepared 0.2.21 Pin

The local follow-up now pins0.2.21 and its exact locally frozen archive SRI. This
version is unpublished. Before any normal runner/push, the approved hosted
no-publish artifact and both actual registry readbacks must match; refresh this
SRI if the hosted archive differs (Windows/Linux gzip metadata can differ even
when package files are identical). No current public0.2.20 dependency was
rewritten remotely. Native runtime/adapter checks remain as recorded above.

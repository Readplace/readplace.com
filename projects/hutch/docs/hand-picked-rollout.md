# Hand Picked rollout

The canonical save already records its source. The ordinary Hand Picked collection reads the sparse personal-scope index. Recovery writes the membership attributes that place a qualifying save in that index. It uses the original save time for unread ordering and the current time for admission.

## Pilot

1. Deploy the compatible web and worker artifacts with the rollout control absent. Check the live Lambda code revisions against the reviewed build, including the consumers for submission, email saves, and bulk and newsletter restore. Allow invocations using the previous build to finish. An older client can continue saving with the compatible server.
2. Use the verified internal user ID and its current user-table key. Obtain the three table names from the same stack. In an operator session using the explicit AWS profile and region, load the reconciliation functions from `projects/hutch/scripts/hand-picked-reconciliation.cjs`. Pass a DynamoDB document client, the canonical saves table (`saves`), global articles table (`articles`), users table (`users`), internal ID (`owner`), user-table key (`email`), and a unique rollout identifier (`revision`). Keep these bindings private.
3. Call `beginPilot(deps)` to enable future inference for this owner. The transaction checks the account identity and standing. Each new rollout consumes a fresh revision.
4. Call `inspectOwner(deps)` and take its `manifest`. Keep the manifest in a private operator workspace. Its entries contain only SHA-256 digests of the canonical keys, read status and expected membership. The returned `additions` and `owned` are internal row snapshots and must stay out of logs. Use their lengths for reporting.
5. Compare `manifestDigest(manifest)` with the December 4 reviewed simulation. Its digest was `a27b7113686b5868e3ae927799d297b15eb136200692f7f3c208690cc7da48a7` across 927 distinct normalized keys. The 170 included were all unread, including two existing picks. The digest covers every included and excluded article and its read state. Investigate any difference in the private simulation and account for genuine activity before approving a new exact manifest. A matching count alone is insufficient.
6. Call `reconcileOwner(deps, reviewedManifest)`. Each write compares the canonical row and reader decision and checks the active revision, user identity and global article. A failed condition stops the run. After the index converges across Read and To Read and the replay finds zero writes, the function records the owner checkpoint. Invoke it a second time with the same reviewed manifest and confirm `articleWrites` and `replayWrites` are both zero. The checkpoint write is separate from article writes.
7. Open the ordinary Hand Picked list. Verify an inferred article opens and that removing it keeps the article in the “All” readlist. Refresh the collection on a previously offline client. Record the explicit removal as new activity when comparing subsequent manifests.

## Expansion and interruption

Pass the verified pilot dependencies and reviewed digest to `expandPilot(deps, digest)`. It checks the durable checkpoint and switches the same revision from the pilot owner to everyone. Query each verified owner's canonical partition with `inspectOwner`, review the exact manifest, and run `reconcileOwner` for that owner. The December 4 baseline was 980 candidate additions across 73 accounts. Record accounted-for activity separately from that baseline.

Each completed owner has a `handPickedRecovery` checkpoint on their account row containing the revision and manifest digest. On interruption resume with the first unfinished owner and its reviewed manifest. A partially recovered owner accepts the same manifest and only rows still awaiting admission are written. Review a changed manifest before continuing.

## Rollback

Call `retireRevision(deps)` to stop new inference before calling `rollbackOwner(deps)` for each affected owner, including owners who saved after expansion. Use the account inventory for this sweep because a future save can precede that owner's reconciliation checkpoint. Rollback checks ownership by revision in the write transaction and preserves the current reading state. A changed row stops the pass for review and retry. Repeat until the retired revision owns zero live memberships. The retired revision cannot be activated again through the pilot operation.

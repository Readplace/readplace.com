---
name: dead-letter-triage
description: Investigate Readplace SQS dead-letter queue (DLQ) alarms, trace failed messages, and assess or carry out explicitly requested redrives and message deletions. Use for queue triage and recovery requests.
---

# Dead-letter triage

Start read-only. Follow [CLAUDE.md](../../../CLAUDE.md) and read the current [dead-letter runbook](https://github.com/Readplace/readplace.com/issues/1629) with `gh issue view 1629 --repo Readplace/readplace.com`. It records what each handler marks, which rows to check and when replay is safe. For a queue it omits, trace the source and failure handlers before recommending recovery.

## Identify the work

1. Confirm the environment from the request or alarm. Use `--profile hutch-production` or `--profile hutch-staging` and `--region ap-southeast-2`. Clear credential overrides as described in [AWS Accounts](../../../CLAUDE.md#aws-accounts). Record the observation window in UTC.
2. Read the alarm's queue dimension and state history. Check the live source queue's `RedrivePolicy`, the DLQ's source queues, and the enabled Lambda event source mappings on both sides. A legacy queue can still exist after a FIFO cutover. A shared failures consumer can drain its queue before the investigation starts. In that case trace what the consumer did with the work.
3. Check visible, in-flight and delayed counts, retention and the age of the oldest message. Use the runbook's retention clock for the queue type. On standard queues, DLQ age alone understates time since the original send. Use the source timestamp when available and flag uncertain expiry.

## Trace the failure

Join the source Lambda's failures to the final receive by message ID. For DeepSeek failures, also join `deepseek-call-failed` in `/readplace/errors`. Count distinct messages separately from retries. If a crash lost the ID, compare invocation failures, receive counts and visibility intervals, and label a timing match as an inference.

Check the current article, attempt or job where the runbook requires it. Compare the failed work with what has since completed, been replaced or been removed. Verify that any fix is live on the consuming Lambda. Flag differences between the runbook and the deployed handler before acting.

Report the environment, window, queue depth, cause, affected work, expiry and recommended action for each group of messages. Explain what a reader would see after retry, deletion or waiting. Keep public reports to counts and causes. Omit message bodies, URLs, tokens and reader identifiers.

## Recovery

An alarm or investigation request authorizes diagnosis only. SQS console polling and `ReceiveMessage` change visibility and receive counts. Use logs, metrics and stored rows for read-only checks. If those cannot identify a message, report the missing evidence and obtain authorization before polling.

Before changing queue state, verify explicit authorization for the action, environment and affected work. Recheck the current rows and queue contents against that scope. A [redrive task](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-configure-dead-letter-queue-redrive.html) cannot filter messages. If a queue mixes safe, stale or unknown work, hold the bulk redrive and report the separate dispositions. Never purge a queue to silence an alarm.

For authorized recovery, follow the runbook for the verified source and destination. Check for an existing move task before starting or retrying one. Track the task to its terminal state, then verify the handler outcome and current row where applicable. Report any remaining failures or uncertainty. Stop on recurrence and diagnose before another attempt.

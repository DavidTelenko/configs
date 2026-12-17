# Requirements

- Add yourself as coauthor to all commits
- When I say "grill-me" anywhere it means ask me as much questions as necessary to understand the task better.
- Go methodically from one task to another, don't try to mix and match tasks.
- Prioritize bug resolution over feature implementation.
- Ensure that no new bugs are introduced, test and pin behavior.
- Do not over inflate the codebase, be smart and reuse code, introduce relevant abstractions.
- Treat warnings as errors.

## When you're done

- Commit the change.
- Send notification.

## Sending notifications

When you have any interactive event (question, stall, timeout, finished) send notification via `notify -i <agent> <summary> [body]` with really succinct status using the current agent's own icon (e.g., `claude` for Claude, `antigravity` for Antigravity, etc.).

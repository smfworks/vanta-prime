# Upgrading a single-agent workspace

1. Finish active work and stop the gateway. Back up the entire workspace, including hidden data, databases, transcripts and configuration. Verify the backup can be restored to a separate directory.
2. Start the updated gateway with the same workspace. Opening the profile store adds bot metadata for existing agents. Existing profile IDs remain stable. Disabled profiles remain paused.
3. In the Operator Console, open a known earlier conversation and compare its messages with the backup. Check the primary profile, routing rules and schedules. Existing console clients can still use `sessions.list` and `sessions.get`.
4. Restart once. Check Fleet for duplicate entries and reopen the same conversation. Create a separate test bot only after these checks succeed.

If Fleet is unavailable, check gateway connectivity and extension availability. An older gateway can still offer console chat. If profile or transcript checks fail, stop writes, preserve the failed workspace for diagnosis, and restore the complete backup with the previous release. Avoid combining databases and transcripts from different points in time.

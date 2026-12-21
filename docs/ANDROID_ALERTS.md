# Android reminders and unread alerts

In the Android demo a successful appointment list sync saves confirmed start times on the device. The app schedules a private, inexact reminder about 15 minutes before the next saved appointment. Opening the reminder takes the user to their schedule. Updates or cancellations made elsewhere require a sync. Android may delay delivery for battery saving or suppress it after force stop. Reopen the schedule after reboot.

## API

A signed-in portal with notification access can request `GET /api/v1/notifications?limit=1&androidAlerts=1`. The normal list also includes `latestId` for the newest unread item and, when the account has an active device session, `alertToken`. The Android client removes this grant before storing list data in its offline cache.

The scheduled Android job uses the grant as a Bearer token for `GET /api/v1/notifications/android-count`. The response contains only `data.unreadCount` and `data.latestId` inside the normal envelope. Access expires after 24 hours. The server verifies the device, account and permission on every check. A 401 ends background checks. The job never needs a portal login token or refresh token.

The job runs periodically with connectivity, at intervals of at least 15 minutes subject to Android scheduling. The grant is encrypted with Android Keystore. Opening the signed-in dashboard renews eligibility. Logout clears stored grants, pending reminders and alerts. The API changes must be deployed for background counts. Older servers continue to support the open portal and local schedule reminders.

Use demo accounts only. Do not log authorization headers, grant values, notification contents or appointment data.

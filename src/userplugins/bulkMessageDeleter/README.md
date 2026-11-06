## BulkMessageDeleter

Vencord plugin port of `Discord Bulk Message Deleter.user.js` for deleting your own messages in a selected channel or DM. It does not use a manually extracted Discord token; it uses Vencord's authenticated `RestAPI` and `UserStore`.

### Features

- Native delete icon in the Discord channel topbar, plus draggable panel with saved position
- Automatic channel detection or manual channel ID
- Delete only messages authored by the current account
- Adjustable delay (250–60,000 ms) and minimum rate-limit wait (1–300 seconds)
- Retry on HTTP 429 and transient network/server errors
- Exact-period (`.`) filter, optional maximum deletion count, confirmation before deletion
- Scanned/deleted/failed counters, activity log, and Stop button
- Stops if Discord changes accounts; cleans up UI listeners when disabled

### Test

Verified with a 3-message deletion cap and exact-period filter in the user's authorized `__index` test channel. The test scanned 18 messages, deleted 3 matching messages and reported 0 failures. The filter and limit were left enabled after testing.

### Notes

Deletions are permanent. The plugin only deletes your own messages, one at a time. Click the trash icon in the channel header to open or close the panel. A 404 during deletion is treated as already deleted; API rate limits and access permissions still apply. The plugin may need an update if Discord changes its API or Vencord internals.

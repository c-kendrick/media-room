# Update 2.9 — The Final Polish Update

Historical release or setup instructions follow. Check the [engineering index](engineering/README.md) and current rollout evidence before applying changes.

## Apply the forward migration in Supabase

1. After reviewing the draft PR, open the Media Room project in Supabase and choose **SQL Editor → New query**.
2. Open the [Update 2.9 migration](../supabase/migrations/20261217070000_log_media_item_and_archive_availability.sql), copy the complete SQL file into the editor, and run it as one query. Wait for the transaction to succeed before merging the PR. The default branch deploys the web app after merge.
3. Keep the existing feature release settings. Published Media Activity becomes usable at midnight on 1 January 2027 in Australia/Sydney. Published Wrapped Archive appears on a club’s Home once the signed-in member can open a completed edition.

The migration uses the existing recording boundary and archived editions. The [read-only Wrapped readiness query](../supabase/operations/wrapped-2026-verify.sql) remains available for checking the scheduled preservation job and its captured boundary.

## Preview and logging

Before the recording boundary, an active administrator can enable **Preview on this device** for Media Activity under **Account → Features**. If Media Activity has already been fully published, use **Preview Media Activity** under **Account**. The preview lets the administrator explore Log Item on their own collection. Confirmation and shelf setup become available when recording opens.

**Log Item** is next to **Social** in an owned item’s web drawer. The Bin confirmation also offers **Log instead** when the drawer came from one of the owner’s eligible shelves. The logging screen uses today in Sydney by default. Clearing the date still permits confirmation. Each account stores one destination per library type for Film & TV, Books and Video Games.

A dated shelf uses the direction saved in **Arrange Shelf → Save order**. Log Item saves Date Logged before inserting the item, so the destination’s existing chronological placement also handles backdated logs and items already on that shelf. A dated log reconciles other chronological memberships after any source removal. Manual shelves retain their normal placement. After logging, the client invalidates every library reported as affected by the operation and refreshes the affected libraries already loaded in the collection.

The **Dated items** setting displays dates. Assigning a logging shelf preserves its saved order. A manually ordered shelf can have chronological-looking positions, so Log Item shows a note when the dated destination uses Manual order. To repair an existing shelf, open **Arrange Shelf**, select **Most recent first** or **Oldest first**, and click **Save order**. This sorts the current items and saves the direction for future logs. You can also save a direction on an empty dated shelf before the first log.

In either chronological mode, items with the same Date Logged can be rearranged by dragging, using the arrow buttons, or entering a position within the group. Saved shelf positions determine their order within that date. Changing direction keeps each date group's order, and new logs join the end of their date group. Undated items form their own group at the end. Choose **Manual** to move items across dates or sort by stars.

## Use activity in future reports

Use `recorded_at` in Australia/Sydney for reporting when logs were saved. Explicit consumption logs have a `request_id`, and they count toward that reporting year even if `occurred_on` is null. Use a known `occurred_on` for occurrence-year totals, dated activity timelines and streaks. `media_items.logged_on` stores the item’s last asserted Date Logged for shelf display and ordering. Its current value can differ from the occurrence dates on the append-only activity events.

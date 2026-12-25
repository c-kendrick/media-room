# The Home Update

Historical release or setup instructions follow. Check the [engineering index](engineering/README.md) and current rollout evidence before applying changes.

## Private preview

Sign in with the site administrator account. Open **Account → Features** on the device you want to test. The account's **View as Admin** setting is independent of Features.

1. Select **Preview on this device** for Home. On the club's Home page, choose the club to test.
2. Open Features and enable the Christmas shelf, Christmas decorations, or both. Use **Refresh matches** to classify the selected club's existing catalogue with TMDB. The refresh works in batches and can resume after interruption.
3. In **Preview date**, select a date or use a December shortcut. Only Christmas features selected for preview use it. **Use today's date** restores the Sydney calendar date.
4. Open Home to see the enabled Christmas previews.

Public states require confirmation. Publish Home first if you also want to publish the Christmas shelf. Disabling Home also disables the public Christmas shelf in the same transaction. Christmas decorations have their own public state. The release audit records each state change and the administrator who made it. A private preview can stay enabled on your own client after a public rollback.

## How Home is built

The existing Main Watchlist snapshot, route, and Topmost Watchlist selection remain the source of the aggregate. Home presents the snapshot with club and member names, adding seasonal results only to the view. Member groups rotate one position every Monday at midnight in Australia/Sydney from the week beginning 14 December 2026. The base order uses stable member IDs. A membership change recalculates the rotation using the new roster, and existing shelf order within each member's group still applies.

Christmas results come from active Film & TV libraries of current, visible club members. The server checks live or administrator preview eligibility, club membership, and collection visibility. Typed TMDB IDs identify duplicate work across copies. The classification cache also supports a verified title-and-year match, with an explicit Christmas title as a fallback when metadata is sparse. A title with no reliable identity remains separate. Watchlist status is combined across eligible copies, and the displayed item's Owned status comes from its actual collection record. A cache refresh can be run after catalogue additions. Existing media records are never changed by classification.

The web lights and snowfall respect reduced-motion preferences. The TV edition uses static decoration and the existing poster rendering, shelf rail, focus order, and drawer. Its installed Android WebView loads the TV edition of the site.

## Backend setup after approval

Apply [the Home Update migration](../supabase/migrations/20261215010000_home_update.sql) to an isolated Supabase project for review. In Supabase Studio, confirm you are in the intended project, open **SQL Editor → New query**, paste the complete file, and run it once after the earlier Media Room migrations. For environments managed through the Supabase CLI, apply the checked-in migration through the existing migration workflow. The migration installs the release flags with all values disabled and adds the catalogue-cache tables and permission-checked functions.

Deploy the checked-in `refresh-christmas-metadata` Edge Function to the same review project with the project's existing `TMDB_API_KEY` secret set. The Supabase-provided service role is used only after the caller is verified as an active administrator in the selected club. The frontend build needs that review project's URL and publishable key. The existing GitHub Pages production deploy is separate from this private review setup.

The same backend setup and a deployment of the reviewed web code would be needed before device previews on the production site. Those steps require the site owner's decision. The public flags start disabled even after the code and backend are present.

## Real TV verification

Use the dedicated `/tv/` route in the television browser on an isolated HTTPS review site. To include the APK's WebView and Back-button behavior, use a disposable debug build of the Android wrapper pointed at that same HTTPS host and route. The installed production APK is pinned to the production host. See the [Android TV build instructions](../android-tv/README.md) for the debug build.

1. Sign in as the administrator and open Features with the physical remote. Test 30 November, 1 December, 25 December, 27 December and 28 December using the date buttons, then reset to today's date.
2. With both seasonal features previewed, start at the club watchlist. Hold Up and Down on the shelf rail, return to Home for Christmas, and move into its posters and across poster sets. Compare focus switches and poster loading with preview off and on.
3. Open a seasonal poster, press the physical Back button, and confirm focus returns to the poster. Confirm the title, artwork, focus ring and both tags remain readable at TV distance.
4. Turn off the site-wide Christmas preview in Features and confirm the Christmas shelf still works. Sign out and sign in with an ordinary account. Confirm the Features screen and private previews are absent when the public flags are disabled.

Run the remote checks on a lower-powered device if available. The Chromium TV benchmark measures browser behavior and complements the hardware run.

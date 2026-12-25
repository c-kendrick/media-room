# Update 6.1 — Club Refinements & Activity Activation

Historical release or setup instructions follow. Check the [engineering index](engineering/README.md) and current rollout evidence before applying changes.

Apply [the forward Supabase migration](../supabase/migrations/20261218030000_club_refinements.sql) after the Update 6 migration and before deploying the frontend. In Supabase Studio, select the intended project, open **SQL Editor**, and run the complete file once. Projects using the Supabase CLI can apply it through the usual migration workflow. There is no Edge Function to deploy.

Automatic Media Activity recording starts with the migration. It does not create historical events or change any publication flags. Log Item is available when **Media Activity** is published or enabled in an eligible administrator preview. Leave **Club Activity** disabled until you are ready to publish the feed in **Account → Features**. The published feed and its jump button are hidden when there are no accessible entries. In Update 6.2, administrator preview still shows the empty section and its jump button when Club Section Navigation is enabled.

Check a new collection addition and an explicit Log Item entry in review. The server records the actual timestamp. The optional occurrence date retains the date supplied by the member. Automatic events use their Sydney calendar date. For example, an item added at 11:59 pm Sydney time on 31 December 2026 is recorded in 2026, while an entry made after midnight for a December viewing retains a 2027 recording timestamp and a December occurrence date.

The migration leaves the Wrapped 2026 preservation SQL, year cutoff and scheduled job in place. The favourite browser uses the existing account-level nomination and ownership checks. Existing nominations carry forward, and changes take effect only after confirmation.

# Update 6 — The Club Update

Historical release or setup instructions follow. Check the [engineering index](engineering/README.md) and current rollout evidence before applying changes.

Apply [the Club Home migration](../supabase/migrations/20261218020000_club_home.sql) after the existing Media Activity and Home shelf migrations and before deploying the frontend. In Supabase Studio, select the intended project, open **SQL Editor**, and run the complete migration once. Projects using the Supabase CLI should apply it through their normal migration workflow. This update has no Edge Function to deploy.

Open Home as an active member of the club. In **Account → Features**, preview **Club Activity**, **Club Favourites** and **Club Section Navigation** individually. Publish each when ready. They start disabled and can be rolled back through **Disable** before they are fully published.

Club Activity reads existing Media Activity events, including collection additions recorded by the existing trigger. Recording starts when the [Update 6.1 migration](UPDATE-6.1.md) is applied. A club with no accessible activity has no feed. The feed sorts by occurrence date and then recording time. It shows a separate recording timestamp when viewing, reading or gaming was logged on a different Sydney date. It links to currently accessible items and omits items or collections that are no longer available.

A favourite belongs to the account and follows the member across clubs where the viewer can access it. Soft-deleted items and libraries leave an empty slot while unavailable. Permanently deleting an item clears its nomination. Members can replace their own nomination from any of their Film & TV, Books or Video Games libraries.

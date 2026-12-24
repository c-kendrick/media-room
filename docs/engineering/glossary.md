# Domain glossary

Shared Media Room terminology used across UI, services, database schema, and documentation.

* **Collection:** A user’s complete Media Room, containing libraries.
* **Library:** Contains shelves and media items. It is either a protected default library or a custom library.
* **Protected library:** Film & TV, Books, or Video Games. It retains system protections and cannot be permanently removed like a custom library.
* **Custom library:** A user-created library with a library type and optional custom terminology.
* **Library type:** The compatibility category assigned to a library: Film & TV (`screen`), Books (`book`), Video Games (`game`), or Other (`other`). It determines compatible content and available metadata or enrichment features.
* **Media type:** The type assigned to an individual item: film, television, book, game, or other. Do not confuse media type with the broader library type.
* **Custom terminology:** A library’s configurable singular item, plural item, and creator terms.
* **Shelf:** An ordered group of media items belonging to one library.
* **Protected shelf:** A system shelf with additional restrictions. The default Watchlist is undeletable and cannot be moved.
* **Main Watchlist:** A Club-specific aggregate page rather than a normal shelf or library. It displays the Topmost Watchlist followed by Club members’ mirrored watchlists.
* **Topmost Watchlist:** Aggregates qualifying items from Club members’ included watchlists according to the applicable Priority Stamp, Virtual Stamp, and Interest rules.
* **Interest:** The number of distinct Club members contributing a Priority Stamp or Virtual Stamp to an item. Each member can contribute no more than one point of Interest to the same item, even when both stamp types apply.
* **Virtual Stamp:** An automatically derived priority marker attributed to each relevant Club member when the same item appears in the included watchlists of more than one member of that Club.
* **Priority Stamp:** A user’s explicit priority marker. A Priority Stamp contributes to Interest but does not add another point when the same user already contributes a Virtual Stamp. Ordinary Likes do not contribute to Interest.
* **Included watchlist:** An eligible Film & TV shelf whose owner has enabled **Include this in Main Watchlist**. It remains the owner’s original shelf rather than becoming a separate Main Watchlist shelf.
* **Mirrored watchlist:** The read-only Club-page representation of an included watchlist. It remains associated with the original shelf and its owner.
* **Watchlist request:** A persistent request asking another user to retain or remove a Priority Stamp, or move a watched item out of a watchlist. It does not directly modify the other user’s data.
* **Move shelf:** Transfers an existing shelf into another compatible library in the same collection without creating a duplicate.
* **Copy shelf:** Creates an independent duplicate in a compatible library. Cross-user copies exclude private or user-specific state, including notes, ratings, ownership, reactions, requests, and Main Watchlist inclusion.
* **Collection owner:** The user who owns and may manage the collection.
* **Collection visitor:** Someone viewing a collection they do not own. The collection is read-only except for explicitly permitted actions such as reactions or copying a shelf.
* **Secure link:** A long, unguessable, independently revocable link providing a sanitised, read-only collection view.
* **Short link / Open account:** The stable `/u/username` read-only link. It works only while the owner has explicitly set the account to Open.
* **Static fallback:** The read-only `media-data.json` collection used when Supabase or required migrations are unavailable. Authenticated database mutations do not work in this mode.

# Normal Shelf and annual logging

[Roadmap](../ROADMAP.md) · [AGENTS.md](../../AGENTS.md) · [Engineering index](../engineering/README.md) · [Relevant engineering reference](../engineering/backend.md)

Part of the **Personal Collections** roadmap section.

## Objective

Retain normal curated shelves and add an unchecked annual logging designation where the library supports activity logging.

## Before implementation

Start from the latest main. Read the current logging destination preferences, Log Item and direct Add Item contracts, including Watchlist and Wishlist removal. Verify which parts have already shipped and confirm open product choices before implementing behavior that depends on them.

## Requirements and decisions

Define the annual designation, its priority relative to existing preferences, and expiry at the Australia/Sydney year boundary. Resolve which shelf wins across multiple libraries of the same type with Kit. Preserve existing preferences, shelf memberships and logged dates across rollover.

## Verification and handoff

Test unchecked defaults, multiple compatible libraries, year transitions, old preferences and both logging entry points. Verify that older shelves and dates remain accessible.

For code changes, follow the checks in AGENTS.md and open a fresh draft PR. Report what passed, any outstanding checks and any migration or deployment requirements. Obtain separate approval before making production changes.

export const FEATURES = [
  { id: 'club_activity', name: 'Club Activity', description: 'A collection activity feed for each club on Home.', webOnly: true },
  { id: 'club_favourites', name: 'Club Favourites', description: 'One favourite chosen by each club member.', webOnly: true },
  { id: 'club_navigation', name: 'Club Section Navigation', description: 'Jump to visible sections from the club page heading.', webOnly: true },
  { id: 'seasonal_spotlights', name: 'Seasonal Shelves & Cinema Spotlights', description: 'Occasion shelves and a new Cinema Spotlight every Monday in Sydney.' },
  { id: 'new_year_theme', name: 'New Year’s Theme', description: 'Gold fireworks and festive trim across Media Room, 28 December–1 January in Sydney. Admin preview works year-round.', previewWhenPublished: true },
  { id: 'valentine_theme', name: 'Valentine’s Day Theme', description: 'Roses, wax seals and cranberry trim across Media Room, 11–17 February in Sydney. Admin preview works year-round.', previewWhenPublished: true },
  { id: 'easter_theme', name: 'Easter Theme', description: 'Painted eggs, brass ribbon and botanical trim across Media Room during the Easter shelf dates in Sydney. Admin preview works year-round.', previewWhenPublished: true },
  { id: 'april_fools_theme', name: 'April Fools’ Theme', description: 'Jester velvet, theatre bunting and confetti across Media Room, 1–7 April in Sydney. Admin preview works year-round.', previewWhenPublished: true },
  { id: 'christmas_in_july', name: 'Christmas in July', description: 'Christmas decorations and one club shelf for Christmas favourites and Australian film & TV, 12–18 July in Sydney. Admin preview works year-round.', requires: 'seasonal_spotlights', previewWhenPublished: true },
  { id: 'halloween_theme', name: 'Halloween Theme', description: 'Jack-o’-lanterns, bats and copper trim across Media Room throughout October in Sydney. Admin preview works year-round.', previewWhenPublished: true },
  { id: 'wrapped_2026', name: 'Wrapped 2026', description: 'The founding-year presentations, statistics and yearbooks.', webOnly: true },
  { id: 'wrapped_archive', name: 'Wrapped Archive', description: 'Replay completed annual editions from Account.', webOnly: true },
  { id: 'notes_reviews', name: 'Notes & Reviews', description: 'A dedicated item notes editor, spoiler protection and Club Activity for new notes.', webOnly: true },
  { id: 'media_activity', name: 'Media Activity', description: 'Record viewing, reading and gaming in the media drawer.', webOnly: true },
  { id: 'account_settings', name: 'Account Settings', description: 'Personal preferences shared across devices.' },
  { id: 'date_logged_prompt', name: 'Date Logged prompts', description: 'Offer a date when adding an existing item to a dated shelf.', requires: 'account_settings' },
  { id: 'new_item_placement', name: 'New item placement', description: 'Add items to the beginning of ordinary shelves by default.', requires: 'account_settings' },
  { id: 'canonical_titles', name: 'Canonical Titles', description: 'Shared canonical works with owner-only personal versions across libraries.' },
  { id: 'canonical_identity', name: 'Canonical Identity Consumers', description: 'Use canonical title IDs for ratings, reactions, Interest, requests, favourites, seasonal shelves, activity and backups.', requires: 'canonical_titles' },
];

export function featureReleaseDependencies(feature, live) {
  return {
    required: FEATURES.find((entry) => entry.id === feature.requires),
    publishedDependents: FEATURES.filter((entry) => entry.requires === feature.id && live[entry.id]),
  };
}

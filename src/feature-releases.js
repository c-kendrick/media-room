export const FEATURES = [
  { id: 'seasonal_spotlights', name: 'Seasonal Shelves & Cinema Spotlights', description: 'Occasion shelves and a new Cinema Spotlight every Monday in Sydney.' },
  { id: 'wrapped_2026', name: 'Wrapped 2026', description: 'The founding-year presentations, statistics and yearbooks.', webOnly: true },
  { id: 'wrapped_archive', name: 'Wrapped Archive', description: 'Replay completed annual editions from Home.', webOnly: true },
  { id: 'media_activity', name: 'Media Activity', description: 'Record viewing, reading and gaming in the media drawer. Recording starts 1 January 2027 in Sydney.', webOnly: true },
  { id: 'account_settings', name: 'Account Settings', description: 'Personal preferences shared across devices.' },
  { id: 'date_logged_prompt', name: 'Date Logged prompts', description: 'Offer a date when adding an existing item to a dated shelf.', requires: 'account_settings' },
  { id: 'new_item_placement', name: 'New item placement', description: 'Add items to the beginning of ordinary shelves by default.', requires: 'account_settings' },
];

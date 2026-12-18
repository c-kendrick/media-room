function titleFields(match) {
  const details = match?.details;
  return {
    year: match?.year ?? '',
    poster_url: match?.poster_url ?? '',
    director: details?.director ?? '',
    creator: details?.creator ?? '',
    description: details?.description ?? '',
    genres: (details?.genres || []).join(', '),
    runtime: details?.runtime ?? '',
  };
}

export function clearTitleMatch(form, match) {
  const cleared = { ...form };
  for (const [field, value] of Object.entries(titleFields(match))) {
    if (value !== '' && String(form[field]) === String(value)) cleared[field] = '';
  }
  return cleared;
}

export function applyTitleMatch(form, match, previousMatch) {
  const draft = previousMatch ? clearTitleMatch(form, previousMatch) : { ...form };
  const populated = Object.fromEntries(Object.entries(titleFields(match)).filter(([, value]) => value !== ''));
  return { ...draft, ...populated, title: match.title, type: match.type };
}

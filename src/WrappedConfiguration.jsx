import { useEffect, useState } from 'react';
import { supabaseRpc } from './supabase.js';
import { declaredGamePlatforms } from './wrapped-model.js';

const classifications = {
  watched: 'Watched in a year', previous: 'Previously watched, year unknown', read: 'Read in a year',
  played: 'Played in a year', favourites: 'Curated favourites', ownership: 'Declared ownership',
  queue: 'Queue', current: 'Currently reading or playing', recommendations: 'Recommendations',
  watchlist: 'Watchlist', watched_history: 'Watched history',
  ...Object.fromEntries(Object.entries(declaredGamePlatforms).map(([kind, [, label]]) => [kind, 'Game ownership · ' + label])),
  private: 'Exclude from Club Wrapped',
};
const libraryTypes = {
  watched: 'screen', previous: 'screen', watchlist: 'screen', watched_history: 'screen', read: 'book', played: 'game',
  ...Object.fromEntries(Object.keys(declaredGamePlatforms).map((kind) => [kind, 'game'])),
};

export default function WrappedConfiguration({ clubId, accessToken, onBack, onChange }) {
  const [shelves, setShelves] = useState([]);
  const [shelfId, setShelfId] = useState('');
  const [draft, setDraft] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [showAll, setShowAll] = useState(false);
  const shelf = shelves.find((entry) => entry.id === shelfId);
  useEffect(() => {
    let active = true;
    supabaseRpc('get_wrapped_configuration', { target_club_id: clubId }, { accessToken, fresh: true })
      .then((result) => { if (active) setShelves(result); })
      .catch(() => { if (active) setMessage('The source shelves could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [accessToken, clubId]);
  const select = (id) => {
    setShelfId(id);
    setDraft(shelves.find((entry) => entry.id === id)?.sources ?? []);
    setMessage('');
  };
  const edit = (index, patch) => setDraft((entries) => entries.map((entry, at) => at === index ? { ...entry, ...patch } : entry));
  const canUse = (kind) => !libraryTypes[kind] || libraryTypes[kind] === shelf?.library_type;
  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setMessage('');
    try {
      const result = await supabaseRpc('save_wrapped_shelf_sources', {
        target_club_id: clubId, target_shelf_id: shelfId, classifications: draft,
      }, { accessToken, fresh: true });
      setShelves(result);
      setMessage('Source classifications saved.');
      onChange();
    } catch (error) {
      setMessage(error.message || 'The classifications could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return <div className="wrapped-inner wrapped-config">
    <button data-wrapped-focus type="button" onClick={onBack}>← Wrapped</button>
    <h2>Wrapped configuration</h2>
    <p>Assign meanings to existing shelves. A viewing year comes from the classification even when items have no individual date.</p>
    {loading ? <p role="status">Loading source shelves…</p> : <>
      <label className="wrapped-check"><input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} /> Show unclassified shelves</label>
      <label>Shelf<select aria-label="Shelf" value={shelfId} onChange={(event) => select(event.target.value)}>
        <option value="">Choose a shelf</option>
        {shelves.filter((entry) => showAll || entry.sources.length || entry.id === shelfId).map((entry) =>
          <option key={entry.id} value={entry.id}>{entry.owner_name} · {entry.library_name} · {entry.shelf_name}</option>)}
      </select></label>
      {shelf && <form onSubmit={save}>
        {draft.map(({ classification, year }, index) => <div className="wrapped-config-row" key={index}>
          <label>Classification<select aria-label="Classification" value={classification} disabled={saving} onChange={(event) => {
            const next = event.target.value;
            edit(index, { classification: next, year: ['watched', 'read', 'played'].includes(next) ? year || 2026 : 0 });
          }}>
            {Object.entries(classifications).filter(([kind]) => canUse(kind)).map(([kind, title]) => <option key={kind} value={kind}>{title}</option>)}
          </select></label>
          {['watched', 'read', 'played'].includes(classification) && <label>Year<input type="number" min="1900" max="9999" required
            value={year || ''} onChange={(event) => edit(index, { year: Number(event.target.value) })} /></label>}
          <button type="button" disabled={saving} onClick={() => setDraft((entries) => entries.filter((_, at) => index !== at))}>Remove</button>
        </div>)}
        <div className="wrapped-controls">
          <button type="button" disabled={saving || draft.length >= 24} onClick={() => setDraft((entries) => [...entries, { classification: 'favourites', year: 0 }])}>Add classification</button>
          <button className="wrapped-gold" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save classifications'}</button>
        </div>
      </form>}
    </>}
    {message && <p role="status">{message}</p>}
  </div>;
}

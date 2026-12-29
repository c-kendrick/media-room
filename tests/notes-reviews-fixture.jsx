import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, MediaDrawer, ProgressivePoster } from '../src/App.jsx';
import { ClubActivity } from '../src/ClubHomeSections.jsx';
import HomeFeaturesDialog from '../src/HomeFeaturesDialog.jsx';
import { saveMediaItemDetails } from '../src/media-write.js';
import { loadMediaDetails } from '../src/supabase-data.js';
import { useHomeFeatures } from '../src/use-home-features.js';
import { useHomeSection } from '../src/use-home-section.js';
import '../src/styles.css';
import '../src/media-layout.css';
import '../src/public.css';
import '../src/media-social.css';
import '../src/home-update.css';
import '../src/club-home.css';

const admin = !new URLSearchParams(location.search).has('member');
const role = admin ? 'admin' : 'member';
const user = admin ? 'mara' : 'casey';
const accessToken = 'fixture.' + btoa(JSON.stringify({ session_id: 'notes-fixture' })) + '.' + role;
const account = { session: { access_token: accessToken }, profile: { id: user, approved_at: '2026-01-01', role } };
const items = [['film', 'The Rain Map'], ['series', 'Signal Station'], ['book', 'Ink Observatory'], ['game', 'Starlight Courier']];

function Fixture() {
  const [selected, setSelected] = useState(null);
  const [featuresOpen, setFeaturesOpen] = useState(false);
  const settings = useHomeFeatures(account, true);
  const enabled = settings.enabled('notes_reviews');
  const preview = Boolean(settings.preview.notes_reviews && !settings.live.notes_reviews);
  const scopeKey = useMemo(() => ({ target_club_id: 'lantern-club', ...(preview ? { notes_preview: true } : {}) }), [preview]);
  const activity = useHomeSection('get_club_activity', {
    clubId: 'lantern-club', active: true, enabled: true, token: accessToken, scopeKey,
  });

  const open = async (id) => {
    const item = await loadMediaDetails({ accessToken, mediaItemId: id, fresh: true });
    setSelected({ ...item, item_id: id, database_id: id, star_rating: 4.5, lists: [] });
  };

  const save = async (changes) => {
    const previous = selected;
    setSelected({ ...previous, ...changes });
    try {
      const result = await saveMediaItemDetails(accessToken, selected.database_id, changes, { noteSave: enabled, notesPreview: preview });
      setSelected({ ...previous, ...result.item });
      activity.reload();
    } catch (error) {
      setSelected(previous);
      throw error;
    }
  };

  return <div className="app-shell media-only-shell public-media-shell nav-collapsed">
    <div className="paper-texture" />
    <div className="workspace">
      <main className="page media-page main-watchlist-page">
        <header className="page-hero">
          <div><span className="eyebrow">Media Room</span><h1>Lantern Club Page</h1></div>
          {settings.admin && <Button onClick={() => setFeaturesOpen(true)}>Features</Button>}
        </header>
        <div className="media-action-row public-actions">
          {items.map(([id, title]) => <Button key={id} onClick={() => open(id)}>Open {title}</Button>)}
        </div>
        <div className="dynamic-shelves">
          <ClubActivity activity={activity} notesAvailable={enabled} viewerId={user} accessToken={accessToken}
            onOpen={(media) => open(media.id)} Poster={ProgressivePoster} posterUrl={(url) => url} />
        </div>
      </main>
    </div>
    {featuresOpen && <HomeFeaturesDialog settings={settings} accessToken={accessToken} accountId={user}
      onOpenDemo={() => {}} onClose={() => setFeaturesOpen(false)} Button={Button} />}
    {selected && <MediaDrawer item={selected} canEdit={admin} canSetOwned={false}
      canManageShelves={false} notesAvailable={enabled} socialAccessToken={accessToken}
      onLogItem={admin ? () => {} : undefined} skipWatchProviders currentUserId={user}
      sourceCollectionTitle="Mara’s Collection" onClose={() => setSelected(null)} onUpdate={save} />}
  </div>;
}

createRoot(document.getElementById('root')).render(<Fixture />);

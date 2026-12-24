import { useSessionsPageHost } from "./host";
import { SessionSelectionTray, type SessionSelectionTrayProps } from "./SessionSelectionTray";
import type { SessionsActivity, SessionsTab, SessionsView } from "./types";
import { useCountLabels } from "./useCountLabels";

export type SessionToolbarProps = SessionSelectionTrayProps & {
  /** Events in the Events view, recordings in the List view. */
  count: number;
  view: SessionsView;
  setView: (view: SessionsView) => void;
  showEmpty: boolean;
  setShowEmpty: (value: boolean) => void;
  isLoading: boolean;
  sessionsError: boolean;
  tab: SessionsTab;
  setTab: (tab: SessionsTab) => void;
  favoriteOnly: boolean;
  setFavoriteOnly: (value: boolean) => void;
  /** The AC EVO activity filter; null hides it for games without free-roam runs. */
  activity: SessionsActivity | null;
  setActivity: (activity: SessionsActivity) => void;
  search: string;
  setSearch: (value: string) => void;
  setImportOpen: (open: boolean) => void;
  deleteError: string | null;
};

function Segmented<Value extends string>({ label, value, options, onChange }: { label: string; value: Value; options: readonly (readonly [Value, string])[]; onChange: (value: Value) => void }) {
  return (
    <div role="group" aria-label={label} className="ses-seg">
      {options.map(([option, text]) => <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>{text}</button>)}
    </div>
  );
}

export function SessionToolbar(props: SessionToolbarProps) {
  const { count, view, setView, showEmpty, setShowEmpty, isLoading, sessionsError, tab, setTab, favoriteOnly, setFavoriteOnly, activity, setActivity, search, setSearch, setImportOpen, deleteError } = props;
  const { m, Button, AppInput } = useSessionsPageHost();
  const counts = useCountLabels();
  return (
    <>
      <header className="ses-bar">
        <h1>
          {m.label_sessions()}
          {!isLoading && !sessionsError && <small>{view === "events" ? counts.events(count) : counts.sessions(count)}</small>}
        </h1>
        <Segmented label={m.sessions_view_label()} value={view} onChange={setView} options={[["events", m.sessions_view_events()], ["list", m.sessions_view_list()]]} />
        <Segmented label={m.label_sessions()} value={tab} onChange={setTab} options={[["mine", m.sessions_tab_mine()], ["others", m.sessions_tab_others()]]} />
        {activity !== null && (
          <Segmented
            label={m.sessions_activity_filter()}
            value={activity}
            onChange={setActivity}
            options={[["all", m.sessions_activity_all()], ["circuits", m.sessions_activity_circuits()], ["time-attack", m.sessions_activity_time_attack()], ["sprint-race", m.sessions_activity_sprints()]]}
          />
        )}
        <Button className="ses-btn" aria-pressed={favoriteOnly} onClick={() => setFavoriteOnly(!favoriteOnly)}>{m.sessions_filter_favorites()}</Button>
        <Button className="ses-btn" aria-pressed={showEmpty} onClick={() => setShowEmpty(!showEmpty)}>{m.sessions_show_empty()}</Button>
        <Button className="ses-btn" onClick={() => setImportOpen(true)}>{m.sessions_import()}</Button>
        <AppInput type="search" className="ses-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={m.sessions_search()} />
      </header>
      <SessionSelectionTray {...props} />
      {deleteError && <p role="alert" className="ses-alert">{deleteError}</p>}
      {sessionsError && <p role="alert" className="ses-alert">{m.common_error()}</p>}
    </>
  );
}

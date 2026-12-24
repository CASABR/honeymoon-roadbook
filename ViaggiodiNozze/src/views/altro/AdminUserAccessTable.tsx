import type { UserAccessEntry } from '../../services/userAccessService';

type AccessTrip = { id: string; title: string; ownerUid?: string; membersList?: string[] };
type Props = {
  usersList: UserAccessEntry[];
  loadingUsers: boolean;
  trips: AccessTrip[];
  copiedUid: string | null;
  onCopyUid: (uid: string) => void;
  formatTimestamp: (timestamp: number) => string;
};

function associatedTrips(user: UserAccessEntry, trips: AccessTrip[]): string[] {
  const authoritative = trips.filter(t => t.ownerUid === user.uid || (Array.isArray(t.membersList) && t.membersList.includes(user.uid)));
  if (authoritative.length) return authoritative.map(t => `${t.title} (${t.id})`);
  if (user.lastTripId && user.lastTripId !== '0000') {
    const matched = trips.find(t => t.id === user.lastTripId);
    if (matched) return [`${matched.title} (${matched.id})`];
  }
  return [];
}

const mobileLabel = 'block lg:hidden text-[10px] font-semibold text-slate-500 dark:text-slate-400 mb-0.5';
const cell = 'block min-w-0 lg:table-cell lg:px-4 lg:py-3';

/** Presentation only: existing administrator authorisation, queries and pagination stay in AdminDashboardView. */
export function AdminUserAccessTable({ usersList, loadingUsers, trips, copiedUid, onCopyUid, formatTimestamp }: Props) {
  return (
    <div className="w-full min-w-0 max-w-full lg:overflow-x-auto" data-testid="admin-user-access-list">
      <table role="table" aria-label="Ultimi accessi utenti" className="block lg:table w-full lg:min-w-[800px] text-left text-xs border-collapse">
        <thead role="rowgroup" className="sr-only lg:not-sr-only lg:table-header-group">
          <tr role="row" className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 text-[11px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
            {['Nome visualizzato','UID utente','Viaggi associati','Ultimo accesso','Ultima attività','Stato dato'].map(label =>
              <th role="columnheader" scope="col" key={label} className="py-3 px-4">{label}</th>)}
          </tr>
        </thead>
        <tbody role="rowgroup" className="block lg:table-row-group divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
          {!usersList.length ? (
            <tr role="row" className="block lg:table-row"><td role="cell" colSpan={6} className="block lg:table-cell py-8 px-3 text-center text-slate-400">
              {loadingUsers ? 'Caricamento utenti…' : 'Nessun utente registrato nella collezione /users.'}
            </td></tr>
          ) : usersList.map(user => {
            const tripLabels = associatedTrips(user, trips);
            const name = user.displayName || (user.isAnonymous ? 'Utente Anonimo (Ospite)' : 'Nome non specificato');
            return (
              <tr role="row" key={user.uid} data-testid="admin-user-access-row"
                className="grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-x-2 gap-y-1 p-2 lg:table-row lg:p-0 hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                <td role="cell" className={`${cell} col-start-1 row-start-1`}>
                  <div className="flex items-center gap-2 min-w-0">
                    <span aria-hidden="true" className="w-6 h-6 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold grid place-items-center shrink-0">{user.displayName ? user.displayName.charAt(0).toUpperCase() : '👤'}</span>
                    <span className="font-bold text-[13px] leading-tight lg:text-xs text-slate-900 dark:text-white min-w-0 break-words [overflow-wrap:anywhere]">{name}</span>
                  </div>
                </td>
                <td role="cell" className={`${cell} col-span-2`}>
                  <div className="flex items-center gap-2 min-w-0 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    <span className="lg:hidden text-slate-500 font-sans shrink-0">UID</span>
                    <span className="min-w-0 flex-1 truncate lg:max-w-[200px]" title={user.uid}>{user.uid}</span>
                    <button type="button" onClick={()=>onCopyUid(user.uid)}
                      className="min-h-11 lg:min-h-8 px-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 font-sans text-[11px] font-bold shrink-0" title="Copia UID negli appunti" aria-label={`Copia UID di ${name}`}>
                      {copiedUid===user.uid ? '✓ Copiato' : 'Copia'}
                    </button>
                  </div>
                </td>
                <td role="cell" className={`${cell} col-span-2`}>
                  <span className={mobileLabel}>Viaggi associati</span>
                  {tripLabels.length ? <div className="flex flex-wrap gap-1">
                    {tripLabels.map((label, index)=><span key={index} className="max-w-full lg:max-w-[180px] lg:truncate break-words [overflow-wrap:anywhere] px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200/60 dark:border-indigo-800/40 text-indigo-800 dark:text-indigo-300 text-[10px] font-semibold" title={label}>{label}</span>)}
                  </div> : <span className="text-slate-400 text-[11px] italic">Nessun viaggio registrato</span>}
                </td>
                <td role="cell" className={cell}>
                  <span className={mobileLabel}>Ultimo accesso</span>
                  {user.lastAccessAt ? <div className="font-semibold text-slate-900 dark:text-white break-words">{formatTimestamp(user.lastAccessAt)}</div> : <span className="text-slate-500 dark:text-slate-400">Non disponibile</span>}
                </td>
                <td role="cell" className={cell}>
                  <span className={mobileLabel}>Ultima attività</span>
                  {user.lastSeenAt ? <div className="font-semibold text-indigo-700 dark:text-indigo-300 break-words">{formatTimestamp(user.lastSeenAt)}</div> : <span className="text-slate-500 dark:text-slate-400">Nessuna attività</span>}
                </td>
                <td role="cell" className={`${cell} row-start-1 col-start-2 self-center text-right lg:text-center`}>
                  {user.lastAccessAt || user.lastSeenAt ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300/60">✓ Attivo</span> : <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300/60">⚠️ In attesa</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

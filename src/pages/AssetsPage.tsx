import { NavLink } from 'react-router-dom'
import { useT } from '../i18n'
import type { StringKey } from '../i18n/strings'
import AssetRegistrationPage from './AssetRegistrationPage'
import MovementsPage from './MovementsPage'

export type AssetsTab = 'registration' | 'movement' | 'disposal'

const TABS: Array<{ tab: AssetsTab; label: StringKey }> = [
  { tab: 'registration', label: 'assets.registration' },
  { tab: 'movement', label: 'assets.movement' },
  { tab: 'disposal', label: 'assets.disposal' },
]

/** The life of an asset in three tabs: it arrives, it moves, it leaves. */
export default function AssetsPage({ tab }: { tab: AssetsTab }) {
  const t = useT()
  return (
    <div className="space-y-4">
      <nav aria-label={t('nav.assets')} className="grid grid-cols-3 gap-1 rounded-xl border border-slate-300 bg-slate-100 p-1">
        {TABS.map((item) => (
          <NavLink
            key={item.tab}
            to={`/assets/${item.tab}`}
            className={`flex items-center justify-center rounded-lg px-1 py-2 text-center text-xs font-bold leading-tight ${
              tab === item.tab ? 'bg-white text-brand-800 shadow-sm' : 'text-slate-600'
            }`}
          >
            {t(item.label)}
          </NavLink>
        ))}
      </nav>
      {/* Keyed so that a selection made for moving is never carried into disposal. */}
      {tab === 'registration' ? <AssetRegistrationPage /> : <MovementsPage key={tab} section={tab} />}
    </div>
  )
}

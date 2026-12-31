import { Navigate, Route, Routes, useParams, useSearchParams } from 'react-router-dom'
import AppShell from './components/AppShell'
import LoginPage from './pages/LoginPage'
import InspectPage from './pages/InspectPage'
import FloorPage from './pages/FloorPage'
import RoomPage from './pages/RoomPage'
import EntryPage from './pages/EntryPage'
import DashboardPage from './pages/DashboardPage'
import ReportsPage from './pages/ReportsPage'
import ReportViewPage from './pages/ReportViewPage'
import LabelsPage from './pages/LabelsPage'
import SpareStickerPage, { AddMissingItemPage } from './pages/SpareStickerPage'
import SparesToStickPage from './pages/SparesToStickPage'
import StickersPage from './pages/StickersPage'
import StickerRoomPage from './pages/StickerRoomPage'
import SetupPage from './pages/SetupPage'
import SyncPage from './pages/SyncPage'
import AssetPage from './pages/AssetPage'
import FinanceRegisterPage from './pages/FinanceRegisterPage'
import FinanceBulkPage from './pages/FinanceBulkPage'
import CostTypesPage from './pages/CostTypesPage'
import AssetsPage from './pages/AssetsPage'
import AssetFinancePage from './pages/AssetFinancePage'
import { entryIdFromShort } from './lib/label-size'
import { useSession } from './state/session'
import { useT } from './i18n'

/**
 * Forces a fresh EntryPage per item.
 *
 * React Router keeps one component instance across a change of params, so
 * walking from one asset type to the next reused the form: the hydration
 * effect saw it was already loaded and skipped, leaving the previous item's
 * values — quantity, condition, and anything photo recognition had filled in
 * — on screen under the new item's name, ready to be saved to it.
 *
 * Keying on the item remounts instead, which resets every field by
 * construction rather than by remembering to clear each one.
 */
function KeyedEntryPage() {
  const { roomId = '', assetTypeId = '' } = useParams()
  const [search] = useSearchParams()
  return <EntryPage key={`${roomId}|${assetTypeId}|${search.get('entry') ?? ''}`} />
}

/** Short address printed on the smaller labels; see `shortLabelPath`. */
function ShortLabelRedirect() {
  const { shortId = '', item = '' } = useParams()
  return <Navigate to={`/asset/${entryIdFromShort(shortId)}?item=${encodeURIComponent(item)}`} replace />
}

export default function App() {
  const { ready, inspector } = useSession()
  const t = useT()

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center text-slate-500">{t('common.loading')}</div>
    )
  }

  if (!inspector) return <LoginPage />

  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<Navigate to="/inspect" replace />} />
        <Route path="/inspect" element={<InspectPage />} />
        <Route path="/inspect/:floorId" element={<FloorPage />} />
        <Route path="/room/:roomId" element={<RoomPage />} />
        <Route path="/room/:roomId/item/:assetTypeId" element={<KeyedEntryPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/reports/:kind" element={<ReportViewPage />} />
        <Route path="/labels" element={<LabelsPage />} />
        <Route path="/stickers" element={<StickersPage />} />
        <Route path="/stickers/spare/:code" element={<SpareStickerPage />} />
        <Route path="/stickers/add/:roomId" element={<AddMissingItemPage />} />
        <Route path="/stickers/waiting" element={<SparesToStickPage />} />
        <Route path="/stickers/:roomId" element={<StickerRoomPage />} />
        <Route path="/e/:shortId/:item" element={<ShortLabelRedirect />} />
        <Route path="/asset/:entryId" element={<AssetPage />} />
        <Route path="/asset/:entryId/finance" element={<AssetFinancePage />} />
        <Route path="/assets" element={<Navigate to="/assets/registration" replace />} />
        <Route path="/assets/registration" element={<AssetsPage tab="registration" />} />
        <Route path="/assets/movement" element={<AssetsPage tab="movement" />} />
        <Route path="/assets/disposal" element={<AssetsPage tab="disposal" />} />
        <Route path="/movements" element={<Navigate to="/assets/movement" replace />} />
        <Route path="/finance" element={<FinanceRegisterPage />} />
        <Route path="/finance/bulk" element={<FinanceBulkPage />} />
        <Route path="/finance/types" element={<CostTypesPage />} />
        <Route path="/setup" element={<SetupPage />} />
        <Route path="/sync" element={<SyncPage />} />
        <Route path="*" element={<Navigate to="/inspect" replace />} />
      </Routes>
    </AppShell>
  )
}

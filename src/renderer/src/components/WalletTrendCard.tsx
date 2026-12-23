import type { WalletTrendChange } from '@shared/types';
import { mco } from '../lib/ipc';
import { formatDayLabel, formatIsk, formatIskShort } from '../lib/format';
import { useMcoData } from '../lib/useMcoData';
import WalletTrendChart from './charts/WalletTrendChart';

function ChangeChip({ change, label }: { change: WalletTrendChange; label: string }) {
  const tone = change.isk > 0 ? ' chip--ok' : change.isk < 0 ? ' chip--danger' : '';
  return (
    <span
      className={`chip${tone}`}
      title="Only characters that already had a balance then are compared."
    >
      {change.isk > 0 ? '+' : ''}
      {formatIskShort(change.isk)} {label}
    </span>
  );
}

/** Wallets only: MCO doesn't read assets or orders, so this is not net worth. */
export default function WalletTrendCard() {
  const { data: trend, error } = useMcoData(() => mco.dashboard.walletTrend(), {
    onCharactersChanged: ['sync'],
  });
  const latest = trend?.days[trend.days.length - 1];

  return (
    <div className="card" data-testid="wallet-trend">
      <div className="dashboard-card__head">
        <h3>Wallet ISK</h3>
        {trend?.today && <ChangeChip change={trend.today} label="today" />}
        {trend?.month && trend.month.sinceDay !== trend.today?.sinceDay && (
          <ChangeChip change={trend.month} label={`since ${formatDayLabel(trend.month.sinceDay)}`} />
        )}
      </div>
      {error && <div className="error-box">{error}</div>}
      {trend && (
        <>
          <div className="dashboard-tile__value">{latest ? formatIsk(latest.totalIsk) : '—'}</div>
          {trend.days.length < 2 ? (
            <p className="muted">The trend builds from daily syncs.</p>
          ) : (
            <WalletTrendChart days={trend.days} />
          )}
        </>
      )}
    </div>
  );
}

import * as am5 from '@amcharts/amcharts5';
import * as am5xy from '@amcharts/amcharts5/xy';
import type { WalletTrendDay } from '@shared/types';
import { formatDayLabel, formatIsk } from '../../lib/format';
import { useAmChart } from './useAmChart';

/**
 * Total wallet ISK by UTC day, one line. The axis does not start at zero: the
 * question is which way the balance moves, and a day's change is a sliver of it.
 */
export default function WalletTrendChart({ days }: { days: WalletTrendDay[] }) {
  const data = days.map((entry) => ({
    day: formatDayLabel(entry.day),
    total: entry.totalIsk,
    label: formatIsk(entry.totalIsk),
  }));
  const dataKey = days.map((d) => `${d.day}:${d.totalIsk}`).join('|');

  const containerRef = useAmChart((root, palette) => {
    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: false,
        panY: false,
        wheelX: 'none',
        wheelY: 'none',
        paddingLeft: 0,
        paddingRight: 0,
      }),
    );

    const xRenderer = am5xy.AxisRendererX.new(root, { minGridDistance: 60 });
    xRenderer.labels.template.setAll({ fill: am5.color(palette.muted), fontSize: 11 });
    xRenderer.grid.template.set('visible', false);
    const xAxis = chart.xAxes.push(
      am5xy.CategoryAxis.new(root, { categoryField: 'day', renderer: xRenderer }),
    );
    xAxis.data.setAll(data);

    const yRenderer = am5xy.AxisRendererY.new(root, {});
    yRenderer.labels.template.setAll({ fill: am5.color(palette.muted), fontSize: 11 });
    yRenderer.grid.template.setAll({ stroke: am5.color(palette.border), strokeOpacity: 0.4 });
    const yAxis = chart.yAxes.push(am5xy.ValueAxis.new(root, { renderer: yRenderer }));

    const series = chart.series.push(
      am5xy.LineSeries.new(root, {
        xAxis,
        yAxis,
        valueYField: 'total',
        categoryXField: 'day',
        stroke: am5.color(palette.accent),
        fill: am5.color(palette.accent),
        tooltip: am5.Tooltip.new(root, { labelText: '{categoryX}: {label}' }),
      }),
    );
    series.strokes.template.set('strokeWidth', 2);
    series.fills.template.setAll({ visible: true, fillOpacity: 0.12 });
    series.data.setAll(data);

    // A line has no columns to hover; the cursor is what shows the tooltip.
    const cursor = chart.set('cursor', am5xy.XYCursor.new(root, { behavior: 'none', xAxis }));
    cursor.lineY.set('visible', false);

    series.appear(600);
    chart.appear(600, 100);
  }, dataKey);

  return <div ref={containerRef} className="chart-canvas" data-testid="wallet-trend-canvas" />;
}

import type { Chart } from 'chart.js';
import { vi } from 'vitest';
import { chartThemePlugin } from './chart-theme.plugin';

describe('chartThemePlugin', () => {
  const root = document.documentElement;
  let originalStyle: string | null;
  let originalTheme: string | null;

  beforeEach(() => {
    originalStyle = root.getAttribute('style');
    originalTheme = root.getAttribute('data-theme');
  });

  afterEach(() => {
    if (originalStyle === null) root.removeAttribute('style');
    else root.setAttribute('style', originalStyle);
    if (originalTheme === null) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', originalTheme);
  });

  it('refreshes canvas labels and grids on theme changes without changing chart behavior', async () => {
    const currencyTick = (value: number) => `$${value}`;
    const options = {
      color: '',
      plugins: {
        legend: { display: false, labels: { color: '' } },
        tooltip: { backgroundColor: '', bodyColor: '', borderColor: '' },
      },
      scales: {
        y: {
          beginAtZero: true,
          ticks: { color: '', callback: currencyTick },
          grid: { color: '' },
          border: { color: '' },
        },
      },
    };
    const update = vi.fn(() =>
      chartThemePlugin.beforeUpdate?.(chart, { mode: 'none', cancelable: true }, {}),
    );
    const chart = {
      canvas: document.createElement('canvas'),
      options,
      update,
    } as unknown as Chart;

    root.style.setProperty('--text-secondary', '#44566c');
    root.style.setProperty('--border', '#dfe6ee');
    root.style.setProperty('--bg-surface', '#ffffff');
    chartThemePlugin.afterInit?.(chart, {}, {});
    try {
      chartThemePlugin.beforeUpdate?.(chart, { mode: 'none', cancelable: true }, {});
      expect(options.plugins.legend.labels.color).toBe('#44566c');
      expect(options.scales.y.grid.color).toBe('#dfe6ee');

      root.style.setProperty('--text-secondary', '#c1cddb');
      root.style.setProperty('--border', '#334154');
      root.style.setProperty('--bg-surface', '#18212d');
      root.setAttribute('data-theme', 'dark');
      await Promise.resolve();

      expect(update).toHaveBeenCalledWith('none');
      expect(options.plugins.legend.labels.color).toBe('#c1cddb');
      expect(options.plugins.tooltip.backgroundColor).toBe('#18212d');
      expect(options.plugins.tooltip.bodyColor).toBe('#c1cddb');
      expect(options.scales.y.ticks.color).toBe('#c1cddb');
      expect(options.scales.y.grid.color).toBe('#334154');
      expect(options.scales.y.border.color).toBe('#334154');
      expect(options.plugins.legend.display).toBe(false);
      expect(options.scales.y.ticks.callback).toBe(currencyTick);
      expect(options.scales.y.beginAtZero).toBe(true);
    } finally {
      chartThemePlugin.afterDestroy?.(chart, {}, {});
    }

    update.mockClear();
    root.setAttribute('data-theme', 'light');
    await Promise.resolve();
    expect(update).not.toHaveBeenCalled();
  });
});

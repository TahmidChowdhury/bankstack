import type { Chart, Plugin } from 'chart.js';

const observers = new WeakMap<Chart, MutationObserver>();

/** Canvas colors must be refreshed explicitly when the CSS theme changes. */
export const chartThemePlugin: Plugin = {
  id: 'bankstack-theme',
  afterInit(chart) {
    const root = chart.canvas.ownerDocument.documentElement;
    const observer = new MutationObserver(() => chart.update('none'));
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    observers.set(chart, observer);
  },
  beforeUpdate(chart) {
    const document = chart.canvas.ownerDocument;
    const styles = document.defaultView?.getComputedStyle(document.documentElement);
    if (!styles) return;

    const color = (token: string, fallback: string) =>
      styles.getPropertyValue(token).trim() || fallback;
    const text = color('--text-secondary', '#44566c');
    const primary = color('--text-primary', '#1c2e40');
    const border = color('--border', '#dfe6ee');
    chart.options.color = text;

    const plugins = chart.options.plugins;
    if (plugins?.legend) {
      plugins.legend.labels ??= {};
      plugins.legend.labels.color = text;
      if (plugins.legend.title) plugins.legend.title.color = primary;
    }
    if (plugins?.title) plugins.title.color = primary;
    if (plugins?.subtitle) plugins.subtitle.color = text;
    if (plugins?.tooltip) {
      plugins.tooltip.backgroundColor = color('--bg-surface', '#ffffff');
      plugins.tooltip.titleColor = primary;
      plugins.tooltip.bodyColor = text;
      plugins.tooltip.footerColor = text;
      plugins.tooltip.borderColor = border;
      plugins.tooltip.borderWidth = 1;
    }

    for (const scale of Object.values(chart.options.scales ?? {})) {
      if (!scale) continue;
      scale.ticks ??= {};
      scale.ticks.color = text;
      scale.grid ??= {};
      scale.grid.color = border;
      if ('border' in scale && scale.border) scale.border.color = border;
      if ('title' in scale && scale.title) scale.title.color = text;
    }
  },
  afterDestroy(chart) {
    observers.get(chart)?.disconnect();
    observers.delete(chart);
  },
};

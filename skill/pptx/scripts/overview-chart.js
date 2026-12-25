/** Shared native bar chart treatment for overview layouts and composed pages. */
function addBars(deck, slide, { items, series, box, theme, highlightLargest = true, fontFace = 'Arial', clean = false }) {
  if (!Array.isArray(items) || items.length < 2 || items.length > 8 ||
      items.some(({ label, value }) => typeof label !== 'string' || !label.trim() ||
        !Number.isFinite(value) || value < 0)) {
    throw new Error('A bar chart needs 2–8 named categories with finite, nonnegative values.');
  }

  // PowerPoint plots horizontal categories bottom-up.
  const ordered = [...items].reverse();
  const labels = ordered.map(({ label }) => label);
  const values = ordered.map(({ value }) => value);
  const max = Math.max(...values);
  const lead = highlightLargest ? values.indexOf(max) : values.length - 1;
  const [x, y, w, h] = box;
  slide.addChart(deck.ChartType.bar, [{ name: series, labels, values }], {
    x, y, w, h, barDir: 'bar',
    catAxisLabelFontFace: fontFace, catAxisLabelFontSize: 15, catAxisLabelColor: theme.ink,
    valAxisLabelFontFace: fontFace, valAxisLabelFontSize: 12, valAxisLabelColor: theme.muted,
    valAxisMinVal: 0, valAxisMaxVal: Math.max(1, max * 1.23),
    ...(clean ? { valAxisHidden: true, catAxisLineShow: false, valGridLine: { style: 'none' } } : { valGridLine: { color: theme.rule, size: 0.5 } }), catGridLine: { style: 'none' },
    chartColors: labels.map((_, i) => i === lead ? theme.primary : theme.secondary),
    showLegend: false, showTitle: false, showValue: true,
    dataLabelColor: theme.ink, dataLabelFormatCode: '#,##0.##', dataLabelPosition: 'outEnd',
    dataLabelFontFace: fontFace, dataLabelFontSize: 14, barGapWidthPct: clean ? 42 : 65,
  });
}

module.exports = { addBars };

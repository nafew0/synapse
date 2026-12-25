/** Whether the categories are years or dates in order, which read left to right rather than down. */
const isPeriods = (items) => Array.isArray(items) && items.length >= 3 && items.every(({ label }) => /^\s*(\p{L}+\s+)?((19|20)\d\d|[১২][৯০][০-৯]{2})/u.test(String(label)));

/** Shared native bar chart treatment for overview layouts and composed pages. */
function addBars(deck, slide, { items, series, box, theme, highlightLargest = true, fontFace = 'Arial', clean = false, highlight }) {
  if (!Array.isArray(items) || items.length < 2 || items.length > 8 ||
      items.some(({ label, value }) => typeof label !== 'string' || !label.trim() ||
        !Number.isFinite(value) || value < 0)) {
    throw new Error('A bar chart needs 2–8 named categories with finite, nonnegative values.');
  }

  // PowerPoint plots horizontal categories bottom-up.
  const upright = clean && isPeriods(items);
  const ordered = upright ? items : [...items].reverse();
  const labels = ordered.map(({ label }) => label);
  const values = ordered.map(({ value }) => value);
  const max = Math.max(...values);
  const chosen = items[highlight - 1];
  const lead = chosen ? ordered.indexOf(chosen) : highlightLargest ? values.indexOf(max) : values.length - 1;
  const [x, y, w, h] = box;
  slide.addChart(deck.ChartType.bar, [{ name: series, labels, values }], {
    x, y, w, h, barDir: upright ? 'col' : 'bar',
    catAxisLabelFontFace: fontFace, catAxisLabelFontSize: 15, catAxisLabelColor: theme.ink,
    valAxisLabelFontFace: fontFace, valAxisLabelFontSize: 12, valAxisLabelColor: theme.muted,
    valAxisMinVal: 0, valAxisMaxVal: Math.max(1, max * (upright ? 1.12 : 1.23)),
    ...(clean ? { valAxisHidden: true, catAxisLineShow: false, valGridLine: { style: 'none' } } : { valGridLine: { color: theme.rule, size: 0.5 } }), catGridLine: { style: 'none' },
    chartColors: labels.map((_, i) => i === lead ? theme.primary : theme.secondary),
    showLegend: false, showTitle: false, showValue: true,
    dataLabelColor: theme.ink, dataLabelFormatCode: '#,##0.##', dataLabelPosition: 'outEnd',
    dataLabelFontFace: fontFace, dataLabelFontSize: clean ? 16 : 14, ...(clean ? { dataLabelFontBold: true } : {}), barGapWidthPct: upright ? 60 : clean ? 48 : 65,
  });
}

module.exports = { addBars, isPeriods };

const CHART_OPEN = /<c:chart(?=[\s>])[^>]*>/;
const CHART_TITLE = /^\s*<c:title>[\s\S]*?<\/c:title>/;
const TITLE_DELETED = /<c:autoTitleDeleted\s+val="(?:1|true)"\s*\/>/;
const TITLE_TEXT = /<a:t>\s*[^<\s][^<]*<\/a:t>/;

/** A single-space rich-text title: pptx-preview renders it as nothing. */
const BLANK_TITLE =
  '<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t> </a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>';

/**
 * Give a chart a blank title when PowerPoint would show none.
 *
 * pptx-preview 1.0.7 ignores `c:autoTitleDeleted` and labels every bar or
 * line chart without rich title text "图表标题" ("Chart Title"), so untitled
 * pptxgenjs charts read as Chinese in the chat preview. Returns the XML
 * unchanged when the chart has a visible title of its own.
 */
export function blankHiddenChartTitle(xml: string): string {
  const open = CHART_OPEN.exec(xml);
  if (!open) {
    return xml;
  }
  const start = open.index + open[0].length;
  const rest = xml.slice(start);
  const title = CHART_TITLE.exec(rest);
  const visible = title != null && TITLE_TEXT.test(title[0]) && !TITLE_DELETED.test(rest);
  if (visible) {
    return xml;
  }
  const body = title ? rest.slice(title[0].length) : rest;
  return xml.slice(0, start) + BLANK_TITLE + body;
}

const LEVELED_LABELS = /<c:multiLvlStrRef>([\s\S]*?)<\/c:multiLvlStrRef>/g;
const LABEL_FORMULA = /<c:f>[\s\S]*?<\/c:f>/;
const INNER_LEVEL = /<c:lvl>([\s\S]*?)<\/c:lvl>/;

/**
 * Write a chart's category names as the plain list pptx-preview reads.
 *
 * pptxgenjs stores them as `c:multiLvlStrRef`, which the renderer ignores, so
 * the axis counts 0, 1, 2. Of nested labels, the level next to the axis stays.
 */
export function flattenChartLabels(xml: string): string {
  return xml.replace(LEVELED_LABELS, (whole: string, body: string) => {
    const level = INNER_LEVEL.exec(body);
    if (!level) {
      return whole;
    }
    const formula = LABEL_FORMULA.exec(body)?.[0] ?? '';
    return `<c:strRef>${formula}<c:strCache>${level[1]}</c:strCache></c:strRef>`;
  });
}

const LEGEND = /<c:legend[\s>]/;
const ROUND_PLOT = /<c:(?:pie|pie3D|doughnut|ofPie)Chart[\s>]/;
const SERIES_NAME =
  /(<c:ser>\s*(?:<c:idx [^>]*\/>\s*)?(?:<c:order [^>]*\/>\s*)?)<c:tx>[\s\S]*?<\/c:tx>/g;

/**
 * Take the series names out of a chart without a legend: pptx-preview draws a
 * legend for every named series. Round charts keep theirs, as it is their title.
 */
export function dropUnusedLegend(xml: string): string {
  return LEGEND.test(xml) || ROUND_PLOT.test(xml) ? xml : xml.replace(SERIES_NAME, '$1');
}

/** A chart part as pptx-preview has to receive it to draw what PowerPoint shows. */
export const previewChart = (xml: string): string =>
  dropUnusedLegend(flattenChartLabels(blankHiddenChartTitle(xml)));

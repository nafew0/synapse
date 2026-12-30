import {
  previewChart,
  dropUnusedLegend,
  flattenChartLabels,
  blankHiddenChartTitle,
} from './charts';

const SPACE = '<c:chartSpace xmlns:c="c" xmlns:a="a">';
const PLOT = '<c:plotArea><c:layout/><c:barChart><c:barDir val="col"/></c:barChart></c:plotArea>';
const titled = (text: string) =>
  `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

/** pptxgenjs output for a chart without `title`: no title, auto title deleted. */
const UNTITLED = `${SPACE}<c:chart><c:autoTitleDeleted val="1"/>${PLOT}</c:chart></c:chartSpace>`;
const TITLED = `${SPACE}<c:chart>${titled('New posts per phase')}<c:autoTitleDeleted val="0"/>${PLOT}</c:chart></c:chartSpace>`;

const chartTitleText = (xml: string): string => {
  const title = /<c:chart>\s*<c:title>([\s\S]*?)<\/c:title>/.exec(xml);
  return title ? [...title[1].matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('') : '';
};

describe('blankHiddenChartTitle', () => {
  it('adds a blank title before autoTitleDeleted when the chart has none', () => {
    const out = blankHiddenChartTitle(UNTITLED);
    expect(out).toContain('<c:chart><c:title>');
    expect(out.indexOf('<c:title>')).toBeLessThan(out.indexOf('<c:autoTitleDeleted'));
    expect(chartTitleText(out)).toBe(' ');
  });

  it('keeps a visible title', () => {
    expect(blankHiddenChartTitle(TITLED)).toBe(TITLED);
  });

  it('blanks a title PowerPoint hides with autoTitleDeleted', () => {
    const hidden = TITLED.replace('val="0"', 'val="1"');
    const out = blankHiddenChartTitle(hidden);
    expect(chartTitleText(out)).toBe(' ');
    expect(out.match(/<c:title>/g)).toHaveLength(1);
  });

  it('blanks a title with no text runs', () => {
    const empty = TITLED.replace('New posts per phase', '');
    expect(chartTitleText(blankHiddenChartTitle(empty))).toBe(' ');
  });

  it('leaves axis titles alone', () => {
    const axis = `<c:valAx>${titled('Posts')}</c:valAx>`;
    const xml = UNTITLED.replace('</c:plotArea>', `${axis}</c:plotArea>`);
    const out = blankHiddenChartTitle(xml);
    expect(out).toContain(axis);
    expect(out.match(/<c:title>/g)).toHaveLength(2);
  });

  it('ignores XML without a chart element', () => {
    expect(blankHiddenChartTitle('<p:sld/>')).toBe('<p:sld/>');
  });
});

const point = (index: number, name: string) => `<c:pt idx="${index}"><c:v>${name}</c:v></c:pt>`;
const leveled = (...levels: string[]) =>
  `<c:cat><c:multiLvlStrRef><c:f>Sheet1!$A$2:$A$3</c:f><c:multiLvlStrCache><c:ptCount val="2"/>${levels
    .map((level) => `<c:lvl>${level}</c:lvl>`)
    .join('')}</c:multiLvlStrCache></c:multiLvlStrRef></c:cat>`;
const NAMES = `${point(0, 'BUET')}${point(1, 'Dhaka (DU)')}`;

describe('flattenChartLabels', () => {
  it('writes pptxgenjs category names as a plain list', () => {
    expect(flattenChartLabels(leveled(NAMES))).toBe(
      `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$3</c:f><c:strCache>${NAMES}</c:strCache></c:strRef></c:cat>`,
    );
  });

  it('keeps the level next to the axis when labels are nested', () => {
    const out = flattenChartLabels(leveled(NAMES, point(0, 'Public')));
    expect(out).toContain('BUET');
    expect(out).not.toContain('Public');
  });

  it('leaves plain and empty labels alone', () => {
    const plain = `<c:cat><c:strRef><c:strCache>${NAMES}</c:strCache></c:strRef></c:cat>`;
    expect(flattenChartLabels(plain)).toBe(plain);
    expect(flattenChartLabels(leveled())).toBe(leveled());
  });
});

const NAME =
  '<c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>Mbps</c:v></c:pt></c:strCache></c:strRef></c:tx>';
const SERIES = `<c:ser><c:idx val="0"/><c:order val="0"/>${NAME}<c:val/></c:ser>`;

describe('dropUnusedLegend', () => {
  it('takes the series names out of a chart without a legend', () => {
    const out = dropUnusedLegend(`<c:barChart>${SERIES}${SERIES}</c:barChart>`);
    expect(out).not.toContain('Mbps');
    expect(out.match(/<c:val\/>/g)).toHaveLength(2);
  });

  it('keeps them when the chart has a legend, and on round charts', () => {
    const legend = `<c:barChart>${SERIES}</c:barChart><c:legend><c:legendPos val="b"/></c:legend>`;
    const pie = `<c:pieChart>${SERIES}</c:pieChart>`;
    expect(dropUnusedLegend(legend)).toBe(legend);
    expect(dropUnusedLegend(pie)).toBe(pie);
  });
});

describe('previewChart', () => {
  it('corrects title, labels and legend together', () => {
    const plot = `<c:barChart><c:ser><c:idx val="0"/><c:order val="0"/>${NAME}${leveled(NAMES)}</c:ser></c:barChart>`;
    const out = previewChart(`<c:chart><c:autoTitleDeleted val="1"/>${plot}</c:chart>`);
    expect(chartTitleText(out)).toBe(' ');
    expect(out).toContain('<c:cat><c:strRef>');
    expect(out).not.toContain('Mbps');
  });
});

/**
 * What a deck says, checked before it is drawn. Every online source carries the sentences the deck
 * relies on, in `quotes`; a number shown with a citation must be in the source it cites, and when the
 * pages the assistant read are at hand, the quotes must be on them (pages.js). Points that
 * only repeat their heading, or name a study without its finding, and pages without speaker notes
 * are sent back too. All problems are listed at once, so one rewrite settles them.
 */
const { MARKER, readIds } = require('./references');
const { misquoted, saidWith } = require('./pages');

const SCALES = { hundred: 1e2, thousand: 1e3, lakh: 1e5, lac: 1e5, million: 1e6, mn: 1e6, crore: 1e7, billion: 1e9, bn: 1e9, trillion: 1e12 };
/** Bangla scale words take endings (হাজারের, কোটিরও), so they match from their start. */
const BANGLA_SCALES = Object.entries({ শত: 1e2, হাজার: 1e3, লাখ: 1e5, লক্ষ: 1e5, মিলিয়ন: 1e6, কোটি: 1e7, বিলিয়ন: 1e9 }).map(([word, scale]) => [word.normalize('NFC'), scale]);
const SPELLED = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, half: 50, quarter: 25,
};
const MONTH = /^\s*(?:st|nd|rd|th)?\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|জানু|ফেব্রু|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টে|অক্টো|নভে|ডিসে)/iu;
/** What stands before a country code: "+88 09612-223736", "(+88) 09612". */
const DIALLING = /\+$/;
const NUMBER = /(?<![\p{L}\p{M}\d.])(?<![\p{L}\p{M}]-)(\d+(?:,\d+)*(?:\.\d+)?)(?![\d])\s*(%|percent|per cent|শতাংশ|[\p{L}\p{M}]+)?/giu;

const STOP = new Set('a an and are as at be been by can for from has have in into is it its of on or that the their them they this to was were which will with'.split(' '));
const STUDY_ONLY = /^(?:(?:the|this|one|two|three|several|some|many|recent|other|another|a|an|new|\d{4})\s+)*(?:stud(?:y|ies)|surveys?|reviews?|papers?|articles?|research(?:ers)?|reports?|assessments?)\s+(?:(?:has|have|also|of|on|about|into)\s+)*(?:examin|explor|investigat|look|assess|analy[sz]|stud(?:y|ied)|evaluat|discuss|cover|focus|consider|review|how\b|whether\b|the (?:impact|effect|adoption|role|use)\b)/i;
const FINDING = /\d|\b(?:found|finds?|show(?:s|ed|n)?|conclud|report(?:s|ed)? that|reveal|because|higher|lower|more|less|fewer|increas|decreas|reduc|raise|improv|rose|fell|grew|doubl|halv)\w*/i;
const MIN_NOTES = 12;

const latin = (value) => String(value).replace(/[\u09E6-\u09EF]/g, (digit) => String(digit.charCodeAt(0) - 0x09E6));
const plain = (value) => value.replace(MARKER, ' ');

/** The numbers in a text: `value`, how finely it was `given`, and whether it is worth checking. */
function numbersIn(value, { spelled = false } = {}) {
  const source = latin(value).normalize('NFC');
  const found = [];
  for (const match of source.matchAll(NUMBER)) {
    const [whole, digits, unit = ''] = match;
    const bare = digits.replace(/,/g, '');
    const word = unit.toLowerCase();
    const percent = /^(?:%|per ?cent|শতাংশ)/i.test(unit);
    const scale = percent ? 1 : SCALES[word] ?? BANGLA_SCALES.find(([start]) => word.startsWith(start))?.[1] ?? (word === 'k' ? 1e3 : unit === 'M' ? 1e6 : 1);
    const decimals = bare.includes('.') ? bare.split('.')[1].length : 0;
    const zeros = decimals ? 0 : bare.match(/0*$/)[0].length;
    const number = Number(bare) * scale;
    const after = source.slice(match.index + digits.length);
    const year = /^(?:19|20)\d\d$/.test(digits) && !percent && scale === 1;
    const previous = found.at(-1);
    // "1 lakh 2 thousand" is one number written in two parts.
    if (previous && previous.scale > scale && scale > 1 && /^\s*$/.test(source.slice(previous.end, match.index))) {
      Object.assign(previous, { value: previous.value + number, given: scale, scale, end: match.index + whole.length, shown: `${previous.shown} ${whole.trim()}` });
      continue;
    }
    found.push({
      value: number, given: scale * 10 ** (scale > 1 || decimals ? -decimals : Math.min(zeros, Math.max(0, bare.length - 2))), scale, percent,
      unit: word, start: match.index, end: match.index + whole.trimEnd().length, shown: percent || scale > 1 ? whole.trim() : digits,
      minor: year || (DIALLING.test(source.slice(0, match.index)) && /^[\s)-]*\d{4}/.test(after)) || MONTH.test(after) || (number <= 12 && !percent && scale === 1 && !decimals),
    });
  }
  if (spelled) {
    for (const [word] of source.toLowerCase().matchAll(/\b[a-z]+(?:-[a-z]+)?\b/g)) {
      const parts = word.split('-').map((part) => SPELLED[part]);
      if (parts.every((part) => part !== undefined)) found.push({ value: parts.reduce((sum, part) => sum + part, 0) });
    }
  }
  return found;
}

/** Whether the source gives this number, or one that rounds to it. */
const gives = (numbers, { value, given }) => numbers.some((one) => Math.abs(one.value - value) <= given / 2 + 1e-9 * Math.abs(value));

const wordsOf = (value) => (plain(value).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((word) => !STOP.has(word)).map((word) => (/^[a-z]+$/.test(word) ? word.replace(/(?:ies|es|s)$/, '') : word));

function repeats(head, detail) {
  const known = new Set(wordsOf(head));
  const said = wordsOf(detail);
  if (known.size < 2 && said.length > 2) return false;
  const again = said.filter((word) => known.has(word)).length;
  return said.length > 0 && again >= Math.min(2, said.length) && again / said.length >= 0.5;
}

const partsOf = (item) => {
  if (typeof item === 'string') return ['', item];
  if (Array.isArray(item)) return [String(item[0] ?? ''), String(item[1] ?? '')];
  return [String(item?.head ?? item?.label ?? ''), String(item?.detail ?? item?.body ?? '')];
};

/** A quote that is only a figure ("105", "4 Gbps") says nothing about what is counted. A telephone number speaks for itself. */
const isBare = (quote) => (plain(quote).match(/[\p{L}\p{M}]{2,}/gu) ?? []).length < 2 && !/\d{5}/.test(latin(quote).replace(/,/g, ''));

/** The page's statements: text that stands or falls together, with the ids it cites. */
function statements(page) {
  const found = [];
  const add = (text, extra = {}) => {
    const whole = `${text}`;
    const cites = readIds(whole);
    if (whole.trim()) found.push({ text: whole, cites, ...extra });
  };
  const blocks = [...(page.flow ?? []), ...(page.columns ?? []).flatMap((column) => column.flow ?? []), ...(page.elements ?? [])];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'bars' || block.type === 'line') {
      const series = typeof block.series === 'string' ? [block.series] : (block.series ?? []).map((one) => one?.name ?? '');
      const values = block.type === 'bars' ? (block.items ?? []).map((one) => one?.value) : (block.series ?? []).flatMap((one) => one?.values ?? []);
      found.push({ text: series.join(' '), cites: readIds(series.join(' ')), values: values.filter(Number.isFinite), chart: true });
      continue;
    }
    if (block.type === 'compare') {
      [block.left, block.right].forEach((side) => (side?.points ?? []).forEach((point) => add(point)));
      continue;
    }
    if (block.type === 'table') {
      (block.rows ?? []).forEach((row) => (Array.isArray(row) ? row : []).forEach((cell) => add(cell)));
      continue;
    }
    if (Array.isArray(block.items)) {
      block.items.forEach((item) => {
        const [head, detail] = partsOf(item);
        add(`${head} ${detail}`.trim(), { head, detail, metric: block.type === 'metrics', dated: block.type === 'timeline' });
      });
      continue;
    }
    if (typeof block.text === 'string') add(block.text);
  }
  return found;
}

/** "[add the warning signs here]": three or more words left in square brackets. */
const UNFILLED = /\[[^\[\]@]*\p{L}+[^\[\]@]*\s[^\[\]@]*\s[^\[\]@]*\]/u;

/** A label that places something in time without a number: a month, a part of the day or year, now, next, a phase. */
const WHEN = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:spring|summer|autumn|winter|monsoon|today|tomorrow|now|next|then|later|soon|currently?|present|ongoing|future|early|mid|late|morning|noon|afternoon|evening|night|before|after|during|start|finish|end|launch|first|second|third|final|last|phase|stage|week|month|quarter|year|decade|century|since|until)\b|জানু|ফেব্রু|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টে|অক্টো|নভে|ডিসে|আজ|এখন|বর্তমান|পরে|পরবর্তী|আগে|আগামী|ভবিষ্যৎ|সকাল|দুপুর|বিকাল|বিকেল|সন্ধ্যা|রাত|শুরু|শেষ|প্রথম|দ্বিতীয়|তৃতীয়|ধাপ|পর্যায়|সপ্তাহ|মাস|বছর|দশক|চলমান|শীত|গ্রীষ্ম|বর্ষা/iu;

/** Timeline labels that are no point in time, on a timeline whose other labels are dates. */
function undated(block) {
  const labels = (Array.isArray(block.items) ? block.items : []).map((item) => plain(String((Array.isArray(item) ? item[0] : item?.label ?? item?.head) ?? '')).normalize('NFC').trim()).filter(Boolean);
  const dated = labels.filter((label) => /\d/.test(latin(label)));
  return dated.length ? labels.filter((label) => !dated.includes(label) && !WHEN.test(label)) : [];
}

const blocksOf = (page) => [...(page.flow ?? []), ...(page.columns ?? []).flatMap((column) => column?.flow ?? [])].filter((block) => block && typeof block === 'object');

/** Content slides from which a deck built on web pages needs more than a couple of them, and how many. */
const RESEARCHED = { pages: 3, sources: 4 };

/** Why a deck written from the web rests on too few pages, or null. `reason` is the outline's own explanation. */
function thinResearch(pages, given, reason) {
  const entries = (Array.isArray(given) ? given : []).filter((entry) => entry && typeof entry === 'object');
  const content = pages.filter(({ page }) => !page.cover).length;
  if (content < RESEARCHED.pages || !entries.length || entries.length >= RESEARCHED.sources || entries.some((entry) => !entry.url)) return null;
  if (typeof reason === 'string' && wordsOf(reason).length >= 3) return null;
  return `The deck rests on ${entries.length} web page${entries.length > 1 ? 's' : ''}. Search again and read at least ${RESEARCHED.sources} pages, looking for figures, dates, names and results the slides do not have yet, then use what you find in place of general statements. If the user asked for these sources only, or there are no more, say so in the outline: "fewSources": "why".`;
}

/** The numbers a page says the user gave, which need no source. */
const fromUser = (page) => [page.fromUser ?? []].flat().flatMap((line) => numbersIn(String(line)));

/** "0.3% = 427 / 136,929": what is worked out, and what from. The 100 of "60.3% = 100 - 39.7" is the whole, so no source has to give it. */
const workings = (page) => (Array.isArray(page.derived) ? page.derived : page.derived ? [page.derived] : []).map(String).filter((line) => line.includes('=')).map((line) => {
  const [result, ...from] = line.split('=');
  return { result: numbersIn(result), from: numbersIn(from.join('=')) };
});

const short = (value) => JSON.stringify(plain(value).trim().length > 60 ? `${plain(value).trim().slice(0, 60)}…` : plain(value).trim());

/**
 * Checks `pages` ([{ number, page }]) against the outline's references as written, and those
 * against the web pages `read` for the deck, when given. Returns the
 * quotes behind each page's numbers, for its notes; throws every problem found otherwise.
 */
function checkContent(pages, given, { fewSources, read = null } = {}) {
  const thin = thinResearch(pages, given, fewSources);
  const problems = thin ? [thin] : [];
  const sources = new Map((Array.isArray(given) ? given : []).filter((entry) => entry && typeof entry === 'object').map((entry) => {
    const quotes = (Array.isArray(entry.quotes) ? entry.quotes : [entry.quotes ?? entry.quote]).filter((one) => typeof one === 'string' && one.trim());
    const about = [entry.title, entry.publisher, entry.date].filter(Boolean).join(' ');
    const opened = entry.url && read ? read.find(entry.url) : undefined;
    return [String(entry.id ?? '').replace(/^@/, ''), {
      entry, quotes, opened, numbers: [...quotes.filter((one) => !isBare(one)), about].flatMap((one) => numbersIn(one, { spelled: true })),
      onPage: opened ? numbersIn(opened.text) : [],
    }];
  }));
  for (const [id, { entry, quotes, opened }] of sources) {
    if (entry.url && read?.complete && !opened && !read.asked(entry.url)) {
      problems.push(`Reference ${JSON.stringify(id)} was never opened: ${entry.url}. Read it, or drop the source and what it supports.`);
      continue;
    }
    if (opened) {
      const wrong = quotes.filter((one) => !isBare(one)).map((one) => ({ one, near: misquoted(opened, one) })).filter(({ near }) => near !== null);
      wrong.slice(0, 4).forEach(({ one, near }) => problems.push(`Reference ${JSON.stringify(id)}: the page does not say ${short(one)}. ${near ? `The nearest it has is ${JSON.stringify(near.slice(0, 200))}: copy that if it supports the slide, or correct the slide.` : 'Copy the sentence as the page has it, or drop what it supports.'}`));
    }
    if (entry.url && !quotes.some((one) => wordsOf(one).length >= 4)) {
      problems.push(`Reference ${JSON.stringify(id)} needs "quotes": the exact sentences on that page which the slides rely on. If you did not open the page, open it or drop the source and what it supports.`);
    }
  }

  const evidence = pages.map(({ number, page }) => {
    if (page.cover) return [];
    for (const label of blocksOf(page).filter(({ type, kind }) => type === 'timeline' || kind === 'timeline').flatMap(undated)) {
      problems.push(`Page ${number}: the timeline label ${short(label)} is not a date or a phase. Keep the timeline to things that happened, and say this in a note, a list or on another slide.`);
    }
    const used = new Set();
    const worked = workings(page);
    const told = fromUser(page);
    const explained = (one, known) => gives(known, one) || gives(told, one) || worked.some(({ result, from }) => gives(result, one) && from.length > 0 && from.every((part) => part.minor || part.value === 100 || gives([...known, ...told], part)));
    for (const { text, cites, values, chart, metric, head, detail } of statements(page)) {
      const cited = cites.map((id) => sources.get(id)).filter(Boolean);
      const known = cited.flatMap(({ numbers }) => numbers);
      const shown = values ? values.map((value) => ({ value, given: 10 ** -(String(value).split('.')[1]?.length ?? 0), shown: String(value) })) : numbersIn(plain(text)).filter((one) => !one.minor || (metric && numbersIn(plain(head)).some((first) => first.value === one.value)));
      if (cited.length && cited.some(({ quotes }) => quotes.length)) {
        const words = wordsOf(text);
        const lost = shown.filter((one) => {
          if (explained(one, known)) return false;
          const passage = values ? null : cited.map(({ opened, onPage }) => opened && saidWith(opened, { numbers: onPage, matches: (other) => gives([other], one) && (!one.minor || (one.unit !== '' && other.unit === one.unit)), words, wordsOf })).find(Boolean);
          if (passage) used.add(passage);
          return !passage;
        });
        if (lost.length) {
          problems.push(`Page ${number}: ${chart ? 'the chart' : short(text)} shows ${lost.map((one) => one.shown).join(', ')}, which no quote from ${cites.map((id) => JSON.stringify(id)).join(', ')} gives${lost.some((one) => cited.some(({ quotes }) => quotes.some((quote) => isBare(quote) && gives(numbersIn(quote), one)))) ? ' in words (a number alone is not a quote: copy the words beside it too)' : ''}. Quote the sentence that does, correct the number, or, if you worked it out, add "derived": ["result = the numbers it comes from"] to the page.`);
        }
        cited.forEach(({ quotes }) => quotes.filter((one) => !isBare(one) && shown.some((n) => gives(numbersIn(one, { spelled: true }), n))).forEach((one) => used.add(one.trim())));
      } else if (sources.size && metric && !cites.length && shown.some((one) => !explained(one, []))) {
        problems.push(`Page ${number}: the figure ${short(text)} has no citation. Add [@id] after its label, or, when the user gave it, list it in the page's "fromUser".`);
      }
      if (UNFILLED.test(plain(text))) problems.push(`Page ${number}: ${short(text)} is a placeholder. Write the content, or remove the point.`);
      if (metric || chart) continue;
      if (head && detail && repeats(head, detail)) problems.push(`Page ${number}: ${short(detail)} only repeats its heading ${short(head)}. Say what it does, for whom, how much or by when.`);
      const claim = plain(detail || text).trim();
      if (STUDY_ONLY.test(claim) && !FINDING.test(claim.replace(STUDY_ONLY, ''))) problems.push(`Page ${number}: ${short(claim)} names a study but not what it found. State the finding, or drop the point.`);
    }
    if ((page.flow || page.columns) && wordsOf(typeof page.notes === 'string' ? page.notes : '').length < MIN_NOTES) {
      problems.push(`Page ${number} needs "notes": two to four sentences the presenter says aloud, adding what the slide leaves out.`);
    }
    return [...used].filter((one, i, all) => !all.some((other, n) => n !== i && other.includes(one)));
  });
  if (problems.length) throw new Error(`The content needs work before the deck is built:\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
  return evidence;
}

module.exports = { checkContent, numbersIn, repeats };

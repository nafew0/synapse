/**
 * Matches drawings to what a slide is about, said in a few English words: its outline `subject`, or a
 * `figure` block it asks for. This scores every figure's title and subject words against them, with the page and deck titles as a
 * weaker hint, and picks among the best matches so decks differ. No match means no figure: a slide
 * is better plain than with a picture of something else.
 */
const crypto = require('node:crypto');
const figures = require('../figures/manifest.json');

const NOISE = ('a an and are as at be being beside between by for from has have his her how in into is it its new of off on one or our out over that the their them this to two three four ' +
  'up use using we what when where which who why will with you your about person people someone man woman men large giant big show showing shown picture drawing illustration image scene figure work make help look visit member check room head').split(' ');

/** Settings and props. They steer the choice, but are no reason for a figure by themselves: a village is no picture of a flood. */
const SETTINGS = 'village rural city urban town country national local community digital river desk table screen laptop computer phone read write plan';

/** Things that make a picture about themselves: a robot at a dashboard is no picture of network engineers. Shown only when the words name them. */
const TELLING = 'robot robotic ai dna drone guard brain chip astronaut plane soldier virus';

/** Words people use for a subject, and the words the library files it under. */
const SYNONYMS = {
  phishing: 'cyber security email', cybersecurity: 'cyber security', hacking: 'cyber security', password: 'login security', hacker: 'cyber security', firewall: 'cyber security network',
  fibre: 'network connectivity', fiber: 'network connectivity', cable: 'network', optic: 'network', backbone: 'network', connectivity: 'network online', connection: 'network online', noc: 'network monitoring operations',
  internet: 'network online', broadband: 'network online', bandwidth: 'network monitoring', campus: 'university', wifi: 'internet network', datacentre: 'server data', datacenter: 'server data', cloud: 'server data',
  fishing: 'fish market water', fishermen: 'fish market water', fisherman: 'fish market water', fisher: 'fish market water', fishery: 'fish market water', villager: 'village rural', char: 'village rural', islander: 'village', entrepreneur: 'business growth market',
  paddy: 'rice harvest', cultivation: 'crop field planting', plantation: 'planting tree', cooperative: 'community market farmer', trader: 'market seller', middleman: 'market seller',
  lecturer: 'teacher', professor: 'teacher', faculty: 'teacher university', pupil: 'student', classroom: 'class teacher', syllabus: 'curriculum', convocation: 'graduation', phd: 'graduation research', thesis: 'research writing', admission: 'admission student',
  physician: 'doctor', surgeon: 'doctor hospital', hospital: 'doctor patient', clinic: 'doctor patient', diabetes: 'patient doctor nutrition', disease: 'patient doctor virus', covid: 'virus vaccine', pharmacist: 'drug pharmacy',
  minigrid: 'solar energy village', microgrid: 'solar energy village', photovoltaic: 'solar', kerosene: 'energy household', turbine: 'wind energy', emission: 'climate pollution', carbon: 'climate', afforestation: 'tree planting',
  donor: 'funding partnership', investor: 'funding partnership', grant: 'funding', mou: 'agreement partnership', stakeholder: 'meeting partnership', trustee: 'board committee', boardroom: 'board committee',
  photograph: 'archive', photo: 'archive', preservation: 'archive', heritage: 'archive museum', historic: 'archive museum', digitisation: 'archive scan', digitization: 'archive scan', digitise: 'archive scan', manuscript: 'archive library', museum: 'museum archive', repository: 'archive data', dataset: 'data', curator: 'archive librarian', archivist: 'archive librarian', router: 'network', switch: 'network', uplink: 'network',
  chatbot: 'chatbot assistant', gpt: 'ai chatbot', llm: 'ai language', robot: 'robotics', center: 'centre', proposal: 'review document', hiring: 'recruitment interview', employee: 'staff office', colleague: 'team', salary: 'finance', procurement: 'supplier contract',
};

/** The part of a word its plural, -ing and -er forms share: farms, farming, farmer. */
function stem(word) {
  const base = word.replace(/ies$/, 'y').replace(/(ss|x|ch|sh)es$/, '$1').replace(/([^s])s$/, '$1');
  const bare = base.length > 5 && base !== 'officer' ? base.replace(/([^e])er$/, '$1').replace(/([^e]{2})ing$/, '$1') : base;
  return bare.replace(/e$/, '');
}

const wordsOf = (text) => String(text ?? '').toLowerCase().match(/[a-z]+/g) ?? [];
const noise = new Set(NOISE.map(stem));
const stemsOf = (text) => new Set(wordsOf(text).filter((word) => word.length > 1).map(stem).filter((one) => !noise.has(one)));
const settings = stemsOf(SETTINGS);
const telling = stemsOf(TELLING);
const synonyms = new Map(Object.entries(SYNONYMS).map(([word, others]) => [stem(word), stemsOf(others)]));

const SYNONYM = 0.35;

/** Every stem in the text, and at a lower weight what the library calls it. */
function meaning(text) {
  const stems = stemsOf(text);
  const weights = new Map([...stems].map((one) => [one, 1]));
  for (const one of stems) for (const other of synonyms.get(one) ?? []) if (!weights.has(other)) weights.set(other, SYNONYM);
  return weights;
}

/** The share of the words in `about` that the figure shows, by themselves or by another name. */
function covered({ own, shared }, asked) {
  const shows = (one) => own.has(one) || shared.has(one);
  return asked.length > 0 && asked.filter((one) => shows(one) || [...(synonyms.get(one) ?? [])].some(shows)).length / asked.length;
}

const library = figures.map((figure) => ({ figure, titled: [...stemsOf(figure.title)], own: new Set([...stemsOf(figure.title), ...stemsOf(figure.words)]), shared: stemsOf(figure.shared) }));
const uses = library.reduce((counts, { own, shared }) => {
  for (const one of new Set([...own, ...shared])) counts.set(one, (counts.get(one) ?? 0) + 1);
  return counts;
}, new Map());
const rarity = (one) => Math.log(1 + library.length / uses.get(one));

/** The least share of the words asked for that a figure must show; more when nobody asked for one there. */
const COVER = 0.25;
const COVER_UNASKED = 0.5;
const OWN = 2;
/** A match needs one of a figure's own words, or two its set shares. */
const ENOUGH = 2;
/** Figures this close to the best are equally good, so the deck's seed picks. */
const CLOSE = 0.8;
const FIRST = 2;
const OTHER_STYLE = 0.7;
const HINT = 0.25;

function score({ own, shared }, weights) {
  let points = 0;
  let found = 0;
  for (const [one, weight] of weights) {
    const strength = own.has(one) ? OWN : shared.has(one) ? 1 : 0;
    points += strength * weight * (strength ? rarity(one) : 0);
    found += strength;
  }
  return { points, found };
}

/** Every unused figure that shows what `about` says, best first, as { figure, total }. */
function rank(about, hint, state, least = COVER) {
  const wanted = meaning(about);
  const asked = [...stemsOf(about)].filter((one) => !settings.has(one));
  const near = meaning(hint);
  const beside = ({ titled }) => titled.some((one) => telling.has(one) && !wanted.has(one) && !near.has(one));
  // English names who or what comes first: farmers with a phone is a picture of farmers.
  if (asked.length) for (const one of [asked[0], ...(synonyms.get(asked[0]) ?? [])]) wanted.set(one, FIRST * wanted.get(one));
  return library.filter(({ figure }) => !state.used.has(figure.id)).flatMap((entry) => {
    const { points, found } = score(entry, wanted);
    if (found < ENOUGH || covered(entry, asked) < least || beside(entry)) return [];
    const total = (points + HINT * score(entry, near).points) * (state.style && state.style !== entry.figure.style ? OTHER_STYLE : 1);
    return [{ figure: entry.figure, total }];
  }).sort((a, b) => b.total - a.total);
}

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');

/**
 * The figure for `about`, or null. `state` holds the deck's figures so far: none is used twice, and
 * once the deck has a drawing style the others follow it where they can.
 */
function chooseFigure(about, hint, seed, state, least = COVER) {
  const ranked = rank(about, hint, state, least);
  if (!ranked.length) return null;
  const order = ({ figure }) => hash(`${seed}:${figure.id}`);
  const { figure } = ranked.filter(({ total }) => total >= CLOSE * ranked[0].total).sort((a, b) => (order(a) < order(b) ? -1 : 1))[0];
  state.used.add(figure.id);
  state.style ??= figure.style;
  return figure;
}

const isFigure = (block) => block?.type === 'figure' && !block.photo;

/** The page with a figure beside its blocks, and a `plain` copy for when they need the room. */
function withFigure(plain, figure, figureFirst) {
  const { flow, ...rest } = plain;
  const beside = [{ width: 5.4, flow: [{ type: 'figure', figure }] }, { width: 6.6, flow }];
  return { ...rest, columns: figureFirst ? beside : beside.reverse(), plain };
}

/** Blocks that still read well in half the width, when there are few of them. Steps and dates have designs of their own. */
const QUIET = { cards: 4, list: 4, metrics: 2, text: 1, note: 1, quote: 1 };
const roomy = (page) => (page.background ?? 'paper') === 'paper' && Array.isArray(page.flow) && page.flow.length <= 3 &&
  page.flow.every((block) => Object.hasOwn(QUIET, block?.type) && (block.items?.length ?? 1) <= QUIET[block.type]);

/**
 * The pages with their figures. A `figure` block becomes the drawing chosen for it, and a cover's
 * `figure` its artwork. Then up to half of the content pages, those with little on them and the
 * best match for their outline `subject`, get one too, never two in a row; so does every other
 * deck's cover. `pages` is [{ number, page, subject }]. Returns { pages, notes }.
 */
function illustrate(pages, deckTitle, seed, automatic = true) {
  const state = { used: new Set(), style: null };
  const notes = [];
  const hint = (page) => `${page.title} ${deckTitle}`;
  const choose = (about, page, number) => {
    const figure = typeof about === 'string' ? chooseFigure(about, hint(page), seed, state) : null;
    if (!figure) notes.push(`page ${number}: no figure matches ${JSON.stringify(about ?? '')}, so none is shown. Describe it in two to eight plain English words, or leave it out.`);
    return figure;
  };
  const settled = pages.map(({ number, page, subject }) => {
    if (page.cover?.photo) return page;
    if (page.cover?.figure !== undefined) return { ...page, cover: { ...page.cover, figure: choose(page.cover.figure, page, number) } };
    if (page.cover) {
      const figure = automatic && number === 1 && subject && parseInt(hash(seed).slice(0, 2), 16) % 2 ? chooseFigure(subject, '', seed, state, COVER_UNASKED) : null;
      return figure ? { ...page, cover: { ...(page.cover === true ? {} : page.cover), figure } } : page;
    }
    const columns = page.columns ?? (page.flow ? [{ flow: page.flow }] : []);
    const asked = columns.flatMap(({ flow }) => (Array.isArray(flow) ? flow.filter(isFigure) : []));
    if (!asked.length) return page;
    const kept = columns.map((column) => ({ ...column, flow: column.flow.filter((block) => !isFigure(block)) })).filter(({ flow }) => flow.length);
    if (!kept.length) throw new Error(`Page ${number}: a figure needs something beside it: add the point it illustrates, such as cards, a list or a text block.`);
    const { columns: _columns, flow: _flow, ...rest } = page;
    const plain = kept.length === 1 ? { ...rest, flow: kept[0].flow } : { ...rest, columns: kept };
    if (kept.length === 2 || (page.background ?? 'paper') !== 'paper' || kept[0].flow.some(({ type }) => type === 'infographic')) {
      notes.push(`page ${number}: a figure goes beside one column of content on a paper page without an infographic, so none is shown.`);
      return plain;
    }
    const figure = choose(asked[0].about, page, number);
    return figure ? withFigure(plain, figure, page.columns ? page.columns[0].flow.some(isFigure) : number % 2 === 0) : plain;
  });
  if (!automatic) return { pages: settled, notes };

  const drawn = new Set(settled.flatMap((page, i) => (page.plain ? [i] : [])));
  const most = Math.max(1, Math.ceil((pages.length - 1) / 2));
  const open = settled.flatMap((page, i) => {
    const [best] = pages[i].subject && roomy(page) ? rank(pages[i].subject, hint(page), state, COVER_UNASKED) : [];
    return best ? [{ i, total: best.total }] : [];
  }).sort((a, b) => b.total - a.total);
  for (const { i } of open) {
    if (drawn.size >= most) break;
    if (drawn.has(i - 1) || drawn.has(i + 1)) continue;
    const figure = chooseFigure(pages[i].subject, hint(settled[i]), seed, state, COVER_UNASKED);
    if (!figure) continue;
    settled[i] = withFigure(settled[i], figure, drawn.size % 2 === 0);
    drawn.add(i);
  }
  return { pages: settled, notes };
}

/** Ids of the infographic designs drawn for one subject (coins, plants, test tubes) that this text is about. */
function onTopic(designs, text) {
  const stems = new Set(meaning(text).keys());
  return designs.filter(({ about }) => about && [...stemsOf(about)].some((one) => stems.has(one))).map(({ id }) => id);
}

module.exports = { chooseFigure, figures, illustrate, onTopic, stemsOf };

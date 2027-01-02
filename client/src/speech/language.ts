import type { Word } from './engine';

/** Share of Latin letters in the Bangla model's text from which the speech is English. */
const ENGLISH_SHARE = 0.7;

/** Everyday English words. A short Bangla phrase read by the English model rarely holds only these. */
const COMMON_ENGLISH = new Set(
  `
  a able about above academic accept access according account across activity actually add
  address admission advice after afternoon again ago agree air all allow almost alone along
  already also although always am among amount an analysis and announcement another answer any
  anyone anything application apply appointment april are area around arrange article as ask
  assignment assistant at attach attachment attendance august author average away back
  background bad bank base basic be beautiful because become been before begin behind being
  believe below benefit best better between big birthday black blue board body boss both box
  break brief bring brother budget build building business busy but buy by calculate calendar
  call campus can cannot car card care case cause certificate chair change chapter chart cheap
  check child children choose city class clean clear click close code cold college color colour
  come comment committee common company compare complete computer conclusion conference confirm
  connect contact content continue control copy correct cost could country course cover create
  current customer daily data date day days dear december decide deep delete deliver department
  describe description design desk detail details develop development diagram dictionary did
  difference different difficult digital dinner director discuss do doctor document documents
  does doing don't done door down download draft draw drive due during each early earth easy eat
  economy edit education effect eight else email employee empty end engineer engineering english
  enough enter essay even evening event every everybody everyone everything exactly exam
  examination example excel except excuse exercise expensive experience explain explanation
  extra face fact faculty fall family far fast father february feel few field fight file fill
  final finally finance find fine finish fire first fish five fix floor follow following food
  foot for form formal format four free friday friend friends from front full function future
  game gave general generate get girl give given glad go goal going good got government grade
  grammar graph great green ground group grow guide had half hand happen happy hard has have he
  head health hear heart heat heavy hello help her here hi high him his history hit hold holiday
  home hope hospital hot hotel hour house how however hundred hurry husband i i'm idea identify
  if image imagine important improve in include increase industry info information inside
  install institute instruction interest international internet interview into introduction
  invitation invite is issue it it's item its january job join july june just keep keyboard kind
  kitchen know laboratory language laptop large last late later latest law lead leader learn
  leave lecture left less lesson let let's letter level library life light like limit line link
  list literature little live living loan local location login long look lot love lunch machine
  madam made mail main make manage management manager many map march mark market marks material
  math matter may maybe me mean medical medicine meet meeting member memory mention menu message
  method middle mind minute minutes mistake mobile model modern moment monday money month months
  more morning most mother move movie much music must my myself name national natural near
  nearly necessary need never new news next nice night nine no nobody normal north not note
  nothing notice november now number numbers october of off offer office officer official okay
  old on one online only open opinion option or order ordinary organization original other
  others our ourselves out outside over own page pages paper paragraph parents park part party
  pass password past pay payment pdf peace people percent perfect perhaps period permission
  person phone photo physics picture piece place plan play playing please plus pm poem point
  policy poor popular position positive possible post power practice prepare present
  presentation price principal print private probably problem process produce product
  professional professor profile program programme progress project proper proposal protect
  proud provide public publish purpose put quality quarter question questions quick quickly
  quiet quite quiz rain raise rate read reading ready really reason receive recent recommend
  record red reduce regarding register related remember remind remove rename repeat replace
  reply report request research resource response result results resume return review rewrite
  rice rich ride right river road role room rule rules run sad safe salary sale same sample
  saturday save saw say schedule scholarship school science score screen search season seat
  second section security see seem select sell semester seminar send sent sentence sentences
  september serious service services session set seven several shall share she sheet shop short
  shorter shortly should shoulder show sick side sign simple simply since single sir sister sit
  site six size sleep slide slides slow slowly small smart so social software solution solve
  some someone something sometimes soon sorry sound south speak special speech spell spelling
  spend sport staff stand standard start state statement station step still stock stop stories
  story street strong student students study style subject submit success such suggest
  suggestion summarize summary summer sun sunday support sure surprise system table tables take
  taken talk talking target task tea teach teacher team technical technology telephone tell
  template ten tense term test text than thank thanks that that's the their them then theory
  there therefore these they thing things think third thirty this those thought thousand three
  through thursday ticket till time times tired title to today together tomorrow tonight too top
  topic topics total tour town training transfer translate translation travel tree trip trouble
  true trust truth try tuesday turn tv twenty twice two type types typing uncle under understand
  university unless until up update upload upon urgent us use used useful user using usually
  vacation value various version very via video view village visit voice vote wait waiting walk
  wall want was watch water way we weather web website wednesday week weekend welcome well went
  were west what what's when where which while white who why wife wifi will win window winter
  wish with without woman women wonderful word words work working workshop world worry worse
  worst worth would write writing written wrong year yes yesterday yet you young your yourself
  zero
  `
    .trim()
    .split(/\s+/),
);

/**
 * Whether the Bangla model heard English. It writes English words in Latin letters, whatever the
 * speaker's accent, which tells the languages apart far better than the language detector does.
 */
export function isMostlyLatin(words: Word[]): boolean {
  let latin = 0;
  let bangla = 0;
  for (const { text } of words) {
    latin += text.match(/[a-z]/gi)?.length ?? 0;
    bangla += text.match(/[\u0980-\u09ff]/g)?.length ?? 0;
  }
  return latin > 0 && latin / (latin + bangla) > ENGLISH_SHARE;
}

export function isCommonEnglish(words: Word[]): boolean {
  const spoken = words.flatMap(({ text }) => text.toLowerCase().match(/[a-z']+/g) ?? []);
  return spoken.length > 0 && spoken.every((word) => COMMON_ENGLISH.has(word));
}

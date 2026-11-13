// Filtro de lenguaje inapropiado (español rioplatense e inglés).
// Compara palabras completas para no bloquear términos legítimos
// (por ejemplo "computadora" contiene "puta"), y tolera tildes, números
// por letras (m13rd4), letras repetidas (puuuta) y letras separadas (p.u.t.a).

const ROOTS = [
  // español
  'puta', 'puto', 'putita', 'putito', 'mierda', 'pelotudo', 'pelotuda', 'pelotudez',
  'cagon', 'cagona', 'hdp', 'chupala', 'chupame', 'verga', 'culiao', 'culiado', 'culo', 'trolo', 'trola',
  'maricon', 'marica', 'sorete', 'idiota', 'imbecil', 'estupido', 'estupida', 'mogolico', 'mongolico',
  'retrasado', 'retrasada', 'boludazo', 'conchudo', 'conchuda', 'garca', 'ortiva',
  // inglés
  'fuck', 'fucker', 'motherfucker', 'shit', 'bullshit', 'bitch', 'asshole', 'cunt', 'dick', 'dickhead',
  'bastard', 'whore', 'slut', 'nigger', 'nigga', 'faggot', 'retard', 'pussy',
];

const EXACT = new Set(['forro', 'forra', 'forros', 'forras']);
const PHRASES =['conchadetumadre', 'conchatumadre', 'hijodeputa', 'hijoputa', 'lamadrequetepario', 'laputamadre'];

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's' };
const SUFFIX = '(?:s|es|ing|ed|er|ers|ita|ito|itas|itos|ona|on|azo|aza)?';

const collapse = (text) => text.replace(/(.)\1+/g, '$1');
const MATCHER = new RegExp(`^(?:${ROOTS.map(collapse).join('|')})${SUFFIX}$`);

function normalize(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[0134578@$]/g, (c) => LEET[c]);
}

function candidateWords(normalized) {
  const tokens = normalized.split(/[^a-z]+/).filter(Boolean);
  const words = [...tokens];
  let run = '';
  for (const token of [...tokens, '']) {
    if (token.length === 1) run += token;
    else {
      if (run.length >= 3) words.push(run);
      run = '';
    }
  }
  return words;
}

function hasProfanity(text) {
  const normalized = normalize(text);
  if (candidateWords(normalized).some((word) => EXACT.has(word) || MATCHER.test(collapse(word)))) return true;
  const letters = normalized.replace(/[^a-z]/g, '');
  return PHRASES.some((phrase) => letters.includes(phrase));
}

function hasLink(text) {
  return /https?:\/\/|www\.|\b[\w-]+\.(?:com|net|org|ar|io|me|ly)\b/i.test(String(text ?? ''));
}

module.exports = { hasProfanity, hasLink };

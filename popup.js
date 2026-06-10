// ─── DOM References ─────────────────────────────────────────────────────────
const inputText    = document.getElementById('inputText');
const outputText   = document.getElementById('outputText');
const toneSelect   = document.getElementById('toneSelect');
const translateBtn = document.getElementById('translateBtn');
const clearBtn     = document.getElementById('clearBtn');
const copyBtn      = document.getElementById('copyBtn');
const copyIcon     = document.getElementById('copyIcon');
const copyTextEl   = document.getElementById('copyText');
const engineBadge  = document.getElementById('engineBadge');
const statusBar    = document.getElementById('statusBar');

// ─── State ───────────────────────────────────────────────────────────────────
let isTranslating  = false;
let copyResetTimer = null;
let currentTranslation = '';

// ─── Init ────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  inputText.focus();

  // Safely restore tone (won't crash if storage unavailable)
  try {
    chrome.storage.local.get('tone', ({ tone }) => {
      if (tone) toneSelect.value = tone;
    });
  } catch (_) {}

  // Ctrl/Cmd + Enter to translate
  inputText.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      triggerTranslation();
    }
  });
});

// Persist tone choice
toneSelect.addEventListener('change', () => {
  try { chrome.storage.local.set({ tone: toneSelect.value }); } catch (_) {}
});

// Buttons
translateBtn.addEventListener('click', triggerTranslation);

clearBtn.addEventListener('click', () => {
  inputText.value = '';
  currentTranslation = '';
  outputText.innerHTML = '<span class="output-placeholder">Translation will appear here…</span>';
  engineBadge.classList.add('hidden');
  hideStatus();
  inputText.focus();
});

copyBtn.addEventListener('click', async () => {
  if (!currentTranslation) return;
  try {
    await navigator.clipboard.writeText(currentTranslation);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = currentTranslation;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
  setCopied();
});

function setCopied() {
  copyBtn.classList.add('copied');
  copyIcon.textContent  = '✓';
  copyTextEl.textContent = 'Copied!';
  clearTimeout(copyResetTimer);
  copyResetTimer = setTimeout(() => {
    copyBtn.classList.remove('copied');
    copyIcon.textContent  = '⎘';
    copyTextEl.textContent = 'Copy';
  }, 2000);
}

// ─── Main translation flow ───────────────────────────────────────────────────
async function triggerTranslation() {
  const text = inputText.value.trim();
  if (!text || isTranslating) return;

  const tone = toneSelect.value;
  isTranslating = true;
  translateBtn.disabled = true;
  hideStatus();
  showLoading();

  try {
    const result = await translateWithEngines(text, tone);
    if (!result || !result.text) throw new Error('No output from any engine.');
    currentTranslation = result.text;
    showOutput(result.text);
    showEngineBadge(result.engine);
  } catch (err) {
    currentTranslation = '';
    engineBadge.classList.add('hidden');
    showError(err.message || 'Translation failed. Please try again.');
    outputText.innerHTML = '<span class="output-placeholder">Translation will appear here…</span>';
  } finally {
    isTranslating = false;
    translateBtn.disabled = false;
  }
}

// ─── Engine Cascade ──────────────────────────────────────────────────────────
async function translateWithEngines(text, tone) {
  // 1. Chrome Built-in AI (Gemini Nano)
  try {
    const r = await tryLocalAI(text, tone);
    if (r) return { text: r, engine: 'local' };
  } catch (_) {}

  // 2. Google Translate (unofficial, free, no key — works best for Hinglish)
  try {
    const r = await tryGoogleTranslate(text, tone);
    if (r) return { text: r, engine: 'api' };
  } catch (_) {}

  // 3. MyMemory fallback
  try {
    const r = await tryMyMemory(text, tone);
    if (r) return { text: r, engine: 'api' };
  } catch (_) {}

  // 4. Built-in offline dictionary — always succeeds
  const r = translateOffline(text, tone);
  return { text: r, engine: 'offline' };
}

// ─── Engine 1: Chrome Built-in AI ───────────────────────────────────────────
async function tryLocalAI(text, tone) {
  if (!window.ai?.languageModel) return null;
  const cap = await window.ai.languageModel.capabilities();
  if (!cap || cap.available === 'no') return null;

  const session = await window.ai.languageModel.create({
    systemPrompt:
`You are a Hinglish-to-English translator. Hinglish is romanized Hindi mixed with English used in Indian text messages.
${getToneInstruction(tone)}
Output ONLY the English translation — no quotes, no labels, no commentary.
Examples:
"kya kr rhe the" → What were you doing?
"yaar kal milte hain" → Let's meet tomorrow, buddy.
"meeting kab hai" → When is the meeting?`
  });

  const out = await session.prompt(`Translate to English:\n${text}`);
  session.destroy();
  return out.replace(/^["'`]+|["'`]+$/g, '').trim() || null;
}

// ─── Engine 2: Google Translate (unofficial client=gtx, free, no key) ────────
async function tryGoogleTranslate(text, tone) {
  const url =
    `https://translate.googleapis.com/translate_a/single` +
    `?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(text)}`;

  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) return null;

  const data = await res.json();
  // Response format: [[[translatedText, originalText, ...],...],...]
  const translated = data?.[0]
    ?.map(seg => seg?.[0] || '')
    .join('')
    .trim();

  if (!translated || translated.toLowerCase() === text.toLowerCase()) return null;

  return tone === 'professional' ? applyProfessionalTone(translated) : translated;
}

// ─── Engine 3: MyMemory API ──────────────────────────────────────────────────
async function tryMyMemory(text, tone) {
  const url =
    `https://api.mymemory.translated.net/get` +
    `?q=${encodeURIComponent(text)}&langpair=en|en`;

  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) return null;

  const data = await res.json();
  if (data?.responseStatus !== 200) return null;

  const translated = (data.responseData?.translatedText || '').trim();
  if (!translated || translated.toLowerCase() === text.toLowerCase()) return null;

  return tone === 'professional' ? applyProfessionalTone(translated) : translated;
}

// ─── Engine 4: Offline Dictionary (guaranteed output) ───────────────────────
const PHRASE_MAP = {
  // ── Questions ─────────────────────────────────────────────────────────────
  'kya kr rhe the'        : 'What were you doing?',
  'kya kar rahe the'      : 'What were you doing?',
  'kya kr raha tha'       : 'What were you doing?',
  'kya kar rahi thi'      : 'What were you doing?',
  'kya ho raha hai'       : 'What is happening?',
  'kya chal raha hai'     : 'What is going on?',
  'kya chal rha hai'      : 'What is going on?',
  'kya hua'               : 'What happened?',
  'kya baat hai'          : 'What is the matter?',
  'kya haal hai'          : 'How are you?',
  'kya hal hai'           : 'How are you?',
  'kaise ho'              : 'How are you?',
  'kaisi ho'              : 'How are you?',
  'meeting kab hai'       : 'When is the meeting?',
  'kal meeting hai kya'   : 'Is there a meeting tomorrow?',
  'deadline kab hai'      : 'When is the deadline?',
  'pata nahi'             : "I don't know.",
  'samajh nahi aaya'      : "I didn't understand.",
  'samjha nahi'           : 'Did not understand.',
  // ── Responses ─────────────────────────────────────────────────────────────
  'theek hai'             : 'Okay.',
  'thik hai'              : 'Okay.',
  'sab theek hai'         : 'Everything is fine.',
  'sab thik hai'          : 'Everything is fine.',
  'haan theek hai'        : 'Yes, okay.',
  'bilkul'                : 'Absolutely.',
  'zaroor'                : 'Definitely.',
  'shayad'                : 'Maybe.',
  'koi baat nahi'         : 'No problem.',
  'koi baat nhi'          : 'No problem.',
  'chalo theek hai'       : 'Alright then.',
  'abhi nahi'             : 'Not right now.',
  'bas ek minute'         : 'Just one minute.',
  'thoda ruko'            : 'Wait a little.',
  'thodi der mein'        : 'In a little while.',
  'phir milenge'          : 'See you later.',
  // ── Greetings ─────────────────────────────────────────────────────────────
  'namaste'               : 'Hello.',
  'namaskar'              : 'Greetings.',
  'kal milte hain'        : "Let's meet tomorrow.",
  'yaar kal milte hain'   : "Let's meet tomorrow, buddy.",
  'phir baat karte hain'  : "Let's talk later.",
  // ── Feelings ──────────────────────────────────────────────────────────────
  'bahut thak gaya hun'   : 'I am very tired.',
  'bahut thak gyi hun'    : 'I am very tired.',
  'neend aa rahi hai'     : 'I am feeling sleepy.',
  'bhuk lag rahi hai'     : 'I am feeling hungry.',
  'bhookh lagi hai'       : 'I am hungry.',
  'bahut accha laga'      : 'It felt really good.',
  'bura laga'             : 'It felt bad.',
  'tension mat lo'        : "Don't stress.",
  'ghabrao mat'           : "Don't worry.",
  // ── Work ──────────────────────────────────────────────────────────────────
  'kaam ho gaya'          : 'The work is done.',
  'kaam nahi hua'         : 'The work is not done.',
  'report ready hai'      : 'The report is ready.',
  'boss ne bulaya hai'    : 'The boss has called.',
  'file bhejo'            : 'Send the file.',
  'mujhe bhejo'           : 'Send it to me.',
};

const WORD_MAP = {
  // Verbs / actions
  'kr'      : 'do',      'kar'     : 'do',      'karo'    : 'do',
  'rhe'     : 'doing',   'raha'    : 'doing',   'rahi'    : 'doing',
  'tha'     : 'was',     'thi'     : 'was',     'the'     : 'were',
  'hai'     : 'is',      'hain'    : 'are',     'ho'      : 'are',
  'hun'     : 'am',      'hoon'    : 'am',      'hoga'    : 'will be',
  'hua'     : 'happened','gaya'    : 'went',    'aaya'    : 'came',
  'jana'    : 'go',      'jao'     : 'go',      'aana'    : 'come',
  'aao'     : 'come',    'bolo'    : 'say',     'suno'    : 'listen',
  'dekho'   : 'look',    'lena'    : 'take',    'dena'    : 'give',
  'milna'   : 'meet',    'milte'   : 'meet',    'bhejo'   : 'send',
  'batao'   : 'tell me', 'samjho'  : 'understand',
  // Question words
  'kya'     : 'what',    'kyun'    : 'why',     'kyu'     : 'why',
  'kab'     : 'when',    'kahan'   : 'where',   'kaha'    : 'where',
  'kaun'    : 'who',     'kaise'   : 'how',     'kaisa'   : 'how',
  'kaisi'   : 'how',     'kitna'   : 'how much','kitne'   : 'how many',
  // Negation / affirmation
  'nahi'    : 'not',     'nhi'     : 'not',     'mat'     : "don't",
  'haan'    : 'yes',     'ha'      : 'yes',     'bilkul'  : 'absolutely',
  'zaroor'  : 'definitely', 'shayad': 'maybe',
  // Pronouns
  'mujhe'   : 'me',      'tumhe'   : 'you',     'hume'    : 'us',
  'mera'    : 'my',      'tera'    : 'your',    'hamara'  : 'our',
  // Common words
  'yaar'    : 'friend',  'bhai'    : 'brother', 'dost'    : 'friend',
  'kal'     : 'tomorrow','aaj'     : 'today',   'abhi'    : 'now',
  'phir'    : 'then',    'bhi'     : 'also',    'sirf'    : 'only',
  'bahut'   : 'very',    'thoda'   : 'little',  'jaldi'   : 'quickly',
  'accha'   : 'good',    'bura'    : 'bad',     'theek'   : 'okay',
  'thik'    : 'okay',    'sab'     : 'everything', 'kuch' : 'something',
  'aur'     : 'and',     'ya'      : 'or',      'lekin'   : 'but',
  'kyunki'  : 'because', 'toh'     : 'so',      'na'      : 'right',
  'koi'     : 'someone', 'shukriya': 'thank you','sorry'  : 'sorry',
  'meeting' : 'meeting', 'kaam'    : 'work',    'report'  : 'report',
  'file'    : 'file',    'boss'    : 'boss',     'office'  : 'office',
};

function translateOffline(text, tone) {
  const lower = text.trim().toLowerCase().replace(/[?!.,]+$/, '').trim();

  // 1. Exact phrase match
  if (PHRASE_MAP[lower]) return applyTone(PHRASE_MAP[lower], tone);

  // 2. Partial phrase match (longest match wins)
  let bestMatch = null, bestLen = 0;
  for (const [phrase, translation] of Object.entries(PHRASE_MAP)) {
    if (lower.includes(phrase) && phrase.length > bestLen) {
      bestMatch = translation;
      bestLen = phrase.length;
    }
  }
  if (bestMatch) return applyTone(bestMatch, tone);

  // 3. Word-by-word substitution
  const tokens = lower.split(/\s+/);
  const out = tokens.map(t => WORD_MAP[t] ?? t).join(' ');
  // Capitalise first letter
  const result = out.charAt(0).toUpperCase() + out.slice(1);

  // If nothing changed, say so clearly instead of echoing input
  if (out.toLowerCase() === lower) {
    return `Could not translate "${text}". Please check your spelling or try different phrasing.`;
  }

  return applyTone(result, tone);
}

// ─── Tone Helpers ─────────────────────────────────────────────────────────────
function getToneInstruction(tone) {
  switch (tone) {
    case 'professional': return 'Use formal, professional English. Complete sentences. No slang or contractions.';
    case 'literal'     : return 'Translate literally, word for word. Keep phrasing as close to original as possible.';
    default            : return 'Use casual, conversational English. Contractions and informal phrasing are fine.';
  }
}

function applyTone(text, tone) {
  return tone === 'professional' ? applyProfessionalTone(text) : text;
}

function applyProfessionalTone(t) {
  return t
    .replace(/\bI'm\b/gi,    'I am')
    .replace(/\bwe're\b/gi,  'we are')
    .replace(/\bthey're\b/gi,'they are')
    .replace(/\bit's\b/gi,   'it is')
    .replace(/\bdon't\b/gi,  'do not')
    .replace(/\bcan't\b/gi,  'cannot')
    .replace(/\bwon't\b/gi,  'will not')
    .replace(/\bdidn't\b/gi, 'did not')
    .replace(/\bisn't\b/gi,  'is not')
    .replace(/\bhasn't\b/gi, 'has not')
    .replace(/\bhaven't\b/gi,'have not')
    .replace(/\byou're\b/gi, 'you are')
    .replace(/\blet's\b/gi,  'let us')
    .replace(/^./, c => c.toUpperCase());
}

// ─── UI Helpers ───────────────────────────────────────────────────────────────
function showLoading() {
  outputText.className = 'output-text loading';
  outputText.innerHTML = '<div class="dot"></div><div class="dot"></div><div class="dot"></div>';
  engineBadge.classList.add('hidden');
}

function showOutput(text) {
  outputText.className = 'output-text';
  outputText.innerHTML = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');
}

function showEngineBadge(engine) {
  engineBadge.classList.remove('hidden', 'local', 'api');
  switch (engine) {
    case 'local':
      engineBadge.textContent = '⚡ On-device';
      engineBadge.classList.add('local');
      break;
    case 'offline':
      engineBadge.textContent = '📖 Offline';
      engineBadge.classList.add('api');
      break;
    default:
      engineBadge.textContent = '☁ Free API';
      engineBadge.classList.add('api');
  }
}

function showError(msg) {
  statusBar.textContent = '⚠ ' + msg;
  statusBar.className = 'status-bar error';
  outputText.className = 'output-text';
}

function hideStatus() {
  statusBar.textContent = '';
  statusBar.className = 'status-bar hidden';
}

// Speaking a service record: the browser's own speech recognition turns speech into text.
// No sound is kept. Browsers usually do the recognising on their maker's servers (Chrome:
// Google), which the page says next to the button. Where it is missing, the viewer types or
// uses the microphone key on the phone's keyboard.

export const VOICE_LANGUAGES = [['zh-CN', '中文'], ['en-GB', 'English'], ['ms-MY', 'Bahasa Melayu'], ['yue-Hant-HK', '广东话']];
const recognition = () => globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
export const voiceSupported = () => !!recognition();

// Adds what is said to the text area. One phrase at a time, restarted until stopped: phones
// repeat earlier words when left in "continuous" mode. Returns { stop }.
export function dictate(area, lang, { onState, onInterim, onError }) {
  const Recognition = recognition();
  const rec = new Recognition();
  rec.lang = lang; rec.continuous = false; rec.interimResults = true;
  let on = true, failed = false;
  const finish = () => {
    if (!on) return;
    on = false; clearInterval(watch); onInterim(''); onState(false);
  };
  // Closing the form must also switch the microphone off.
  const watch = setInterval(() => { if (!area.isConnected) { finish(); rec.abort(); } }, 300);
  rec.onresult = e => {
    if (!area.isConnected) return;
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const said = e.results[i][0].transcript.trim();
      if (!e.results[i].isFinal) { interim += said; continue; }
      if (!said) continue;
      const gap = !area.value || /\s$/.test(area.value) ? '' : /^(zh|yue)/.test(lang) ? '，' : ' ';
      area.value += gap + said;
      area.dispatchEvent(new Event('input'));
    }
    onInterim(interim);
  };
  rec.onerror = e => {
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    failed = true; onError(e.error);
  };
  rec.onend = () => {
    if (on && !failed && area.isConnected) { try { rec.start(); return; } catch { /* stop below */ } }
    finish();
  };
  try { rec.start(); onState(true); } catch { finish(); onError('start'); }
  return { stop() { finish(); rec.stop(); } };
}

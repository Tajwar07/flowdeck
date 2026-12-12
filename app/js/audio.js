// Sound, generated with the Web Audio API (no audio files needed).
let ctx = null;
const ac = () => (ctx ||= new (window.AudioContext || window.webkitAudioContext)());

export function chime(kind = 'end') {
  try {
    const a = ac();
    if (a.state === 'suspended') a.resume();
    const now = a.currentTime;
    const notes = { end: [659.25, 880, 1318.5], soft: [880, 1174.66], done: [523.25, 783.99] }[kind] || [880];
    notes.forEach((f, i) => {
      const o = a.createOscillator(), g = a.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      const t = now + i * 0.14;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(kind === 'done' ? 0.08 : 0.16, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (kind === 'done' ? 0.35 : 1.3));
      o.connect(g).connect(a.destination);
      o.start(t);
      o.stop(t + 1.4);
    });
  } catch { /* audio unavailable */ }
}

let noise = null;
function buildBuffer(a, type) {
  const len = a.sampleRate * 4, buf = a.createBuffer(2, len, a.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (type === 'white') d[i] = w * 0.35;
      else if (type === 'pink') {
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.09; b6 = w * 0.115926;
      } else { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.2; }
    }
  }
  return buf;
}

export function setNoise(type, vol = 0.35) {
  if (noise) { const n = noise; noise = null; try { n.gain.gain.setTargetAtTime(0, ac().currentTime, 0.2); setTimeout(() => n.src.stop(), 800); } catch { /* ignore */ } }
  if (!type) return;
  try {
    const a = ac();
    if (a.state === 'suspended') a.resume();
    const src = a.createBufferSource(), gain = a.createGain();
    src.buffer = buildBuffer(a, type);
    src.loop = true;
    gain.gain.value = 0;
    src.connect(gain).connect(a.destination);
    src.start();
    gain.gain.setTargetAtTime(vol, a.currentTime, 0.4);
    noise = { src, gain, type };
  } catch { /* ignore */ }
}
export function setNoiseVolume(v) { if (noise) noise.gain.gain.setTargetAtTime(v, ac().currentTime, 0.1); }
export const noiseType = () => noise?.type || '';

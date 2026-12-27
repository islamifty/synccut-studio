const PX_PER_SEC = 56;
const PROXY_URL_KEY = 'synccut_proxy_url';
const PROXY_KEY_KEY = 'synccut_proxy_key';
const PROXY_MODEL_KEY = 'synccut_proxy_model';

const state = {
  aspect: '9:16',
  currentTime: 0,
  totalDuration: 12,
  playing: false,
  muted: false,
  playbackRate: 1,
  rafId: null,
  lastTick: 0,
  selectedId: null,
  history: [],
  mediaPool: [], // { id, name, type, url, element, duration, peaks?, silentSegments?, blurrySegments?, shakySegments?, sampleFrames? }
  clips: [], // { id, track: 'video'|'broll'|'caption'|'audio', start, duration, label, mediaId?, scale, color, fontSize, sourceOffset, anim?, filter?, volume? }
};

const $ = (id) => document.getElementById(id);
const canvas = $('preview-canvas');
const ctx = canvas.getContext('2d');

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

function pushHistory() {
  const snapshot = JSON.stringify({
    aspect: state.aspect,
    clips: state.clips,
  });
  state.history.push(snapshot);
  if (state.history.length > 30) state.history.shift();
}

function undo() {
  const prev = state.history.pop();
  if (!prev) return;
  const parsed = JSON.parse(prev);
  state.aspect = parsed.aspect;
  state.clips = parsed.clips;
  state.selectedId = null;
  syncAspectButtons();
  renderTimeline();
  renderInspector();
  drawFrame();
}

function getCanvasResolution(export1080 = false) {
  if (state.aspect === '16:9') return export1080 ? [1920, 1080] : [960, 540];
  if (state.aspect === '1:1') return export1080 ? [1080, 1080] : [640, 640];
  return export1080 ? [1080, 1920] : [540, 960];
}

function syncAspectButtons() {
  document.querySelectorAll('[data-aspect]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.aspect === state.aspect);
  });
  const [w, h] = getCanvasResolution(false);
  canvas.width = w;
  canvas.height = h;
}

document.querySelectorAll('[data-aspect]').forEach((btn) => {
  btn.addEventListener('click', () => {
    pushHistory();
    state.aspect = btn.dataset.aspect;
    syncAspectButtons();
    drawFrame();
  });
});

// --- MEDIA IMPORT ---
$('media-input').addEventListener('change', (e) => {
  const files = Array.from(e.target.files || []);
  files.forEach(loadLocalFile);
});

function loadLocalFile(file) {
  const url = URL.createObjectURL(file);
  const id = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const isVideo = file.type.startsWith('video/');
  const isAudio = file.type.startsWith('audio/');
  const isImage = file.type.startsWith('image/');

  if (isVideo) {
    const vid = document.createElement('video');
    vid.src = url;
    vid.muted = false;
    vid.playsInline = true;
    vid.preload = 'auto';
    vid.onloadedmetadata = () => {
      const dur = Math.max(1, Math.min(vid.duration || 10, 180));
      const mediaItem = { id, name: file.name, type: 'video', url, element: vid, duration: dur, peaks: [], silentSegments: [], blurrySegments: [], shakySegments: [], sampleFrames: [] };
      state.mediaPool.push(mediaItem);
      addClipFromMedia(id, 'video', dur, file.name);
      renderMediaBin();
      decodeAudioWaveform(file, mediaItem);
    };
  } else if (isAudio) {
    const aud = document.createElement('audio');
    aud.src = url;
    aud.onloadedmetadata = () => {
      const dur = Math.max(1, Math.min(aud.duration || 10, 180));
      const mediaItem = { id, name: file.name, type: 'audio', url, element: aud, duration: dur, peaks: [], silentSegments: [] };
      state.mediaPool.push(mediaItem);
      addClipFromMedia(id, 'audio', dur, file.name);
      renderMediaBin();
      decodeAudioWaveform(file, mediaItem);
    };
  } else if (isImage) {
    const img = new Image();
    img.src = url;
    img.onload = () => {
      state.mediaPool.push({ id, name: file.name, type: 'image', url, element: img, duration: 4 });
      addClipFromMedia(id, 'broll', 4, file.name);
      renderMediaBin();
    };
  }
}

function addClipFromMedia(mediaId, track, duration, label) {
  pushHistory();
  const trackClips = state.clips.filter((c) => c.track === track);
  const start = trackClips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  state.clips.push({
    id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    track,
    start,
    duration,
    label,
    mediaId,
    scale: 1,
    color: '#facc15',
    fontSize: 48,
    sourceOffset: 0,
    anim: 'none',
    filter: 'none',
    volume: 1,
  });
  recomputeDuration();
  renderTimeline();
  drawFrame();
}

async function decodeAudioWaveform(file, mediaItem) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctxAudio = new AudioCtx();
    const buf = await file.arrayBuffer();
    const decoded = await ctxAudio.decodeAudioData(buf);
    const channel = decoded.getChannelData(0);
    const bins = Math.min(120, Math.max(24, Math.round(mediaItem.duration * 4)));
    const blockSize = Math.max(1, Math.floor(channel.length / bins));
    const peaks = [];
    const silent = [];
    const secPerBin = mediaItem.duration / bins;
    let silStart = null;
    for (let i = 0; i < bins; i += 1) {
      let maxVal = 0;
      const offset = i * blockSize;
      for (let j = 0; j < blockSize && offset + j < channel.length; j += 16) {
        const v = Math.abs(channel[offset + j]);
        if (v > maxVal) maxVal = v;
      }
      peaks.push(Math.min(1, maxVal));
      if (maxVal < 0.03) {
        if (silStart === null) silStart = i * secPerBin;
      } else if (silStart !== null) {
        if (i * secPerBin - silStart >= 0.6) silent.push({ start: silStart, end: i * secPerBin });
        silStart = null;
      }
    }
    if (silStart !== null && mediaItem.duration - silStart >= 0.6) {
      silent.push({ start: silStart, end: mediaItem.duration });
    }
    mediaItem.peaks = peaks;
    mediaItem.silentSegments = silent;
    await ctxAudio.close().catch(() => {});
    renderTimeline();
    $('analysis-summary').textContent = `Audio decoded: ${silent.length} silent gap(s) found.`;
  } catch {}
}

function renderMediaBin() {
  const root = $('media-list');
  if (state.mediaPool.length === 0) {
    root.innerHTML = '<div class="empty-hint">Drop a video or click Load sample to start.</div>';
    return;
  }
  root.innerHTML = state.mediaPool
    .map(
      (m) => `
      <div class="media-item">
        <span class="media-item-name">${m.name}</span>
        <span class="mono-xs">${m.duration.toFixed(1)}s</span>
      </div>`
    )
    .join('');
}

function recomputeDuration() {
  const maxEnd = state.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 12);
  state.totalDuration = Math.ceil(maxEnd);
}

function getFilterCss(filterName) {
  if (filterName === 'cinematic') return 'contrast(1.12) saturate(1.15) brightness(0.96)';
  if (filterName === 'vivid') return 'saturate(1.38) contrast(1.08)';
  if (filterName === 'warm') return 'sepia(0.22) saturate(1.2) brightness(1.02)';
  if (filterName === 'bw') return 'grayscale(1) contrast(1.15)';
  return 'none';
}

function getAnimTransform(clip, localT) {
  let scale = clip.scale || 1;
  let tx = 0;
  let ty = 0;
  if (clip.anim === 'pulse-zoom') {
    scale *= 1 + 0.08 * Math.sin(localT * 3.5);
  } else if (clip.anim === 'shake') {
    tx = Math.sin(localT * 34) * 10;
    ty = Math.cos(localT * 29) * 8;
    scale *= 1.04;
  } else if (clip.anim === 'ken-burns') {
    const progress = Math.min(1, localT / Math.max(0.5, clip.duration));
    scale *= 1 + 0.14 * progress;
  } else if (clip.anim === 'slide-up') {
    const ease = Math.min(1, localT / 0.45);
    ty = (1 - ease) * 60;
  }
  return { scale, tx, ty };
}

// --- CANVAS RENDERING ---
function drawFrame(targetCtx = ctx, targetW = canvas.width, targetH = canvas.height) {
  const t = state.currentTime;
  targetCtx.fillStyle = '#090b0f';
  targetCtx.fillRect(0, 0, targetW, targetH);

  // Active video clip
  const vClip = state.clips.find((c) => c.track === 'video' && t >= c.start && t < c.start + c.duration);
  if (vClip) {
    const media = state.mediaPool.find((m) => m.id === vClip.mediaId);
    const localT = t - vClip.start;
    const { scale, tx, ty } = getAnimTransform(vClip, localT);
    targetCtx.save();
    targetCtx.filter = getFilterCss(vClip.filter);
    targetCtx.translate(tx, ty);
    if (media && media.element && media.element.readyState >= 2) {
      const vid = media.element;
      const desiredTime = vClip.sourceOffset + localT;
      const drift = Math.abs(vid.currentTime - desiredTime);
      if ((!state.playing && drift > 0.08) || drift > 0.45) {
        vid.currentTime = desiredTime;
      }
      vid.muted = state.muted;
      vid.volume = Math.min(1, Math.max(0, vClip.volume ?? 1));
      vid.playbackRate = state.playbackRate || 1;
      drawCoverImage(targetCtx, vid, targetW, targetH, scale);
    } else {
      // Synthetic sample clip backdrop
      const grad = targetCtx.createLinearGradient(0, 0, targetW, targetH);
      grad.addColorStop(0, '#0f172a');
      grad.addColorStop(1, '#115e59');
      targetCtx.fillStyle = grad;
      targetCtx.translate(targetW / 2, targetH / 2);
      targetCtx.scale(scale, scale);
      targetCtx.fillRect(-targetW / 2, -targetH / 2, targetW, targetH);
      targetCtx.fillStyle = 'rgba(255,255,255,0.14)';
      targetCtx.beginPath();
      targetCtx.arc(Math.sin(t * 2) * 60, Math.cos(t * 1.5) * 40, targetW * 0.18, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.fillStyle = '#e2e8f0';
      targetCtx.font = `600 ${Math.round(targetW * 0.042)}px Inter, sans-serif`;
      targetCtx.textAlign = 'center';
      targetCtx.fillText(vClip.label, 0, 0);
    }
    targetCtx.restore();
  }

  // Sync active audio / music clip volume & position
  const aClip = state.clips.find((c) => c.track === 'audio' && t >= c.start && t < c.start + c.duration);
  if (aClip) {
    const aMedia = state.mediaPool.find((m) => m.id === aClip.mediaId);
    if (aMedia && aMedia.element) {
      const aud = aMedia.element;
      const desiredAudioT = (aClip.sourceOffset || 0) + (t - aClip.start);
      if ((!state.playing && Math.abs(aud.currentTime - desiredAudioT) > 0.1) || Math.abs(aud.currentTime - desiredAudioT) > 0.45) {
        aud.currentTime = desiredAudioT;
      }
      aud.muted = state.muted;
      aud.volume = Math.min(1, Math.max(0, aClip.volume ?? 0.8));
      aud.playbackRate = state.playbackRate || 1;
    }
  }

  // Active B-Roll overlay
  const bClip = state.clips.find((c) => c.track === 'broll' && t >= c.start && t < c.start + c.duration);
  if (bClip) {
    const media = state.mediaPool.find((m) => m.id === bClip.mediaId);
    const pad = targetW * 0.08;
    const boxW = targetW - pad * 2;
    const boxH = boxW * 0.56;
    const boxY = targetH * 0.16;
    targetCtx.save();
    targetCtx.fillStyle = '#18181b';
    targetCtx.strokeStyle = '#14b8a6';
    targetCtx.lineWidth = 3;
    targetCtx.fillRect(pad, boxY, boxW, boxH);
    targetCtx.strokeRect(pad, boxY, boxW, boxH);
    if (media && media.element) {
      targetCtx.drawImage(media.element, pad, boxY, boxW, boxH);
    } else {
      targetCtx.fillStyle = '#f4f4f5';
      targetCtx.font = `600 ${Math.round(targetW * 0.036)}px Inter, sans-serif`;
      targetCtx.textAlign = 'center';
      targetCtx.fillText(bClip.label, targetW / 2, boxY + boxH / 2);
    }
    targetCtx.restore();
  }

  // Active captions
  const cap = state.clips.find((c) => c.track === 'caption' && t >= c.start && t < c.start + c.duration);
  if (cap) {
    const fontScale = targetW / 540;
    const fSize = Math.round((cap.fontSize || 48) * fontScale * 0.72);
    targetCtx.save();
    targetCtx.font = `700 ${fSize}px Inter, sans-serif`;
    targetCtx.textAlign = 'center';
    targetCtx.lineWidth = Math.max(4, fSize * 0.16);
    targetCtx.strokeStyle = '#000000';
    targetCtx.fillStyle = cap.color || '#facc15';
    const textY = targetH * 0.78;
    targetCtx.strokeText(cap.label, targetW / 2, textY, targetW * 0.88);
    targetCtx.fillText(cap.label, targetW / 2, textY, targetW * 0.88);
    targetCtx.restore();
  }
}

function drawCoverImage(c, el, w, h, scale = 1) {
  const vw = el.videoWidth || el.width || w;
  const vh = el.videoHeight || el.height || h;
  const ratio = Math.max(w / vw, h / vh) * scale;
  const dw = vw * ratio;
  const dh = vh * ratio;
  c.drawImage(el, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

// --- PLAYBACK LOOP ---
function togglePlay() {
  state.playing = !state.playing;
  $('btn-play').textContent = state.playing ? 'Pause (Space)' : 'Play (Space)';
  if (state.playing) {
    state.lastTick = performance.now();
    syncMediaPlayback(true);
    state.rafId = requestAnimationFrame(tick);
  } else {
    syncMediaPlayback(false);
    cancelAnimationFrame(state.rafId);
  }
}

function toggleMute() {
  state.muted = !state.muted;
  state.mediaPool.forEach((m) => {
    if (m.type === 'video' || m.type === 'audio') {
      m.element.muted = state.muted;
    }
  });
  $('btn-mute').textContent = state.muted ? 'Unmute (M)' : 'Mute (M)';
  $('status-msg').textContent = state.muted ? 'Audio muted.' : 'Audio unmuted.';
}

function seekBy(deltaSec) {
  state.currentTime = Math.max(0, Math.min(state.totalDuration, state.currentTime + deltaSec));
  updatePlayhead();
  drawFrame();
}

function syncMediaPlayback(shouldPlay) {
  state.mediaPool.forEach((m) => {
    if (m.type === 'video' || m.type === 'audio') {
      m.element.muted = state.muted;
      m.element.playbackRate = state.playbackRate || 1;
      if (shouldPlay) m.element.play().catch(() => {});
      else m.element.pause();
    }
  });
}

function tick(now) {
  if (!state.playing) return;
  const dt = ((now - state.lastTick) / 1000) * (state.playbackRate || 1);
  state.lastTick = now;
  state.currentTime += dt;
  if (state.currentTime >= state.totalDuration) {
    state.currentTime = 0;
  }
  updatePlayhead();
  drawFrame();
  state.rafId = requestAnimationFrame(tick);
}

function formatTc(sec) {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

function updatePlayhead() {
  $('playhead').style.left = `${90 + state.currentTime * PX_PER_SEC}px`;
  $('timecode-display').textContent = `${formatTc(state.currentTime)} / ${formatTc(state.totalDuration)}`;
}

// --- TIMELINE RENDER ---
function buildWaveformSvg(peaks) {
  if (!peaks || peaks.length === 0) return '';
  const step = 100 / peaks.length;
  const bars = peaks
    .map((p, i) => {
      const h = Math.max(8, Math.round(p * 90));
      const y = Math.round((100 - h) / 2);
      return `<rect x="${(i * step).toFixed(1)}%" y="${y}%" width="${Math.max(0.8, step * 0.7).toFixed(1)}%" height="${h}%" fill="#ffffff"/>`;
    })
    .join('');
  return `<svg class="clip-wave" viewBox="0 0 100 100" preserveAspectRatio="none">${bars}</svg>`;
}

function renderTimeline() {
  const widthPx = Math.max(800, state.totalDuration * PX_PER_SEC + 120);
  const ruler = $('time-ruler');
  ruler.style.width = `${widthPx}px`;

  let rulerHtml = '';
  for (let s = 0; s <= state.totalDuration; s += 1) {
    rulerHtml += `<div class="ruler-tick" style="left:${s * PX_PER_SEC}px">${s}s</div>`;
  }
  ruler.innerHTML = rulerHtml;

  const lanes = {
    video: $('track-video'),
    broll: $('track-broll'),
    caption: $('track-captions'),
    audio: $('track-audio'),
  };

  Object.entries(lanes).forEach(([trackName, laneEl]) => {
    laneEl.style.width = `${widthPx}px`;
    const items = state.clips.filter((c) => c.track === trackName);
    laneEl.innerHTML = items
      .map((c) => {
        const media = state.mediaPool.find((m) => m.id === c.mediaId);
        const wave = media && media.peaks ? buildWaveformSvg(media.peaks) : '';
        return `
        <div
          class="clip-block clip-${trackName} ${state.selectedId === c.id ? 'selected' : ''}"
          style="left:${c.start * PX_PER_SEC}px; width:${Math.max(18, c.duration * PX_PER_SEC)}px"
          data-clip-id="${c.id}"
        >${wave}<span class="clip-title">${c.label}</span></div>`;
      })
      .join('');
  });

  document.querySelectorAll('.clip-block').forEach((el) => {
    el.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      const clipId = el.dataset.clipId;
      state.selectedId = clipId;
      const clip = state.clips.find((c) => c.id === clipId);
      if (!clip) return;
      const startX = e.clientX;
      const origStart = clip.start;
      let moved = false;

      const onMove = (mv) => {
        const dx = mv.clientX - startX;
        if (Math.abs(dx) > 3) {
          if (!moved) pushHistory();
          moved = true;
          clip.start = Math.max(0, Math.round((origStart + dx / PX_PER_SEC) * 10) / 10);
          el.style.left = `${clip.start * PX_PER_SEC}px`;
          drawFrame();
        }
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (moved) recomputeDuration();
        renderTimeline();
        renderInspector();
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  updatePlayhead();
}

function scrubFromEvent(e) {
  const rect = $('time-ruler').getBoundingClientRect();
  const x = Math.max(0, e.clientX - rect.left);
  state.currentTime = Math.min(state.totalDuration, x / PX_PER_SEC);
  updatePlayhead();
  drawFrame();
}

$('time-ruler').addEventListener('mousedown', (e) => {
  scrubFromEvent(e);
  const onMove = (mv) => scrubFromEvent(mv);
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
});

// --- INSPECTOR ---
function renderInspector() {
  const clip = state.clips.find((c) => c.id === state.selectedId);
  if (!clip) {
    $('inspector-empty').classList.remove('hidden');
    $('inspector-form').classList.add('hidden');
    return;
  }
  $('inspector-empty').classList.add('hidden');
  $('inspector-form').classList.remove('hidden');
  $('insp-label').value = clip.label;
  $('insp-start').value = clip.start.toFixed(1);
  $('insp-duration').value = clip.duration.toFixed(1);
  $('insp-scale').value = clip.scale || 1;
  $('insp-color').value = clip.color || '#facc15';
  $('insp-anim').value = clip.anim || 'none';
  $('insp-filter').value = clip.filter || 'none';
  $('insp-volume').value = clip.volume ?? 1;
}

['insp-label', 'insp-start', 'insp-duration', 'insp-scale', 'insp-color', 'insp-anim', 'insp-filter', 'insp-volume'].forEach((id) => {
  $(id).addEventListener('input', () => {
    const clip = state.clips.find((c) => c.id === state.selectedId);
    if (!clip) return;
    clip.label = $('insp-label').value;
    clip.start = Math.max(0, parseFloat($('insp-start').value) || 0);
    clip.duration = Math.max(0.2, parseFloat($('insp-duration').value) || 1);
    clip.scale = Math.max(1, parseFloat($('insp-scale').value) || 1);
    clip.color = $('insp-color').value;
    clip.anim = $('insp-anim').value;
    clip.filter = $('insp-filter').value;
    clip.volume = Math.max(0, Math.min(1.5, parseFloat($('insp-volume').value) || 0));
    recomputeDuration();
    renderTimeline();
    drawFrame();
  });
});

// --- EDIT ACTIONS ---
function splitAtTime(t) {
  const target = state.clips.find(
    (c) => (c.id === state.selectedId || c.track === 'video') && t > c.start + 0.2 && t < c.start + c.duration - 0.2
  );
  if (!target) return false;
  pushHistory();
  const leftDur = t - target.start;
  const rightDur = target.duration - leftDur;
  target.duration = leftDur;
  state.clips.push({
    ...target,
    id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    start: t,
    duration: rightDur,
    sourceOffset: (target.sourceOffset || 0) + leftDur,
  });
  renderTimeline();
  drawFrame();
  return true;
}

function deleteSelectedClip() {
  if (!state.selectedId) return false;
  pushHistory();
  state.clips = state.clips.filter((c) => c.id !== state.selectedId);
  state.selectedId = null;
  recomputeDuration();
  renderTimeline();
  renderInspector();
  drawFrame();
  return true;
}

function addCaptionAtPlayhead(text = 'New caption text') {
  pushHistory();
  state.clips.push({
    id: `c_${Date.now()}`,
    track: 'caption',
    start: state.currentTime,
    duration: 2.5,
    label: text,
    color: '#facc15',
    fontSize: 48,
    scale: 1,
  });
  recomputeDuration();
  renderTimeline();
  drawFrame();
}

$('btn-split').addEventListener('click', () => splitAtTime(state.currentTime));
$('btn-delete-clip').addEventListener('click', deleteSelectedClip);
$('btn-add-caption').addEventListener('click', () => addCaptionAtPlayhead());
$('btn-play').addEventListener('click', togglePlay);
$('btn-mute').addEventListener('click', toggleMute);
$('btn-undo').addEventListener('click', undo);

// --- PRESETS ---
document.querySelectorAll('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = btn.dataset.preset;
    pushHistory();
    if (p === 'hormozi') {
      state.clips.forEach((c) => {
        if (c.track === 'caption') {
          c.color = '#facc15';
          c.fontSize = 54;
          c.label = c.label.toUpperCase();
        }
      });
    } else if (p === 'minimal') {
      state.clips.forEach((c) => {
        if (c.track === 'caption') {
          c.color = '#ffffff';
          c.fontSize = 42;
        }
      });
    } else if (p === 'zoom') {
      state.clips.forEach((c) => {
        if (c.track === 'video') c.scale = 1.15;
      });
    } else if (p === 'broll') {
      state.clips.push({
        id: `c_${Date.now()}`,
        track: 'broll',
        start: state.currentTime,
        duration: 3,
        label: 'B-Roll: Product shot',
        scale: 1,
      });
    }
    renderTimeline();
    drawFrame();
  });
});

// --- RIGHT TABS ---
document.querySelectorAll('[data-rtab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-rtab]').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.rtab-body').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    $(`rtab-${btn.dataset.rtab}`).classList.add('active');
  });
});

// --- AI CHATBOT (PROXY + LOCAL FALLBACK) ---
function appendChat(text, who) {
  const div = document.createElement('div');
  div.className = `msg ${who}`;
  div.textContent = text;
  $('chat-log').appendChild(div);
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
}

// --- FOOTAGE BLUR & SHAKE ANALYZER + AI VISION ---
async function analyzeVideoFootage() {
  const videoMedia = state.mediaPool.find((m) => m.type === 'video' && m.element);
  if (!videoMedia) {
    $('analysis-summary').textContent = 'Import a video file first to analyze blur & shake.';
    return null;
  }
  const vid = videoMedia.element;
  const wasPlaying = state.playing;
  if (wasPlaying) togglePlay();

  const w = 160;
  const h = 90;
  const scanCanvas = document.createElement('canvas');
  scanCanvas.width = w;
  scanCanvas.height = h;
  const sCtx = scanCanvas.getContext('2d', { willReadFrequently: true });

  const visionCanvas = document.createElement('canvas');
  visionCanvas.width = 320;
  visionCanvas.height = 180;
  const vCtx = visionCanvas.getContext('2d');

  const step = 0.5;
  const dur = videoMedia.duration;
  const prevTime = vid.currentTime;
  const scores = [];
  const sampleFrames = [];
  let prevGray = null;

  $('analysis-summary').textContent = 'Scanning video frames for blur & shake...';
  for (let t = 0; t < dur; t += step) {
    vid.currentTime = t;
    await new Promise((r) => {
      const done = () => { vid.removeEventListener('seeked', done); r(); };
      vid.addEventListener('seeked', done);
      setTimeout(done, 250);
    });
    sCtx.drawImage(vid, 0, 0, w, h);
    const imgData = sCtx.getImageData(0, 0, w, h).data;
    const gray = new Float32Array(w * h);
    for (let i = 0; i < w * h; i += 1) {
      const idx = i * 4;
      gray[i] = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
    }

    // Edge sharpness (horizontal + vertical gradient)
    let edgeSum = 0;
    for (let y = 1; y < h - 1; y += 2) {
      for (let x = 1; x < w - 1; x += 2) {
        const p = y * w + x;
        edgeSum += Math.abs(gray[p + 1] - gray[p - 1]) + Math.abs(gray[p + w] - gray[p - w]);
      }
    }
    const sharpness = edgeSum / ((w * h) / 4);

    // Motion / shake diff
    let motion = 0;
    if (prevGray) {
      let diffSum = 0;
      for (let i = 0; i < gray.length; i += 4) {
        diffSum += Math.abs(gray[i] - prevGray[i]);
      }
      motion = diffSum / (gray.length / 4);
    }
    prevGray = gray;
    scores.push({ t, sharpness, motion });

    if (sampleFrames.length < 3 && (t === 0 || Math.abs(t - dur * 0.4) < step || Math.abs(t - dur * 0.8) < step)) {
      vCtx.drawImage(vid, 0, 0, 320, 180);
      sampleFrames.push(visionCanvas.toDataURL('image/jpeg', 0.65));
    }
  }

  vid.currentTime = prevTime;
  const avgSharp = scores.reduce((a, b) => a + b.sharpness, 0) / Math.max(1, scores.length);
  const blurrySegments = [];
  const shakySegments = [];
  scores.forEach((s) => {
    if (s.sharpness < avgSharp * 0.55) blurrySegments.push({ start: s.t, end: Math.min(dur, s.t + step) });
    if (s.motion > 28) shakySegments.push({ start: s.t, end: Math.min(dur, s.t + step) });
  });

  videoMedia.blurrySegments = blurrySegments;
  videoMedia.shakySegments = shakySegments;
  videoMedia.sampleFrames = sampleFrames;

  const summary = `Found ${blurrySegments.length} blurry & ${shakySegments.length} shaky segment(s), ${videoMedia.silentSegments?.length || 0} silent gap(s).`;
  $('analysis-summary').textContent = summary;
  $('status-msg').textContent = summary;
  drawFrame();
  return { blurrySegments, shakySegments, sampleFrames };
}

function removeSegmentsFromTrack(badSegments) {
  if (!badSegments || badSegments.length === 0) return 0;
  pushHistory();
  const sorted = [...badSegments].sort((a, b) => a.start - b.start);
  const merged = [];
  sorted.forEach((seg) => {
    const last = merged[merged.length - 1];
    if (last && seg.start <= last.end + 0.1) last.end = Math.max(last.end, seg.end);
    else merged.push({ ...seg });
  });

  const nextClips = [];
  let removedCount = 0;
  state.clips.forEach((clip) => {
    if (clip.track !== 'video') {
      nextClips.push(clip);
      return;
    }
    let cursor = clip.start;
    const clipEnd = clip.start + clip.duration;
    merged.forEach((bad) => {
      if (bad.end <= cursor || bad.start >= clipEnd) return;
      if (bad.start > cursor + 0.2) {
        const segDur = bad.start - cursor;
        nextClips.push({
          ...clip,
          id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          start: cursor,
          duration: segDur,
          sourceOffset: (clip.sourceOffset || 0) + (cursor - clip.start),
        });
      }
      removedCount += 1;
      cursor = Math.max(cursor, bad.end);
    });
    if (cursor < clipEnd - 0.2) {
      nextClips.push({
        ...clip,
        id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        start: cursor,
        duration: clipEnd - cursor,
        sourceOffset: (clip.sourceOffset || 0) + (cursor - clip.start),
      });
    }
  });

  // Ripple-compact video track so there are no empty gaps
  let videoCursor = 0;
  nextClips
    .filter((c) => c.track === 'video')
    .sort((a, b) => a.start - b.start)
    .forEach((vc) => {
      vc.start = Math.round(videoCursor * 10) / 10;
      videoCursor += vc.duration;
    });

  state.clips = nextClips;
  recomputeDuration();
  renderTimeline();
  drawFrame();
  return removedCount;
}

$('btn-analyze-footage').addEventListener('click', analyzeVideoFootage);
$('btn-clean-blur-shake').addEventListener('click', async () => {
  let vm = state.mediaPool.find((m) => m.type === 'video');
  if (!vm) { $('analysis-summary').textContent = 'Import a video first.'; return; }
  if (!vm.blurrySegments?.length && !vm.shakySegments?.length) await analyzeVideoFootage();
  const bad = [...(vm.blurrySegments || []), ...(vm.shakySegments || [])];
  const n = removeSegmentsFromTrack(bad);
  $('analysis-summary').textContent = n > 0 ? `Removed ${n} blurry/shaky segment(s).` : 'No severe blur or shake found.';
});
$('btn-clean-silence').addEventListener('click', () => {
  const vm = state.mediaPool.find((m) => m.type === 'video');
  if (!vm) { $('analysis-summary').textContent = 'Import a video first.'; return; }
  const n = removeSegmentsFromTrack(vm.silentSegments || []);
  $('analysis-summary').textContent = n > 0 ? `Removed ${n} silent gap(s).` : 'No silent gaps > 0.6s found.';
});
$('btn-anim-shake').addEventListener('click', () => {
  pushHistory();
  state.clips.forEach((c) => {
    if (c.track === 'video') c.anim = c.anim === 'shake' ? 'pulse-zoom' : 'shake';
  });
  renderTimeline();
  drawFrame();
  $('status-msg').textContent = 'Toggled Shake / Pulse Zoom animation on video.';
});

function applyAiActions(actions) {
  if (!Array.isArray(actions) || actions.length === 0) return;
  pushHistory();
  actions.forEach((act) => {
    if (act.type === 'set_aspect' && ['9:16', '16:9', '1:1'].includes(act.ratio)) {
      state.aspect = act.ratio;
      syncAspectButtons();
    } else if (act.type === 'style_captions') {
      state.clips.forEach((c) => {
        if (c.track === 'caption') {
          if (act.color) c.color = act.color;
          if (act.fontSize) c.fontSize = act.fontSize;
          if (act.uppercase) c.label = c.label.toUpperCase();
        }
      });
    } else if (act.type === 'add_caption') {
      state.clips.push({
        id: `c_${Date.now()}_${Math.random()}`,
        track: 'caption',
        start: Number(act.start) || state.currentTime,
        duration: Number(act.duration) || 2.5,
        label: act.text || 'Caption',
        color: act.color || '#facc15',
        fontSize: 48,
      });
    } else if (act.type === 'add_zoom') {
      state.clips.forEach((c) => {
        if (c.track === 'video') c.scale = Number(act.scale) || 1.15;
      });
    } else if (act.type === 'split_at') {
      splitAtTime(Number(act.time) || state.currentTime);
    } else if (act.type === 'set_speed') {
      state.playbackRate = Math.max(0.25, Math.min(3, Number(act.speed) || 1));
    } else if (act.type === 'set_animation') {
      const targetTrack = act.track || 'video';
      state.clips.forEach((c) => {
        if (c.track === targetTrack) c.anim = act.animation || 'pulse-zoom';
      });
    } else if (act.type === 'set_filter') {
      state.clips.forEach((c) => {
        if (c.track === 'video') c.filter = act.filter || 'cinematic';
      });
    } else if (act.type === 'set_volume') {
      const targetTrack = act.track || 'audio';
      const vol = Math.max(0, Math.min(1.5, Number(act.volume) ?? 0.8));
      state.clips.forEach((c) => {
        if (c.track === targetTrack) c.volume = vol;
      });
    } else if (act.type === 'trim_clip' && act.id) {
      const cl = state.clips.find((c) => c.id === act.id);
      if (cl) {
        if (act.start !== undefined) cl.start = Math.max(0, Number(act.start));
        if (act.duration !== undefined) cl.duration = Math.max(0.2, Number(act.duration));
      }
    } else if (act.type === 'delete_clip' && act.id) {
      state.clips = state.clips.filter((c) => c.id !== act.id);
    } else if (act.type === 'remove_blur_shake') {
      const vm = state.mediaPool.find((m) => m.type === 'video');
      if (vm) removeSegmentsFromTrack([...(vm.blurrySegments || []), ...(vm.shakySegments || [])]);
    } else if (act.type === 'remove_silence') {
      const vm = state.mediaPool.find((m) => m.type === 'video');
      if (vm) removeSegmentsFromTrack(vm.silentSegments || []);
    } else if (act.type === 'add_broll_card') {
      state.clips.push({
        id: `c_${Date.now()}_${Math.random()}`,
        track: 'broll',
        start: Number(act.start) || state.currentTime,
        duration: Number(act.duration) || 3,
        label: act.label || 'B-Roll clip',
      });
    }
  });
  recomputeDuration();
  renderTimeline();
  drawFrame();
}

function tryLocalCommand(prompt) {
  const lower = prompt.toLowerCase().trim();
  if (lower === 'play' || lower === 'start' || lower.includes('play video') || lower.includes('চালাও')) {
    if (!state.playing) togglePlay();
    return 'Playing timeline.';
  }
  if (lower === 'pause' || lower === 'stop' || lower.includes('থামাও')) {
    if (state.playing) togglePlay();
    return 'Paused timeline.';
  }
  if (lower === 'undo' || lower.includes('আগের') || lower.includes('বাতিল')) {
    undo();
    return 'Undid last action.';
  }
  if (lower.includes('mute') || lower.includes('মিউট')) {
    toggleMute();
    return state.muted ? 'Muted audio.' : 'Unmuted audio.';
  }
  if (lower.includes('delete') || lower.includes('remove') || lower.includes('কাটো ডিলিট') || lower.includes('মুছো')) {
    return deleteSelectedClip() ? 'Deleted selected clip.' : 'Select a clip first to delete.';
  }
  if (lower.includes('16:9') || lower.includes('youtube')) {
    applyAiActions([{ type: 'set_aspect', ratio: '16:9' }]);
    return 'Switched canvas to 16:9 YouTube format.';
  }
  if (lower.includes('9:16') || lower.includes('reel') || lower.includes('short')) {
    applyAiActions([{ type: 'set_aspect', ratio: '9:16' }]);
    return 'Switched canvas to 9:16 Reels format.';
  }
  if (lower.includes('1:1') || lower.includes('square')) {
    applyAiActions([{ type: 'set_aspect', ratio: '1:1' }]);
    return 'Switched canvas to 1:1 Square format.';
  }
  if (lower.includes('yellow') || lower.includes('হলুদ') || lower.includes('bold')) {
    applyAiActions([{ type: 'style_captions', color: '#facc15', fontSize: 54, uppercase: true }]);
    return 'Updated all captions to bold yellow.';
  }
  if (lower.includes('white') || lower.includes('সাদা')) {
    applyAiActions([{ type: 'style_captions', color: '#ffffff', fontSize: 44, uppercase: false }]);
    return 'Updated captions to clean white.';
  }
  if (lower.includes('blur') || lower.includes('shake') && (lower.includes('remove') || lower.includes('bad') || lower.includes('cut'))) {
    const vm = state.mediaPool.find((m) => m.type === 'video');
    if (!vm) return 'Import a video first to detect blur & shake.';
    const bad = [...(vm.blurrySegments || []), ...(vm.shakySegments || [])];
    if (bad.length === 0) return 'Click "Analyze Blur & Shake" first to scan your video.';
    const n = removeSegmentsFromTrack(bad);
    return `Removed ${n} blurry/shaky segment(s).`;
  }
  if (lower.includes('silence') && (lower.includes('remove') || lower.includes('cut'))) {
    const vm = state.mediaPool.find((m) => m.type === 'video');
    if (!vm) return 'Import a video first.';
    const n = removeSegmentsFromTrack(vm.silentSegments || []);
    return `Removed ${n} silent gap(s).`;
  }
  if (lower.includes('shake') && (lower.includes('add') || lower.includes('anim'))) {
    applyAiActions([{ type: 'set_animation', animation: 'shake', track: 'video' }]);
    return 'Added Camera Shake animation to video.';
  }
  if (lower.includes('pulse') || lower.includes('ken burns')) {
    const anim = lower.includes('ken burns') ? 'ken-burns' : 'pulse-zoom';
    applyAiActions([{ type: 'set_animation', animation: anim, track: 'video' }]);
    return `Applied ${anim} animation.`;
  }
  if (lower.includes('cinematic') || lower.includes('black and white') || lower.includes('vivid') || lower.includes('warm')) {
    const f = lower.includes('black and white') ? 'bw' : lower.includes('vivid') ? 'vivid' : lower.includes('warm') ? 'warm' : 'cinematic';
    applyAiActions([{ type: 'set_filter', filter: f }]);
    return `Applied ${f} color filter.`;
  }
  if (lower.includes('zoom') || lower.includes('জুম')) {
    const m = lower.match(/(\d+(\.\d+)?)\s*x/);
    const scale = m ? parseFloat(m[1]) : 1.15;
    applyAiActions([{ type: 'add_zoom', scale }]);
    return `Applied ${scale}x retention zoom.`;
  }
  if (lower.includes('b-roll') || lower.includes('broll') || lower.includes('বি-রোল')) {
    applyAiActions([{ type: 'add_broll_card', start: state.currentTime, duration: 3, label: 'B-Roll: Highlight' }]);
    return `Added B-Roll card at ${state.currentTime.toFixed(1)}s.`;
  }
  if (lower.includes('split') || lower.includes('cut') || lower.includes('স্প্লিট') || lower.includes('কাট')) {
    const m = lower.match(/(\d+(\.\d+)?)/);
    const t = m ? parseFloat(m[1]) : state.currentTime;
    const ok = splitAtTime(t);
    return ok ? `Split video at ${t.toFixed(1)}s.` : `No clip spans ${t.toFixed(1)}s to split.`;
  }
  if (lower.startsWith('caption ') || lower.startsWith('add caption ')) {
    const txt = prompt.replace(/^(add\s+)?caption\s+/i, '').trim() || 'New caption';
    addCaptionAtPlayhead(txt);
    return `Added caption "${txt}" at ${state.currentTime.toFixed(1)}s.`;
  }
  return null;
}

async function runChatCommand(prompt) {
  appendChat(prompt, 'user');
  const localReply = tryLocalCommand(prompt);
  if (localReply) {
    appendChat(localReply, 'bot');
    $('status-msg').textContent = localReply;
    return;
  }

  const proxyUrl = localStorage.getItem(PROXY_URL_KEY) || '';
  const apiKey = localStorage.getItem(PROXY_KEY_KEY) || '';
  const model = localStorage.getItem(PROXY_MODEL_KEY) || '';

  const vm = state.mediaPool.find((m) => m.type === 'video');
  const frames = vm?.sampleFrames || [];

  try {
    const resp = await fetch('/api/ai/edit-command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        timeline_summary: {
          aspect: state.aspect,
          duration: state.totalDuration,
          current_time: Number(state.currentTime.toFixed(2)),
          clips: state.clips.map((c) => ({ id: c.id, track: c.track, start: c.start, duration: c.duration, label: c.label, anim: c.anim, filter: c.filter })),
          footage_analysis: vm ? { blurry: vm.blurrySegments?.length || 0, shaky: vm.shakySegments?.length || 0, silent_gaps: vm.silentSegments?.length || 0 } : null,
        },
        frames,
        proxy_url: proxyUrl || null,
        api_key: apiKey || null,
        model: model || null,
      }),
    });
    if (resp.ok) {
      const data = await resp.json();
      applyAiActions(data.actions || []);
      const reply = data.reply || 'Updated timeline.';
      appendChat(reply, 'bot');
      $('status-msg').textContent = reply;
      return;
    }
    const errData = await resp.json().catch(() => ({}));
    appendChat(errData.detail || 'AI Proxy could not process that command.', 'bot');
  } catch {
    appendChat('Network error reaching AI Proxy.', 'bot');
  }
}

$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const val = $('chat-input').value.trim();
  if (!val) return;
  $('chat-input').value = '';
  runChatCommand(val);
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => runChatCommand(chip.dataset.cmd));
});

// --- FCPXML EXPORT (DAVINCI RESOLVE / PREMIERE PRO) ---
$('btn-export-xml').addEventListener('click', () => {
  const [w, h] = getCanvasResolution(true);
  const clipsXml = state.clips
    .filter((c) => c.track === 'video')
    .map(
      (c, i) =>
        `<asset-clip name="${c.label}" offset="${Math.round(c.start * 30)}/30s" duration="${Math.round(c.duration * 30)}/30s" start="${Math.round((c.sourceOffset || 0) * 30)}/30s" ref="r${i + 2}"/>`
    )
    .join('\n          ');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9">
  <resources>
    <format id="r1" width="${w}" height="${h}" frameDuration="1/30s"/>
  </resources>
  <library>
    <event name="SyncCut Export">
      <project name="SyncCut Timeline">
        <sequence format="r1">
          <spine>
          ${clipsXml}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>`;

  const blob = new Blob([xml], { type: 'application/xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'synccut-timeline.fcpxml';
  a.click();
  $('status-msg').textContent = 'Exported DaVinci / Premiere .fcpxml';
});

// --- CLIENT-SIDE 1080p EXPORT (ZERO WATERMARK) ---
$('btn-export-1080').addEventListener('click', async () => {
  if (state.clips.length === 0) {
    $('status-msg').textContent = 'Load sample or import a video before exporting.';
    return;
  }
  const [w, h] = getCanvasResolution(true);
  const offscreen = document.createElement('canvas');
  offscreen.width = w;
  offscreen.height = h;
  const offCtx = offscreen.getContext('2d');

  const stream = offscreen.captureStream(30);
  const mimeType = MediaRecorder.isTypeSupported('video/mp4;codecs=avc1')
    ? 'video/mp4;codecs=avc1'
    : 'video/webm;codecs=vp9';
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  $('render-overlay').classList.remove('hidden');
  const prevTime = state.currentTime;
  const wasPlaying = state.playing;
  if (wasPlaying) togglePlay();

  recorder.start();
  const totalFrames = Math.ceil(state.totalDuration * 30);
  for (let f = 0; f < totalFrames; f += 1) {
    state.currentTime = f / 30;
    drawFrame(offCtx, w, h);
    $('render-progress-bar').style.width = `${Math.round(((f + 1) / totalFrames) * 100)}%`;
    await new Promise((r) => setTimeout(r, 1000 / 30));
  }
  recorder.stop();
  await new Promise((r) => (recorder.onstop = r));

  state.currentTime = prevTime;
  drawFrame();
  $('render-overlay').classList.add('hidden');

  const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
  const blob = new Blob(chunks, { type: mimeType });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `synccut-1080p.${ext}`;
  a.click();
  $('status-msg').textContent = `Exported 1080p (${w}x${h}) locally with zero watermark.`;
});

// --- SAMPLE PROJECT ---
$('btn-sample').addEventListener('click', () => {
  pushHistory();
  state.clips = [
    { id: 'v1', track: 'video', start: 0, duration: 12, label: 'Main Talking Head (Sample)', scale: 1, sourceOffset: 0 },
    { id: 'b1', track: 'broll', start: 4, duration: 3, label: 'B-Roll: Product Demo', scale: 1 },
    { id: 't1', track: 'caption', start: 0.2, duration: 3.4, label: 'MOST CREATORS LOSE', color: '#facc15', fontSize: 52 },
    { id: 't2', track: 'caption', start: 3.8, duration: 3.5, label: '60% IN 3 SECONDS', color: '#ffffff', fontSize: 52 },
    { id: 't3', track: 'caption', start: 7.5, duration: 4.0, label: 'FIX YOUR HOOK NOW', color: '#14b8a6', fontSize: 52 },
    { id: 'a1', track: 'audio', start: 0, duration: 12, label: 'Upbeat Synth Beat.mp3', scale: 1 },
  ];
  state.currentTime = 0;
  recomputeDuration();
  renderTimeline();
  drawFrame();
  $('status-msg').textContent = 'Sample project loaded. Press Play or try AI Assistant.';
});

// --- PROXY MODAL ---
$('btn-proxy').addEventListener('click', () => {
  $('cfg-proxy-url').value = localStorage.getItem(PROXY_URL_KEY) || '';
  $('cfg-proxy-key').value = localStorage.getItem(PROXY_KEY_KEY) || '';
  $('cfg-proxy-model').value = localStorage.getItem(PROXY_MODEL_KEY) || 'gpt-4o-mini';
  $('proxy-modal').classList.remove('hidden');
});
$('btn-close-proxy').addEventListener('click', () => $('proxy-modal').classList.add('hidden'));
$('btn-save-proxy').addEventListener('click', () => {
  localStorage.setItem(PROXY_URL_KEY, $('cfg-proxy-url').value.trim());
  localStorage.setItem(PROXY_KEY_KEY, $('cfg-proxy-key').value.trim());
  localStorage.setItem(PROXY_MODEL_KEY, $('cfg-proxy-model').value.trim() || 'gpt-4o-mini');
  $('proxy-modal').classList.add('hidden');
  $('status-msg').textContent = 'AI Proxy settings saved locally.';
});
$('btn-clear-proxy').addEventListener('click', () => {
  localStorage.removeItem(PROXY_URL_KEY);
  localStorage.removeItem(PROXY_KEY_KEY);
  localStorage.removeItem(PROXY_MODEL_KEY);
  $('proxy-modal').classList.add('hidden');
});

// --- VOICE-TO-EDIT (WEB SPEECH API) ---
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let isListening = false;

function setVoiceUi(active, text = 'Listening... speak your edit command') {
  isListening = active;
  $('btn-voice').classList.toggle('listening', active);
  $('btn-chat-voice').classList.toggle('listening', active);
  $('btn-voice').textContent = active ? 'Stop Mic (V)' : 'Voice Edit (V)';
  $('voice-banner').classList.toggle('hidden', !active);
  $('voice-transcript').textContent = text;
}

function toggleVoiceEdit() {
  if (!SpeechRecognition) {
    appendChat('Voice-to-Edit requires Chrome, Edge, or Brave browser.', 'bot');
    return;
  }
  if (isListening && recognition) {
    recognition.stop();
    setVoiceUi(false);
    return;
  }
  recognition = new SpeechRecognition();
  recognition.lang = $('voice-lang').value || 'en-US';
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const res = event.results[i];
      const txt = res[0].transcript.trim();
      if (res.isFinal && txt) {
        $('voice-transcript').textContent = `Executed: "${txt}"`;
        runChatCommand(txt);
      } else {
        interim += `${txt} `;
      }
    }
    if (interim.trim()) {
      $('voice-transcript').textContent = `Hearing: "${interim.trim()}"`;
    }
  };

  recognition.onerror = (e) => {
    setVoiceUi(false);
    $('status-msg').textContent = `Voice error: ${e.error}`;
  };

  recognition.onend = () => {
    if (isListening) setVoiceUi(false);
  };

  recognition.start();
  setVoiceUi(true);
}

$('btn-voice').addEventListener('click', toggleVoiceEdit);
$('btn-chat-voice').addEventListener('click', toggleVoiceEdit);

// --- KEYBOARD SHORTCUTS ---
$('btn-shortcuts').addEventListener('click', () => $('shortcuts-modal').classList.remove('hidden'));
$('btn-close-shortcuts').addEventListener('click', () => $('shortcuts-modal').classList.add('hidden'));

document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    if (e.key === 'Escape') e.target.blur();
    return;
  }

  const key = e.key.toLowerCase();
  if (e.code === 'Space' || key === 'k') {
    e.preventDefault();
    togglePlay();
  } else if (key === 'j' || e.key === 'ArrowLeft') {
    e.preventDefault();
    seekBy(e.shiftKey ? -5 : -1);
  } else if (key === 'l' || e.key === 'ArrowRight') {
    e.preventDefault();
    seekBy(e.shiftKey ? 5 : 1);
  } else if ((e.ctrlKey || e.metaKey) && key === 'b') {
    e.preventDefault();
    splitAtTime(state.currentTime);
  } else if (!e.ctrlKey && !e.metaKey && (key === 's' || key === 'c')) {
    e.preventDefault();
    splitAtTime(state.currentTime);
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteSelectedClip();
  } else if ((e.ctrlKey || e.metaKey) && key === 'z') {
    e.preventDefault();
    undo();
  } else if (key === 't') {
    e.preventDefault();
    addCaptionAtPlayhead();
  } else if (key === 'v') {
    e.preventDefault();
    toggleVoiceEdit();
  } else if (key === 'm') {
    e.preventDefault();
    toggleMute();
  } else if (e.key === '?') {
    e.preventDefault();
    $('shortcuts-modal').classList.toggle('hidden');
  } else if (e.key === 'Escape') {
    $('shortcuts-modal').classList.add('hidden');
    $('proxy-modal').classList.add('hidden');
  }
});

// Init
syncAspectButtons();
renderTimeline();
drawFrame();

const PX_PER_SEC = 56;
const PROXY_URL_KEY = 'synccut_proxy_url';
const PROXY_KEY_KEY = 'synccut_proxy_key';
const PROXY_MODEL_KEY = 'synccut_proxy_model';

const state = {
  aspect: '9:16',
  currentTime: 0,
  totalDuration: 12,
  playing: false,
  rafId: null,
  lastTick: 0,
  selectedId: null,
  history: [],
  mediaPool: [], // { id, name, type, url, element, duration }
  clips: [], // { id, track: 'video'|'broll'|'caption'|'audio', start, duration, label, mediaId?, scale, color, fontSize, sourceOffset }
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
      state.mediaPool.push({ id, name: file.name, type: 'video', url, element: vid, duration: dur });
      addClipFromMedia(id, 'video', dur, file.name);
      renderMediaBin();
    };
  } else if (isAudio) {
    const aud = document.createElement('audio');
    aud.src = url;
    aud.onloadedmetadata = () => {
      const dur = Math.max(1, Math.min(aud.duration || 10, 180));
      state.mediaPool.push({ id, name: file.name, type: 'audio', url, element: aud, duration: dur });
      addClipFromMedia(id, 'audio', dur, file.name);
      renderMediaBin();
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
  });
  recomputeDuration();
  renderTimeline();
  drawFrame();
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

// --- CANVAS RENDERING ---
function drawFrame(targetCtx = ctx, targetW = canvas.width, targetH = canvas.height) {
  const t = state.currentTime;
  targetCtx.fillStyle = '#090b0f';
  targetCtx.fillRect(0, 0, targetW, targetH);

  // Active video clip
  const vClip = state.clips.find((c) => c.track === 'video' && t >= c.start && t < c.start + c.duration);
  if (vClip) {
    const media = state.mediaPool.find((m) => m.id === vClip.mediaId);
    const scale = vClip.scale || 1;
    if (media && media.element && media.element.readyState >= 2) {
      const vid = media.element;
      const desiredTime = vClip.sourceOffset + (t - vClip.start);
      if (Math.abs(vid.currentTime - desiredTime) > 0.15) {
        vid.currentTime = desiredTime;
      }
      drawCoverImage(targetCtx, vid, targetW, targetH, scale);
    } else {
      // Synthetic sample clip backdrop
      const grad = targetCtx.createLinearGradient(0, 0, targetW, targetH);
      grad.addColorStop(0, '#0f172a');
      grad.addColorStop(1, '#115e59');
      targetCtx.fillStyle = grad;
      targetCtx.save();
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
      targetCtx.restore();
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
  $('btn-play').textContent = state.playing ? 'Pause' : 'Play';
  if (state.playing) {
    state.lastTick = performance.now();
    syncMediaPlayback(true);
    state.rafId = requestAnimationFrame(tick);
  } else {
    syncMediaPlayback(false);
    cancelAnimationFrame(state.rafId);
  }
}

function syncMediaPlayback(shouldPlay) {
  state.mediaPool.forEach((m) => {
    if (m.type === 'video' || m.type === 'audio') {
      if (shouldPlay) m.element.play().catch(() => {});
      else m.element.pause();
    }
  });
}

function tick(now) {
  if (!state.playing) return;
  const dt = (now - state.lastTick) / 1000;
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
      .map(
        (c) => `
        <div
          class="clip-block clip-${trackName} ${state.selectedId === c.id ? 'selected' : ''}"
          style="left:${c.start * PX_PER_SEC}px; width:${Math.max(18, c.duration * PX_PER_SEC)}px"
          data-clip-id="${c.id}"
        >${c.label}</div>`
      )
      .join('');
  });

  document.querySelectorAll('.clip-block').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      state.selectedId = el.dataset.clipId;
      renderTimeline();
      renderInspector();
    });
  });

  updatePlayhead();
}

$('time-ruler').addEventListener('click', (e) => {
  const rect = $('time-ruler').getBoundingClientRect();
  const x = Math.max(0, e.clientX - rect.left);
  state.currentTime = Math.min(state.totalDuration, x / PX_PER_SEC);
  updatePlayhead();
  drawFrame();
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
}

['insp-label', 'insp-start', 'insp-duration', 'insp-scale', 'insp-color'].forEach((id) => {
  $(id).addEventListener('input', () => {
    const clip = state.clips.find((c) => c.id === state.selectedId);
    if (!clip) return;
    clip.label = $('insp-label').value;
    clip.start = Math.max(0, parseFloat($('insp-start').value) || 0);
    clip.duration = Math.max(0.2, parseFloat($('insp-duration').value) || 1);
    clip.scale = Math.max(1, parseFloat($('insp-scale').value) || 1);
    clip.color = $('insp-color').value;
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

$('btn-split').addEventListener('click', () => splitAtTime(state.currentTime));
$('btn-delete-clip').addEventListener('click', () => {
  if (!state.selectedId) return;
  pushHistory();
  state.clips = state.clips.filter((c) => c.id !== state.selectedId);
  state.selectedId = null;
  renderTimeline();
  renderInspector();
  drawFrame();
});

$('btn-add-caption').addEventListener('click', () => {
  pushHistory();
  state.clips.push({
    id: `c_${Date.now()}`,
    track: 'caption',
    start: state.currentTime,
    duration: 2.5,
    label: 'New caption text',
    color: '#facc15',
    fontSize: 48,
    scale: 1,
  });
  recomputeDuration();
  renderTimeline();
  drawFrame();
});

$('btn-play').addEventListener('click', togglePlay);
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
  const lower = prompt.toLowerCase();
  if (lower.includes('16:9')) {
    applyAiActions([{ type: 'set_aspect', ratio: '16:9' }]);
    return 'Switched canvas to 16:9 YouTube format.';
  }
  if (lower.includes('9:16')) {
    applyAiActions([{ type: 'set_aspect', ratio: '9:16' }]);
    return 'Switched canvas to 9:16 Reels format.';
  }
  if (lower.includes('yellow') || lower.includes('bold')) {
    applyAiActions([{ type: 'style_captions', color: '#facc15', fontSize: 54, uppercase: true }]);
    return 'Updated all captions to bold yellow.';
  }
  if (lower.includes('zoom')) {
    applyAiActions([{ type: 'add_zoom', scale: 1.15 }]);
    return 'Applied 1.15x retention zoom to video track.';
  }
  if (lower.includes('split')) {
    const m = lower.match(/(\d+(\.\d+)?)/);
    const t = m ? parseFloat(m[1]) : state.currentTime;
    const ok = splitAtTime(t);
    return ok ? `Split video at ${t}s.` : `No clip spans ${t}s to split.`;
  }
  return null;
}

async function runChatCommand(prompt) {
  appendChat(prompt, 'user');
  const proxyUrl = localStorage.getItem(PROXY_URL_KEY) || '';
  const apiKey = localStorage.getItem(PROXY_KEY_KEY) || '';
  const model = localStorage.getItem(PROXY_MODEL_KEY) || 'gpt-4o-mini';

  try {
    const resp = await fetch('/api/ai/edit-command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        timeline_summary: {
          aspect: state.aspect,
          duration: state.totalDuration,
          clip_count: state.clips.length,
        },
        proxy_url: proxyUrl || null,
        api_key: apiKey || null,
        model: model || null,
      }),
    });
    if (resp.ok) {
      const data = await resp.json();
      applyAiActions(data.actions || []);
      appendChat(data.reply || 'Updated timeline.', 'bot');
      return;
    }
  } catch {}

  const localReply = tryLocalCommand(prompt);
  if (localReply) {
    appendChat(localReply, 'bot');
  } else {
    appendChat('Connect your AI Proxy URL and Key (top right) for natural language edits.', 'bot');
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

// Init
syncAspectButtons();
renderTimeline();
drawFrame();

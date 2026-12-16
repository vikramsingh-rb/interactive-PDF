// Custom video player: play/pause, seekable progress bar, speed (1x / 1.2x / 1.5x / 2x),
// fullscreen enter/exit, and a circular countdown dial (top-left) showing seconds remaining.
const ICONS = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/></svg>',
  enter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  exit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>',
};
const SPEEDS = [1, 1.2, 1.5, 2];
const R = 20, CIRC = 2 * Math.PI * R;
const players = new Set();

export function pauseAll(except) { players.forEach((p) => p !== except && p.pause()); }

export function createPlayer(host, src, mime) {
  host.innerHTML = `
    <div class="vp paused">
      <video playsinline preload="metadata"><source src="${src}#t=0.001" type="${mime}"></video>
      <div class="vp-dial" title="Time remaining">
        <svg viewBox="0 0 48 48"><circle class="track" cx="24" cy="24" r="${R}"/>
          <circle class="ring" cx="24" cy="24" r="${R}" stroke-dasharray="${CIRC}" stroke-dashoffset="${CIRC}"/></svg>
        <span class="vp-count">–</span>
      </div>
      <button class="vp-big" aria-label="Play">${ICONS.play}</button>
      <div class="vp-bar">
        <button class="vp-btn vp-play" aria-label="Play">${ICONS.play}</button>
        <div class="vp-progress" role="slider" aria-label="Seek" tabindex="0"><div class="vp-buffer"></div><div class="vp-fill"></div><div class="vp-knob"></div></div>
        <div class="vp-speed-wrap">
          <button class="vp-btn vp-speed" aria-label="Playback speed">1x</button>
          <div class="vp-menu">${SPEEDS.map((s) => `<button data-s="${s}" class="${s === 1 ? 'on' : ''}">${s}x</button>`).join('')}</div>
        </div>
        <button class="vp-btn vp-fs" aria-label="Full screen">${ICONS.enter}</button>
      </div>
    </div>`;
  const root = host.firstElementChild;
  const $ = (s) => root.querySelector(s);
  const video = $('video'), ring = $('.ring'), count = $('.vp-count');
  const playBtn = $('.vp-play'), bigBtn = $('.vp-big'), fsBtn = $('.vp-fs'), speedBtn = $('.vp-speed');
  const bar = $('.vp-progress'), fill = $('.vp-fill'), knob = $('.vp-knob'), buffer = $('.vp-buffer');
  let raf = 0, hideTimer = 0;

  const api = {
    root, video,
    play() { pauseAll(api); video.play(); },
    pause() { video.pause(); },
    toggle() { video.paused || video.ended ? api.play() : api.pause(); },
    destroy() { api.pause(); players.delete(api); cancelAnimationFrame(raf); host.innerHTML = ''; },
  };
  players.add(api);

  function update() {
    const d = video.duration || 0, t = video.currentTime || 0;
    const p = d ? t / d : 0;
    fill.style.width = knob.style.left = `${p * 100}%`;
    ring.style.strokeDashoffset = CIRC * (1 - p); // fills clockwise from 12 o'clock
    count.textContent = d ? Math.max(0, Math.ceil(d - t - 0.001)) : '–';
    if (video.buffered.length && d) buffer.style.width = `${(video.buffered.end(video.buffered.length - 1) / d) * 100}%`;
  }
  function loop() { update(); if (!video.paused) raf = requestAnimationFrame(loop); }
  function setPlaying(on) {
    root.classList.toggle('paused', !on);
    playBtn.innerHTML = on ? ICONS.pause : ICONS.play;
    playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
    if (on) { cancelAnimationFrame(raf); loop(); poke(); }
  }
  function poke() { // show controls, hide again after 2.5s of no activity while playing
    root.classList.add('active');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => !video.paused && root.classList.remove('active'), 2500);
  }

  video.addEventListener('loadedmetadata', update);
  video.addEventListener('timeupdate', update);
  video.addEventListener('progress', update);
  video.addEventListener('play', () => setPlaying(true));
  video.addEventListener('pause', () => { setPlaying(false); update(); });
  video.addEventListener('ended', () => { setPlaying(false); update(); });

  video.addEventListener('click', api.toggle);
  bigBtn.addEventListener('click', (e) => { e.stopPropagation(); api.play(); });
  playBtn.addEventListener('click', (e) => { e.stopPropagation(); api.toggle(); });
  root.addEventListener('pointermove', poke);
  root.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); api.toggle(); }
    if (e.key === 'ArrowRight') video.currentTime += 5;
    if (e.key === 'ArrowLeft') video.currentTime -= 5;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); update(); }
  });

  // Seek by clicking or dragging the progress bar
  const seek = (e) => {
    const r = bar.getBoundingClientRect();
    const p = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    if (video.duration) { video.currentTime = p * video.duration; update(); }
  };
  bar.addEventListener('pointerdown', (e) => {
    e.stopPropagation(); bar.setPointerCapture(e.pointerId); seek(e);
    const move = (ev) => seek(ev);
    const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); };
    bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up);
  });

  // Speed menu
  speedBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (root.clientHeight >= 180) return root.classList.toggle('menu-open');
    // Too small for a menu: cycle through the speeds instead
    const next = SPEEDS[(SPEEDS.indexOf(video.playbackRate) + 1) % SPEEDS.length];
    root.querySelector(`.vp-menu button[data-s="${next}"]`).click();
  });
  $('.vp-menu').addEventListener('click', (e) => {
    const s = e.target.dataset.s;
    if (!s) return;
    e.stopPropagation();
    video.playbackRate = +s;
    speedBtn.textContent = `${s}x`;
    root.querySelectorAll('.vp-menu button').forEach((b) => b.classList.toggle('on', b === e.target));
    root.classList.remove('menu-open');
  });
  document.addEventListener('click', () => root.classList.remove('menu-open'));

  // Fullscreen (iPhone Safari only supports native video fullscreen)
  const isFs = () => (document.fullscreenElement || document.webkitFullscreenElement) === root;
  fsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isFs()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (root.requestFullscreen) root.requestFullscreen();
    else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  });
  const onFs = () => {
    const on = isFs();
    root.classList.toggle('fs', on);
    fsBtn.innerHTML = on ? ICONS.exit : ICONS.enter;
    fsBtn.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
  };
  document.addEventListener('fullscreenchange', onFs);
  document.addEventListener('webkitfullscreenchange', onFs);

  root.tabIndex = 0;
  return api;
}

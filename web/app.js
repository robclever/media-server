'use strict';
/**
 * Shared browser controller for profiles, authentication, movies, covers,
 * playback progress, storage reporting, and reusable dialogs.
 *
 * This file loads before photos.js. The photo controller intentionally reuses
 * `$`, `api`, `show`, `askName`, `askDescription`, `askDelete`, and
 * `leaveParents` from this script.
 */
// Clear the entrance class after the first profile reveal or when leaving home.
const finishIntro = () => document.body.classList.remove('desktop-launch');
setTimeout(finishIntro, 1600);
document.addEventListener('keydown', finishIntro, { once: true });
document.addEventListener('pointerdown', finishIntro, { once: true });
let parent = false;
let collection = [];
let selectedLetter = 'All';
let currentFolder = null;
const titleOrder = new Intl.Collator('en', {sensitivity: 'base', numeric: true});
/** Groups accented Latin initials with their base letter; other initials use #. */
function movieLetter(title) {
  const initial = title.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').charAt(0).toUpperCase();
  return /^[A-Z]$/.test(initial) ? initial : '#';
}
for (const letter of ['All', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#']) {
  const button = document.createElement('button');
  button.textContent = letter; button.type = 'button';
  button.setAttribute('aria-controls', 'movies');
  button.setAttribute('aria-pressed', String(letter === selectedLetter));
  if (letter === '#') button.setAttribute('aria-label', 'Numbers and other titles');
  button.onclick = () => { selectedLetter = letter; render(); };
  button.onfocus = () => button.scrollIntoView({block: 'nearest', inline: 'nearest'});
  $('movie-alphabet').append(button);
}
let returnFocus;
let currentMovie = null;
let lastSavedAt = 0;
let desktopMovieReady = false, desktopSaveAllowed = false;
let desktopSaveQueue = Promise.resolve();
/** Announces an operation failure in the page-level live region. */
function report(error) { $('status').textContent = error.message; }
/** Shows one primary screen, hides the others, and clears stale status text. */
function show(id) { if (id !== 'profiles') finishIntro(); for (const section of ['profiles','login','library','albums','album-detail','player']) $(section).hidden = section !== id; document.body.classList.toggle('cinema-active', id === 'player'); $('status').textContent = ''; }
let editResolution;
/** Opens the reusable single-line editor and resolves with text or null. */
function askName(heading, value) {
  return new Promise(resolve => {
    editResolution = resolve; $('edit-heading').textContent = heading; $('edit-name').value = value;
    $('edit-dialog').showModal(); $('edit-name').select();
  });
}
/** Closes and resolves the active name editor. */
function finishEdit(value) {
  const resolve = editResolution; editResolution = null; $('edit-dialog').close(); resolve?.(value);
}
$('edit-form').onsubmit = event => { event.preventDefault(); finishEdit($('edit-name').value); };
$('cancel-edit').onclick = () => finishEdit(null);
$('edit-dialog').addEventListener('cancel', event => { event.preventDefault(); finishEdit(null); });
$('cancel-rating').onclick = () => $('rating-dialog').close();
function askMovieRating(movie) {
  const dialog = $('rating-dialog');
  const label = $('rating-label');
  const stars = $('rating-stars');
  label.value = movie.rating || '';
  stars.value = String(movie.stars || 0);
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'save' ? {rating: label.value.trim(), stars: Number(stars.value)} : null);
    }, {once: true});
    dialog.showModal();
    label.select();
  });
}

let descriptionResolution;
/** Opens the reusable multiline album-description editor. */
function askDescription(heading, value) {
  return new Promise(resolve => {
    descriptionResolution = resolve; $('description-heading').textContent = heading; $('description-text').value = value || '';
    $('description-dialog').showModal(); $('description-text').focus();
  });
}
/** Closes and resolves the active description editor. */
function finishDescription(value) {
  const resolve = descriptionResolution; descriptionResolution = null; $('description-dialog').close(); resolve?.(value);
}
$('description-form').onsubmit = event => { event.preventDefault(); finishDescription($('description-text').value); };
$('cancel-description').onclick = () => finishDescription(null);
$('description-dialog').addEventListener('cancel', event => { event.preventDefault(); finishDescription(null); });
let confirmResolution;
/** Opens the destructive-action confirmation dialog. */
function askDelete(message) {
  return new Promise(resolve => {
    confirmResolution = resolve; $('confirm-message').textContent = message;
    $('confirm-dialog').showModal(); $('cancel-confirm').focus();
  });
}
/** Closes and resolves the active deletion confirmation. */
function finishConfirm(value) {
  const resolve = confirmResolution; confirmResolution = null; $('confirm-dialog').close(); resolve?.(value);
}
$('cancel-confirm').onclick = () => finishConfirm(false);
$('accept-confirm').onclick = () => finishConfirm(true);
$('confirm-dialog').addEventListener('cancel', event => { event.preventDefault(); finishConfirm(false); });
/** Formats a nonnegative byte count for the storage meter. */
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unavailable';
  const units = ['B','KiB','MiB','GiB','TiB']; let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return `${bytes.toFixed(unit < 2 ? 0 : 1)} ${units[unit]}`;
}
/** Loads managed-file sizes and whole-filesystem capacity without blocking the home screen. */
async function loadStorage() {
  try {
    const storage = await api('/api/storage');
    const used = storage.total - storage.available;
    const percent = storage.total ? Math.round(used / storage.total * 100) : 0;
    const heading = document.createElement('strong'); heading.textContent = `Custom Plex files · ${formatBytes(storage.managed)}`;
    const managed = document.createElement('p'); managed.textContent = storage.locations.map(location => `${location.name}: ${formatBytes(location.bytes)}`).join(' · ');
    const meter = document.createElement('progress'); meter.max = storage.total || 1; meter.value = used; meter.setAttribute('aria-label', 'Configured storage devices used by all files');
    const capacity = document.createElement('p'); capacity.textContent = `Configured devices · ${percent}% full · ${formatBytes(storage.available)} available`;
    const details = document.createElement('small'); details.textContent = `Device usage includes files outside Custom Plex. ${storage.volumes.map(volume => `${volume.name}: ${formatBytes(volume.available)} free of ${formatBytes(volume.total)}`).join(' · ')}`;
    $('storage').replaceChildren(heading, managed, meter, capacity, details);
  } catch (_) { $('storage').replaceChildren(Object.assign(document.createElement('p'), {textContent:'Storage usage is unavailable.'})); }
}
/** Loads the movie list for the selected profile and opens the library screen. */
async function load() {
  collection = await api('/api/movies');
  $('profile-label').textContent = parent ? 'PARENTS · THE FULL COLLECTION' : 'BABY · LITTLE FAVORITES';
  $('scan').hidden = !parent;
  $('forget-device').hidden = !parent;
  show('library'); render(); $('search').focus();
}
let folderMovie;
$('cancel-movie-folder').onclick = () => $('movie-folder-dialog').close();
$('movie-folder-form').onsubmit = async event => {
  event.preventDefault();
  const movie = folderMovie;
  const name = $('movie-folder-input').value.trim();
  const save = event.submitter;
  save.disabled = true;
  try {
    await api(`/api/movies/${movie.id}/folder`, {name});
    if (name !== movie.folder) {
      // Read the server's cover state, including artwork restored with a folder name.
      collection = await api('/api/movies');
    }
    if (currentFolder && !collection.some(entry => entry.folder === currentFolder)) currentFolder = null;
    $('movie-folder-dialog').close();
    render();
    $('status').textContent = name ? `Moved ${movie.title} to ${name}.` : `Moved ${movie.title} to the movie shelf.`;
  } catch (error) {
    $('movie-folder-dialog').close();
    report(error);
  } finally {
    save.disabled = false;
  }
};
function openMovieFolder(name) {
  currentFolder = name;
  selectedLetter = 'All';
  $('search').value = '';
  render();
  if (name) $('leave-movie-folder').focus();
  else $('search').focus();
}
$('leave-movie-folder').onclick = () => openMovieFolder(null);

async function saveCover(url, file) {
  if (file && file.size > 8 * 1024 * 1024) throw new Error('Choose an image no larger than 8 MiB.');
  const result = await fetch(url, {
    method: file ? 'POST' : 'DELETE', headers: {'X-Requested-With': 'custom-plex', ...(file ? {'Content-Type': file.type || 'application/octet-stream'} : {})},
    body: file || undefined
  });
  if (!result.ok) {
    if (result.status === 415) throw new Error('Use a valid JPEG, PNG, or WebP image, at most 8192 pixels per side.');
    if (result.status === 413) throw new Error('Choose an image smaller than 8 MiB.');
    throw new Error(`Could not change the image (${result.status}). Refresh the library and try again.`);
  }
}

function folderArtwork(card, button, name, entries) {
  const url = `/api/movie-folders/cover?${new URLSearchParams({name})}`;
  const cover = document.createElement('span');
  cover.className = 'cover';
  cover.setAttribute('aria-hidden', 'true');
  button.prepend(cover);
  function refresh(hasCover) {
    cover.textContent = '📁';
    if (!hasCover) return;
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.onerror = () => { cover.textContent = '📁'; };
    image.src = `${url}&v=${Date.now()}`;
    cover.replaceChildren(image);
  }
  refresh(entries[0].folder_has_cover);
  if (!parent) return;

  const actions = document.createElement('div');
  actions.className = 'icon-actions compact movie-actions';
  const choose = document.createElement('button');
  choose.className = 'icon-button'; choose.textContent = '▧';
  choose.dataset.tooltip = 'Add or change folder image';
  choose.setAttribute('aria-label', `Add or change folder image for ${name}`);
  const remove = document.createElement('button');
  remove.className = 'icon-button'; remove.textContent = '×';
  remove.dataset.tooltip = 'Remove folder image';
  remove.setAttribute('aria-label', `Remove folder image for ${name}`);
  remove.hidden = !entries[0].folder_has_cover;
  const picker = document.createElement('input');
  picker.type = 'file'; picker.accept = 'image/jpeg,image/png,image/webp'; picker.hidden = true;
  async function change(file) {
    choose.disabled = remove.disabled = true;
    try {
      await saveCover(url, file);
      for (const entry of entries) entry.folder_has_cover = Boolean(file);
      refresh(Boolean(file));
      remove.hidden = !file;
      $('status').textContent = file ? `Image saved for ${name}.` : `Image removed from ${name}.`;
    } catch (error) { report(error); }
    finally { choose.disabled = remove.disabled = false; picker.value = ''; }
    if (remove.hidden) choose.focus();
  }
  choose.onclick = () => picker.click();
  picker.onchange = () => { if (picker.files[0]) change(picker.files[0]); };
  remove.onclick = () => change(null);
  actions.append(choose, remove, picker);
  card.append(actions);
}

/** Rebuilds filtered movie and folder cards and binds their profile-dependent actions. */
function render() {
  const query = $('search').value.trim().toLowerCase();
  const matchesLetter = title => selectedLetter === 'All' || movieLetter(title) === selectedLetter;
  const folders = new Map();
  const movies = [];
  for (const movie of collection) {
    if (!currentFolder && movie.folder) {
      if (!folders.has(movie.folder)) folders.set(movie.folder, []);
      folders.get(movie.folder).push(movie);
    } else if ((movie.folder || null) === currentFolder && matchesLetter(movie.title) &&
               movie.title.toLowerCase().includes(query)) {
      movies.push(movie);
    }
  }
  movies.sort((a, b) => titleOrder.compare(a.title.trim(), b.title.trim()));
  const visibleFolders = [...folders].filter(([name, entries]) =>
    matchesLetter(name) && (name.toLowerCase().includes(query) ||
      entries.some(movie => movie.title.toLowerCase().includes(query)))
  ).sort(([a], [b]) => titleOrder.compare(a, b));
  $('leave-movie-folder').hidden = !currentFolder;
  $('movie-folder-name').hidden = !currentFolder;
  $('movie-folder-name').textContent = currentFolder || '';
  for (const button of $('movie-alphabet').children) {
    button.setAttribute('aria-pressed', String(button.textContent === selectedLetter));
  }
  const folderCount = visibleFolders.length ? ` · ${visibleFolders.length} ${visibleFolders.length === 1 ? 'folder' : 'folders'}` : '';
  $('movie-count').textContent = `${movies.length} ${movies.length === 1 ? 'movie' : 'movies'}${folderCount} · ${selectedLetter === 'All' ? 'All titles · A–Z' : selectedLetter === '#' ? 'Numbers & other titles' : `Starting with ${selectedLetter}`}`;
  $('movies').replaceChildren(); $('empty').hidden = movies.length > 0 || visibleFolders.length > 0;
  $('empty').textContent = query || selectedLetter !== 'All' ? 'No movies match these filters. Choose All or clear your search.' : parent ? 'Add video files to your media folder, then scan the library.' : 'Your little movie shelf is waiting. Ask a parent to approve some favorites.';
  for (const [name, entries] of visibleFolders) {
    const card = document.createElement('article'); card.className = 'movie-folder';
    const button = document.createElement('button'); button.className = 'open-movie-folder';
    const title = document.createElement('strong'); title.textContent = name;
    const count = document.createElement('span'); count.textContent = `${entries.length} ${entries.length === 1 ? 'title' : 'titles'}`;
    button.append(title, count);
    button.onclick = () => openMovieFolder(name);
    card.append(button); folderArtwork(card, button, name, entries); $('movies').append(card);
  }
  for (const movie of movies) {
    const card = document.createElement('article'); card.className = 'movie';
    const play = document.createElement('button'); play.className = 'play'; play.dataset.movieId = String(movie.id);
    const cover = document.createElement('span'); cover.className = 'cover'; cover.textContent = '▶'; cover.setAttribute('aria-hidden','true');
    const scores = window.movieScoresBanner(movie);
    if (scores) { cover.removeAttribute('aria-hidden'); play.setAttribute('aria-describedby', scores.id); }
    function setCover(child) { cover.replaceChildren(child); if (scores) cover.append(scores); }
    function refreshCover() {
      const picture = document.createElement('img'); picture.alt = ''; picture.loading = 'lazy';
      picture.onload = () => setCover(picture);
      picture.onerror = () => setCover(document.createTextNode('▶'));
      picture.src = `/api/movies/${movie.id}/cover?v=${Date.now()}`;
      // Attach immediately so native lazy loading can observe the image's position.
      setCover(picture);
    }
    refreshCover();
    const title = document.createElement('h2'); title.textContent = movie.title;
    play.append(cover, title); play.setAttribute('aria-label', `Play ${movie.title}`);
    const resumeAt = Number(movie.position) || 0;
    if (resumeAt > 1) {
      const resume = document.createElement('p'); resume.className = 'resume'; resume.textContent = `Resume at ${formatTime(resumeAt)}`; play.append(resume);
    }
    play.onclick = () => {
      returnFocus = play; currentMovie = movie; lastSavedAt = resumeAt;
      desktopMovieReady = false; desktopSaveAllowed = false;
      show('player'); cinemaPlayer.start(movie);
      $('video').src = `/media/${movie.id}`; $('video').load(); cinemaPlayer.play();
    };
    card.append(play);
    const ratings = document.createElement('p');
    ratings.className = 'movie-rating';
    const rating = document.createElement('span');
    const stars = document.createElement('span');
    stars.className = 'movie-stars';
    stars.setAttribute('role', 'img');
    ratings.append(rating, stars);
    function showRating() {
      const count = movie.stars || 0;
      ratings.hidden = !movie.rating && !count;
      rating.hidden = !movie.rating;
      rating.textContent = movie.rating ? `Labels: ${movie.rating}` : '';
      stars.hidden = !count;
      stars.textContent = '★'.repeat(count) + '☆'.repeat(5 - count);
      stars.setAttribute('aria-label', `${count} out of 5 stars`);
    }
    showRating();
    card.append(ratings);
    if (parent) {
      const location = document.createElement('p'); location.className = 'source';
      location.textContent = `Location: ${movie.source}`; card.append(location);
    }
    const imageActions = document.createElement('div'); imageActions.className = 'icon-actions compact movie-actions';
    if (parent) {
      const approval = document.createElement('button'); approval.className = 'icon-button'; approval.textContent = movie.approved ? '★' : '☆'; approval.setAttribute('aria-pressed', String(movie.approved));
      const updateApprovalLabel = () => { const label = movie.approved ? 'Remove from Baby profile' : 'Add to Baby profile'; approval.dataset.tooltip = label; approval.setAttribute('aria-label', label); };
      updateApprovalLabel();
      approval.onclick = async () => { try { await api(`/api/movies/${movie.id}/approval`, {approved: !movie.approved}); movie.approved = !movie.approved; approval.textContent = movie.approved ? '★' : '☆'; approval.setAttribute('aria-pressed', String(movie.approved)); updateApprovalLabel(); } catch(error) { report(error); } };
      imageActions.append(approval);
      const rename = document.createElement('button'); rename.className = 'icon-button'; rename.textContent = '✎'; rename.dataset.tooltip = 'Rename movie'; rename.setAttribute('aria-label', `Rename ${movie.title}`);
      rename.onclick = async () => {
        const name = await askName('Rename movie', movie.title);
        if (name === null || name.trim() === movie.title) return;
        try {
          await api(`/api/movies/${movie.id}/title`, {name});
          movie.title = name.trim(); render(); $('status').textContent = `Renamed to ${movie.title}.`;
        } catch (error) { report(error); }
      };
      const move = document.createElement('button'); move.className = 'icon-button'; move.textContent = '▤';
      move.dataset.tooltip = 'Move to folder'; move.setAttribute('aria-label', `Move ${movie.title} to folder`);
      move.onclick = () => {
        folderMovie = movie;
        const names = [...new Set(collection.map(entry => entry.folder).filter(Boolean))].sort(titleOrder.compare);
        $('movie-folder-options').replaceChildren(...names.map(value => Object.assign(document.createElement('option'), {value})));
        $('movie-folder-input').value = movie.folder || '';
        $('movie-folder-dialog').showModal(); $('movie-folder-input').select();
      };
      const editRating = document.createElement('button');
      editRating.className = 'icon-button';
      editRating.textContent = '🏷';
      editRating.dataset.tooltip = 'Edit rating';
      editRating.setAttribute('aria-label', `Edit rating for ${movie.title}`);
      editRating.onclick = async () => {
        const value = await askMovieRating(movie);
        if (!value || (value.rating === (movie.rating || '') && value.stars === (movie.stars || 0))) return;
        editRating.disabled = true;
        try {
          await api(`/api/movies/${movie.id}/rating`, value);
          movie.rating = value.rating || null;
          movie.stars = value.stars || null;
          showRating();
          $('status').textContent = 'Movie rating updated.';
        } catch (error) {
          report(error);
        } finally {
          editRating.disabled = false;
          if (editRating.isConnected) editRating.focus();
        }
      };
      imageActions.append(rename, editRating, move);
    }
    const choose = document.createElement('button'); choose.className = 'icon-button'; choose.textContent = '▧'; choose.dataset.tooltip = 'Add or change image';
    choose.setAttribute('aria-label', `Add or change image for ${movie.title}`);
    const automatic = document.createElement('button'); automatic.className = 'icon-button'; automatic.textContent = '↻'; automatic.dataset.tooltip = 'Use automatic image';
    automatic.setAttribute('aria-label', `Use automatic image for ${movie.title}`);
    const picker = document.createElement('input'); picker.type = 'file'; picker.accept = 'image/jpeg,image/png,image/webp'; picker.hidden = true;
    choose.onclick = () => picker.click();
    async function changeCover(file) {
      choose.disabled = automatic.disabled = true;
      $('status').textContent = file ? `Saving image for ${movie.title}…` : `Finding an automatic image for ${movie.title}…`;
      try {
        await saveCover(`/api/movies/${movie.id}/cover`, file);
        refreshCover();
        $('status').textContent = file ? `Image saved for ${movie.title}.` : `Automatic image selected for ${movie.title}. A placeholder remains if no frame is available.`;
      } catch (error) { report(error); }
      finally { choose.disabled = automatic.disabled = false; picker.value = ''; }
    }
    picker.onchange = () => { if (picker.files[0]) changeCover(picker.files[0]); };
    automatic.onclick = () => changeCover(null);
    imageActions.append(choose, automatic, picker); card.append(imageActions);
    $('movies').append(card);
  }
}
/** Formats a playback position as M:SS or H:MM:SS. */
function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds)); const hours = Math.floor(total / 3600); const minutes = Math.floor(total % 3600 / 60); const rest = total % 60;
  return hours ? `${hours}:${String(minutes).padStart(2,'0')}:${String(rest).padStart(2,'0')}` : `${minutes}:${String(rest).padStart(2,'0')}`;
}
/**
 * Saves the active video's shared position.
 * Routine timeupdate events are throttled to ten-second movement; pause, close,
 * end, and background events force a save.
 */
function saveProgress(force = false) {
  const video = $('video'); const movie = currentMovie;
  if (!movie || !desktopMovieReady || !desktopSaveAllowed || !Number.isFinite(video.duration) || video.duration <= 0 || !Number.isFinite(video.currentTime)) return Promise.resolve();
  const position = video.ended ? 0 : video.currentTime, duration = video.duration;
  if (!force && Math.abs(position - lastSavedAt) < 10) return Promise.resolve();
  lastSavedAt = position; movie.position = position < 1 || position >= duration - 15 ? null : position; movie.duration = duration;
  desktopSaveQueue = desktopSaveQueue.catch(() => {}).then(() => api(`/api/movies/${movie.id}/progress`, {position, duration})).catch(error => {
    if (currentMovie === movie) $('playback-status').textContent = 'Could not save playback progress.';
    else if (force) report(error);
  });
  return desktopSaveQueue;
}
function clearProfile() {
  parent = false;
  collection = [];
  currentFolder = null;
  $('movies').replaceChildren();
  $('search').value = '';
  selectedLetter = 'All';
  $('movie-alphabet').scrollLeft = 0;
}

/** Ends active Parents access before showing another profile. */
async function leaveParents() {
  await api('/api/logout', {});
  clearProfile();
}
$('forget-device').onclick = async () => {
  try {
    await api('/api/session', undefined, 'DELETE');
    clearProfile();
    show('profiles');
    $('parents').focus();
  } catch (error) {
    report(error);
  }
};
$('baby').onclick = async () => { try { await leaveParents(); await load(); } catch(error) { report(error); } };
$('parents').onclick = async () => { try { const session = await api('/api/session', {}); if (session.parent) { parent = true; await load(); } else { $('remember-device').checked = false; show('login'); $('password').focus(); } } catch(error) { report(error); } };
$('login-form').onsubmit = async event => { event.preventDefault(); const password = $('password').value; $('password').value = ''; try { await api('/api/login', {password, remember: $('remember-device').checked}); parent = true; await load(); } catch(error) { report(error); } };
$('cancel').onclick = () => { show('profiles'); $('parents').focus(); };
$('home').onclick = async () => { try { await leaveParents(); show('profiles'); loadStorage(); $('baby').focus(); } catch(error) { report(error); } };
$('scan').onclick = async () => { $('scan').disabled = true; try { const count = await api('/api/scan', {}); await load(); $('status').textContent = `Library updated: ${count} movies.`; } catch(error) { report(error); } finally { $('scan').disabled = false; } };
$('search').oninput = render;
const playerVideo = $('video');
function closeDesktopMovie() {
  if (!currentMovie) return;
  const id = currentMovie.id;
  saveProgress(true);
  currentMovie = null; desktopMovieReady = false; desktopSaveAllowed = false;
  cinemaPlayer.reset(); playerVideo.pause(); playerVideo.removeAttribute('src'); playerVideo.load();
  show('library'); render();
  (document.querySelector('button.play[data-movie-id="' + id + '"]') || returnFocus || $('search')).focus();
}
const cinemaPlayer = window.createCinemaPlayer({
  onClose: closeDesktopMovie,
  onSeek: () => { desktopSaveAllowed = true; },
  onRestart: () => saveProgress(true)
});
playerVideo.addEventListener('loadedmetadata', () => {
  if (!currentMovie) return;
  const position = Number(currentMovie.position) || 0;
  if (position > 1 && position < playerVideo.duration - 15) {
    try { playerVideo.currentTime = position; } catch (_) {}
  }
  lastSavedAt = playerVideo.currentTime; desktopMovieReady = true; cinemaPlayer.update();
});
playerVideo.addEventListener('playing', () => { if (currentMovie) desktopSaveAllowed = true; });
playerVideo.addEventListener('timeupdate', () => saveProgress());
playerVideo.addEventListener('pause', () => saveProgress(true));
playerVideo.addEventListener('ended', () => saveProgress(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) saveProgress(true); });
// Remote and keyboard navigation stays inside the integrated player.
document.addEventListener('keydown', event => {
  const playing = !$('player').hidden;
  const key = event.key, arrows = ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(key);
  if (playing) {
    if (key === 'Escape' || key === 'BrowserBack') { event.preventDefault(); if (!cinemaPlayer.back()) closeDesktopMovie(); return; }
    if (cinemaPlayer.controlsHidden() && (arrows || key === 'Enter' || key === ' ')) { event.preventDefault(); cinemaPlayer.reveal(); $('toggle-play').focus(); return; }
    cinemaPlayer.reveal();
    if (key === 'MediaPlayPause' || (key === ' ' && document.activeElement.tagName !== 'BUTTON' && document.activeElement.tagName !== 'INPUT')) { event.preventDefault(); cinemaPlayer.toggle(); return; }
  }
  if (!arrows || (document.activeElement.tagName === 'INPUT' && (!playing || ['ArrowLeft','ArrowRight'].includes(key))) || document.activeElement.tagName === 'VIDEO') return;
  const scope = playing ? (!$('player-settings').hidden ? $('player-settings') : $('player')) : $('photo-viewer').open ? $('photo-viewer') : document;
  const controls = [...scope.querySelectorAll('button,a,input,video')].filter(el => el.getClientRects().length && !el.disabled && el.tabIndex >= 0);
  const index = controls.indexOf(document.activeElement), step = ['ArrowLeft','ArrowUp'].includes(key) ? -1 : 1;
  if (controls.length) { event.preventDefault(); controls[(index + step + controls.length) % controls.length].focus(); }
});
$('baby').focus();
loadStorage();

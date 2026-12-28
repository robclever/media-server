/* Conservative ES5 syntax for older embedded TV browsers. No third-party scripts. */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  var collection = [], activeMovie = null, previousFocus = null, parentEnabled = false;
  var profilePending = false;
  var parent = false, visibleLimit = 100, currentScreen = 'home', loadGeneration = 0, currentFolder = null, shelfMode = 'all', shelfIndex = 0;
  var lastSaved = 0, saveQueue = Promise.resolve(), movieReady = false, saveAllowed = false;
  var v = $('video');

  function api(url, payload, method) {
    var authenticated = parent || ['/api/login','/api/logout','/api/session'].indexOf(url) >= 0;
    var settings = { credentials: authenticated ? 'same-origin' : 'omit', cache: 'no-store' };
    if (payload !== undefined || method) {
      settings.method = method || 'POST';
      settings.headers = { 'X-Requested-With': 'custom-plex' };
      if (payload !== undefined) {
        settings.headers['Content-Type'] = 'application/json';
        settings.body = JSON.stringify(payload);
      }
    }
    return fetch(url, settings).then(function (response) {
      if (response.status === 204) return null;
      if (response.status === 401) throw new Error('Incorrect password or session expired.');
      if (response.status === 429) throw new Error('Too many attempts. Please wait a minute.');
      if (response.status === 503) throw new Error('Parents access is not configured on the server.');
      if (!response.ok) throw new Error('Server unavailable (' + response.status + ').');
      return response.json();
    });
  }
  function show(screen) {
    ['home', 'player', 'login'].forEach(function (id) { $(id).hidden = id !== screen; });
    currentScreen = screen;
    document.body.classList.toggle('cinema-active', screen === 'player');
    scheduleResize();
  }
  function text(el, value) { el.textContent = value; return el; }
  function create(tag, className, value) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (value !== undefined) el.textContent = value;
    return el;
  }
  function finite(n) { return typeof n === 'number' && isFinite(n); }
  function fmt(s) {
    var t = Math.max(0, Math.floor(finite(s) ? s : 0));
    var h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), r = t % 60;
    return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + r).slice(-2);
  }
  function showStatus(message) { text($('status'), message); }
  function syncProfile() {
    $('profile').hidden = !parentEnabled;
    text($('profile'), parent ? 'Switch to Family' : 'Parents');
    $('forget-device').hidden = !parent;
    if (!currentFolder) text($('catalog-title'), parent ? 'Full library' : 'Family library');
  }
  function validMovie(movie) {
    return movie && Number.isSafeInteger(movie.id) && movie.id > 0 && typeof movie.title === 'string';
  }
  function matches(m, term) {
    return (m.title + ' ' + (m.folder || '') + ' ' + (m.rating || '')).toLowerCase().indexOf(term) >= 0;
  }
  function card(movie, continuing) {
    var item = create('button', 'tile'); item.type = 'button';
    item.setAttribute('data-movie-id', movie.id);
    item.setAttribute('aria-label', movie.title + (continuing ? ', resume at ' + fmt(movie.position) : ', play'));
    var poster = create('span', 'poster');
    poster.appendChild(create('span', 'placeholder', '▶'));
    var image = create('img'); image.alt = ''; image.loading = 'lazy';
    image.onerror = function () { image.hidden = true; };
    image.src = '/api/movies/' + movie.id + '/cover';
    poster.appendChild(image);
    if (movie.rating) poster.appendChild(create('span', 'badge', String(movie.rating)));
    if (finite(movie.position) && movie.position > 1 && finite(movie.duration) && movie.duration > 0) {
      var mini = create('progress', 'mini-progress'); mini.max = movie.duration;
      mini.value = Math.min(movie.position, movie.duration); mini.setAttribute('aria-hidden', 'true');
      poster.appendChild(mini);
    }
    var scores = window.movieScoresBanner(movie);
    if (scores) { if (poster.querySelector('.mini-progress')) scores.classList.add('has-progress'); poster.appendChild(scores); item.setAttribute('aria-describedby', scores.id); }
    item.appendChild(poster);
    var info = create('span', 'tile-info');
    info.appendChild(create('span', 'tile-title', movie.title));
    info.appendChild(create('span', 'tile-hint', continuing ? 'Resume at ' + fmt(movie.position) : (movie.folder || 'Play movie')));
    item.appendChild(info);
    item.onclick = function () { openMovie(movie); };
    return item;
  }
  function focus(el) {
    if (!el) return;
    try { el.focus({preventScroll:true}); } catch (e) { el.focus(); }
    var shelf = $('movies');
    if (shelf.contains(el) && document.documentElement.classList.contains('mobile-view')) {
      try { el.scrollIntoView({block:'nearest',inline:'nearest'}); } catch (e) { el.scrollIntoView(false); }
    } else if (shelf.contains(el)) {
      var bounds = shelf.getBoundingClientRect(), cardBounds = el.getBoundingClientRect();
      var pad = 8;
      if (cardBounds.left < bounds.left + pad) shelf.scrollLeft += cardBounds.left - bounds.left - pad;
      else if (cardBounds.right > bounds.right - pad) shelf.scrollLeft += cardBounds.right - bounds.right + pad;
    } else if (el.scrollIntoView && currentScreen !== 'home') {
      try { el.scrollIntoView({block: 'nearest', inline: 'nearest'}); }
      catch (e) { el.scrollIntoView(false); }
    }
    updateShelfPosition();
  }
  function hasProgress(m) {
    return finite(m.position) && m.position > 1 && (!finite(m.duration) || m.position < m.duration - 15);
  }
  function setShelfMode(mode) {
    shelfMode = mode; currentFolder = null; visibleLimit = 100; $('search').value = '';
    render();
    if (document.documentElement.classList.contains('mobile-view')) window.scrollTo(0,0);
    else focus($('movies').querySelector('button') || (mode === 'resume' ? $('resume-titles') : $('all-titles')));
  }
  $('all-titles').onclick = function () { setShelfMode('all'); };
  $('resume-titles').onclick = function () { setShelfMode('resume'); };
  function updateShelfPosition() {
    var active = document.activeElement;
    var items = Array.prototype.slice.call($('movies').querySelectorAll('button.tile'));
    var index = items.indexOf(active);
    if(index >= 0) shelfIndex = index;
    var total = Number($('movies').getAttribute('data-total') || 0);
    text($('shelf-count'), total ? ((index >= 0 ? (index + 1) + ' / ' : '') + total + (index < 0 ? ' titles' : '')) : '0 titles');
  }
  function resizeShelf() {
    var viewport = window.visualViewport;
    var width = Math.floor(Math.min(window.innerWidth, viewport ? viewport.width : window.innerWidth));
    var height = Math.floor(Math.min(window.innerHeight, viewport ? viewport.height : window.innerHeight));
    document.documentElement.style.setProperty('--tv-height', height + 'px');
    document.documentElement.style.setProperty('--tv-width', width + 'px');
    // Portrait phones get a grid. Keep that mode while the on-screen keyboard shrinks the viewport.
    var wasMobile = document.documentElement.classList.contains('mobile-view');
    var mobile = window.innerWidth <= 650 && (window.innerHeight > window.innerWidth || wasMobile);
    document.documentElement.classList.toggle('mobile-view', mobile);
    if (!mobile && wasMobile) closeMenu();
    document.documentElement.classList.toggle('compact-tv', height <= 500 || width <= 950);
    document.documentElement.classList.toggle('very-compact-tv', width <= 650 || height <= 350);
    if (currentScreen === 'home' && !mobile) {
      var heightAvailable = Math.max(58, $('movies').clientHeight - 18);
      var cardHeight = Math.min(heightAvailable, 555);
      document.documentElement.style.setProperty('--card-height', cardHeight + 'px');
      document.documentElement.style.setProperty('--card-width', Math.max(100, Math.round(cardHeight * 0.62)) + 'px');
      if (document.activeElement && $('movies').contains(document.activeElement)) focus(document.activeElement);
    }
  }
  var resizePending = false;
  function scheduleResize() {
    if (resizePending) return;
    resizePending = true;
    window.requestAnimationFrame(function () { resizePending = false; resizeShelf(); });
  }
  window.addEventListener('resize', scheduleResize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', scheduleResize);
  $('movies').addEventListener('focusin', updateShelfPosition);

  function folderCard(name, movies) {
    var item = create('button', 'tile folder-card'); item.type = 'button';
    item.setAttribute('data-folder', name);
    item.setAttribute('aria-label', name + ', ' + movies.length + (movies.length === 1 ? ' title' : ' titles'));
    var poster = create('span', 'poster');
    poster.appendChild(create('span', 'placeholder', '▤'));
    var withCover = movies.some(function (m) { return m.folder_has_cover; });
    var image = create('img'); image.alt = '';
    image.onerror = function () { image.hidden = true; };
    image.src = withCover ? '/api/movie-folders/cover?name=' + encodeURIComponent(name) : '/api/movies/' + movies[0].id + '/cover';
    poster.appendChild(image);
    poster.appendChild(create('span', 'badge', movies.length + (movies.length === 1 ? ' TITLE' : ' TITLES')));
    item.appendChild(poster);
    var info = create('span', 'tile-info');
    info.appendChild(create('span', 'tile-title', name));
    info.appendChild(create('span', 'tile-hint', 'Open folder'));
    item.appendChild(info);
    item.onclick = function () { currentFolder = name; visibleLimit = 100; $('search').value = ''; render(); focus($('movies').querySelector('button') || $('back-folder')); };
    return item;
  }
  function leaveFolder() {
    var name = currentFolder; currentFolder = null; visibleLimit = 100; $('search').value = ''; render();
    var candidates = $('movies').querySelectorAll('[data-folder]');
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i].getAttribute('data-folder') === name) { focus(candidates[i]); return; }
    }
    focus($('movies').querySelector('button') || $('search'));
  }
  $('back-folder').onclick = leaveFolder;
  function render(restoreId) {
    var term = $('search').value.trim().toLowerCase();
    var matchesTerm = collection.filter(function (m) {
      return (!currentFolder || m.folder === currentFolder) && (shelfMode !== 'resume' || hasProgress(m)) && matches(m, term);
    });
    if (currentFolder && !collection.some(function (m) { return m.folder === currentFolder; })) {
      currentFolder = null; matchesTerm = collection.filter(function (m) { return matches(m, term); });
    }
    text($('catalog-title'), currentFolder || (shelfMode === 'resume' ? 'Continue watching' : (parent ? 'Full library' : 'Family library')));
    $('back-folder').hidden = !currentFolder;
    $('catalog-title').classList.toggle('sr-only', !currentFolder);
    $('all-titles').setAttribute('aria-pressed', String(shelfMode === 'all'));
    $('resume-titles').setAttribute('aria-pressed', String(shelfMode === 'resume'));
    var grid = $('movies'), more = $('more');
    grid.textContent = '';
    var entries = [], folders = Object.create(null);
    matchesTerm.forEach(function (m) {
      if (!term && !currentFolder && shelfMode === 'all' && m.folder) {
        if (!folders[m.folder]) { folders[m.folder] = []; entries.push({name:m.folder,folder:folders[m.folder]}); }
        folders[m.folder].push(m);
      } else entries.push({name:m.title,movie:m});
    });
    entries.sort(function (a,b) { return a.name.localeCompare(b.name); });
    entries.slice(0,visibleLimit).forEach(function (e) {
      grid.appendChild(e.folder ? folderCard(e.name,e.folder) : card(e.movie,hasProgress(e.movie)));
    });
    $('empty').hidden = entries.length > 0;
    text($('empty'), term ? 'No movies match your search.' : (shelfMode === 'resume' ? 'No movies to resume yet.' : 'No movies are available in this profile.'));
    more.hidden = entries.length <= visibleLimit;
    text(more, 'Show more titles (' + Math.max(0, entries.length - visibleLimit) + ')');
    grid.appendChild(more);
    grid.setAttribute('data-total', entries.length);
    if (restoreId) {
      var candidate = document.querySelector('#home button[data-movie-id="' + restoreId + '"]');
      focus(candidate || grid.querySelector('button.tile') || $('search'));
    } else { grid.scrollLeft = 0; shelfIndex = 0; }
    resizeShelf();
    updateShelfPosition();
  }
  function stepShelf(delta) {
    var items = Array.prototype.slice.call($('movies').querySelectorAll('button.tile'));
    var index = items.indexOf(document.activeElement);
    if (!items.length) return false;
    if (index < 0) index = Math.min(shelfIndex, items.length - 1);
    var next = index + delta;
    if (next >= items.length && !$('more').hidden) {
      visibleLimit += 100; render();
      items = Array.prototype.slice.call($('movies').querySelectorAll('button.tile'));
    }
    if (next >= 0 && next < items.length) focus(items[next]);
    return true; // Stay on the horizontal shelf at both edges.
  }
  $('shelf-left').onclick = function () { stepShelf(-1); };
  $('shelf-right').onclick = function () { stepShelf(1); };
  function load(restoreId) {
    var gen = ++loadGeneration;
    showStatus('Connecting to Family Cinema…');
    // Always start on the approved Family library, even in a browser with a Desktop session.
    var check = parent ? api('/api/session') : Promise.resolve({parent:false});
    return check.then(function (session) {
      if (gen !== loadGeneration) return null;
      var wasParent = parent;
      parent = parentEnabled && !!(session && session.parent);
      if (wasParent && !parent) resetLibrary(false);
      syncProfile();
      return api('/api/movies');
    }).then(function (movies) {
      if (gen !== loadGeneration || !movies) return;
      if (!Array.isArray(movies)) throw new Error('Unexpected library response.');
      collection = movies.filter(validMovie).sort(function (a, b) { return a.title.localeCompare(b.title); });
      showStatus(collection.length + (collection.length === 1 ? ' movie' : ' movies') + ' · ' + (parent ? 'Parents profile' : 'Family profile'));
      render(restoreId);
      if (currentScreen === 'home' && !document.documentElement.classList.contains('mobile-view') && document.activeElement === document.body) focus($('movies').querySelector('button.tile') || $('refresh'));
    }).catch(function (err) {
      if (gen !== loadGeneration) return;
      collection = []; render();
      showStatus('Could not load your library. Check the media server and select Refresh. ' + err.message);
      if (currentScreen === 'home') focus($('refresh'));
    });
  }
  function closeMenu() {
    $('mobile-menu-toggle').setAttribute('aria-expanded','false');
    $('home').querySelector('.top').classList.remove('menu-open');
  }
  $('mobile-menu-toggle').onclick = function () {
    var open = $('mobile-menu-toggle').getAttribute('aria-expanded') === 'true';
    if (open) closeMenu();
    else {
      $('mobile-menu-toggle').setAttribute('aria-expanded','true');
      $('home').querySelector('.top').classList.add('menu-open');
    }
  };
  function showLogin() {
    previousFocus = document.activeElement; closeMenu();
    $('password').value = ''; $('remember-device').checked = false; text($('login-status'), '');
    show('login'); focus($('password'));
  }
  function focusProfile() {
    focus(document.documentElement.classList.contains('mobile-view') ? $('mobile-menu-toggle') : $('profile'));
  }
  function leaveLogin() {
    if ($('sign-in').disabled) return;
    $('password').value = ''; $('remember-device').checked = false; show('home');
    focus(document.documentElement.classList.contains('mobile-view') ? $('mobile-menu-toggle') : (previousFocus || $('profile')));
  }
  function setProfilePending(pending) {
    profilePending = pending;
    $('profile').disabled = pending; $('forget-device').disabled = pending;
    $('refresh').disabled = pending;
  }
  function resetLibrary(asParent) {
    ++loadGeneration; parent = asParent; currentFolder = null; shelfMode = 'all';
    visibleLimit = 100; collection = []; $('search').value = ''; render(); syncProfile();
  }
  function activateParents() {
    resetLibrary(true); closeMenu(); show('home'); return load();
  }
  $('login-form').onsubmit = function (event) {
    event.preventDefault();
    if ($('sign-in').disabled) return;
    var password = $('password').value, remember = $('remember-device').checked;
    $('password').value = ''; $('sign-in').disabled = true; $('cancel-login').disabled = true;
    $('remember-device').disabled = true; text($('login-status'), 'Signing in…');
    setProfilePending(true);
    api('/api/login', {password:password,remember:remember}).then(function () {
      return activateParents();
    }).catch(function (e) {
      text($('login-status'), e.message); focus($('password'));
    }).then(function () {
      $('sign-in').disabled = false; $('cancel-login').disabled = false; $('remember-device').disabled = false;
      setProfilePending(false);
      if (currentScreen === 'home') focusProfile();
    });
  };
  $('cancel-login').onclick = leaveLogin;
  function leaveParents(forget) {
    if (profilePending) return;
    setProfilePending(true); closeMenu(); resetLibrary(false);
    showStatus(forget ? 'Forgetting this device…' : 'Switching to Family…');
    var request = forget ? api('/api/session', undefined, 'DELETE') : api('/api/logout', {});
    request.then(function () { return load(); })
      .catch(function (e) {
        showStatus((forget ? 'Could not forget login. Select Parents and try again. ' :
          'Could not end Parents session. Select Refresh to retry. ') + e.message);
      }).then(function () { setProfilePending(false); focusProfile(); });
  }
  $('profile').onclick = function () {
    if (profilePending) return;
    if (parent) { leaveParents(false); return; }
    setProfilePending(true); closeMenu();
    // Only explicit Parents selection can restore a remembered credential.
    api('/api/logout', {}).then(function () { return api('/api/session', {}); }).then(function (session) {
      if (session.parent) return activateParents();
      showLogin();
    }).catch(function (e) { showLogin(); text($('login-status'), e.message); })
      .then(function () {
        setProfilePending(false);
        if (currentScreen === 'home') focusProfile();
      });
  };
  $('forget-device').onclick = function () { if (parent) leaveParents(true); };
  $('refresh').onclick = function () {
    if (profilePending) return;
    closeMenu();
    if (parent) { load(); return; }
    startFamily();
  };
  function startFamily() {
    // The media endpoint uses the active cookie. End any old Parents session
    // before exposing the Family library; the remembered token remains valid.
    setProfilePending(true); resetLibrary(false);
    api('/api/logout', {}).then(function () { return load(); }).catch(function (e) {
      showStatus('Could not end Parents session. Select Refresh to retry. ' + e.message);
    }).then(function () { setProfilePending(false); });
  }
  $('search').oninput = function () { visibleLimit = 100; render(); };
  $('more').onclick = function () {
    var previousLimit = visibleLimit;
    visibleLimit += 100; render();
    focus($('movies').querySelectorAll('button.tile')[previousLimit] || $('more'));
  };

  function saveProgress(force, ended) {
    if (!activeMovie || !movieReady || !saveAllowed || !finite(v.duration) || v.duration <= 0 ||
        !finite(v.currentTime)) return Promise.resolve();
    var position = ended ? 0 : v.currentTime, total = v.duration, movie = activeMovie;
    if (!force && Math.abs(position - lastSaved) < 10) return Promise.resolve();
    lastSaved = position;
    movie.position = ended || position < 1 || position >= total - 15 ? null : position;
    movie.duration = total;
    saveQueue = saveQueue.catch(function () {}).then(function () {
      return api('/api/movies/' + movie.id + '/progress', {position: position, duration: total});
    }).catch(function () {
      if (activeMovie === movie) text($('playback-status'), 'Could not save playback progress.');
      else showStatus('Could not save playback progress. Refresh to check the server.');
    });
    return saveQueue;
  }
  var cinemaPlayer = window.createCinemaPlayer({
    onClose: closeMovie,
    onSeek: function () { saveAllowed = true; },
    onRestart: function () { saveProgress(true, false); }
  });
  function openMovie(movie) {
    previousFocus = document.activeElement;
    activeMovie = movie; movieReady = false; saveAllowed = false; lastSaved = 0;
    show('player'); cinemaPlayer.start(movie);
    v.src = '/media/' + movie.id; v.load(); cinemaPlayer.play();
  }
  function closeMovie() {
    var id = activeMovie && activeMovie.id;
    saveProgress(true, v.ended);
    activeMovie = null; movieReady = false; saveAllowed = false;
    cinemaPlayer.reset(); v.pause(); v.removeAttribute('src'); v.load();
    show('home'); render(id); saveQueue.then(function () { if (currentScreen === 'home') load(id); });
  }
  v.addEventListener('loadedmetadata', function () {
    if (!activeMovie) return;
    var p = activeMovie.position;
    if (finite(p) && finite(v.duration) && p > 1 && p < v.duration - 15) {
      try { v.currentTime = p; } catch (e) {}
    }
    lastSaved = v.currentTime; movieReady = true; cinemaPlayer.update();
  });
  v.addEventListener('playing', function () { if (activeMovie) saveAllowed = true; });
  v.addEventListener('pause', function () { saveProgress(true, v.ended); });
  v.addEventListener('timeupdate', function () { saveProgress(false, false); });
  v.addEventListener('ended', function () { saveProgress(true, true); if(activeMovie) text($('playback-status'), 'Movie finished'); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) saveProgress(true, v.ended); });

  function visibleControls() {
    var scope = currentScreen === 'player' && !$('player-settings').hidden ? $('player-settings') : $(currentScreen);
    return Array.prototype.filter.call(scope.querySelectorAll('button,input,a[href]'), function (element) {
      return !element.disabled && element.getClientRects().length > 0;
    });
  }
  function move(direction) {
    var list = visibleControls(), active = document.activeElement;
    if (currentScreen === 'home' && !document.documentElement.classList.contains('mobile-view') && $('movies').contains(active) && active.classList.contains('tile') && (direction === 'left' || direction === 'right')) { stepShelf(direction === 'right' ? 1 : -1); return; }
    if (!active || list.indexOf(active) < 0) { focus(list[0]); return; }
    var a = active.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var best = null, bestScore = Infinity;
    list.forEach(function (e) {
      if (e === active) return;
      var b = e.getBoundingClientRect(), dx = b.left + b.width / 2 - ax, dy = b.top + b.height / 2 - ay;
      var forward = direction === 'left' ? -dx : direction === 'right' ? dx : direction === 'up' ? -dy : dy;
      if (forward <= 5) return;
      var off = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
      var score = forward + off * 4;
      if (score < bestScore) { bestScore = score; best = e; }
    });
    if (best) focus(best);
  }
  // Whale OS supplies model-specific VK_* constants; use them ahead of keyboard fallbacks.
  var remoteMap = {
    left:['VK_LEFT','KEYCODE_DPAD_LEFT'], right:['VK_RIGHT','KEYCODE_DPAD_RIGHT'],
    up:['VK_UP','KEYCODE_DPAD_UP'], down:['VK_DOWN','KEYCODE_DPAD_DOWN'],
    enter:['VK_ENTER','KEYCODE_ENTER','KEYCODE_DPAD_CENTER'], back:['VK_BACK','KEYCODE_BACK'],
    toggle:['VK_PLAY_PAUSE','KEYCODE_MEDIA_PLAY_PAUSE'], play:['VK_PLAY','KEYCODE_MEDIA_PLAY'],
    pause:['VK_PAUSE','KEYCODE_MEDIA_PAUSE'], stop:['VK_STOP','KEYCODE_MEDIA_STOP'],
    rewind:['VK_REWIND','KEYCODE_MEDIA_REWIND'], forward:['VK_FAST_FWD','KEYCODE_MEDIA_FAST_FORWARD']
  };
  function keyAction(event) {
    var code = event.keyCode || event.which || 0;
    var actions = Object.keys(remoteMap);
    for (var i = 0; i < actions.length; i++) {
      var names = remoteMap[actions[i]];
      for (var j = 0; j < names.length; j++) {
        if (typeof window[names[j]] === 'number' && window[names[j]] === code) return actions[i];
      }
    }
    var namesByKey = {ArrowLeft:'left',ArrowUp:'up',ArrowRight:'right',ArrowDown:'down',Enter:'enter',
      Escape:'back',BrowserBack:'back',Backspace:'backspace',MediaPlayPause:'toggle',MediaPlay:'play',
      MediaPause:'pause',MediaStop:'stop',MediaRewind:'rewind',MediaFastForward:'forward'};
    var legacy = {37:'left',38:'up',39:'right',40:'down',13:'enter',8:'backspace',27:'back',461:'back',
      10009:'back',179:'toggle',415:'play',19:'pause',413:'stop',412:'rewind',417:'forward'};
    return namesByKey[event.key] || legacy[code] || '';
  }
  document.addEventListener('keydown', function (event) {
    var action = keyAction(event), active = document.activeElement;
    var checkbox = active && active.tagName === 'INPUT' && active.type === 'checkbox';
    var typing = active && active.tagName === 'INPUT' && !checkbox;
    var navigation = ['left','right','up','down'].indexOf(action) >= 0;
    if (currentScreen === 'player') {
      if (cinemaPlayer.controlsHidden() && (navigation || action === 'enter')) {
        cinemaPlayer.reveal(); focus($('toggle-play')); event.preventDefault(); return;
      }
      cinemaPlayer.reveal();
    }
    if (action === 'back' || (action === 'backspace' && !typing)) {
      if (currentScreen === 'home' && $('mobile-menu-toggle').getAttribute('aria-expanded') === 'true') { event.preventDefault(); closeMenu(); focus($('mobile-menu-toggle')); return; }
      if (currentScreen === 'player') { event.preventDefault(); if(!cinemaPlayer.back())closeMovie(); }
      else if (currentScreen === 'login') { event.preventDefault(); leaveLogin(); }
      else if ($('search').value) { event.preventDefault(); $('search').value = ''; render(); focus($('search')); }
      else if (currentFolder) { event.preventDefault(); leaveFolder(); }
      return;
    }
    if (currentScreen === 'player') {
      if (action === 'toggle') { event.preventDefault(); cinemaPlayer.toggle(); return; }
      if (action === 'play') { event.preventDefault(); cinemaPlayer.play(); return; }
      if (action === 'pause') { event.preventDefault(); v.pause(); return; }
      if (action === 'stop') { event.preventDefault(); closeMovie(); return; }
      if (action === 'rewind' || action === 'forward') { event.preventDefault(); cinemaPlayer.seek(action === 'rewind' ? -10 : 10); return; }
    }
    if (navigation) {
      if (typing && (action === 'left' || action === 'right')) return;
      event.preventDefault(); move(action); return;
    }
    if (action === 'enter' && active && (active.tagName === 'BUTTON' || active.tagName === 'A' || checkbox)) {
      event.preventDefault(); active.click();
    }
  }, true);
  function exitFullscreenIfNeeded() {
    var active = document.fullscreenElement || document.webkitFullscreenElement;
    if (active) {
      var exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) { try { var promise = exit.call(document); if (promise && promise.catch) promise.catch(function () {}); } catch (e) {} }
    }
  }
  var fullHome = $('home-fullscreen'), root = document.documentElement;
  fullHome.hidden = !(root.requestFullscreen || root.webkitRequestFullscreen);
  fullHome.onclick = function () {
    closeMenu();
    if (document.fullscreenElement || document.webkitFullscreenElement) { exitFullscreenIfNeeded(true); return; }
    var request = root.requestFullscreen || root.webkitRequestFullscreen;
    if (request) { try { var result=request.call(root); if(result && result.catch)result.catch(function(){showStatus('Fullscreen is not available in this browser.');}); } catch(e) {showStatus('Fullscreen is not available in this browser.');} }
  };
  function onFullscreen() {
    text(fullHome, (document.fullscreenElement || document.webkitFullscreenElement) ? 'Exit fullscreen' : 'Fullscreen');
    scheduleResize();
  }
  document.addEventListener('fullscreenchange', onFullscreen);
  document.addEventListener('webkitfullscreenchange', onFullscreen);
  parentEnabled = true; syncProfile(); resizeShelf(); startFamily();
})();

/* ES5 presentation and controls shared by desktop and TV. Media authorization
   and resume persistence stay with the existing profile-specific controllers. */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function hide(el, hidden) { if (hidden) el.setAttribute('hidden',''); else el.removeAttribute('hidden'); }
  function finite(value) { return typeof value === 'number' && isFinite(value); }
  function fmt(value) {
    var n = Math.max(0, Math.floor(finite(value) ? value : 0));
    var h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60), s = ('0' + n % 60).slice(-2);
    return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + s;
  }
  window.createCinemaPlayer = function (options) {
    var panel = $('player'), v = $('video'), settings = $('player-settings'), timer = null, movie = null, tapWasHidden = null;
    var seekbar = $('seekbar'), volume = $('volume-video'), toggleButton = $('toggle-play'), muteButton = $('mute-video'), captions = $('caption-video');
    function active() { return !!movie && !panel.hidden; }
    function focus(el) { try { el.focus({preventScroll:true}); } catch (e) { el.focus(); } }
    function resize() {
      var vv = window.visualViewport;
      document.documentElement.style.setProperty('--cinema-width', Math.floor(Math.min(window.innerWidth, vv ? vv.width : window.innerWidth))+'px');
      document.documentElement.style.setProperty('--cinema-height', Math.floor(Math.min(window.innerHeight, vv ? vv.height : window.innerHeight))+'px');
    }
    window.addEventListener('resize', resize);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', resize);
    resize();
    function hiddenControls() { return panel.classList.contains('controls-hidden'); }
    function reveal() {
      if (!active()) return;
      panel.classList.remove('controls-hidden'); clearTimeout(timer);
      if (!v.paused && settings.hidden) timer = setTimeout(function () {
        if (active() && !v.paused && settings.hidden) panel.classList.add('controls-hidden');
      }, 5000);
    }
    function update() {
      if (!active()) return;
      var duration = finite(v.duration) && v.duration > 0 ? v.duration : 0;
      var percent = duration ? Math.max(0, Math.min(100, v.currentTime / duration * 100)) : 0;
      $('elapsed').textContent = fmt(v.currentTime); $('duration').textContent = '−' + fmt(duration - v.currentTime);
      seekbar.disabled = !duration; seekbar.value = percent; seekbar.style.setProperty('--fill', percent+'%');
      toggleButton.setAttribute('aria-label', v.paused ? 'Play' : 'Pause');
      hide(toggleButton.querySelector('.cinema-play-icon'), !v.paused);
      hide(toggleButton.querySelector('.cinema-pause-icon'), v.paused);
      volume.value = v.muted ? 0 : v.volume; volume.style.setProperty('--fill', Number(volume.value)*100+'%');
      muteButton.setAttribute('aria-pressed', String(v.muted || v.volume === 0));
      muteButton.setAttribute('aria-label', v.muted || v.volume === 0 ? 'Unmute' : 'Mute');
      hide(muteButton.querySelector('.cinema-volume-waves'), v.muted || v.volume === 0);
      hide(muteButton.querySelector('.cinema-muted-icon'), !v.muted && v.volume !== 0);
      refreshCaptions();
    }
    function refreshCaptions() {
      var tracks = v.textTracks, available = [], enabled = false;
      if (tracks) for (var i=0;i<tracks.length;i++) if (tracks[i].kind === 'captions' || tracks[i].kind === 'subtitles') {
        available.push(tracks[i]); if (tracks[i].mode === 'showing') enabled = true;
      }
      captions.hidden = !available.length; captions.setAttribute('aria-pressed', String(enabled));
      return available;
    }
    captions.onclick = function () {
      var tracks = refreshCaptions(), enabled = captions.getAttribute('aria-pressed') === 'true';
      for (var i=0;i<tracks.length;i++) tracks[i].mode = !enabled && i===0 ? 'showing' : 'disabled';
      update(); reveal();
    };
    if (v.textTracks && v.textTracks.addEventListener) {
      v.textTracks.addEventListener('addtrack', refreshCaptions);
      v.textTracks.addEventListener('removetrack', refreshCaptions);
      v.textTracks.addEventListener('change', refreshCaptions);
    }
    function play() {
      try {
        var p = v.play();
        if (p && p.catch) p.catch(function () { if(active()) { $('playback-status').textContent='Press Play to continue.'; reveal(); } });
      } catch(e) { $('playback-status').textContent='Press Play to continue.'; reveal(); }
    }
    function toggle() { if(v.paused) play(); else v.pause(); reveal(); }
    function seekTo(seconds) {
      if (!active() || !finite(v.duration) || v.duration <= 0) return;
      try { v.currentTime = Math.max(0,Math.min(v.duration,seconds)); } catch(e) { return; }
      if(options.onSeek) options.onSeek(); update(); reveal();
    }
    function seek(delta) { seekTo(v.currentTime+delta); }
    seekbar.oninput = function () { if(finite(v.duration)) seekTo(Number(seekbar.value)/100*v.duration); };
    volume.oninput = function () { try { v.volume = Number(volume.value); v.muted = v.volume===0; } catch(e) {} update(); reveal(); };
    muteButton.onclick = function () { if(v.volume===0 && !v.muted) { try { v.volume=1; } catch(e) {} } else v.muted=!v.muted; update(); reveal(); };
    toggleButton.onclick=toggle; $('seek-back').onclick=function(){seek(-10);}; $('seek-forward').onclick=function(){seek(10);};
    $('restart').onclick=function(){seekTo(0);if(options.onRestart)options.onRestart();closeSettings();play();};
    function setSqueeze(value) {
      v.classList.toggle('squeezed',value); $('squeeze-video').setAttribute('aria-pressed',String(value));
      $('aspect-label').textContent=value?'4:3 aspect':'Original aspect';
    }
    function dimensions() {
      var width=v.videoWidth,height=v.videoHeight;
      $('video-resolution').textContent=width&&height?'Video resolution: '+width+' × '+height:'Video resolution: unavailable';
      var supported=active()&&height===480&&(width===853||width===854);
      $('squeeze-video').hidden=!supported; if(!supported){setSqueeze(false);return;}
      try { setSqueeze(localStorage.getItem('movie-squeeze:'+movie.id)==='true'); } catch(e) {}
    }
    $('squeeze-video').onclick=function(){
      if(!active()||$('squeeze-video').hidden)return;
      var value=!v.classList.contains('squeezed');setSqueeze(value);
      try{if(value)localStorage.setItem('movie-squeeze:'+movie.id,'true');else localStorage.removeItem('movie-squeeze:'+movie.id);}catch(e){}
      reveal();
    };
    var picker=typeof v.webkitShowPlaybackTargetPicker==='function'?function(){return v.webkitShowPlaybackTargetPicker();}:
      v.remote&&typeof v.remote.prompt==='function'?function(){return v.remote.prompt();}:null;
    $('stream-to-device').hidden=!picker;
    $('stream-to-device').onclick=function(){
      if(!picker)return;$('stream-status').hidden=true;
      try{var result=picker();if(result&&result.catch)result.catch(function(e){if(active()&&e.name!=='NotAllowedError'){$('stream-status').textContent='No compatible device available. Check your home Wi-Fi.';$('stream-status').hidden=false;}});}
      catch(e){$('stream-status').textContent='Could not open the device picker.';$('stream-status').hidden=false;}
    };
    function closeSettings(restore) {settings.hidden=true;$('player-settings-toggle').setAttribute('aria-expanded','false');if(restore)focus($('player-settings-toggle'));reveal();}
    function openSettings(){reveal();clearTimeout(timer);settings.hidden=false;$('player-settings-toggle').setAttribute('aria-expanded','true');focus($('player-settings-close'));}
    $('player-settings-toggle').onclick=function(){if(settings.hidden)openSettings();else closeSettings(true);};
    $('player-settings-close').onclick=function(){closeSettings(true);};
    function back(){if(!settings.hidden){closeSettings(true);return true;}return false;}
    $('close-player').onclick=function(){if(options.onClose)options.onClose();};
    var fullscreen=$('fullscreen');
    function fullElement(){return document.fullscreenElement||document.webkitFullscreenElement;}
    function fullscreenState(){fullscreen.setAttribute('aria-label',fullElement()?'Exit fullscreen':'Fullscreen');resize();}
    fullscreen.hidden=!(panel.requestFullscreen||panel.webkitRequestFullscreen||v.webkitEnterFullscreen);
    fullscreen.onclick=function(){
      if(fullElement()){var exit=document.exitFullscreen||document.webkitExitFullscreen;if(exit)try{var ended=exit.call(document);if(ended&&ended.catch)ended.catch(function(){});}catch(e){}return;}
      var request=panel.requestFullscreen||panel.webkitRequestFullscreen;
      if(request)try{var p=request.call(panel);if(p&&p.catch)p.catch(function(){$('playback-status').textContent='Fullscreen is not available.';});}catch(e){}
      else if(v.webkitEnterFullscreen)try{v.webkitEnterFullscreen();}catch(e){}
      reveal();
    };
    document.addEventListener('fullscreenchange',fullscreenState);document.addEventListener('webkitfullscreenchange',fullscreenState);
    function exitOwnFullscreen(){if(fullElement()===panel){var exit=document.exitFullscreen||document.webkitExitFullscreen;if(exit)try{var p=exit.call(document);if(p&&p.catch)p.catch(function(){});}catch(e){}}}
    function start(item){
      movie=item;tapWasHidden=null;clearTimeout(timer);panel.classList.remove('controls-hidden');closeSettings();
      $('playing-title').textContent=item.title;$('resume-message').textContent=finite(item.position)&&item.position>1?'Resuming from '+fmt(item.position):'Family Cinema';
      $('playback-status').textContent='Loading…';$('playback-error').hidden=true;$('stream-status').hidden=true;
      $('video-resolution').textContent='Video resolution: loading…';$('squeeze-video').hidden=true;setSqueeze(false);
      seekbar.disabled=true;seekbar.value=0;seekbar.style.setProperty('--fill','0%');$('elapsed').textContent='0:00';$('duration').textContent='−0:00';captions.hidden=true;
      focus(toggleButton);reveal();
    }
    function reset(){movie=null;tapWasHidden=null;clearTimeout(timer);panel.classList.remove('controls-hidden');settings.hidden=true;$('player-settings-toggle').setAttribute('aria-expanded','false');setSqueeze(false);exitOwnFullscreen();}
    v.addEventListener('loadedmetadata',function(){if(active()){dimensions();update();}});
    v.addEventListener('resize',function(){if(active())dimensions();});
    ['timeupdate','durationchange','volumechange','play','pause','playing','ended','seeked'].forEach(function(name){v.addEventListener(name,function(){update();if(name!=='timeupdate'&&name!=='durationchange')reveal();});});
    v.addEventListener('playing',function(){if(active()){$('playback-status').textContent='';$('playback-error').hidden=true;}});
    v.addEventListener('waiting',function(){if(active())$('playback-status').textContent='Buffering…';});
    v.addEventListener('error',function(){if(active()){$('playback-status').textContent='';$('playback-error').hidden=false;reveal();}});
    panel.addEventListener('pointermove',reveal);panel.addEventListener('mousemove',reveal);
    function recordTap(){if(tapWasHidden===null)tapWasHidden=hiddenControls();}
    v.addEventListener('pointerdown',recordTap);v.addEventListener('touchstart',recordTap,{passive:true});
    v.addEventListener('click',function(){var wasHidden=tapWasHidden;tapWasHidden=null;if(wasHidden||hiddenControls())reveal();else toggle();});
    panel.addEventListener('focusin',reveal);
    return {start:start,reset:reset,reveal:reveal,update:update,play:play,toggle:toggle,seek:seek,back:back,controlsHidden:hiddenControls};
  };
})();

/* Shared ES5 rating ribbon for TV, mobile, and desktop. Values come only from SQLite. */
(function () {
  'use strict';
  function valid(value, min, max) {
    return typeof value === 'number' && isFinite(value) && value >= min && value <= max;
  }
  function cell(label, value, scale, className) {
    var item = document.createElement('span'); item.className = 'rating-cell ' + className;
    var small = document.createElement('small'); small.textContent = label;
    var strong = document.createElement('strong');
    strong.textContent = value === null ? '—' : value;
    if (value !== null) { var denominator = document.createElement('span'); denominator.textContent = '/' + scale; strong.appendChild(denominator); }
    item.appendChild(small); item.appendChild(strong); return item;
  }
  window.movieScoresBanner = function (movie) {
    var audience = valid(movie.imdb_rating, 1, 10) ? movie.imdb_rating.toFixed(1) : null;
    var critic = valid(movie.metascore, 0, 100) && Math.floor(movie.metascore) === movie.metascore ? String(movie.metascore) : null;
    if (audience === null && critic === null) return null;
    var banner = document.createElement('span');
    banner.className = 'movie-score-banner'; banner.id = 'movie-scores-' + movie.id;
    banner.title = 'IMDb audience rating and Metacritic professional critic score via OMDb';
    banner.appendChild(cell('IMDb audience', audience, 10, 'audience'));
    banner.appendChild(cell('Metascore', critic, 100, 'critics'));
    return banner;
  };
})();

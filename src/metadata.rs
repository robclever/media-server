//! Optional public movie-rating enrichment. The catalog remains offline-first.
use crate::{App, now};
use rusqlite::{Connection, params};
use serde_json::Value;
use std::{
    io::Write,
    process::{Command, Stdio},
    sync::atomic::Ordering,
};

const DAY: i64 = 86400;
const SUCCESS_TTL: i64 = 30 * DAY;
const MISSING_TTL: i64 = 7 * DAY;
const ERROR_TTL: i64 = 3600;
const BATCH_LIMIT: i64 = 100;
const MATCHER_VERSION: i64 = 3;
const MAX_SEARCH_PAGES: usize = 10;
const REQUEST_BUDGET: usize = 600;
const DIRECT_RUNTIME_TOLERANCE: u32 = 1;
const MAX_DIRECT_RIVALS: usize = 20;

pub(crate) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS movie_metadata (
        movie_id INTEGER PRIMARY KEY REFERENCES movies(id) ON DELETE CASCADE,
        title TEXT NOT NULL, imdb_id TEXT, imdb_rating REAL CHECK(imdb_rating BETWEEN 1 AND 10),
        metascore INTEGER CHECK(metascore BETWEEN 0 AND 100),
        checked_at INTEGER NOT NULL, retry_after INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('matched','missing','ambiguous','error')),
        matcher_version INTEGER NOT NULL DEFAULT 0
    );",
    )?;
    let columns = db
        .prepare("PRAGMA table_info(movie_metadata)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    if !columns.iter().any(|column| column == "matcher_version") {
        db.execute_batch(
            "ALTER TABLE movie_metadata ADD COLUMN matcher_version INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq)]
struct Scores {
    imdb_id: String,
    audience: Option<f64>,
    critic: Option<u8>,
}

#[derive(Debug, Clone, PartialEq)]
enum Outcome {
    Matched(Scores),
    Missing,
    Ambiguous,
}

fn normalize(title: &str) -> String {
    title
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn split_title(title: &str) -> (&str, Option<&str>) {
    let title = title.trim();
    if let Some(prefix) = title.strip_suffix(')').or_else(|| title.strip_suffix(']')) {
        let delimiter = if title.ends_with(')') { '(' } else { '[' };
        if let Some((name, year)) = prefix.rsplit_once(delimiter)
            && year.len() == 4
            && year
                .parse::<u16>()
                .is_ok_and(|y| (1888..=2100).contains(&y))
            && !name.trim().is_empty()
        {
            return (name.trim(), Some(year));
        }
    }
    (title, None)
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("tt")
        .is_some_and(|n| (7..=10).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
}

fn response_ok(value: &Value) -> anyhow::Result<bool> {
    match value["Response"].as_str() {
        Some("True") => Ok(true),
        Some("False")
            if value["Error"]
                .as_str()
                .is_some_and(|e| e.to_ascii_lowercase().contains("not found")) =>
        {
            Ok(false)
        }
        _ => anyhow::bail!("metadata provider returned an error"),
    }
}

fn parse_scores(value: &Value, expected_id: &str) -> anyhow::Result<Outcome> {
    if !response_ok(value)? {
        return Ok(Outcome::Missing);
    }
    anyhow::ensure!(
        value["imdbID"].as_str() == Some(expected_id) && value["Type"].as_str() == Some("movie"),
        "metadata identity mismatch"
    );
    let audience = value["imdbRating"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|s| s.is_finite() && (1.0..=10.0).contains(s));
    let critic = value["Metascore"]
        .as_str()
        .and_then(|s| s.parse::<u8>().ok())
        .filter(|s| *s <= 100);
    Ok(Outcome::Matched(Scores {
        imdb_id: expected_id.to_owned(),
        audience,
        critic,
    }))
}

/// Only remove technical suffixes that cannot identify a different production.
fn strip_release_tags(mut title: &str) -> &str {
    loop {
        let trimmed = title.trim();
        let Some(prefix) = trimmed
            .strip_suffix(')')
            .or_else(|| trimmed.strip_suffix(']'))
        else {
            return trimmed;
        };
        let delimiter = if trimmed.ends_with(')') { '(' } else { '[' };
        let Some((name, tag)) = prefix.rsplit_once(delimiter) else {
            return trimmed;
        };
        if !matches!(
            normalize(tag).as_str(),
            "dvd"
                | "bluray"
                | "1080p"
                | "720p"
                | "480p"
                | "4k"
                | "uhd"
                | "directorscut"
                | "extendededition"
                | "theatricalcut"
        ) {
            return trimmed;
        }
        title = name;
    }
}

fn title_words(title: &str) -> Vec<String> {
    let mut text = String::new();
    for ch in title.chars().flat_map(char::to_lowercase) {
        if ch.is_alphanumeric() {
            text.push(ch);
        } else if ch == '&' {
            text.push_str(" and ");
        } else if ch != '\'' && ch != '’' {
            text.push(' ');
        }
    }
    text.split_whitespace().map(str::to_owned).collect()
}

fn core_words(title: &str) -> Vec<String> {
    title_words(title)
        .into_iter()
        .filter(|w| !matches!(w.as_str(), "a" | "an" | "the"))
        .collect()
}

fn episodic(title: &str) -> bool {
    let words = title_words(title);
    words
        .first()
        .is_some_and(|w| w == "episode" || w == "season")
        || words.windows(2).any(|w| {
            matches!(w[0].as_str(), "disc" | "disk" | "season")
                && w[1].bytes().all(|b| b.is_ascii_digit())
        })
        || words.iter().any(|w| {
            w.strip_prefix('s')
                .and_then(|w| w.split_once('e'))
                .is_some_and(|(s, e)| {
                    !s.is_empty()
                        && !e.is_empty()
                        && s.bytes().all(|b| b.is_ascii_digit())
                        && e.bytes().all(|b| b.is_ascii_digit())
                })
        })
}

// One insertion, deletion, substitution or adjacent transposition; never change
// numbers or short words that frequently differentiate sequels and names.
fn one_typo(a: &str, b: &str) -> bool {
    if a == b
        || a.chars().count().min(b.chars().count()) < 5
        || a.chars().chain(b.chars()).any(|c| c.is_numeric())
    {
        return false;
    }
    let a: Vec<_> = a.chars().collect();
    let b: Vec<_> = b.chars().collect();
    if a.len() == b.len() {
        let diff: Vec<_> = (0..a.len()).filter(|&i| a[i] != b[i]).collect();
        return diff.len() == 1
            || (diff.len() == 2
                && diff[1] == diff[0] + 1
                && a[diff[0]] == b[diff[1]]
                && a[diff[1]] == b[diff[0]]);
    }
    let (short, long) = if a.len() < b.len() {
        (&a, &b)
    } else {
        (&b, &a)
    };
    long.len() == short.len() + 1
        && (0..long.len()).any(|i| long[..i].iter().chain(&long[i + 1..]).eq(short.iter()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum MatchRank {
    Typo,
    Canonical,
    Exact,
}

fn rank_title(name: &str, candidate: &str) -> Option<MatchRank> {
    if normalize(name) == normalize(candidate) {
        return Some(MatchRank::Exact);
    }
    let a = core_words(name);
    let b = core_words(candidate);
    // Avoid one-word/article-only guesses: even small alterations can change identity.
    if a.len() < 2 || b.len() < 2 || a.concat().chars().count() < 8 {
        return None;
    }
    if a.concat() == b.concat() {
        return Some(MatchRank::Canonical);
    }
    if a.len() != b.len() || a.concat().chars().count() < 12 {
        return None;
    }
    let differences: Vec<_> = a.iter().zip(&b).filter(|(a, b)| a != b).collect();
    if differences.len() == 1
        && one_typo(differences[0].0, differences[0].1)
        && a.iter()
            .zip(&b)
            .filter(|(a, b)| a == b && a.chars().count() >= 4)
            .count()
            >= 1
    {
        return Some(MatchRank::Typo);
    }
    None
}

#[derive(Debug, Clone)]
struct Candidate {
    title: String,
    year: String,
    id: String,
}

/// A search must be complete to establish uniqueness. Never trust the first hit.
fn search_candidates(
    fetch: &mut impl FnMut(&[(&str, &str)]) -> anyhow::Result<Value>,
    name: &str,
    year: Option<&str>,
) -> anyhow::Result<Option<Vec<Candidate>>> {
    let mut candidates = Vec::new();
    let mut total = 0;
    for page in 1..=MAX_SEARCH_PAGES {
        let page_str = page.to_string();
        let mut fields = vec![("s", name), ("type", "movie"), ("page", &page_str)];
        if let Some(year) = year {
            fields.push(("y", year));
        }
        let result = fetch(&fields)?;
        if result["Response"].as_str() == Some("False")
            && result["Error"]
                .as_str()
                .is_some_and(|e| e.to_ascii_lowercase().contains("too many results"))
        {
            return Ok(None);
        }
        if !response_ok(&result)? {
            anyhow::ensure!(page == 1, "incomplete search results");
            return Ok(Some(Vec::new()));
        }
        if page == 1 {
            total = result["totalResults"]
                .as_str()
                .and_then(|s| s.parse::<usize>().ok())
                .ok_or_else(|| anyhow::anyhow!("missing result count"))?;
            if total > MAX_SEARCH_PAGES * 10 {
                return Ok(None);
            }
        }
        let entries = result["Search"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("missing search results"))?;
        anyhow::ensure!(
            entries.len() == (total.saturating_sub((page - 1) * 10)).min(10),
            "incomplete search results"
        );
        for entry in entries {
            if entry["Type"].as_str() == Some("movie")
                && let (Some(title), Some(candidate_year), Some(id)) = (
                    entry["Title"].as_str(),
                    entry["Year"].as_str(),
                    entry["imdbID"].as_str(),
                )
                && valid_id(id)
                && year.is_none_or(|y| candidate_year == y)
            {
                candidates.push(Candidate {
                    title: title.to_owned(),
                    year: candidate_year.to_owned(),
                    id: id.to_owned(),
                });
            }
        }
        if total <= page * 10 {
            break;
        }
    }
    Ok(Some(candidates))
}

fn provider_runtime(value: &Value) -> Option<u32> {
    value["Runtime"]
        .as_str()?
        .strip_suffix(" min")?
        .parse::<u32>()
        .ok()
        .filter(|m| *m > 0)
}

fn detail(
    fetch: &mut impl FnMut(&[(&str, &str)]) -> anyhow::Result<Value>,
    candidate: &Candidate,
) -> anyhow::Result<Value> {
    let value = fetch(&[("i", &candidate.id), ("type", "movie")])?;
    if response_ok(&value)? {
        anyhow::ensure!(
            value["imdbID"].as_str() == Some(&candidate.id)
                && value["Type"].as_str() == Some("movie"),
            "metadata identity mismatch"
        );
        anyhow::ensure!(
            value["Title"]
                .as_str()
                .is_none_or(|t| normalize(t) == normalize(&candidate.title))
                && value["Year"].as_str().is_none_or(|y| y == candidate.year),
            "metadata title or year mismatch"
        );
    }
    Ok(value)
}

fn resolve_candidates(
    fetch: &mut impl FnMut(&[(&str, &str)]) -> anyhow::Result<Value>,
    name: &str,
    year: Option<&str>,
    runtime: Option<u32>,
    candidates: &std::collections::BTreeMap<String, Candidate>,
) -> anyhow::Result<Outcome> {
    let ranked: Vec<_> = candidates
        .values()
        .filter_map(|c| rank_title(name, &c.title).map(|rank| (rank, c)))
        .collect();
    let Some(best) = ranked.iter().map(|(r, _)| *r).max() else {
        return Ok(Outcome::Missing);
    };
    // Exact titles always win. For fallback ranks, do not silently prefer a
    // slightly different spelling over another plausible title.
    let top: Vec<_> = ranked
        .iter()
        .filter(|(r, _)| *r == best || (best == MatchRank::Canonical && *r == MatchRank::Typo))
        .map(|(_, c)| *c)
        .collect();
    if top.len() == 1 {
        let candidate = top[0];
        let value = detail(fetch, candidate)?;
        if best == MatchRank::Typo
            && year.is_none()
            && runtime
                .zip(provider_runtime(&value))
                .is_none_or(|(a, b)| a.abs_diff(b) > 3)
        {
            return Ok(Outcome::Ambiguous);
        }
        // A large runtime disagreement is a warning for non-exact title matches.
        if best != MatchRank::Exact
            && runtime
                .zip(provider_runtime(&value))
                .is_some_and(|(a, b)| a.abs_diff(b) > 8)
        {
            return Ok(Outcome::Ambiguous);
        }
        return parse_scores(&value, &candidate.id);
    }
    // Disambiguate remakes only when the local file runtime agrees closely with
    // exactly one candidate, and ALL competitors have known, clearly different runtimes.
    let Some(runtime) = runtime.filter(|m| *m >= 40) else {
        return Ok(Outcome::Ambiguous);
    };
    if top.len() > 5 || best == MatchRank::Typo {
        return Ok(Outcome::Ambiguous);
    }
    let mut agreed = None;
    for candidate in top {
        let value = detail(fetch, candidate)?;
        let Some(minutes) = provider_runtime(&value) else {
            return Ok(Outcome::Ambiguous);
        };
        let delta = runtime.abs_diff(minutes);
        if delta <= 3 {
            if rank_title(name, &candidate.title) != Some(best) {
                return Ok(Outcome::Ambiguous);
            }
            if agreed.is_some() {
                return Ok(Outcome::Ambiguous);
            }
            agreed = Some(parse_scores(&value, &candidate.id)?);
        } else if delta < 8 {
            return Ok(Outcome::Ambiguous);
        }
    }
    Ok(agreed.unwrap_or(Outcome::Ambiguous))
}

/// Resolve an unresolved search using OMDb's direct title endpoint. Require a
/// full-title match, a valid movie identity/year and independent local duration.
/// Reject known competing releases with a plausible duration, even if the
/// provider's direct endpoint prefers one.
fn direct_fallback(
    fetch: &mut impl FnMut(&[(&str, &str)]) -> anyhow::Result<Value>,
    title: &str,
    name: &str,
    year: Option<&str>,
    runtime: Option<u32>,
    candidates: &std::collections::BTreeMap<String, Candidate>,
) -> anyhow::Result<Option<Outcome>> {
    let Some(runtime) = runtime.filter(|m| *m >= 40) else {
        return Ok(None);
    };
    let original = name
        .strip_suffix(')')
        .and_then(|s| s.rsplit_once('('))
        .filter(|(base, tag)| !base.trim().is_empty() && tag.eq_ignore_ascii_case("original"))
        .map(|(base, _)| base.trim());
    let query = original.unwrap_or(name);
    let mut queries = vec![query.to_owned()];
    // Some filenames use parentheses around a year that is actually part of
    // the official title (e.g. Fantasia (2000)). Never drop the number or year
    // constraint: the returned title must include that number and year agree.
    if year.is_some() && normalize(title) != normalize(name) {
        queries.push(title_words(title).join(" "));
    }
    for query in queries {
        let mut fields = vec![("t", query.as_str()), ("type", "movie")];
        if let Some(year) = year {
            fields.push(("y", year));
        }
        let value = fetch(&fields)?;
        if !response_ok(&value)? {
            continue;
        }
        let (Some(id), Some(found_title), Some(found_year)) = (
            value["imdbID"].as_str(),
            value["Title"].as_str(),
            value["Year"].as_str(),
        ) else {
            continue;
        };
        if !valid_id(id)
            || value["Type"].as_str() != Some("movie")
            || normalize(found_title) != normalize(&query)
            || !found_year
                .parse::<u16>()
                .is_ok_and(|y| (1888..=2100).contains(&y))
            || year.is_some_and(|y| found_year != y)
            || provider_runtime(&value)
                .is_none_or(|minutes| runtime.abs_diff(minutes) > DIRECT_RUNTIME_TOLERANCE)
        {
            continue;
        }

        // Examine available same-title alternatives; the provider's first hit
        // and duration cannot distinguish two similarly long releases.
        let original_candidates;
        let alternatives: Vec<&Candidate> = if original.is_some() {
            // "Original" is a user annotation, not an official title. Only use
            // it when we can establish that the direct result is the earliest
            // exact-name release in a complete search.
            let Some(results) = search_candidates(fetch, &query, year)? else {
                continue;
            };
            original_candidates = results;
            if !original_candidates.iter().any(|c| c.id == id)
                || original_candidates.iter().any(|c| {
                    normalize(&c.title) == normalize(found_title) && c.year.as_str() < found_year
                })
            {
                continue;
            }
            original_candidates.iter().collect()
        } else {
            candidates.values().collect()
        };
        let rivals: Vec<_> = alternatives
            .into_iter()
            .filter(|c| c.id != id && normalize(&c.title) == normalize(found_title))
            .collect();
        if rivals.len() > MAX_DIRECT_RIVALS {
            continue;
        }
        let mut conflict = false;
        for candidate in rivals {
            let rival = detail(fetch, candidate)?;
            if provider_runtime(&rival).is_some_and(|m| runtime.abs_diff(m) <= 3) {
                conflict = true;
                break;
            }
        }
        if !conflict {
            return Ok(Some(parse_scores(&value, id)?));
        }
    }
    Ok(None)
}

/// Resolve exact normalized titles first. On a miss, retry cleaned titles and
/// distinctive words, then a duration-verified direct title lookup.
fn lookup(
    mut fetch: impl FnMut(&[(&str, &str)]) -> anyhow::Result<Value>,
    title: &str,
    known: Option<&str>,
    runtime: Option<u32>,
) -> anyhow::Result<Outcome> {
    if let Some(id) = known.filter(|id| valid_id(id)) {
        return parse_scores(&fetch(&[("i", id), ("type", "movie")])?, id);
    }
    let title = strip_release_tags(title);
    let (name, year) = split_title(title);
    let name = strip_release_tags(name);
    if normalize(name).is_empty() || episodic(name) {
        return Ok(Outcome::Missing);
    }
    let initial = search_candidates(&mut fetch, name, year)?;
    let broad = initial.is_none();
    let mut candidates: std::collections::BTreeMap<_, _> = initial
        .unwrap_or_default()
        .into_iter()
        .map(|c| (c.id.clone(), c))
        .collect();
    if !broad
        && !candidates
            .values()
            .any(|c| rank_title(name, &c.title) == Some(MatchRank::Exact))
    {
        let cleaned = title_words(name).join(" ");
        let mut queries = Vec::new();
        if !cleaned.eq_ignore_ascii_case(name) {
            queries.push(cleaned);
        }
        let mut tokens: Vec<_> = core_words(name)
            .into_iter()
            .filter(|w| w.chars().count() >= 6 && !w.chars().any(|c| c.is_numeric()))
            .collect();
        tokens.sort_by_key(|w| std::cmp::Reverse(w.chars().count()));
        for word in tokens {
            if queries.len() >= 3 {
                break;
            }
            if !word.eq_ignore_ascii_case(name) && !queries.contains(&word) {
                queries.push(word);
            }
        }
        for query in queries {
            if let Some(results) = search_candidates(&mut fetch, &query, year)? {
                for c in results {
                    candidates.insert(c.id.clone(), c);
                }
            }
        }
    }
    let result = if broad {
        Outcome::Ambiguous
    } else {
        resolve_candidates(&mut fetch, name, year, runtime, &candidates)?
    };
    if matches!(result, Outcome::Matched(_)) {
        return Ok(result);
    }
    Ok(direct_fallback(&mut fetch, title, name, year, runtime, &candidates)?.unwrap_or(result))
}

fn encoded(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// curl is already installed in the production image. Send the request config
/// over stdin so the API key is not exposed in argv or process output.
fn request(key: &str, fields: &[(&str, &str)]) -> anyhow::Result<Value> {
    let mut url = format!("https://www.omdbapi.com/?apikey={}&r=json", encoded(key));
    for (name, value) in fields {
        url.push_str(&format!("&{}={}", encoded(name), encoded(value)));
    }
    let mut child = Command::new("curl")
        .args([
            "-q",
            "--config",
            "-",
            "--proto",
            "=https",
            "--silent",
            "--fail",
            "--connect-timeout",
            "3",
            "--max-time",
            "8",
            "--max-filesize",
            "1048576",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let write = child
        .stdin
        .take()
        .ok_or_else(|| anyhow::anyhow!("missing provider stdin"))?
        .write_all(format!("url = \"{url}\"\n").as_bytes());
    if let Err(e) = write {
        let _ = child.kill();
        let _ = child.wait();
        return Err(e.into());
    }
    let response = child.wait_with_output()?;
    anyhow::ensure!(response.status.success(), "metadata request failed");
    Ok(serde_json::from_slice(&response.stdout)?)
}

#[derive(Debug)]
struct Pending {
    id: i64,
    title: String,
    known: Option<String>,
    source: String,
    path: String,
}

fn due(db: &Connection, time: i64) -> rusqlite::Result<Vec<Pending>> {
    let mut stmt = db.prepare(
        "SELECT m.id,m.title,e.imdb_id,m.source,m.path FROM movies m
        LEFT JOIN movie_metadata e ON e.movie_id=m.id AND e.title=m.title
        WHERE m.present=1 AND (e.movie_id IS NULL OR e.retry_after<=?1 OR (e.imdb_id IS NULL AND e.status IN ('missing','ambiguous') AND e.matcher_version<?3))
        ORDER BY (e.movie_id IS NOT NULL), e.retry_after, m.id LIMIT ?2",
    )?;
    stmt.query_map(params![time, BATCH_LIMIT, MATCHER_VERSION], |r| {
        Ok(Pending {
            id: r.get(0)?,
            title: r.get(1)?,
            known: r.get(2)?,
            source: r.get(3)?,
            path: r.get(4)?,
        })
    })?
    .collect()
}

fn cache(
    db: &Connection,
    movie: &Pending,
    time: i64,
    result: &anyhow::Result<Outcome>,
) -> rusqlite::Result<()> {
    let (status, id, audience, critic, ttl) = match result {
        Ok(Outcome::Matched(s)) => (
            "matched",
            Some(s.imdb_id.as_str()),
            s.audience,
            s.critic,
            if s.audience.is_some() && s.critic.is_some() {
                SUCCESS_TTL
            } else {
                MISSING_TTL
            },
        ),
        Ok(Outcome::Missing) => ("missing", None, None, None, MISSING_TTL),
        Ok(Outcome::Ambiguous) => ("ambiguous", None, None, None, MISSING_TTL),
        Err(_) => ("error", None, None, None, ERROR_TTL),
    };
    // Guard a concurrent rename or deletion. On a temporary error preserve
    // previously verified scores for the same title, but never for a changed title.
    db.execute("INSERT INTO movie_metadata(movie_id,title,imdb_id,imdb_rating,metascore,checked_at,retry_after,status,matcher_version)
        SELECT id,title,?3,?4,?5,?6,?7,?8,?9 FROM movies WHERE id=?1 AND title=?2 AND present=1
        ON CONFLICT(movie_id) DO UPDATE SET
        title=excluded.title,
        imdb_id=CASE WHEN excluded.status='error' AND movie_metadata.title=excluded.title THEN movie_metadata.imdb_id ELSE excluded.imdb_id END,
        imdb_rating=CASE WHEN excluded.status='error' AND movie_metadata.title=excluded.title THEN movie_metadata.imdb_rating ELSE excluded.imdb_rating END,
        metascore=CASE WHEN excluded.status='error' AND movie_metadata.title=excluded.title THEN movie_metadata.metascore ELSE excluded.metascore END,
        checked_at=excluded.checked_at,retry_after=excluded.retry_after,status=excluded.status,matcher_version=excluded.matcher_version",
        params![movie.id,movie.title,id,audience,critic,time,time+ttl,status,MATCHER_VERSION])?;
    Ok(())
}

/// Read only the duration of an indexed local file. No media bytes are sent
/// to the provider. A missing/invalid probe leaves fuzzy matches conservative.
fn local_runtime(app: &App, movie: &Pending) -> Option<u32> {
    let root = app.media.get(&movie.source)?;
    let path = root.join(&movie.path).canonicalize().ok()?;
    if !path.starts_with(root) || !path.is_file() {
        return None;
    }
    let mut child = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                let output = child.wait_with_output().ok()?;
                let seconds = std::str::from_utf8(&output.stdout)
                    .ok()?
                    .trim()
                    .parse::<f64>()
                    .ok()?;
                return ((60.0..=86400.0).contains(&seconds))
                    .then(|| (seconds / 60.0).round() as u32);
            }
            Ok(Some(_)) => return None,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(25))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn refresh(
    app: &App,
    mut fetch: impl FnMut(&[(&str, &str)]) -> anyhow::Result<Value>,
    time: i64,
) -> anyhow::Result<()> {
    let pending = due(&app.db.lock().unwrap(), time)?;
    let mut requests = 0;
    for movie in pending {
        if requests >= REQUEST_BUDGET {
            break;
        }
        let runtime = if movie.known.is_none() && !episodic(&movie.title) {
            local_runtime(app, &movie)
        } else {
            None
        };
        let result = lookup(
            |fields| {
                requests += 1;
                fetch(fields)
            },
            &movie.title,
            movie.known.as_deref(),
            runtime,
        );
        cache(&app.db.lock().unwrap(), &movie, time, &result)?;
        // Provider/key/network failures should not cause a request storm.
        if result.is_err() {
            anyhow::bail!("movie-rating provider temporarily unavailable");
        }
    }
    Ok(())
}

pub(crate) fn queue(app: App) {
    let Some(key) = app.metadata_key.clone() else {
        return;
    };
    // 0 = idle, 1 = running, 2 = running with a new scan/title change queued.
    loop {
        let state = app.metadata_work.load(Ordering::Acquire);
        let next = if state == 0 { 1 } else { 2 };
        if app
            .metadata_work
            .compare_exchange(state, next, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            if state != 0 {
                return;
            }
            break;
        }
    }
    tokio::task::spawn_blocking(move || {
        loop {
            if refresh(&app, |fields| request(&key, fields), now()).is_err() {
                eprintln!(
                    "Optional movie-rating refresh did not finish; scan and playback remain available."
                );
                app.metadata_work.store(0, Ordering::Release);
                return;
            }
            if app
                .metadata_work
                .compare_exchange(1, 0, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                return;
            }
            app.metadata_work.store(1, Ordering::Release);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn entry(name: &str, year: &str, id: &str) -> Value {
        json!({"Title":name,"Year":year,"imdbID":id,"Type":"movie"})
    }
    fn search(entries: Vec<Value>) -> Value {
        json!({"Response":"True","totalResults":entries.len().to_string(),"Search":entries})
    }
    fn details(a: &str, c: &str, id: &str) -> Value {
        json!({"Response":"True","imdbID":id,"Type":"movie","imdbRating":a,"Metascore":c})
    }
    #[test]
    fn exact_title_and_year_and_valid_scores() {
        let mut calls = 0;
        let result = lookup(
            |fields| {
                calls += 1;
                if calls == 1 {
                    assert!(fields.contains(&("y", "1999")));
                    Ok(search(vec![
                        entry("The Film!", "1999", "tt1234567"),
                        entry("The Film", "2001", "tt1234568"),
                    ]))
                } else {
                    assert!(fields.contains(&("i", "tt1234567")));
                    Ok(details("8.1", "83", "tt1234567"))
                }
            },
            "The Film (1999)",
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            result,
            Outcome::Matched(Scores {
                imdb_id: "tt1234567".into(),
                audience: Some(8.1),
                critic: Some(83)
            })
        );
        assert_eq!(calls, 2);
    }
    #[test]
    fn ambiguous_or_unmatched_title_is_never_guessed() {
        let results = search(vec![
            entry("Film", "2001", "tt1234567"),
            entry("Film", "2020", "tt1234568"),
        ]);
        assert_eq!(
            lookup(|_| Ok(results.clone()), "Film", None, None).unwrap(),
            Outcome::Ambiguous
        );
        assert_eq!(
            lookup(|_| Ok(results.clone()), "Different Film", None, None).unwrap(),
            Outcome::Missing
        );
        assert_eq!(
            lookup(
                |_| Ok(json!({"Response":"False","Error":"Movie not found!"})),
                "Film",
                None,
                None
            )
            .unwrap(),
            Outcome::Missing
        );
    }
    fn with_runtime(id: &str, title: &str, year: &str, minutes: u32) -> Value {
        let mut value = details("8.1", "83", id);
        value["Title"] = json!(title);
        value["Year"] = json!(year);
        value["Runtime"] = json!(format!("{minutes} min"));
        value
    }
    fn result_id(result: Outcome) -> Option<String> {
        match result {
            Outcome::Matched(s) => Some(s.imdb_id),
            _ => None,
        }
    }
    #[test]
    fn fallback_search_handles_punctuation_articles_and_release_tags() {
        for (local, provider, query, year) in [
            (
                "Mr Peabody and Sherman",
                "Mr. Peabody & Sherman",
                "peabody",
                "2014",
            ),
            (
                "Spirit - Stallion of Cimarron",
                "Spirit: Stallion of the Cimarron",
                "cimarron",
                "2002",
            ),
            (
                "How to Train Your Dragon - The Hidden World",
                "How to Train Your Dragon: The Hidden World",
                "how to train your dragon the hidden world",
                "2019",
            ),
            (
                "The Adventure (2001) [1080p]",
                "The Adventure",
                "The Adventure",
                "2001",
            ),
        ] {
            let result = lookup(
                |fields| {
                    if fields.contains(&("i", "tt1234567")) {
                        return Ok(with_runtime("tt1234567", provider, year, 95));
                    }
                    if fields.contains(&("s", query)) {
                        Ok(search(vec![entry(provider, year, "tt1234567")]))
                    } else {
                        Ok(json!({"Response":"False","Error":"Movie not found!"}))
                    }
                },
                local,
                None,
                Some(95),
            )
            .unwrap();
            assert_eq!(result_id(result).as_deref(), Some("tt1234567"), "{local}");
        }
    }
    #[test]
    fn typo_needs_independent_runtime_or_release_year() {
        let run = |title, runtime| {
            lookup(
                |fields| {
                    if fields.contains(&("i", "tt1234567")) {
                        Ok(with_runtime(
                            "tt1234567",
                            "Wonderful Adventure",
                            "2001",
                            101,
                        ))
                    } else {
                        Ok(search(vec![entry(
                            "Wonderful Adventure",
                            "2001",
                            "tt1234567",
                        )]))
                    }
                },
                title,
                None,
                runtime,
            )
            .unwrap()
        };
        assert_eq!(
            result_id(run("Wonderufl Adventure", Some(100))).as_deref(),
            Some("tt1234567")
        );
        assert_eq!(run("Wonderufl Adventure", None), Outcome::Ambiguous);
        assert_eq!(run("Wonderufl Adventure", Some(75)), Outcome::Ambiguous);
        assert_eq!(
            result_id(run("Wonderufl Adventure (2001)", None)).as_deref(),
            Some("tt1234567")
        );
        assert_eq!(
            run("Wonderufl Adventure (2002)", Some(101)),
            Outcome::Missing
        );
    }
    #[test]
    fn no_loose_match_for_sequels_or_discs_or_unrelated_titles() {
        for (local, candidate) in [
            ("Dragon Adventure 2", "Dragon Adventure 3"),
            ("Desert Adventure", "Desert Adventure 2"),
            ("The Little Pony", "The Big Pony"),
            ("Avatar", "Avatars"),
            ("Fantasia 2000", "Fantasia"),
        ] {
            assert_eq!(rank_title(local, candidate), None, "{local} vs {candidate}");
        }
        for local in [
            "Daniel Tiger (Disc 1)",
            "1923 S1E8 Nothing Left to Lose",
            "Episode 2 - Exodus",
        ] {
            assert_eq!(
                lookup(
                    |_| panic!("No movie search for episodes"),
                    local,
                    None,
                    Some(95)
                )
                .unwrap(),
                Outcome::Missing
            );
        }
    }
    #[test]
    fn exact_remakes_only_resolve_with_clear_runtime_separation() {
        let run = |runtime, second_minutes| {
            lookup(
                |fields| {
                    if fields.contains(&("i", "tt1234567")) {
                        Ok(with_runtime("tt1234567", "The Film", "1999", 100))
                    } else if fields.contains(&("i", "tt1234568")) {
                        let mut value =
                            with_runtime("tt1234568", "The Film", "2020", second_minutes);
                        if second_minutes == 0 {
                            value["Runtime"] = json!("N/A");
                        }
                        Ok(value)
                    } else {
                        Ok(search(vec![
                            entry("The Film", "1999", "tt1234567"),
                            entry("The Film", "2020", "tt1234568"),
                        ]))
                    }
                },
                "The Film",
                None,
                runtime,
            )
            .unwrap()
        };
        assert_eq!(result_id(run(Some(100), 120)).as_deref(), Some("tt1234567"));
        assert_eq!(run(Some(100), 102), Outcome::Ambiguous);
        assert_eq!(run(Some(100), 106), Outcome::Ambiguous);
        assert_eq!(run(Some(100), 0), Outcome::Ambiguous);
        assert_eq!(run(None, 120), Outcome::Ambiguous);
    }
    #[test]
    fn never_use_first_page_of_broad_or_incomplete_query() {
        assert_eq!(lookup(|_| Ok(json!({"Response":"True","totalResults":"101","Search":[entry("Film","2000","tt1234567")]})),"Film",None,None).unwrap(),Outcome::Ambiguous);
        assert!(lookup(|_| Ok(json!({"Response":"True","totalResults":"11","Search":[entry("Film","2000","tt1234567")]})),"Film",None,None).is_err());
        let result = lookup(|fields| {
            if fields.contains(&("i","tt1234567")) { return Ok(with_runtime("tt1234567","Film","2000",100)); }
            if fields.contains(&("page","1")) { return Ok(json!({"Response":"True","totalResults":"11","Search":[entry("Film","2000","tt1234567"),entry("Extra A","2000","tt1234501"),entry("Extra B","2000","tt1234502"),entry("Extra C","2000","tt1234503"),entry("Extra D","2000","tt1234504"),entry("Extra E","2000","tt1234505"),entry("Extra F","2000","tt1234506"),entry("Extra G","2000","tt1234507"),entry("Extra H","2000","tt1234508"),entry("Extra I","2000","tt1234509")]})); }
            Ok(json!({"Response":"True","totalResults":"11","Search":[entry("Film","2020","tt1234568")]}))
        },"Film",None,None).unwrap();
        assert_eq!(result, Outcome::Ambiguous);
    }
    #[test]
    fn direct_title_fallback_requires_exact_title_year_and_duration() {
        let run = |local: &str, runtime, candidate: Value| {
            lookup(
                |fields| {
                    if fields.iter().any(|(k, _)| *k == "t") {
                        Ok(candidate.clone())
                    } else {
                        Ok(json!({"Response":"False","Error":"Too many results."}))
                    }
                },
                local,
                None,
                runtime,
            )
            .unwrap()
        };
        let bambi = with_runtime("tt0034492", "Bambi", "1942", 69);
        assert_eq!(
            result_id(run("Bambi", Some(70), bambi.clone())).as_deref(),
            Some("tt0034492")
        );
        assert_eq!(run("Bambi", None, bambi.clone()), Outcome::Ambiguous);
        assert_eq!(run("Bambi", Some(71), bambi.clone()), Outcome::Ambiguous);
        assert_eq!(run("Bambi 2", Some(69), bambi.clone()), Outcome::Ambiguous);
        assert_eq!(run("Bambi (2020)", Some(69), bambi), Outcome::Ambiguous);
        let mut no_runtime = with_runtime("tt0034492", "Bambi", "1942", 69);
        no_runtime["Runtime"] = json!("N/A");
        assert_eq!(run("Bambi", Some(69), no_runtime), Outcome::Ambiguous);
        let mut series = with_runtime("tt0034492", "Bambi", "1942", 69);
        series["Type"] = json!("series");
        assert_eq!(run("Bambi", Some(69), series), Outcome::Ambiguous);
        let fantasia = with_runtime("tt0120910", "Fantasia 2000", "2000", 75);
        assert_eq!(
            result_id(run("Fantasia (2000)", Some(75), fantasia)).as_deref(),
            Some("tt0120910")
        );
    }

    #[test]
    fn direct_title_fallback_does_not_override_known_close_remake() {
        let run = |rival_runtime| {
            lookup(
                |fields| {
                    if fields.contains(&("t", "Film")) || fields.contains(&("i", "tt1234567")) {
                        Ok(with_runtime("tt1234567", "Film", "1999", 100))
                    } else if fields.contains(&("i", "tt1234568")) {
                        let mut v = with_runtime("tt1234568", "Film", "2020", rival_runtime);
                        if rival_runtime == 0 {
                            v["Runtime"] = json!("N/A");
                        }
                        Ok(v)
                    } else {
                        Ok(search(vec![
                            entry("Film", "1999", "tt1234567"),
                            entry("Film", "2020", "tt1234568"),
                        ]))
                    }
                },
                "Film",
                None,
                Some(100),
            )
            .unwrap()
        };
        assert_eq!(run(102), Outcome::Ambiguous);
        assert_eq!(result_id(run(0)).as_deref(), Some("tt1234567"));
    }

    #[test]
    fn direct_lookup_checks_many_same_name_shorts_and_rejects_close_feature() {
        // Search results can include numerous unrelated shorts using the
        // same title. Do not reject a feature only because it is popular.
        let run = |close_rival: bool| {
            lookup(
                |fields| {
                    if fields.contains(&("t", "AVATAR")) || fields.contains(&("i", "tt0499549")) {
                        return Ok(with_runtime("tt0499549", "Avatar", "2009", 162));
                    }
                    if let Some((_, id)) = fields.iter().find(|(k, _)| *k == "i") {
                        let minutes = if close_rival && *id == "tt1234506" {
                            161
                        } else {
                            10
                        };
                        return Ok(with_runtime(id, "Avatar", "2020", minutes));
                    }
                    let mut entries = vec![entry("Avatar", "2009", "tt0499549")];
                    for n in 1..=6 {
                        entries.push(entry("Avatar", "2020", &format!("tt123450{n}")));
                    }
                    Ok(search(entries))
                },
                "AVATAR",
                None,
                Some(162),
            )
            .unwrap()
        };
        assert_eq!(result_id(run(false)).as_deref(), Some("tt0499549"));
        assert_eq!(run(true), Outcome::Ambiguous);
    }

    #[test]
    fn original_annotation_requires_earliest_exact_title_with_runtime() {
        let run = |direct_year: &str, direct_id: &str| {
            lookup(
                |fields| {
                    if fields.contains(&("t", "Fantasia")) {
                        Ok(with_runtime(direct_id, "Fantasia", direct_year, 124))
                    } else if fields.contains(&("s", "Fantasia")) {
                        Ok(search(vec![
                            entry("Fantasia", "1941", "tt0032455"),
                            entry("Fantasia", "2020", "tt1234567"),
                        ]))
                    } else if fields.contains(&("i", "tt1234567")) {
                        Ok(with_runtime("tt1234567", "Fantasia", "2020", 90))
                    } else {
                        Ok(json!({"Response":"False","Error":"Movie not found!"}))
                    }
                },
                "Fantasia (Original)",
                None,
                Some(124),
            )
            .unwrap()
        };
        assert_eq!(
            result_id(run("1941", "tt0032455")).as_deref(),
            Some("tt0032455")
        );
        assert_eq!(run("2020", "tt1234567"), Outcome::Missing);
    }

    #[test]
    fn old_negative_cache_is_retried_once_but_known_ids_remain_cached() {
        let tmp = tempfile::tempdir().unwrap();
        let media = tmp.path().join("media");
        std::fs::create_dir(&media).unwrap();
        for file in ["Unknown.mp4", "Known.mp4"] {
            std::fs::write(media.join(file), b"test").unwrap();
        }
        let app = App::open(media, tmp.path().join("data"), false).unwrap();
        app.scan().unwrap();
        let db = app.db.lock().unwrap();
        db.execute("INSERT INTO movie_metadata (movie_id,title,imdb_id,checked_at,retry_after,status) SELECT id,title,CASE WHEN title='Known' THEN 'tt1234567' END,1,100000,CASE WHEN title='Known' THEN 'matched' ELSE 'missing' END FROM movies",[]).unwrap();
        let pending = due(&db, 2).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].title, "Unknown");
        cache(&db, &pending[0], 2, &Ok(Outcome::Missing)).unwrap();
        assert!(due(&db, 3).unwrap().is_empty());
    }
    #[test]
    fn missing_invalid_and_partial_scores_never_become_zero() {
        for (a, c, expected_a, expected_c) in [
            ("N/A", "N/A", None, None),
            ("NaN", "101", None, None),
            ("7.5", "N/A", Some(7.5), None),
            ("N/A", "0", None, Some(0)),
        ] {
            assert_eq!(
                parse_scores(&details(a, c, "tt1234567"), "tt1234567").unwrap(),
                Outcome::Matched(Scores {
                    imdb_id: "tt1234567".into(),
                    audience: expected_a,
                    critic: expected_c
                })
            );
        }
        assert!(parse_scores(&details("8", "90", "tt1234568"), "tt1234567").is_err());
        assert!(
            lookup(
                |_| Ok(json!({"Response":"False","Error":"Invalid API key!"})),
                "Film",
                None,
                None
            )
            .is_err()
        );
    }
    #[test]
    fn cache_survives_reopen_and_scans_and_retries_without_overwriting_scores() {
        let tmp = tempfile::tempdir().unwrap();
        let media = tmp.path().join("media");
        let data = tmp.path().join("data");
        std::fs::create_dir(&media).unwrap();
        std::fs::write(media.join("Film (1999).mp4"), b"test").unwrap();
        let app = App::open(media.clone(), data.clone(), false).unwrap();
        assert_eq!(app.scan().unwrap(), 1);
        let mut calls = 0;
        refresh(
            &app,
            |fields| {
                calls += 1;
                if fields.iter().any(|(k, _)| *k == "s") {
                    Ok(search(vec![entry("Film", "1999", "tt1234567")]))
                } else {
                    Ok(details("8.1", "83", "tt1234567"))
                }
            },
            100,
        )
        .unwrap();
        assert_eq!(calls, 2);
        assert_eq!(app.scan().unwrap(), 1);
        drop(app);
        let app = App::open(media, data, false).unwrap();
        refresh(&app, |_| panic!("cached metadata should avoid lookup"), 101).unwrap();
        assert!(refresh(&app, |_| anyhow::bail!("offline"), 100 + SUCCESS_TTL).is_err());
        let db = app.db.lock().unwrap();
        let stored: (f64, u8, String, i64) = db
            .query_row(
                "SELECT imdb_rating,metascore,status,retry_after FROM movie_metadata",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(
            stored,
            (8.1, 83, "error".into(), 100 + SUCCESS_TTL + ERROR_TTL)
        );
        assert!(due(&db, 100 + SUCCESS_TTL + 1).unwrap().is_empty());
        db.execute("UPDATE movies SET title='New title'", [])
            .unwrap();
        assert_eq!(due(&db, 101).unwrap()[0].known, None);
    }
    #[test]
    fn negative_cache_and_provider_failure_do_not_break_indexing() {
        let tmp = tempfile::tempdir().unwrap();
        let media = tmp.path().join("media");
        std::fs::create_dir(&media).unwrap();
        std::fs::write(media.join("Unmatched.mp4"), b"test").unwrap();
        let app = App::open(media, tmp.path().join("data"), false).unwrap();
        assert_eq!(app.scan().unwrap(), 1);
        refresh(
            &app,
            |_| Ok(json!({"Response":"False","Error":"Movie not found!"})),
            10,
        )
        .unwrap();
        refresh(&app, |_| panic!("negative result cached"), 11).unwrap();
        assert!(refresh(&app, |_| anyhow::bail!("offline"), 10 + MISSING_TTL).is_err());
        assert_eq!(app.scan().unwrap(), 1);
        let db = app.db.lock().unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM movies WHERE present=1", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
}

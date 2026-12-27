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

pub(crate) fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS movie_metadata (
        movie_id INTEGER PRIMARY KEY REFERENCES movies(id) ON DELETE CASCADE,
        title TEXT NOT NULL, imdb_id TEXT, imdb_rating REAL CHECK(imdb_rating BETWEEN 1 AND 10),
        metascore INTEGER CHECK(metascore BETWEEN 0 AND 100),
        checked_at INTEGER NOT NULL, retry_after INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('matched','missing','ambiguous','error'))
    );",
    )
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
        if let Some((name, year)) = prefix.rsplit_once(delimiter) {
            if year.len() == 4
                && year
                    .parse::<u16>()
                    .is_ok_and(|y| (1888..=2100).contains(&y))
                && !name.trim().is_empty()
            {
                return (name.trim(), Some(year));
            }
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

/// Resolve only an exact normalized title, optional year, and a unique IMDb ID.
/// A known cached identity can be refreshed by ID; broad or incomplete searches
/// never choose the provider's first result by guesswork.
fn lookup(
    mut fetch: impl FnMut(&[(&str, &str)]) -> anyhow::Result<Value>,
    title: &str,
    known: Option<&str>,
) -> anyhow::Result<Outcome> {
    if let Some(id) = known.filter(|id| valid_id(id)) {
        return parse_scores(&fetch(&[("i", id), ("type", "movie")])?, id);
    }
    let (name, year) = split_title(title);
    let normalized = normalize(name);
    if normalized.is_empty() {
        return Ok(Outcome::Missing);
    }
    let mut candidates = std::collections::BTreeSet::new();
    let mut total = 0;
    for page in 1..=3 {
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
            return Ok(Outcome::Ambiguous);
        }
        if !response_ok(&result)? {
            return Ok(Outcome::Missing);
        }
        if page == 1 {
            total = result["totalResults"]
                .as_str()
                .and_then(|s| s.parse::<usize>().ok())
                .ok_or_else(|| anyhow::anyhow!("missing result count"))?;
            if total > 30 {
                return Ok(Outcome::Ambiguous);
            }
        }
        let entries = result["Search"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("missing search results"))?;
        if entries.len() != (total.saturating_sub((page - 1) * 10)).min(10) {
            return Err(anyhow::anyhow!("incomplete search results"));
        }
        for entry in entries {
            if entry["Type"].as_str() == Some("movie")
                && entry["Title"]
                    .as_str()
                    .is_some_and(|t| normalize(t) == normalized)
                && year.is_none_or(|y| entry["Year"].as_str() == Some(y))
                && let Some(id) = entry["imdbID"].as_str().filter(|id| valid_id(id))
            {
                candidates.insert(id.to_owned());
            }
        }
        if candidates.len() > 1 {
            return Ok(Outcome::Ambiguous);
        }
        if total <= page * 10 {
            break;
        }
    }
    let Some(id) = candidates.pop_first() else {
        return Ok(Outcome::Missing);
    };
    let detail = fetch(&[("i", &id), ("type", "movie")])?;
    parse_scores(&detail, &id)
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
}

fn due(db: &Connection, time: i64) -> rusqlite::Result<Vec<Pending>> {
    let mut stmt = db.prepare(
        "SELECT m.id,m.title,e.imdb_id FROM movies m
        LEFT JOIN movie_metadata e ON e.movie_id=m.id AND e.title=m.title
        WHERE m.present=1 AND (e.movie_id IS NULL OR e.retry_after<=?1)
        ORDER BY (e.movie_id IS NOT NULL), e.retry_after, m.id LIMIT ?2",
    )?;
    stmt.query_map(params![time, BATCH_LIMIT], |r| {
        Ok(Pending {
            id: r.get(0)?,
            title: r.get(1)?,
            known: r.get(2)?,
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
    db.execute("INSERT INTO movie_metadata(movie_id,title,imdb_id,imdb_rating,metascore,checked_at,retry_after,status)
        SELECT id,title,?3,?4,?5,?6,?7,?8 FROM movies WHERE id=?1 AND title=?2 AND present=1
        ON CONFLICT(movie_id) DO UPDATE SET
        title=excluded.title,
        imdb_id=CASE WHEN excluded.status='error' AND movie_metadata.title=excluded.title THEN movie_metadata.imdb_id ELSE excluded.imdb_id END,
        imdb_rating=CASE WHEN excluded.status='error' AND movie_metadata.title=excluded.title THEN movie_metadata.imdb_rating ELSE excluded.imdb_rating END,
        metascore=CASE WHEN excluded.status='error' AND movie_metadata.title=excluded.title THEN movie_metadata.metascore ELSE excluded.metascore END,
        checked_at=excluded.checked_at,retry_after=excluded.retry_after,status=excluded.status",
        params![movie.id,movie.title,id,audience,critic,time,time+ttl,status])?;
    Ok(())
}

fn refresh(
    app: &App,
    mut fetch: impl FnMut(&[(&str, &str)]) -> anyhow::Result<Value>,
    time: i64,
) -> anyhow::Result<()> {
    let pending = due(&app.db.lock().unwrap(), time)?;
    for movie in pending {
        let result = lookup(&mut fetch, &movie.title, movie.known.as_deref());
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
            lookup(|_| Ok(results.clone()), "Film", None).unwrap(),
            Outcome::Ambiguous
        );
        assert_eq!(
            lookup(|_| Ok(results.clone()), "Different Film", None).unwrap(),
            Outcome::Missing
        );
        assert_eq!(
            lookup(
                |_| Ok(json!({"Response":"False","Error":"Movie not found!"})),
                "Film",
                None
            )
            .unwrap(),
            Outcome::Missing
        );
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

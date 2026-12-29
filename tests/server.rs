use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
};
use custom_plex::{App, Movie, router};
use http_body_util::BodyExt;
use tower::ServiceExt;

async fn request(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    body: &str,
) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("cookie", cookie)
                .header("content-type", "application/json")
                .header("x-requested-with", "custom-plex")
                .body(Body::from(body.to_owned()))
                .unwrap(),
        )
        .await
        .unwrap()
}
async fn list(app: &Router, cookie: &str) -> Vec<Movie> {
    let response = request(app, "GET", "/api/movies", cookie, "").await;
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap()
}
async fn login(app: &Router) -> String {
    let response = request(
        app,
        "POST",
        "/api/login",
        "",
        r#"{"password":"long-test-password"}"#,
    )
    .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let cookie = response.headers()["set-cookie"].to_str().unwrap();
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"));
    cookie.split(';').next().unwrap().to_owned()
}
fn setup() -> (tempfile::TempDir, App) {
    let tmp = tempfile::tempdir().unwrap();
    std::fs::create_dir(tmp.path().join("media")).unwrap();
    std::fs::write(tmp.path().join("media/Family.mp4"), b"0123456789").unwrap();
    std::fs::write(tmp.path().join("media/Private.mp4"), b"private").unwrap();
    let state = App::open(tmp.path().join("media"), tmp.path().join("data"), false).unwrap();
    state.set_password("long-test-password").unwrap();
    assert_eq!(state.scan().unwrap(), 2);
    (tmp, state)
}
#[tokio::test]
async fn tv_is_default_and_desktop_remains_available() {
    let (_tmp, state) = setup();
    let app = router(state);
    for (path, expected) in [
        ("/", "Family Cinema TV"),
        ("/desktop", "Who's watching?"),
        ("/desktop/", "Photo Album"),
        ("/tv/app.js", "family library"),
        ("/tv/style.css", ".tiles"),
        ("/theme.css", "--accent:#5bb6ad"),
        ("/slideshow", "slide-options-toggle"),
        ("/browser-common.js", "X-Requested-With"),
        ("/app.js", "shared browser controller"),
    ] {
        let response = request(&app, "GET", path, "", "").await;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.headers().contains_key("content-security-policy"));
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body = std::str::from_utf8(&bytes).unwrap();
        assert!(
            body.to_lowercase().contains(&expected.to_lowercase()),
            "{path}"
        );
    }
}

#[tokio::test]
async fn remembered_device_survives_restart_without_granting_baby_access() {
    let (tmp, state) = setup();
    let app = router(state);
    let response = request(
        &app,
        "POST",
        "/api/login",
        "",
        r#"{"password":"long-test-password","remember":true}"#,
    )
    .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let mut cookies = response.headers().get_all("set-cookie").iter();
    let active = cookies.next().unwrap().to_str().unwrap();
    let remembered = cookies.next().unwrap().to_str().unwrap();
    assert!(active.contains("Max-Age=28800"));
    for attribute in [
        "Path=/api/session",
        "Max-Age=2592000",
        "HttpOnly",
        "SameSite=Strict",
    ] {
        assert!(remembered.contains(attribute));
    }
    let active = active.split(';').next().unwrap();
    let remembered = remembered.split(';').next().unwrap();
    assert_eq!(
        request(&app, "POST", "/api/logout", active, "{}")
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert!(list(&app, active).await.is_empty());
    drop(app);

    let reopened = App::open(tmp.path().join("media"), tmp.path().join("data"), false).unwrap();
    let app = router(reopened.clone());
    assert!(list(&app, remembered).await.is_empty());
    let session = request(&app, "GET", "/api/session", remembered, "").await;
    assert_eq!(
        session.into_body().collect().await.unwrap().to_bytes(),
        r#"{"parent":false}"#
    );
    let resumed = request(&app, "POST", "/api/session", remembered, "{}").await;
    assert_eq!(resumed.status(), StatusCode::OK);
    let new_active = resumed.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    assert_ne!(active, new_active);
    assert_eq!(list(&app, &new_active).await.len(), 2);

    let both = format!("{new_active}; {remembered}");
    let forgotten = request(&app, "DELETE", "/api/session", &both, "").await;
    assert_eq!(forgotten.status(), StatusCode::NO_CONTENT);
    assert_eq!(forgotten.headers().get_all("set-cookie").iter().count(), 2);
    assert!(list(&app, &new_active).await.is_empty());
    let denied = request(&app, "POST", "/api/session", remembered, "{}").await;
    assert!(denied.headers().get("set-cookie").is_none());
}

#[tokio::test]
async fn remembered_device_expires_and_password_reset_revokes_other_devices() {
    let (tmp, state) = setup();
    let app = router(state.clone());
    let login_body = r#"{"password":"long-test-password","remember":true}"#;
    let mut devices = Vec::new();
    for _ in 0..2 {
        let response = request(&app, "POST", "/api/login", "", login_body).await;
        let cookie = response
            .headers()
            .get_all("set-cookie")
            .iter()
            .nth(1)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        devices.push(cookie);
    }
    let db = rusqlite::Connection::open(tmp.path().join("data/library.sqlite3")).unwrap();
    db.execute(
        "UPDATE remembered_devices SET expires=0 WHERE token=?1",
        [devices[0].strip_prefix("remember_parents=").unwrap()],
    )
    .unwrap();
    let expired = request(&app, "POST", "/api/session", &devices[0], "{}").await;
    assert!(expired.headers().get("set-cookie").is_none());
    let current = request(&app, "POST", "/api/session", &devices[1], "{}").await;
    assert!(current.headers().get("set-cookie").is_some());
    state.set_password("replacement-password").unwrap();
    let revoked = request(&app, "POST", "/api/session", &devices[1], "{}").await;
    assert!(revoked.headers().get("set-cookie").is_none());
}

#[tokio::test]
async fn authorization_streaming_and_persistence() {
    let (tmp, state) = setup();
    let app = router(state.clone());
    assert!(list(&app, "").await.is_empty());
    assert_eq!(
        request(&app, "POST", "/api/scan", "", "{}").await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(&app, "POST", "/api/login", "", r#"{"password":"wrong"}"#)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let cookie = login(&app).await;
    let movies = list(&app, &cookie).await;
    assert_eq!(movies.len(), 2);
    let id = movies.iter().find(|m| m.title == "Family").unwrap().id;
    let media = format!("/media/{id}");
    let approval = format!("/api/movies/{id}/approval");
    assert_eq!(
        request(&app, "GET", &media, "", "").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&app, "POST", &approval, "", r#"{"approved":true}"#)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(&app, "POST", &approval, &cookie, r#"{"approved":true}"#)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(list(&app, "").await.len(), 1);
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(&media)
                .header("range", "bytes=2-5")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(response.headers()["content-range"], "bytes 2-5/10");
    assert_eq!(
        response.into_body().collect().await.unwrap().to_bytes(),
        "2345"
    );
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(&media)
                .header("range", "bytes=100-200")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(
        request(&app, "HEAD", &media, "", "").await.status(),
        StatusCode::OK
    );
    let reopened =
        router(App::open(tmp.path().join("media"), tmp.path().join("data"), false).unwrap());
    assert_eq!(list(&reopened, "").await.len(), 1);
    // A fresh login verifies the stored password survives reopening the database.
    let reopened_cookie = login(&reopened).await;
    assert_eq!(list(&reopened, &reopened_cookie).await.len(), 2);
    assert_eq!(
        request(&app, "POST", "/api/logout", &cookie, "{}")
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(list(&app, &cookie).await.len(), 1);
    assert_eq!(
        request(&app, "POST", "/api/scan", &cookie, "{}")
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let cookie = login(&app).await;
    assert_eq!(
        request(&app, "POST", &approval, &cookie, r#"{"approved":false}"#)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        request(&app, "GET", &media, "", "").await.status(),
        StatusCode::NOT_FOUND
    );
    state.set_password("replacement-password").unwrap();
    assert_eq!(
        request(&app, "POST", "/api/scan", &cookie, "{}")
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn parents_can_rename_movies_and_scans_preserve_the_title() {
    let (_tmp, state) = setup();
    let app = router(state.clone());
    let cookie = login(&app).await;
    let movie = list(&app, &cookie).await.remove(0);
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("/api/movies/{}/title", movie.id),
            "",
            r#"{"name":"No access"}"#,
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("/api/movies/{}/title", movie.id),
            &cookie,
            r#"{"name":" Family Favorite "}"#,
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    state.scan().unwrap();
    let renamed = list(&app, &cookie)
        .await
        .into_iter()
        .find(|item| item.id == movie.id)
        .unwrap();
    assert_eq!(renamed.title, "Family Favorite");
}

#[tokio::test]
async fn movie_ratings_reject_unauthorized_and_invalid_updates() {
    let (_tmp, state) = setup();
    let app = router(state);
    let cookie = login(&app).await;
    let movie = list(&app, &cookie).await.remove(0);
    let path = format!("/api/movies/{}/rating", movie.id);
    let valid = r#"{"rating":"Family favorite","stars":5}"#;
    assert_eq!(
        request(&app, "POST", &path, &cookie, valid).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        request(&app, "POST", &path, "", r#"{"rating":"","stars":0}"#)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    for invalid in [
        r#"{"rating":"Too many stars","stars":6}"#.to_owned(),
        r#"{"rating":"Line\nbreak","stars":1}"#.to_owned(),
        serde_json::json!({"rating": "a".repeat(41), "stars": 1}).to_string(),
    ] {
        assert_eq!(
            request(&app, "POST", &path, &cookie, &invalid)
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(
        request(&app, "POST", "/api/movies/99999/rating", &cookie, valid)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );

    let stored = list(&app, &cookie).await.remove(0);
    assert_eq!(stored.rating.as_deref(), Some("Family favorite"));
    assert_eq!(stored.stars, Some(5));
}

#[tokio::test]
async fn movie_ratings_survive_reopen_and_can_be_cleared_independently() {
    let (tmp, state) = setup();
    let app = router(state);
    let cookie = login(&app).await;
    let movie = list(&app, &cookie).await.remove(0);
    assert_eq!((movie.rating, movie.stars), (None, None));
    let path = format!("/api/movies/{}/rating", movie.id);
    assert_eq!(
        request(
            &app,
            "POST",
            &path,
            &cookie,
            r#"{"rating":" Family favorite ","stars":1}"#,
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    drop(app);

    let reopened = App::open(tmp.path().join("media"), tmp.path().join("data"), false).unwrap();
    reopened.scan().unwrap();
    let app = router(reopened);
    let cookie = login(&app).await;
    let movies = list(&app, &cookie).await;
    assert_eq!(movies[0].id, movie.id);
    assert_eq!(movies[0].rating.as_deref(), Some("Family favorite"));
    assert_eq!(movies[0].stars, Some(1));
    assert_eq!((movies[1].rating.as_deref(), movies[1].stars), (None, None));

    assert_eq!(
        request(&app, "POST", &path, &cookie, r#"{"rating":""}"#)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let stored = list(&app, &cookie).await.remove(0);
    assert_eq!((stored.rating, stored.stars), (None, Some(1)));

    assert_eq!(
        request(&app, "POST", &path, &cookie, r#"{"rating":"PG","stars":0}"#,)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let stored = list(&app, &cookie).await.remove(0);
    assert_eq!(stored.rating.as_deref(), Some("PG"));
    assert_eq!(stored.stars, None);
}

#[tokio::test]
async fn episode_folders_persist_and_respect_movie_approval() {
    let (tmp, state) = setup();
    let app = router(state.clone());
    let cookie = login(&app).await;
    let movies = list(&app, &cookie).await;
    let path = format!("/api/movies/{}/folder", movies[0].id);
    let group = r#"{"name":" Season 1 "}"#;
    assert_eq!(
        request(&app, "POST", &path, "", group).await.status(),
        StatusCode::UNAUTHORIZED
    );
    for movie in &movies {
        assert_eq!(
            request(
                &app,
                "POST",
                &format!("/api/movies/{}/folder", movie.id),
                &cookie,
                group
            )
            .await
            .status(),
            StatusCode::NO_CONTENT
        );
    }
    let artwork = "/api/movie-folders/cover?name=Season+1";
    assert_eq!(
        upload_artwork(&app, artwork, "", cover_image())
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        upload_artwork(&app, artwork, &cookie, cover_image())
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        request(&app, "GET", artwork, "", "").await.status(),
        StatusCode::NOT_FOUND
    );
    assert!(list(&app, "").await.is_empty());
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("/api/movies/{}/approval", movies[0].id),
            &cookie,
            r#"{"approved":true}"#
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    state.scan().unwrap();
    let reopened =
        router(App::open(tmp.path().join("media"), tmp.path().join("data"), false).unwrap());
    let visible = list(&reopened, "").await;
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].id, movies[0].id);
    assert_eq!(visible[0].folder.as_deref(), Some("Season 1"));
    assert!(visible[0].folder_has_cover);
    let response = request(&reopened, "GET", artwork, "", "").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-type"], "image/jpeg");
    assert_eq!(
        request(&reopened, "DELETE", artwork, &cookie, "")
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert!(!list(&reopened, "").await[0].folder_has_cover);
    assert_eq!(
        request(&reopened, "POST", &path, &cookie, r#"{"name":""}"#)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(list(&reopened, "").await[0].folder, None);
}

#[tokio::test]
async fn moving_an_unapproved_movie_into_a_baby_visible_folder_keeps_it_private() {
    let (_tmp, state) = setup();
    let app = router(state);
    let parents = login(&app).await;
    let movies = list(&app, &parents).await;
    let family = &movies[0];
    let private = &movies[1];
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("/api/movies/{}/approval", family.id),
            &parents,
            r#"{"approved":true}"#,
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    for movie in [family, private] {
        assert_eq!(
            request(
                &app,
                "POST",
                &format!("/api/movies/{}/folder", movie.id),
                &parents,
                r#"{"name":"Family folder"}"#,
            )
            .await
            .status(),
            StatusCode::NO_CONTENT
        );
    }
    let visible = list(&app, "").await;
    assert_eq!(
        visible.iter().map(|movie| movie.id).collect::<Vec<_>>(),
        [family.id]
    );
    assert_eq!(visible[0].folder.as_deref(), Some("Family folder"));
    let private_url = format!("/media/{}", private.id);
    assert_eq!(
        request(&app, "GET", &private_url, "", "").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&app, "GET", &private_url, &parents, "")
            .await
            .status(),
        StatusCode::OK
    );
    let stored = list(&app, &parents).await;
    assert!(!stored[1].approved);
    assert_eq!(stored[1].folder.as_deref(), Some("Family folder"));
}

#[tokio::test]
async fn visible_movies_save_shared_progress_and_clear_it_near_the_end() {
    let (tmp, state) = setup();
    let app = router(state);
    let cookie = login(&app).await;
    let movies = list(&app, &cookie).await;
    let family = movies.iter().find(|movie| movie.title == "Family").unwrap();
    let private = movies
        .iter()
        .find(|movie| movie.title == "Private")
        .unwrap();
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("/api/movies/{}/progress", private.id),
            "",
            r#"{"position":20,"duration":100}"#,
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("/api/movies/{}/progress", private.id),
            &cookie,
            r#"{"position":20,"duration":100}"#,
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        list(&app, &cookie)
            .await
            .into_iter()
            .find(|movie| movie.id == private.id)
            .unwrap()
            .position,
        Some(20.0)
    );
    request(
        &app,
        "POST",
        &format!("/api/movies/{}/approval", family.id),
        &cookie,
        r#"{"approved":true}"#,
    )
    .await;
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("/api/movies/{}/progress", family.id),
            "",
            r#"{"position":37.5,"duration":120}"#,
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    for invalid in [
        r#"{"position":-1,"duration":120}"#,
        r#"{"position":10,"duration":0}"#,
        r#"{"position":10,"duration":604801}"#,
    ] {
        assert_eq!(
            request(
                &app,
                "POST",
                &format!("/api/movies/{}/progress", family.id),
                "",
                invalid,
            )
            .await
            .status(),
            StatusCode::BAD_REQUEST
        );
    }
    let saved = list(&app, "").await.remove(0);
    assert_eq!(saved.position, Some(37.5));
    assert_eq!(saved.duration, Some(120.0));

    let reopened =
        router(App::open(tmp.path().join("media"), tmp.path().join("data"), false).unwrap());
    assert_eq!(list(&reopened, "").await.remove(0).position, Some(37.5));
    assert_eq!(
        request(
            &reopened,
            "POST",
            &format!("/api/movies/{}/progress", family.id),
            "",
            r#"{"position":110,"duration":120}"#,
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(list(&reopened, "").await.remove(0).position, None);
}
#[tokio::test]
async fn session_expiry_csrf_and_scan_removal() {
    let (tmp, state) = setup();
    let app = router(state.clone());
    let cookie = login(&app).await;
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/scan")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let db = rusqlite::Connection::open(tmp.path().join("data/library.sqlite3")).unwrap();
    db.execute("UPDATE sessions SET expires=0", []).unwrap();
    assert_eq!(
        request(&app, "POST", "/api/scan", &cookie, "{}")
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    std::fs::remove_file(tmp.path().join("media/Private.mp4")).unwrap();
    state.scan().unwrap();
    let cookie = login(&app).await;
    assert_eq!(list(&app, &cookie).await.len(), 1);
    for _ in 0..10 {
        request(&app, "POST", "/api/login", "", r#"{"password":"wrong"}"#).await;
    }
    assert_eq!(
        request(&app, "POST", "/api/login", "", r#"{"password":"wrong"}"#)
            .await
            .status(),
        StatusCode::TOO_MANY_REQUESTS
    );
}
#[cfg(unix)]
#[tokio::test]
async fn symlinks_cannot_escape_library() {
    let (tmp, state) = setup();
    std::fs::write(tmp.path().join("secret.mp4"), b"secret").unwrap();
    std::os::unix::fs::symlink(
        tmp.path().join("secret.mp4"),
        tmp.path().join("media/link.mp4"),
    )
    .unwrap();
    assert_eq!(state.scan().unwrap(), 2);
    let app = router(state);
    let cookie = login(&app).await;
    let id = list(&app, &cookie)
        .await
        .iter()
        .find(|m| m.title == "Family")
        .unwrap()
        .id;
    std::fs::remove_file(tmp.path().join("media/Family.mp4")).unwrap();
    std::os::unix::fs::symlink(
        tmp.path().join("secret.mp4"),
        tmp.path().join("media/Family.mp4"),
    )
    .unwrap();
    assert_eq!(
        request(&app, "GET", &format!("/media/{id}"), &cookie, "")
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn multiple_sources_keep_files_and_approvals_separate() {
    use std::collections::BTreeMap;
    let (tmp, original) = setup();
    let old_app = router(original);
    let cookie = login(&old_app).await;
    let old_id = list(&old_app, &cookie)
        .await
        .into_iter()
        .find(|m| m.title == "Family")
        .unwrap()
        .id;
    request(
        &old_app,
        "POST",
        &format!("/api/movies/{old_id}/approval"),
        &cookie,
        r#"{"approved":true}"#,
    )
    .await;
    let extra = tmp.path().join("extra");
    std::fs::create_dir(&extra).unwrap();
    std::fs::write(extra.join("Family.mp4"), b"second-drive").unwrap();
    let roots = BTreeMap::from([
        ("default".into(), tmp.path().join("media")),
        ("archive".into(), extra.clone()),
    ]);
    let state = App::open_sources(roots.clone(), tmp.path().join("data"), false).unwrap();
    assert_eq!(state.scan().unwrap(), 3);
    let app = router(state.clone());
    let all = list(&app, &cookie).await;
    let second = all.iter().find(|m| m.source == "archive").unwrap();
    assert_ne!(second.id, old_id);
    assert!(!second.approved);
    assert_eq!(list(&app, "").await[0].id, old_id);
    let url = format!("/media/{}", second.id);
    assert_eq!(
        request(&app, "GET", &url, "", "").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&app, "GET", &url, &cookie, "")
            .await
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
        "second-drive"
    );
    // A failed scan must not publish a partial library or lose approvals.
    std::fs::rename(&extra, tmp.path().join("offline")).unwrap();
    assert!(state.scan().is_err());
    assert_eq!(list(&app, "").await[0].id, old_id);
    std::fs::rename(tmp.path().join("offline"), &extra).unwrap();
    state.scan().unwrap();
    // Source removal blocks direct access as well as listings, even before a rescan.
    let reduced = App::open_sources(
        BTreeMap::from([("default".into(), tmp.path().join("media"))]),
        tmp.path().join("data"),
        false,
    )
    .unwrap();
    let reduced_app = router(reduced);
    assert_eq!(list(&reduced_app, &cookie).await.len(), 2);
    assert_eq!(
        request(&reduced_app, "GET", &url, &cookie, "")
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    let restored = App::open_sources(roots, tmp.path().join("data"), false).unwrap();
    restored.scan().unwrap();
    assert_eq!(
        list(&router(restored), &cookie)
            .await
            .iter()
            .find(|m| m.source == "archive")
            .unwrap()
            .id,
        second.id
    );
}

#[tokio::test]
async fn legacy_database_migrates_without_losing_ids_or_approvals() {
    let tmp = tempfile::tempdir().unwrap();
    let media = tmp.path().join("media");
    let data = tmp.path().join("data");
    std::fs::create_dir(&media).unwrap();
    std::fs::create_dir(&data).unwrap();
    std::fs::write(media.join("Old.mp4"), b"legacy-video").unwrap();
    let db = rusqlite::Connection::open(data.join("library.sqlite3")).unwrap();
    db.execute_batch("CREATE TABLE movies (id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, title TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0, present INTEGER NOT NULL DEFAULT 1); INSERT INTO movies VALUES(42,'Old.mp4','Old',1,1);").unwrap();
    drop(db);
    let state = App::open(media.clone(), data.clone(), false).unwrap();
    state.scan().unwrap();
    let app = router(state);
    let movies = list(&app, "").await;
    assert_eq!(movies.len(), 1);
    assert_eq!(movies[0].id, 42);
    assert_eq!(movies[0].source, "default");
    assert!(movies[0].approved);
    assert_eq!(
        request(&app, "GET", "/media/42", "", "").await.status(),
        StatusCode::OK
    );
    let again = App::open(media, data, false).unwrap();
    again.scan().unwrap();
    assert_eq!(list(&router(again), "").await[0].id, 42);
}

#[test]
fn invalid_source_configuration_is_rejected() {
    use std::collections::BTreeMap;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("media");
    std::fs::create_dir_all(root.join("nested")).unwrap();
    for sources in [
        BTreeMap::new(),
        BTreeMap::from([("bad name".into(), root.clone())]),
        BTreeMap::from([("missing".into(), tmp.path().join("missing"))]),
        BTreeMap::from([("a".into(), root.clone()), ("b".into(), root.clone())]),
        BTreeMap::from([
            ("a".into(), root.clone()),
            ("b".into(), root.join("nested")),
        ]),
    ] {
        assert!(App::open_sources(sources, tmp.path().join("data"), false).is_err());
    }
}

fn cover_image() -> Vec<u8> {
    let image = image::RgbImage::from_pixel(16, 16, image::Rgb([220, 120, 40]));
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut bytes)
        .encode_image(&image)
        .unwrap();
    bytes
}
async fn upload_cover(
    app: &Router,
    id: i64,
    cookie: &str,
    bytes: Vec<u8>,
) -> axum::response::Response {
    upload_artwork(app, &format!("/api/movies/{id}/cover"), cookie, bytes).await
}

async fn upload_artwork(
    app: &Router,
    path: &str,
    cookie: &str,
    bytes: Vec<u8>,
) -> axum::response::Response {
    app.clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(path)
                .header("cookie", cookie)
                .header("x-requested-with", "custom-plex")
                .header("content-type", "image/jpeg")
                .body(Body::from(bytes))
                .unwrap(),
        )
        .await
        .unwrap()
}
#[tokio::test]
async fn visible_movie_covers_can_be_changed_without_parent_login() {
    let (tmp, state) = setup();
    let app = router(state);
    let cookie = login(&app).await;
    let id = list(&app, &cookie).await[0].id;
    let cover = format!("/api/movies/{id}/cover");
    assert_eq!(
        upload_cover(&app, id, "", cover_image()).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        upload_cover(&app, id, &cookie, cover_image())
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        request(&app, "GET", &cover, "", "").await.status(),
        StatusCode::NOT_FOUND
    );
    request(
        &app,
        "POST",
        &format!("/api/movies/{id}/approval"),
        &cookie,
        r#"{"approved":true}"#,
    )
    .await;
    assert_eq!(
        upload_cover(&app, id, "", cover_image()).await.status(),
        StatusCode::NO_CONTENT
    );
    let response = request(&app, "GET", &cover, "", "").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-type"], "image/jpeg");
    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert!(image::load_from_memory(&body).is_ok());
    assert_eq!(
        upload_cover(&app, id, "", b"not an image".to_vec())
            .await
            .status(),
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    assert_eq!(
        upload_cover(&app, id, "", vec![0; 8 * 1024 * 1024 + 1])
            .await
            .status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    assert_eq!(
        request(&app, "GET", &cover, "", "").await.status(),
        StatusCode::OK
    );
    let reopened =
        router(App::open(tmp.path().join("media"), tmp.path().join("data"), false).unwrap());
    assert_eq!(
        request(&reopened, "GET", &cover, "", "").await.status(),
        StatusCode::OK
    );
    request(
        &app,
        "POST",
        &format!("/api/movies/{id}/approval"),
        &cookie,
        r#"{"approved":false}"#,
    )
    .await;
    assert_eq!(
        request(&app, "GET", &cover, "", "").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&app, "DELETE", &cover, "", "").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&app, "DELETE", &cover, &cookie, "").await.status(),
        StatusCode::NO_CONTENT
    );
}
#[tokio::test]
async fn sidecar_covers_work_and_cannot_escape_the_media_root() {
    let (tmp, state) = setup();
    let app = router(state);
    let cookie = login(&app).await;
    let id = list(&app, &cookie)
        .await
        .into_iter()
        .find(|m| m.title == "Family")
        .unwrap()
        .id;
    let cover = format!("/api/movies/{id}/cover");
    std::fs::write(tmp.path().join("media/Family.jpg"), cover_image()).unwrap();
    assert_eq!(
        request(&app, "GET", &cover, &cookie, "").await.status(),
        StatusCode::OK
    );
    // An uploaded image wins even after the sidecar changes or becomes invalid.
    upload_cover(&app, id, &cookie, cover_image()).await;
    std::fs::write(tmp.path().join("media/Family.jpg"), b"broken sidecar").unwrap();
    assert_eq!(
        request(&app, "GET", &cover, &cookie, "").await.status(),
        StatusCode::OK
    );
    request(&app, "DELETE", &cover, &cookie, "").await;
    #[cfg(unix)]
    {
        std::fs::remove_file(tmp.path().join("media/Family.jpg")).unwrap();
        std::fs::write(tmp.path().join("private.jpg"), cover_image()).unwrap();
        std::os::unix::fs::symlink(
            tmp.path().join("private.jpg"),
            tmp.path().join("media/Family.jpg"),
        )
        .unwrap();
        // The movie fixture is deliberately not a decodable video: no fallback exists.
        assert_eq!(
            request(&app, "GET", &cover, &cookie, "").await.status(),
            StatusCode::NOT_FOUND
        );
    }
}

#[tokio::test]
async fn public_scores_are_cached_per_movie_title_and_respect_catalog_visibility() {
    let (tmp, state) = setup();
    let app = router(state);
    let cookie = login(&app).await;
    let before = list(&app, &cookie).await;
    let family = before.iter().find(|m| m.title == "Family").unwrap();
    let private = before.iter().find(|m| m.title == "Private").unwrap();
    assert!(family.imdb_rating.is_none() && family.metascore.is_none());
    let db = rusqlite::Connection::open(tmp.path().join("data/library.sqlite3")).unwrap();
    db.execute("INSERT INTO movie_metadata(movie_id,title,imdb_id,imdb_rating,metascore,checked_at,retry_after,status) VALUES (?1,'Family','tt1234567',8.2,NULL,1,9999999999,'matched')",[family.id]).unwrap();
    db.execute("INSERT INTO movie_metadata(movie_id,title,imdb_id,imdb_rating,metascore,checked_at,retry_after,status) VALUES (?1,'Private','tt1234568',7.4,81,1,9999999999,'matched')",[private.id]).unwrap();
    db.execute("UPDATE movies SET approved=1 WHERE id=?1", [family.id])
        .unwrap();
    let public = list(&app, "").await;
    assert_eq!(public.len(), 1);
    assert_eq!(public[0].imdb_rating, Some(8.2));
    assert_eq!(public[0].metascore, None);
    let full = list(&app, &cookie).await;
    assert_eq!(
        full.iter().find(|m| m.id == private.id).unwrap().metascore,
        Some(81)
    );
    assert_eq!(
        request(&app, "POST", "/api/scan", &cookie, "{}")
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(list(&app, "").await[0].imdb_rating, Some(8.2));
    assert_eq!(
        request(
            &app,
            "POST",
            &format!("/api/movies/{}/title", family.id),
            &cookie,
            r#"{"name":"Renamed"}"#
        )
        .await
        .status(),
        StatusCode::NO_CONTENT
    );
    let renamed = list(&app, "").await;
    assert_eq!(renamed[0].title, "Renamed");
    assert!(renamed[0].imdb_rating.is_none() && renamed[0].metascore.is_none());
}

use std::sync::Mutex;

use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::json;

use super::*;
use crate::engine::{MemorySecrets, SecretStore};
use crate::test_server::serve;

fn runner_list() -> Json<serde_json::Value> {
    Json(json!({"total_count": 0, "runners": []}))
}

#[tokio::test]
async fn concurrent_adds_commit_only_the_winners_credential() {
    let rendezvous = Arc::new(tokio::sync::Barrier::new(2));
    let base = serve(Router::new().route(
        "/orgs/{org}/actions/runners",
        get(move || {
            let barrier = rendezvous.clone();
            async move {
                barrier.wait().await;
                runner_list()
            }
        }),
    ))
    .await;
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecrets::default());
    let engine = Engine::load(dir.path().join("config.json"), secrets.clone()).unwrap();
    let mut saves = engine.config_saves();
    let (first, second) = tokio::join!(
        engine.add_org(
            "acme",
            OrgAuth::Token,
            Some("first"),
            RepoScope::None,
            Some(base.clone())
        ),
        engine.add_org("Acme", OrgAuth::Token, Some("second"), RepoScope::None, Some(base))
    );
    let orgs = engine.config().orgs;
    assert_eq!(orgs.len(), 1);
    let (loser, token) = if orgs[0].login == "acme" {
        first.unwrap();
        (second, "first")
    } else {
        second.unwrap();
        (first, "second")
    };
    assert!(loser.unwrap_err().to_string().contains("already added"));
    assert_eq!(secrets.get("acme").unwrap().as_deref(), Some(token));
    assert!(engine.state.github.locked().contains_key("acme"));
    assert!(saves.try_recv().is_ok());
    assert!(saves.try_recv().is_err());
}

#[tokio::test]
async fn failed_add_restores_existing_or_absent_credential_and_allows_retry() {
    let base = serve(Router::new().route("/orgs/{org}/actions/runners", get(|| async { runner_list() }))).await;
    for prior in [None, Some("previous")] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let secrets = Arc::new(MemorySecrets::default());
        if let Some(value) = prior {
            secrets.set("acme", value).unwrap();
        }
        let engine = Engine::load(&path, secrets.clone()).unwrap();
        std::fs::create_dir(&path).unwrap();
        let mut saves = engine.config_saves();
        assert!(
            engine
                .add_org(
                    "acme",
                    OrgAuth::Token,
                    Some("next"),
                    RepoScope::None,
                    Some(base.clone())
                )
                .await
                .is_err()
        );
        assert_eq!(secrets.get("acme").unwrap().as_deref(), prior);
        assert!(engine.config().orgs.is_empty());
        assert!(engine.state.github.locked().is_empty());
        assert!(engine.state.obs.read_locked().github.is_empty());
        assert!(saves.try_recv().is_err());
        std::fs::remove_dir(&path).unwrap();
        engine
            .add_org(
                "acme",
                OrgAuth::Token,
                Some("next"),
                RepoScope::None,
                Some(base.clone()),
            )
            .await
            .unwrap();
        assert_eq!(secrets.get("acme").unwrap().as_deref(), Some("next"));
        assert!(saves.try_recv().is_ok());
    }
}

#[tokio::test]
async fn failed_rotation_preserves_client_or_reports_failed_restoration() {
    struct FailsRestore {
        store: MemorySecrets,
        fail: std::sync::atomic::AtomicBool,
    }
    impl SecretStore for FailsRestore {
        fn get(&self, key: &str) -> Result<Option<String>, String> {
            self.store.get(key)
        }
        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            if value == "original-secret" && self.fail.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Keychain locked".into());
            }
            self.store.set(key, value)
        }
        fn delete(&self, key: &str) -> Result<(), String> {
            self.store.delete(key)
        }
    }
    let base = serve(Router::new().route("/orgs/{org}/actions/runners", get(|| async { runner_list() }))).await;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.json");
    let secrets = Arc::new(FailsRestore {
        store: MemorySecrets::default(),
        fail: false.into(),
    });
    let engine = Engine::load(&path, secrets.clone()).unwrap();
    engine
        .add_org(
            "acme",
            OrgAuth::Token,
            Some("original-secret"),
            RepoScope::None,
            Some(base),
        )
        .await
        .unwrap();
    let cached = engine.state.github.locked()["acme"].clone();
    let mut saves = engine.config_saves();
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    engine.update_org_token("acme", "updated-secret").await.unwrap_err();
    assert!(Arc::ptr_eq(&cached, &engine.state.github.locked()["acme"]));
    assert_eq!(secrets.get("acme").unwrap().as_deref(), Some("original-secret"));
    secrets.fail.store(true, std::sync::atomic::Ordering::SeqCst);
    let message = engine
        .update_org_token("acme", "updated-secret")
        .await
        .unwrap_err()
        .to_string();
    assert!(message.contains("Keychain locked") && message.contains("previous Keychain state"));
    assert!(!message.contains("original-secret") && !message.contains("updated-secret"));
    assert!(!engine.state.github.locked().contains_key("acme"));
    assert_eq!(secrets.get("acme").unwrap().as_deref(), Some("updated-secret"));
    assert!(saves.try_recv().is_err());
}

#[tokio::test]
async fn dispatched_commit_finishes_after_the_caller_is_cancelled() {
    struct GatedSecrets {
        store: MemorySecrets,
        started: tokio::sync::Notify,
        release: Mutex<std::sync::mpsc::Receiver<()>>,
    }
    impl SecretStore for GatedSecrets {
        fn get(&self, key: &str) -> Result<Option<String>, String> {
            self.store.get(key)
        }
        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            self.store.set(key, value)?;
            self.started.notify_one();
            self.release
                .locked()
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            Ok(())
        }
        fn delete(&self, key: &str) -> Result<(), String> {
            self.store.delete(key)
        }
    }
    let base = serve(Router::new().route("/orgs/{org}/actions/runners", get(|| async { runner_list() }))).await;
    let dir = tempfile::tempdir().unwrap();
    let (release, receiver) = std::sync::mpsc::channel();
    let secrets = Arc::new(GatedSecrets {
        store: MemorySecrets::default(),
        started: Default::default(),
        release: Mutex::new(receiver),
    });
    let engine = Arc::new(Engine::load(dir.path().join("settings.json"), secrets.clone()).unwrap());
    let caller = engine.clone();
    let task = tokio::spawn(async move {
        caller
            .add_org("acme", OrgAuth::Token, Some("test"), RepoScope::None, Some(base))
            .await
    });
    secrets.started.notified().await;
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());
    assert!(engine.config().orgs.is_empty());
    release.send(()).unwrap();
    let _committed = engine.state.org_accounts.read().await;
    assert_eq!(engine.config().orgs.len(), 1);
    assert!(engine.state.github.locked().contains_key("acme"));
    assert!(engine.state.obs.read_locked().github.contains_key("acme"));
}

#[tokio::test]
async fn rotated_client_discards_an_in_flight_error_for_the_same_org_config() {
    let started = tokio::sync::Notify::new();
    let resume = tokio::sync::Notify::new();
    let base = serve(Router::new().route("/orgs/{org}/actions/runners", get(|| async { runner_list() }))).await;
    let dir = tempfile::tempdir().unwrap();
    let engine = Engine::load(dir.path().join("settings.json"), Arc::new(MemorySecrets::default())).unwrap();
    engine
        .add_org("acme", OrgAuth::Token, Some("old"), RepoScope::None, Some(base))
        .await
        .unwrap();
    let config = engine.config();
    let poll = engine.poll_github(
        async |_, _| {
            started.notify_one();
            resume.notified().await;
            Err(GithubError::Unauthorized)
        },
        |_| true,
        |o| (&mut o.runners, &mut o.error),
    );
    let rotate = async {
        started.notified().await;
        engine.update_org_token("ACME", "new").await.unwrap();
        resume.notify_one();
    };
    tokio::join!(poll, rotate);
    assert_eq!(engine.config(), config);
    assert!(engine.state.obs.read_locked().github["acme"].error.is_none());
}

#[tokio::test]
async fn removed_account_discards_in_flight_observations() {
    let started = Arc::new(tokio::sync::Notify::new());
    let resume = Arc::new(tokio::sync::Notify::new());
    let base = serve(Router::new().route("/orgs/{org}/actions/runners", get(|| async { runner_list() }))).await;
    let dir = tempfile::tempdir().unwrap();
    let engine = Engine::load(dir.path().join("settings.json"), Arc::new(MemorySecrets::default())).unwrap();
    engine
        .add_org("acme", OrgAuth::Token, Some("test"), RepoScope::None, Some(base))
        .await
        .unwrap();
    let poll = engine.poll_github(
        async |_, _| {
            started.notify_one();
            resume.notified().await;
            Ok(Vec::new())
        },
        |_| false,
        |o| (&mut o.runners, &mut o.error),
    );
    let remove = async {
        started.notified().await;
        engine.remove_org("ACME").await.unwrap();
        resume.notify_one();
    };
    tokio::join!(poll, remove);
    assert!(!engine.state.obs.read_locked().github.contains_key("acme"));
    assert!(!engine.state.github.locked().contains_key("acme"));
}

#[tokio::test]
async fn rejected_token_is_read_again_into_the_same_etag_cache() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let router = Router::new().route(
        "/orgs/{org}/actions/runners",
        get(move |headers: HeaderMap| {
            let header = |name: &str| headers.get(name).map(|v| v.to_str().unwrap().to_string());
            let request = (header("authorization"), header("if-none-match"));
            log.locked().push(request.clone());
            async move {
                match (request.0.as_deref(), request.1.as_deref()) {
                    (Some("Bearer old"), None) => {
                        ([("etag", "\"v1\"")], Json(json!({"total_count": 0, "runners": []}))).into_response()
                    }
                    (Some("Bearer new"), Some("\"v1\"")) => StatusCode::NOT_MODIFIED.into_response(),
                    _ => StatusCode::UNAUTHORIZED.into_response(),
                }
            }
        }),
    );
    let base = serve(router).await;
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecrets::default());
    let engine = Engine::load(dir.path().join("config.json"), secrets.clone()).unwrap();
    engine
        .add_org("acme", OrgAuth::Token, Some("old"), RepoScope::None, Some(base))
        .await
        .unwrap();
    // The token is replaced in the Keychain; GitHub now rejects the old one.
    secrets.set("acme", "new").unwrap();
    engine.poll_github_runners().await;
    engine.poll_github_runners().await;
    let etag = Some("\"v1\"".to_string());
    let bearer = |token: &str| Some(format!("Bearer {token}"));
    assert_eq!(
        *seen.locked(),
        vec![
            (bearer("old"), None),
            (bearer("old"), etag.clone()),
            (bearer("new"), etag),
        ]
    );
    assert_eq!(engine.view().orgs[0].error, None);
}

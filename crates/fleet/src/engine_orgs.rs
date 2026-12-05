//! GitHub organizations: adding and signing in, the cached API clients, and runner, job and
//! release polls.

use std::sync::Arc;

use chrono::Utc;
use futures::future::join_all;

use super::{Engine, EngineError, EngineState};
use crate::gh;
use crate::github::{GithubClient, GithubError};
use crate::model::{AppConfig, OrgAuth, OrgConfig, OrgObservation, RepoScope, Timed, default_api_base};
use crate::sync::{MutexExt, RwLockExt};

/// How often recent `actions/runner` releases are read.
const RELEASE_CHECK_EVERY: chrono::Duration = chrono::Duration::hours(1);

#[derive(Debug, thiserror::Error)]
enum GithubAuthError {
    #[error("No token in the Keychain for this organization.")]
    MissingToken,
    #[error("The organization settings changed during the poll.")]
    SettingsChanged,
    #[error("Couldn't read the GitHub token from the Keychain: {0}")]
    Secret(String),
    #[error("{0}")]
    Gh(#[from] gh::GhError),
}

/// Where one kind of GitHub data, and the latest error fetching it, live in an org's observations.
type ObservationSlot<T> = fn(&mut OrgObservation) -> (&mut Option<Timed<T>>, &mut Option<Timed<String>>);

impl EngineState {
    // Account commits exclude credential resolution. Ordinary config reads stay available
    // while a native credential operation is waiting for the user.
    fn current_org(&self, key: &str) -> Option<OrgConfig> {
        self.config
            .read_locked()
            .orgs
            .iter()
            .find(|o| o.login.to_lowercase() == key)
            .cloned()
    }

    fn update_org_observation(&self, key: String, org: &OrgConfig, edit: impl FnOnce(&mut OrgObservation)) {
        // Scope edits only need the config lock. Hold it until the matching sample is published.
        let config = self.config.read_locked();
        if config.orgs.contains(org) {
            edit(self.obs.write_locked().github.entry(key).or_default());
        }
    }

    fn check_org(&self, org: &OrgConfig) -> Result<(), EngineError> {
        if self
            .current_org(&org.login.to_lowercase())
            .is_some_and(|current| current.added_at == org.added_at && current.api_base == org.api_base)
        {
            Ok(())
        } else {
            Err(EngineError::Invalid(format!(
                "{} changed while its credential was being checked. Refresh and try again.",
                org.login
            )))
        }
    }

    fn save_credential(&self, key: &str, token: &str, edit: impl FnOnce(&mut AppConfig)) -> Result<(), EngineError> {
        let prior = self.secrets.get(key).map_err(EngineError::Storage)?;
        self.secrets.set(key, token).map_err(EngineError::Storage)?;
        if let Err(save) = self.update_config(edit) {
            let restored = match prior {
                Some(prior) => self.secrets.set(key, &prior),
                None => self.secrets.delete(key),
            };
            if let Err(restore) = restored {
                self.github.locked().remove(key);
                let cause = match save {
                    EngineError::Storage(cause) => cause,
                    other => other.to_string(),
                };
                return Err(EngineError::Storage(format!(
                    "{cause}. Restoring the previous Keychain state also failed: {restore}. Check the stored credential for {key} before retrying."
                )));
            }
            return Err(save);
        }
        Ok(())
    }

    // The configuration is already committed. Preserve the current best-effort
    // cleanup contract for removing an account or switching to CLI credentials.
    fn delete_token(&self, key: &str) {
        if let Err(e) = self.secrets.delete(key) {
            tracing::warn!("couldn't delete the stored GitHub token for {key}: {e}");
        }
    }
}

impl Engine {
    async fn commit_org(
        &self,
        commit: impl FnOnce(&EngineState) -> Result<(), EngineError> + Send + 'static,
    ) -> Result<(), EngineError> {
        let state = self.state.clone();
        let guard = state.org_accounts.clone().write_owned().await;
        tokio::task::spawn_blocking(move || {
            let _guard = guard;
            commit(&state)
        })
        .await
        .map_err(|e| EngineError::Storage(format!("The account update stopped unexpectedly: {e}")))?
    }

    fn find_org(&self, login: &str) -> Result<OrgConfig, EngineError> {
        let key = login.to_lowercase();
        self.state.current_org(&key).ok_or_else(|| {
            EngineError::NotFound(format!(
                "{login} isn't an added organization. Add it in Settings ▸ GitHub first."
            ))
        })
    }

    /// API client for an org, with its token from the Keychain or from `gh`. An expired token is
    /// read again into the same client, so its ETag cache and rate-limit pause survive.
    /// `Err` carries a user-facing reason (no token, gh missing or logged out).
    async fn github_client(
        &self,
        org: &OrgConfig,
        _account: &tokio::sync::RwLockReadGuard<'_, ()>,
    ) -> Result<Arc<GithubClient>, GithubAuthError> {
        let key = org.login.to_lowercase();
        if self.state.current_org(&key).as_ref() != Some(org) {
            return Err(GithubAuthError::SettingsChanged);
        }
        let cached = self.state.github.locked().get(&key).cloned();
        if let Some(client) = cached {
            if let Some(request) = client.token_request() {
                let token = self.org_token(org).await?;
                client.set_token(&token, request);
            }
            return Ok(client);
        }
        let token = self.org_token(org).await?;
        let client = Arc::new(GithubClient::new(&org.api_base, &token));
        let mut clients = self.state.github.locked();
        Ok(clients.entry(key).or_insert(client).clone())
    }

    async fn org_token(&self, org: &OrgConfig) -> Result<String, GithubAuthError> {
        Ok(match org.auth {
            OrgAuth::Token => {
                let account = org.login.to_lowercase();
                let secrets = self.state.secrets.clone();
                tokio::task::spawn_blocking(move || secrets.get(&account))
                    .await
                    .map_err(|e| GithubAuthError::Secret(format!("The Keychain request stopped unexpectedly: {e}")))?
                    .map_err(GithubAuthError::Secret)?
                    .ok_or(GithubAuthError::MissingToken)?
            }
            OrgAuth::GhCli => gh::token(&gh::host_for_api_base(&org.api_base)).await?,
        })
    }

    /// GitHub errors, reworded for how this org signs in.
    fn github_error_text(&self, org: &OrgConfig, e: &GithubError) -> String {
        match (org.auth, e) {
            (OrgAuth::GhCli, GithubError::Forbidden(_)) => format!(
                "Your gh login can't list {}'s runners. GitHub requires the {} scope (and org owner rights) for that. Run `{}` in Terminal.",
                org.login,
                gh::RUNNERS_SCOPE,
                gh::refresh_command(&gh::host_for_api_base(&org.api_base))
            ),
            (OrgAuth::GhCli, GithubError::Unauthorized) => {
                "gh's token was rejected. Run `gh auth login` in Terminal; the app picks up the new login automatically.".into()
            }
            _ => e.to_string(),
        }
    }

    /// Fetch one kind of GitHub data for every org, keeping the last good value beside the newest error.
    async fn poll_github<T>(
        &self,
        fetch: impl AsyncFn(&GithubClient, &OrgConfig) -> Result<T, GithubError>,
        refetch_token_on: fn(&GithubError) -> bool,
        slot: ObservationSlot<T>,
    ) {
        let orgs = self.config().orgs;
        join_all(orgs.iter().map(|org| async {
            let key = org.login.to_lowercase();
            let account = self.state.org_accounts.read().await;
            let client = match self.github_client(org, &account).await {
                Ok(client) => client,
                Err(GithubAuthError::SettingsChanged) => return,
                Err(reason) => {
                    self.state.update_org_observation(key, org, |entry| {
                        entry.missing_token = matches!(reason, GithubAuthError::MissingToken);
                        *slot(entry).1 = Some(Timed::new(Utc::now(), reason.to_string()));
                    });
                    return;
                }
            };
            drop(account);
            let result = fetch(&client, org).await;
            if result.as_ref().is_err_and(refetch_token_on) {
                client.expire_token();
            }
            let _account = self.state.org_accounts.read().await;
            let current = self.state.github.locked().get(&key).cloned();
            if !current.is_some_and(|c| Arc::ptr_eq(&c, &client)) {
                return;
            }
            self.state.update_org_observation(key, org, |entry| {
                entry.missing_token = false;
                entry.rate_limit = client.rate_limit();
                let (value, error) = slot(entry);
                match result {
                    Ok(fetched) => {
                        *value = Some(Timed::new(Utc::now(), fetched));
                        *error = None;
                    }
                    Err(e) => *error = Some(Timed::new(Utc::now(), self.github_error_text(org, &e))),
                }
            });
        }))
        .await;
    }

    /// Organization runners for every org, then runner releases when due.
    pub async fn poll_github_runners(&self) {
        self.poll_github(
            async |client, org| client.org_runners(&org.login).await,
            // A 403 here means the credential can't list runners. Fetching the token
            // again picks up a fix such as `gh auth refresh --scopes admin:org`.
            |e| matches!(e, GithubError::Unauthorized | GithubError::Forbidden(_)),
            |org| (&mut org.runners, &mut org.error),
        )
        .await;
        self.poll_runner_releases().await;
    }

    /// Reads recent `actions/runner` releases at most hourly, through the first github.com
    /// organization that can. This public release catalog belongs to the fleet, even if
    /// the account that fetched it is later removed. Enterprise organizations are never used.
    async fn poll_runner_releases(&self) {
        let now = Utc::now();
        if self
            .state
            .obs
            .read_locked()
            .runner_releases_checked_at
            .is_some_and(|at| now - at < RELEASE_CHECK_EVERY)
        {
            return;
        }
        let orgs: Vec<OrgConfig> = self
            .config()
            .orgs
            .into_iter()
            .filter(|o| o.api_base.trim_end_matches('/') == default_api_base())
            .collect();
        if orgs.is_empty() {
            return;
        }
        self.state.obs.write_locked().runner_releases_checked_at = Some(now);
        for org in &orgs {
            let account = self.state.org_accounts.read().await;
            let Ok(client) = self.github_client(org, &account).await else {
                continue;
            };
            drop(account);
            match client.runner_releases().await {
                Ok(releases) => {
                    self.state.obs.write_locked().runner_releases = Some(Timed::new(now, releases));
                    return;
                }
                Err(e) => tracing::warn!("couldn't read the actions/runner releases through {}: {e}", org.login),
            }
        }
    }

    pub async fn poll_github_jobs(&self) {
        self.poll_github(
            async |client, org| client.scan_jobs(&org.login, &org.repo_scope).await,
            // Repositories the token can't read only mark the scan incomplete, so a 403
            // says nothing about the credential.
            |e| matches!(e, GithubError::Unauthorized),
            |org| (&mut org.jobs, &mut org.jobs_error),
        )
        .await;
    }

    /// Adds an org after checking the credential can list its runners.
    /// `GhCli` uses the GitHub CLI's login; `Token` stores `token` in the Keychain.
    pub async fn add_org(
        &self,
        login: &str,
        auth: OrgAuth,
        token: Option<&str>,
        repo_scope: RepoScope,
        api_base: Option<String>,
    ) -> Result<(), EngineError> {
        let login = login.trim().trim_start_matches('@').to_string();
        if login.is_empty() || login.contains('/') || login.contains(' ') {
            return Err(EngineError::Invalid("Enter an organization login, like `acme`.".into()));
        }
        let key = login.to_lowercase();
        if self.config().orgs.iter().any(|o| o.login.to_lowercase() == key) {
            return Err(EngineError::Invalid(format!("{login} is already added.")));
        }
        let api_base = api_base.unwrap_or_else(default_api_base);
        let org = OrgConfig {
            login: login.clone(),
            api_base: api_base.clone(),
            repo_scope,
            added_at: Utc::now(),
            auth,
        };
        let token = match auth {
            OrgAuth::GhCli => gh::token(&gh::host_for_api_base(&api_base))
                .await
                .map_err(|e| EngineError::Invalid(e.to_string()))?,
            OrgAuth::Token => {
                let t = token.map(str::trim).unwrap_or_default();
                if t.is_empty() {
                    return Err(EngineError::Invalid("A token is required.".into()));
                }
                t.to_string()
            }
        };
        let client = GithubClient::new(&api_base, &token);
        let runners = client
            .org_runners(&login)
            .await
            .map_err(|e| EngineError::Invalid(self.github_error_text(&org, &e)))?;

        self.commit_org(move |state| {
            if state.current_org(&key).is_some() {
                return Err(EngineError::Invalid(format!("{login} is already added.")));
            }
            let edit = |c: &mut AppConfig| c.orgs.push(org);
            if auth == OrgAuth::Token {
                state.save_credential(&key, &token, edit)?;
            } else {
                state.update_config(edit)?;
            }
            state.github.locked().insert(key.clone(), Arc::new(client));
            let mut obs = state.obs.write_locked();
            let entry = obs.github.entry(key).or_default();
            entry.runners = Some(Timed::new(Utc::now(), runners));
            entry.missing_token = false;
            entry.error = None;
            Ok(())
        })
        .await
    }

    /// Switches an org to the GitHub CLI login (after checking it works) and
    /// removes any stored token.
    pub async fn use_gh_for_org(&self, login: &str) -> Result<(), EngineError> {
        let key = login.to_lowercase();
        let mut org = self.find_org(login)?;
        org.auth = OrgAuth::GhCli;
        let token = gh::token(&gh::host_for_api_base(&org.api_base))
            .await
            .map_err(|e| EngineError::Invalid(e.to_string()))?;
        let client = GithubClient::new(&org.api_base, &token);
        client
            .org_runners(&org.login)
            .await
            .map_err(|e| EngineError::Invalid(self.github_error_text(&org, &e)))?;
        self.commit_org(move |state| {
            state.check_org(&org)?;
            state.update_config(|c| {
                if let Some(o) = c.orgs.iter_mut().find(|o| o.login.to_lowercase() == key) {
                    o.auth = OrgAuth::GhCli;
                }
            })?;
            state.delete_token(&key);
            state.github.locked().insert(key, Arc::new(client));
            Ok(())
        })
        .await
    }

    /// Re-reads gh's login on the next poll (after `gh auth refresh` / `login`).
    pub fn reload_gh_credentials(&self) {
        let orgs = self.config().orgs;
        let cache = self.state.github.locked();
        for o in orgs.iter().filter(|o| o.auth == OrgAuth::GhCli) {
            if let Some(client) = cache.get(&o.login.to_lowercase()) {
                client.expire_token();
            }
        }
    }

    pub async fn update_org_token(&self, login: &str, token: &str) -> Result<(), EngineError> {
        let key = login.to_lowercase();
        let org = self.find_org(login)?;
        let token = token.trim().to_string();
        let client = GithubClient::new(&org.api_base, &token);
        client.org_runners(&org.login).await?;
        self.commit_org(move |state| {
            state.check_org(&org)?;
            state.save_credential(&key, &token, |c| {
                if let Some(o) = c.orgs.iter_mut().find(|o| o.login.to_lowercase() == key) {
                    o.auth = OrgAuth::Token;
                }
            })?;
            state.github.locked().insert(key, Arc::new(client));
            Ok(())
        })
        .await
    }

    pub fn set_org_scope(&self, login: &str, scope: RepoScope) -> Result<(), EngineError> {
        let key = login.to_lowercase();
        self.state.update_config(|c| {
            if let Some(o) = c.orgs.iter_mut().find(|o| o.login.to_lowercase() == key) {
                o.repo_scope = scope;
            }
        })
    }

    pub async fn remove_org(&self, login: &str) -> Result<(), EngineError> {
        let key = login.to_lowercase();
        self.commit_org(move |state| {
            state.update_config(|c| c.orgs.retain(|o| o.login.to_lowercase() != key))?;
            state.delete_token(&key);
            state.github.locked().remove(&key);
            state.obs.write_locked().github.remove(&key);
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
#[path = "engine_orgs_tests.rs"]
mod tests;

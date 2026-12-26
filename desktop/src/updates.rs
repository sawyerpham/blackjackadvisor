use crate::runtime::{self, Runtime};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, Write},
    path::Path,
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

struct Package {
    update: Update,
    file: File,
    compact: bool,
}

#[derive(Default)]
struct Progress {
    message: String,
    busy: bool,
    ready: Option<Package>,
}

#[derive(Default)]
pub struct Updates {
    progress: Mutex<Progress>,
    session: Option<File>,
    runtime: Option<Runtime>,
}

fn session_lock(local: &Path) -> io::Result<File> {
    fs::create_dir_all(local)?;
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(local.join("desktop.lock"))?;
    lock.try_lock_shared().map_err(io::Error::from)?;
    Ok(lock)
}

fn last_session(lock: &File) -> bool {
    lock.unlock().is_ok() && lock.try_lock().is_ok()
}

fn release_url(url: &str, version: &str, compact: bool) -> bool {
    let filename = match (cfg!(windows), compact) {
        (true, true) => "Update-Windows-x64.exe",
        (true, false) => "Blackjack-Advisor-Windows-x64-setup.exe",
        (false, true) => "Update-macOS-arm64.app.tar.gz",
        (false, false) => "Blackjack-Advisor-arm64.app.tar.gz",
    };
    url == format!(
        "https://github.com/sawyerpham/blackjackadvisor/releases/download/v{version}/{filename}"
    )
}

impl Updates {
    pub fn new(local: &Path, runtime: Option<Runtime>) -> Self {
        let session = runtime.as_ref().and_then(|_| session_lock(local).ok());
        Self {
            runtime,
            session,
            ..Default::default()
        }
    }

    pub fn start(app: &AppHandle) {
        let state = app.state::<Self>();
        if state.session.is_none() {
            return;
        }
        state.report("Checking for updates…".into(), true, None);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let updates = app.state::<Self>();
            match updates.download(&app).await {
                Ok(Some(package)) => updates.report(
                    format!(
                        "Version {} is ready. It will install when you quit.",
                        package.update.version
                    ),
                    false,
                    Some(package),
                ),
                Ok(None) => updates.report("Up to date".into(), false, None),
                Err(error) => {
                    eprintln!("Update check failed: {error}");
                    updates.report(
                        "Update unavailable. Retrying next launch.".into(),
                        false,
                        None,
                    );
                }
            }
        });
    }

    fn report(&self, message: String, busy: bool, ready: Option<Package>) {
        *self.progress.lock().unwrap() = Progress {
            message,
            busy,
            ready,
        };
    }

    /// Download a newer signed package in the background, reusing a compatible browser if available.
    async fn download(&self, app: &AppHandle) -> Result<Option<Package>> {
        let builder = || {
            app.updater_builder()
                .restart_after_install(false)
                .timeout(Duration::from_secs(20))
        };
        let Some(mut update) = builder().build()?.check().await? else {
            return Ok(None);
        };
        let target = format!(
            "{}-{}",
            tauri_plugin_updater::target().ok_or("Unsupported platform")?,
            runtime::id()
        );
        let mut compact = false;
        if update.raw_json["platforms"].get(&target).is_some() {
            let app = app.clone();
            compact = tauri::async_runtime::spawn_blocking(move || {
                app.state::<Self>()
                    .runtime
                    .as_ref()
                    .is_some_and(|r| r.preserve().is_ok())
            })
            .await?;
            if compact {
                update = builder()
                    .target(target)
                    .build()?
                    .restore_update(update.raw_json)?
                    .ok_or("Invalid compact package")?;
            }
        }
        if !release_url(update.download_url.as_str(), &update.version, compact) {
            return Err("Unexpected release URL".into());
        }
        self.report(
            format!("Downloading version {}…", update.version),
            true,
            None,
        );
        update.timeout = Some(Duration::from_secs(900));
        let bytes = update.download(|_, _| {}, || {}).await?;
        let mut file = tempfile::tempfile()?;
        file.write_all(&bytes)?;
        Ok(Some(Package {
            update,
            file,
            compact,
        }))
    }

    /// Apply verified bytes on exit only after the isolated browser and other app sessions have closed.
    pub fn finish(&self, stopped: impl FnOnce() -> bool) -> Result<()> {
        let Some(mut package) = self.progress.lock().unwrap().ready.take() else {
            return Ok(());
        };
        if !stopped() || !self.session.as_ref().is_some_and(last_session) {
            return Ok(());
        }
        if package.compact {
            self.runtime.as_ref().ok_or("Missing runtime")?.preserve()?;
        }
        let mut bytes = Vec::new();
        package.file.rewind()?;
        package.file.read_to_end(&mut bytes)?;
        package.update.install(bytes)?;
        Ok(())
    }
}

#[tauri::command]
pub fn update_status(state: State<Updates>) -> (String, bool) {
    let progress = state.progress.lock().unwrap();
    let version = env!("CARGO_PKG_VERSION");
    let message = if progress.message.is_empty() {
        String::new()
    } else {
        format!("v{version} · {}", progress.message)
    };
    (message, progress.busy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_last_session_can_install() -> io::Result<()> {
        let local = tempfile::tempdir()?;
        let first = session_lock(local.path())?;
        let second = session_lock(local.path())?;
        assert!(!last_session(&first));
        assert!(last_session(&second));
        assert!(session_lock(local.path()).is_err());
        Ok(())
    }

    #[test]
    fn restrict_download_to_the_selected_release_and_package() {
        let name = if cfg!(windows) {
            "Update-Windows-x64.exe"
        } else {
            "Update-macOS-arm64.app.tar.gz"
        };
        let url = format!(
            "https://github.com/sawyerpham/blackjackadvisor/releases/download/v2.0.0/{name}"
        );
        assert!(release_url(&url, "2.0.0", true));
        assert!(!release_url(&url, "2.0.0", false));
        assert!(!release_url(&url, "1.0.0", true));
        assert!(!release_url(&url.replace("https:", "http:"), "2.0.0", true));
        assert!(!release_url(
            &url.replace("github.com", "example.com"),
            "2.0.0",
            true
        ));
    }
}

use crate::runtime::{self, Runtime};
use std::{
    fs::{self, File},
    io::{self, Read, Seek},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

struct Package {
    destination: PathBuf,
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
    cache: PathBuf,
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
        if session.is_some() {
            if let Ok(entries) = fs::read_dir(local.join("updates")) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let name = entry.file_name();
                    let name = name.to_string_lossy();
                    if name.starts_with(".tmp") && path.join("finished").exists() {
                        if path.join("failed").is_file() {
                            let _ = fs::write(local.join("updates/failed"), []);
                        }
                        let _ = fs::remove_dir_all(path);
                    } else if name.ends_with(".partial")
                        && name.starts_with(&format!("{}-", env!("CARGO_PKG_VERSION")))
                    {
                        let _ = fs::remove_file(path);
                    }
                }
            }
        }
        Self {
            runtime,
            session,
            cache: local.join("updates"),
            ..Default::default()
        }
    }

    pub fn start(app: &AppHandle) {
        let state = app.state::<Self>();
        if state.cache.join("failed").is_file() {
            state.report(
                "Previous update failed. Review the installation before checking again.".into(),
                false,
                None,
            );
            return;
        }
        if !state.cache.join("manual").exists() {
            Self::check(app);
        }
    }

    fn check(app: &AppHandle) {
        let state = app.state::<Self>();
        if state.session.is_none() {
            return;
        }
        {
            let mut progress = state.progress.lock().unwrap();
            if progress.busy || progress.ready.is_some() {
                return;
            }
            progress.busy = true;
            progress.message = "Checking for updates…".into();
        }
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
        let file = crate::download::package(&self.cache, &update, compact).await?;
        let exe = std::env::current_exe()?;
        let destination = exe
            .ancestors()
            .nth(if cfg!(windows) { 1 } else { 3 })
            .ok_or("Missing installation directory")?
            .to_owned();
        Ok(Some(Package {
            destination,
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
        let local = self.cache.parent().ok_or("No application folder")?;
        if let Err(error) =
            crate::rollback::install(package.update, bytes, &package.destination, local)
        {
            let _ = fs::write(self.cache.join("failed"), []);
            return Err(error);
        }
        Ok(())
    }
}

#[tauri::command]
pub fn check_updates(app: AppHandle) -> std::result::Result<(), String> {
    if app.state::<Updates>().session.is_none() {
        return Err("Update checks require a packaged app.".into());
    }
    let _ = fs::remove_file(app.state::<Updates>().cache.join("failed"));
    Updates::check(&app);
    Ok(())
}

#[tauri::command]
pub fn update_preference(
    state: State<Updates>,
    automatic: bool,
) -> std::result::Result<(), String> {
    let path = state.cache.join("manual");
    fs::create_dir_all(&state.cache).map_err(|e| e.to_string())?;
    if automatic {
        if path.exists() {
            fs::remove_file(path).map_err(|e| e.to_string())?;
        }
    } else {
        fs::write(path, []).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn update_status(state: State<Updates>) -> (String, bool, bool, String) {
    let progress = state.progress.lock().unwrap();
    let version = env!("CARGO_PKG_VERSION");
    let text = if state.runtime.is_none() {
        "Development build"
    } else if state.session.is_none() {
        "Updates unavailable"
    } else if progress.message.is_empty() {
        "Manual updates"
    } else {
        &progress.message
    };
    let notes = progress
        .ready
        .as_ref()
        .and_then(|p| p.update.body.as_deref())
        .unwrap_or_default();
    (
        format!("v{version} · {text}"),
        progress.busy,
        !state.cache.join("manual").exists(),
        notes.chars().take(4000).collect(),
    )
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

#[cfg(all(test, feature = "update-test"))]
#[test]
fn signed_package_lifecycle() -> Result<()> {
    use serde_json::json;
    use std::process::Command;
    let temp = tempfile::tempdir_in(std::env::current_dir()?.join("target"))?;
    let dir = temp.path();
    let bundle = dir.join("Test.app");
    let exe = bundle.join("Contents/MacOS/blackjack-advisor");
    fs::create_dir_all(exe.parent().unwrap())?;
    let file = if cfg!(windows) {
        "Update-Windows-x64.exe"
    } else {
        "Update-macOS-arm64.app.tar.gz"
    };
    let payload = dir.join(file);
    fs::copy(Path::new("target/release/updates").join(file), &payload)?;
    let key = dir.join("test.key");
    let signer = || {
        let mut cmd = Command::new("node");
        cmd.args(["../node_modules/@tauri-apps/cli/tauri.js", "signer"])
            .env_remove("TAURI_SIGNING_PRIVATE_KEY")
            .env_remove("TAURI_SIGNING_PRIVATE_KEY_PATH")
            .env("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "")
            .stdout(std::process::Stdio::null());
        cmd
    };
    assert!(signer()
        .args(["generate", "--ci", "-w"])
        .arg(&key)
        .status()?
        .success());
    assert!(signer()
        .args(["sign", "--app-version", "99.0.0", "-f"])
        .arg(&key)
        .arg(&payload)
        .status()?
        .success());
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(tauri::generate_context!())?;
    let target = format!(
        "{}-{}",
        tauri_plugin_updater::target().unwrap(),
        runtime::id()
    );
    let updater = app
        .updater_builder()
        .target(&target)
        .executable_path(&exe)
        .pubkey(fs::read_to_string(dir.join("test.key.pub"))?.trim())
        .build()?;
    let mut manifest = json!({
        "version":"99.0.0",
        "platforms":{(target):{
            "url":format!("https://github.com/sawyerpham/blackjackadvisor/releases/download/v99.0.0/{file}"),
            "signature":fs::read_to_string(dir.join(format!("{file}.sig")))?.trim()
        }}
    });
    let update = updater.restore_update(manifest.clone())?.unwrap();
    assert!(release_url(
        update.download_url.as_str(),
        &update.version,
        true
    ));
    let mut bytes = fs::read(&payload)?;
    update.verify(&bytes)?;
    crate::download::test_resume(dir, &update, &bytes)?;
    manifest["version"] = json!("99.0.1");
    assert!(updater
        .restore_update(manifest.clone())?
        .unwrap()
        .verify(&bytes)
        .is_err());
    manifest["version"] = json!("0.0.1");
    assert!(updater.restore_update(manifest)?.is_none());
    bytes[0] ^= 1;
    assert!(update.verify(&bytes).is_err());
    let state = Updates::new(dir, Some(Runtime::new(dir, dir)));
    let stage = || -> io::Result<()> {
        state.report(
            String::new(),
            false,
            Some(Package {
                destination: bundle.clone(),
                update: update.clone(),
                file: File::open(&payload)?,
                compact: false,
            }),
        );
        Ok(())
    };
    stage()?;
    state.finish(|| false)?;
    assert!(!exe.exists());
    #[cfg(target_os = "macos")]
    {
        let bridge = Path::new(
            "target/release/bundle/macos/Blackjack Advisor.app/Contents/Resources/bridge",
        );
        Runtime::new(bridge, dir).preserve()?;
        stage()?;
        state.finish(|| true)?;
        assert!(exe.is_file());
        assert!(Command::new("codesign")
            .args(["--verify", "--strict"])
            .arg(&bundle)
            .status()?
            .success());
        assert!(Command::new(exe)
            .arg("--self-test")
            .env("BJ_TEST_RUNTIME", dir)
            .status()?
            .success());
    }
    Ok(())
}

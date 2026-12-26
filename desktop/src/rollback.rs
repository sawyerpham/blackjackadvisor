use std::{fs, io, path::Path, process::Command};
use tauri_plugin_updater::Update;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[cfg(target_os = "macos")]
fn replace(
    bundle: &Path,
    apply: impl FnOnce() -> Result<()>,
    healthy: impl FnOnce() -> bool,
) -> Result<()> {
    let parent = bundle.parent().ok_or("Missing bundle folder")?;
    let temp = tempfile::tempdir_in(parent)?;
    let old = temp.path().join("Previous.app");
    if !Command::new("/usr/bin/ditto")
        .arg(bundle)
        .arg(&old)
        .status()?
        .success()
    {
        return Err("Cannot back up installed app".into());
    }
    apply()?;
    if healthy() {
        return Ok(());
    }
    let recovery = temp.keep();
    if bundle.exists() {
        fs::rename(bundle, recovery.join("Failed.app"))?;
    }
    fs::rename(&old, bundle)?;
    let _ = fs::remove_dir_all(recovery);
    Err(io::Error::other("New app self-test failed. Previous bundle restored.").into())
}

#[cfg(target_os = "macos")]
pub fn install(update: Update, bytes: Vec<u8>, bundle: &Path, local: &Path) -> Result<()> {
    update.verify(&bytes)?;
    if bundle.extension().and_then(|s| s.to_str()) != Some("app") {
        return Err("Invalid application folder".into());
    }
    replace(
        bundle,
        || {
            update.install(bytes)?;
            Ok(())
        },
        || {
            let exe = bundle.join("Contents/MacOS/blackjack-advisor");
            let Ok(mut child) = Command::new(exe)
                .arg("--self-test")
                .env("BJ_TEST_RUNTIME", local)
                .spawn()
            else {
                return false;
            };
            for _ in 0..900 {
                if let Ok(Some(status)) = child.try_wait() {
                    return status.success();
                }
                std::thread::sleep(std::time::Duration::from_millis(200));
            }
            let _ = child.kill();
            let _ = child.wait();
            false
        },
    )
}

#[cfg(windows)]
pub fn install(update: Update, bytes: Vec<u8>, directory: &Path, local: &Path) -> Result<()> {
    use std::{io::Write, os::windows::process::CommandExt, process::Stdio};
    update.verify(&bytes)?;
    let runtime = crate::runtime::Runtime::new(&directory.join("bridge"), local);
    let dir = tempfile::tempdir_in(local.join("updates"))?;
    let helper = dir.path().join("node.exe");
    fs::copy(runtime.directory()?.join(crate::runtime::NODE), &helper)?;
    let script = dir.path().join("installer.mjs");
    fs::write(&script, include_str!("../../scripts/windows-update.mjs"))?;
    let mut child = Command::new(&helper)
        .arg(&script)
        .arg(directory)
        .arg(local)
        .arg(std::process::id().to_string())
        .arg(bytes.len().to_string())
        .current_dir(dir.path())
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let _ = dir.keep();
    let mut pipe = child
        .stdin
        .take()
        .ok_or_else(|| io::Error::other("Missing update pipe"))?;
    pipe.write_all(&bytes)?;
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn failed_first_launch_restores_previous_app() -> Result<()> {
    let root = tempfile::tempdir()?;
    let app = root.path().join("Test.app");
    fs::create_dir(&app)?;
    let file = app.join("version");
    fs::write(&file, "old")?;
    assert!(replace(
        &app,
        || {
            fs::write(&file, "new")?;
            Ok(())
        },
        || false
    )
    .is_err());
    assert_eq!(fs::read_to_string(file)?, "old");
    Ok(())
}

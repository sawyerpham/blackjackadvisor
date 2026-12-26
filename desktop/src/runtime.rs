use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub const NODE: &str = if cfg!(windows) { "node.exe" } else { "node" };
pub const CHROME: &str = if cfg!(windows) {
    "chromium/chrome.exe"
} else {
    "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
};

pub fn id() -> &'static str {
    include_str!("../runtime/runtime-id.txt").trim()
}

pub struct Runtime {
    bundled: PathBuf,
    cached: PathBuf,
}

fn complete(dir: &Path) -> bool {
    dir.join(NODE).is_file()
        && dir.join(CHROME).is_file()
        && fs::read_to_string(dir.join("runtime-id.txt")).is_ok_and(|s| s.trim() == id())
}

#[cfg(windows)]
fn copy_tree(source: &Path, dest: &Path) -> io::Result<()> {
    fs::create_dir(dest)?;
    for item in fs::read_dir(source)? {
        let item = item?;
        let to = dest.join(item.file_name());
        if item.file_type()?.is_dir() {
            copy_tree(&item.path(), &to)?;
        } else {
            fs::copy(item.path(), to)?;
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn copy_tree(source: &Path, dest: &Path) -> io::Result<()> {
    let status = std::process::Command::new("/usr/bin/ditto")
        .arg(source)
        .arg(dest)
        .status()?;
    if !status.success() {
        return Err(io::Error::other("Unable to preserve browser runtime"));
    }
    Ok(())
}

impl Runtime {
    pub fn new(bridge: &Path, local: &Path) -> Self {
        Self {
            bundled: bridge.join("runtime"),
            cached: local.join("runtimes").join(id()),
        }
    }

    pub fn directory(&self) -> io::Result<&Path> {
        if complete(&self.bundled) {
            Ok(&self.bundled)
        } else if complete(&self.cached) {
            Ok(&self.cached)
        } else {
            Err(io::Error::other(
                "Missing browser runtime. Reinstall the full Blackjack Advisor package.",
            ))
        }
    }

    /// Preserve the installed browser before a compact update and report whether it can be reused.
    pub fn preserve(&self) -> io::Result<()> {
        if complete(&self.cached) {
            return Ok(());
        }
        let source = self.directory()?;
        let parent = self.cached.parent().unwrap();
        fs::create_dir_all(parent)?;
        let staging = tempfile::tempdir_in(parent)?;
        let copy = staging.path().join("runtime");
        copy_tree(source, &copy)?;
        if !complete(&copy) {
            return Err(io::Error::other("Incomplete runtime copy"));
        }
        fs::rename(copy, &self.cached)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_build_requires_matching_runtime_and_preserves_user_data() -> io::Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let runtime = Runtime::new(&root.join("bridge"), root);
        let history = root.join("casinos/example.test/history.sqlite");
        fs::create_dir_all(history.parent().unwrap())?;
        fs::write(&history, b"history")?;
        assert!(runtime.preserve().is_err());
        fs::create_dir_all(runtime.bundled.join(CHROME).parent().unwrap())?;
        for file in [NODE, CHROME] {
            fs::write(runtime.bundled.join(file), b"runtime")?;
        }
        let marker = runtime.bundled.join("runtime-id.txt");
        fs::write(&marker, "old")?;
        assert!(runtime.directory().is_err());
        fs::write(marker, id())?;
        runtime.preserve()?;
        fs::remove_dir_all(&runtime.bundled)?;
        runtime.preserve()?;
        assert_eq!(runtime.directory()?, runtime.cached);
        assert_eq!(fs::read(history)?, b"history");
        Ok(())
    }
}

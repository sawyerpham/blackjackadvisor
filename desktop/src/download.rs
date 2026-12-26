use reqwest::{
    header::{CONTENT_RANGE, RANGE},
    Client, StatusCode,
};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
    time::Duration,
};
use tauri_plugin_updater::Update;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const MAX: u64 = 512 * 1024 * 1024;

fn range(status: StatusCode, header: Option<&str>, start: u64) -> Result<(u64, Option<u64>)> {
    if status == StatusCode::OK {
        return Ok((0, None));
    }
    if status != StatusCode::PARTIAL_CONTENT {
        return Err("Unexpected update response".into());
    }
    let (bytes, total) = header
        .and_then(|h| h.strip_prefix("bytes "))
        .and_then(|s| s.split_once('/'))
        .ok_or("Missing range")?;
    let (from, to) = bytes.split_once('-').ok_or("Invalid byte range")?;
    let total = total.parse::<u64>()?;
    if from.parse::<u64>()? != start
        || start >= total
        || total > MAX
        || to.parse::<u64>()? != total - 1
    {
        return Err("Invalid update transfer range".into());
    }
    Ok((start, Some(total)))
}

fn verified(file: &mut File, update: &Update) -> Result<()> {
    let mut bytes = Vec::new();
    file.rewind()?;
    file.take(MAX + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX {
        return Err("Update too large".into());
    }
    update.verify(&bytes)?;
    Ok(())
}

/// Resume a version-specific HTTPS transfer and verify the entire signed package before making it available.
pub async fn package(dir: &Path, update: &Update, compact: bool) -> Result<File> {
    fs::create_dir_all(dir)?;
    let name = format!(
        "{}-{}.partial",
        update.version,
        if compact { "compact" } else { "full" }
    );
    let path = dir.join(name);
    if fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file()) {
        return Err("Invalid update cache".into());
    }
    let mut file = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(&path)?;
    file.try_lock().map_err(io::Error::from)?;
    let client = Client::builder().https_only(!cfg!(test));
    #[cfg(test)]
    let client = client.no_proxy();
    let client = client
        .connect_timeout(Duration::from_secs(25))
        .read_timeout(Duration::from_secs(90))
        .user_agent("Blackjack-Advisor-Updater")
        .build()?;
    for attempt in 0..2 {
        let offset = file.metadata()?.len();
        if offset > 0 && offset <= MAX && verified(&mut file, update).is_ok() {
            return Ok(file);
        }
        if offset >= MAX {
            file.set_len(0)?;
            continue;
        }
        let mut request = client.get(update.download_url.clone());
        if offset > 0 {
            request = request.header(RANGE, format!("bytes={offset}-"));
        }
        let mut response = request.send().await?;
        if response.status() == StatusCode::RANGE_NOT_SATISFIABLE && offset > 0 {
            file.set_len(0)?;
            continue;
        }
        let (mut written, total) = range(
            response.status(),
            response
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            offset,
        )?;
        if written == 0 {
            file.set_len(0)?;
        }
        file.seek(SeekFrom::Start(written))?;
        while let Some(chunk) = response.chunk().await? {
            written += chunk.len() as u64;
            if written > total.unwrap_or(MAX) {
                file.set_len(0)?;
                return Err("Excess update bytes".into());
            }
            file.write_all(&chunk)?;
        }
        file.sync_data()?;
        if total.is_some_and(|v| v != written) {
            return Err("Interrupted update".into());
        }
        if let Err(e) = verified(&mut file, update) {
            file.set_len(0)?;
            if offset > 0 && attempt == 0 {
                continue;
            }
            return Err(e);
        }
        return Ok(file);
    }
    Err("Could not resume package".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_transfer_requires_matching_offset_and_total() {
        assert_eq!(range(StatusCode::OK, None, 10).unwrap(), (0, None));
        assert_eq!(
            range(StatusCode::PARTIAL_CONTENT, Some("bytes 10-19/20"), 10).unwrap(),
            (10, Some(20))
        );
        for h in [
            "bytes 9-19/20",
            "bytes 10-18/20",
            "bytes 10-11/*",
            "bytes 10-4294967295/4294967296",
        ] {
            assert!(range(StatusCode::PARTIAL_CONTENT, Some(h), 10).is_err());
        }
        assert!(range(StatusCode::NOT_FOUND, None, 0).is_err());
    }
}

#[cfg(all(test, feature = "update-test"))]
pub fn test_resume(temp: &Path, update: &Update, bytes: &[u8]) -> Result<()> {
    use std::{
        io::{BufRead, BufReader},
        net::TcpListener,
    };
    #[allow(deprecated)]
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let mut mock = update.clone();
    mock.download_url = format!("http://{}/test", listener.local_addr()?).parse()?;
    let offset = bytes.len() / 3;
    fs::write(
        temp.join(format!("{}-compact.partial", update.version)),
        &bytes[..offset],
    )?;
    let remaining = bytes[offset..].to_vec();
    let size = bytes.len();
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let headers = BufReader::new(&socket)
            .lines()
            .map(|l| l.unwrap().to_lowercase())
            .take_while(|l| !l.is_empty())
            .collect::<Vec<_>>();
        assert!(headers.contains(&format!("range: bytes={offset}-")));
        write!(socket,"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",offset,size-1,size,remaining.len()).unwrap();
        socket.write_all(&remaining).unwrap();
    });
    let mut file = tauri::async_runtime::block_on(package(temp, &mock, true))?;
    server.join().unwrap();
    file.rewind()?;
    let mut data = Vec::new();
    file.read_to_end(&mut data)?;
    assert_eq!(data.len(), bytes.len());
    assert!(data == bytes);
    Ok(())
}

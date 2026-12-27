//! Agent Markdown is data. Only bounded raster images in the pane's own
//! directory may cross the bridge. A file link reveals a folder, never runs it.
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    fs::OpenOptions,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

const LIMIT: u64 = 8 * 1024 * 1024;

fn local(root: &Path, text: &str) -> Result<PathBuf> {
    ensure!(
        !text.is_empty()
            && !text.contains("://")
            && !text.starts_with("//")
            && !text.chars().any(char::is_control),
        "Unsupported file link."
    );
    let base = root.canonicalize()?;
    let path = base
        .join(text)
        .canonicalize()
        .context("File unavailable in this checkout.")?;
    ensure!(
        path.starts_with(&base),
        "The file is outside this pane’s working directory."
    );
    Ok(path)
}

pub fn data(root: &Path, text: &str) -> Result<String> {
    let path = local(root, text)?;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    ensure!(meta.is_file() && meta.len() <= LIMIT, "Image unavailable.");
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= LIMIT as usize, "Image too large.");
    let mime = match bytes.as_slice() {
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => "png",
        [255, 216, 255, ..] => "jpeg",
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => "webp",
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => "gif",
        _ => anyhow::bail!("Unsupported image type."),
    };
    let size = imagesize::blob_size(&bytes)?;
    ensure!(
        size.width.saturating_mul(size.height) <= 32_000_000
            && (1..=16000).contains(&size.width)
            && (1..=16000).contains(&size.height),
        "Image dimensions too large."
    );
    Ok(format!(
        "data:image/{mime};base64,{}",
        STANDARD.encode(bytes)
    ))
}

fn run(mut command: Command) -> Result<()> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn reveal(root: &Path, text: &str) -> Result<()> {
    let file = local(root, text)?;
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(target_os = "macos")]
    command.arg("-R").arg(file);
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    #[cfg(target_os = "linux")]
    command.arg(if file.is_dir() {
        file.as_path()
    } else {
        file.parent().context("No directory.")?
    });
    run(command)
}

pub fn browse(url: &str) -> Result<()> {
    let host = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .and_then(|rest| rest.split(['/', '?', '#']).next())
        .context("Only web links can be opened.")?;
    ensure!(
        !host.is_empty()
            && !host.contains('@')
            && !url.contains('\\')
            && !url.chars().any(|c| c.is_control() || c.is_whitespace()),
        "Invalid web link."
    );
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    command.arg(url);
    run(command)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_agent_media() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let checkout = temp.path().join("checkout");
        std::fs::create_dir(&checkout)?;
        let image=STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")?;
        std::fs::write(temp.path().join("outside.png"), &image)?;
        std::fs::write(checkout.join("logo.png"), &image)?;
        std::fs::write(checkout.join("trick.png"), "<svg onload='alert(1)'/>")?;
        std::os::unix::fs::symlink("../outside.png", checkout.join("link"))?;
        assert!(data(&checkout, "logo.png")?.starts_with("data:image/png;base64,"));
        for bad in [
            "link",
            "../outside.png",
            "trick.png",
            "https://example.invalid/image",
            "/etc/passwd",
            "file:///tmp/a",
            "//localhost/image",
        ] {
            assert!(data(&checkout, bad).is_err());
        }
        for bad in [
            "javascript:alert(1)",
            "file:///tmp/a",
            "https://test@example.invalid",
            "https://empty\n",
        ] {
            assert!(browse(bad).is_err());
        }
        Ok(())
    }
}

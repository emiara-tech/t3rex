//! Agent Markdown is data. Only bounded raster images in the pane's own
//! directory may cross the bridge. A file link reveals a folder, never runs it.
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rustix::fs::{Mode, OFlags, openat};
use serde::Deserialize;
use std::{
    fs::File,
    io::Read,
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};

const LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Deserialize)]
pub struct Root {
    pub path: PathBuf,
    canonical: PathBuf,
    identity: String,
}

impl Root {
    fn directory(&self) -> Result<File> {
        ensure!(
            self.canonical.is_absolute() && self.path.canonicalize()? == self.canonical,
            "The checkout path changed."
        );
        let file = File::open(&self.canonical)?;
        let info = file.metadata()?;
        ensure!(
            info.is_dir() && format!("{}:{}", info.dev(), info.ino()) == self.identity,
            "The checkout was replaced."
        );
        Ok(file)
    }

    fn local(&self, text: &str) -> Result<PathBuf> {
        ensure!(
            !text.is_empty()
                && !text.contains("://")
                && !text.starts_with("//")
                && !text.chars().any(char::is_control),
            "Unsupported file link."
        );
        let target = Path::new(text);
        ensure!(
            !target.is_absolute()
                || target.starts_with(&self.path)
                || target.starts_with(&self.canonical),
            "The file is outside this pane’s working directory."
        );
        let path = self
            .canonical
            .join(text)
            .canonicalize()
            .context("File unavailable in this checkout.")?;
        ensure!(
            path.starts_with(&self.canonical),
            "The file is outside this pane’s working directory."
        );
        Ok(path)
    }

    fn open(&self, path: &Path) -> Result<File> {
        // A canonical string alone is insufficient. Another process can swap
        // any parent for a symlink between validation and opening the file.
        let mut current = self.directory()?;
        let mut parts = path.strip_prefix(&self.canonical)?.components().peekable();
        while let Some(part) = parts.next() {
            let Component::Normal(name) = part else {
                anyhow::bail!("Invalid local path.");
            };
            let mut flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
            if parts.peek().is_some() {
                flags |= OFlags::DIRECTORY;
            }
            current = File::from(openat(&current, name, flags, Mode::empty())?);
        }
        Ok(current)
    }

    pub fn data(&self, text: &str) -> Result<String> {
        let path = self.local(text)?;
        let file = self.open(&path)?;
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

    pub fn reveal(&self, text: &str) -> Result<()> {
        let file = self.local(text)?;
        let entry = self.open(&file)?;
        let meta = entry.metadata()?;
        ensure!(meta.is_file() || meta.is_dir(), "Unsupported file type.");
        #[cfg(target_os = "macos")]
        let mut command = Command::new("/usr/bin/open");
        #[cfg(target_os = "macos")]
        command.arg("-R").arg(file);
        #[cfg(target_os = "linux")]
        let mut command = Command::new("xdg-open");
        #[cfg(target_os = "linux")]
        command.arg(if meta.is_dir() {
            file.as_path()
        } else {
            file.parent().context("No directory.")?
        });
        run(command)
    }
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
    fn bind(path: &Path) -> Result<Root> {
        let info = path.metadata()?;
        Ok(Root {
            path: path.into(),
            canonical: path.canonicalize()?,
            identity: format!("{}:{}", info.dev(), info.ino()),
        })
    }
    #[test]
    fn restrict_agent_media() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let checkout = temp.path().join("checkout");
        std::fs::create_dir(&checkout)?;
        let image = STANDARD.decode(concat!(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAA",
            "C0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        ))?;
        std::fs::write(temp.path().join("outside.png"), &image)?;
        std::fs::write(checkout.join("logo.png"), &image)?;
        std::fs::write(checkout.join("trick.png"), "<svg onload='alert(1)'/>")?;
        let mut giant = image.clone();
        giant[16..20].copy_from_slice(&10_000u32.to_be_bytes());
        giant[20..24].copy_from_slice(&10_000u32.to_be_bytes());
        std::fs::write(checkout.join("giant.png"), giant)?;
        File::create(checkout.join("too-large.png"))?.set_len(LIMIT + 1)?;
        std::os::unix::fs::symlink("../outside.png", checkout.join("link"))?;
        let root = bind(&checkout)?;
        assert!(root.data("logo.png")?.starts_with("data:image/png;base64,"));
        for bad in [
            "link",
            "../outside.png",
            "trick.png",
            "giant.png",
            "too-large.png",
            "https://example.invalid/image",
            "/etc/passwd",
            "file:///tmp/a",
            "//localhost/image",
        ] {
            assert!(root.data(bad).is_err());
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

    #[test]
    fn recheck_directory_identity_and_every_component_when_opening() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let checkout = temp.path().join("checkout");
        let icons = checkout.join("icons");
        std::fs::create_dir_all(&icons)?;
        std::fs::write(icons.join("image"), "inside")?;
        std::fs::write(temp.path().join("image"), "outside")?;
        let root = bind(&checkout)?;
        let file = root.local("icons/image")?;
        assert_eq!(root.open(&file)?.metadata()?.len(), 6);
        std::fs::rename(&icons, checkout.join("before"))?;
        std::os::unix::fs::symlink("..", &icons)?;
        assert!(root.open(&file).is_err());
        std::fs::rename(&checkout, temp.path().join("prior"))?;
        std::fs::create_dir_all(&icons)?;
        std::fs::write(icons.join("image"), "replacement")?;
        assert!(root.open(&file).is_err());
        assert!(bind(&checkout)?.open(&file).is_ok());
        Ok(())
    }
}

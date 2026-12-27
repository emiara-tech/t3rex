//! One workspace writer. Readers see either the last complete file or the new one.
//! The shell helper only deposits files in the inbox, even when the UI is detached.
use crate::{
    layout::Id,
    workspace::{Book, FORMAT, Kind, MAX_DRAFT, Place},
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    env,
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, ErrorKind, IsTerminal, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

const MAX_STATE: u64 = 64 * 1024 * 1024;
const STATE: &str = "workspace.json";
const BACKUP: &str = "workspace.previous.json";
const RECENT_HANDOFFS: usize = 128;

pub fn home() -> Result<PathBuf> {
    if let Some(value) = env::var_os("T3REX_HOME") {
        let dir = PathBuf::from(value);
        ensure!(dir.is_absolute(), "T3REX_HOME must be absolute.");
        return Ok(dir);
    }
    let home = PathBuf::from(env::var_os("HOME").context("Missing home directory.")?);
    #[cfg(target_os = "macos")]
    let dir = home.join("Library/Application Support/tech.emiara.t3rex.exact");
    #[cfg(not(target_os = "macos"))]
    let dir = env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".local/state"))
        .join("t3rex-exact");
    Ok(dir)
}

pub fn private_dir(path: &Path) -> Result<()> {
    DirBuilder::new().mode(0o700).recursive(true).create(path)?;
    let info = fs::symlink_metadata(path)?;
    // SAFETY: geteuid has no preconditions and does not modify process state.
    ensure!(
        info.is_dir()
            && info.uid() == unsafe { libc::geteuid() }
            && info.permissions().mode() & 0o077 == 0,
        "T3Rex needs a private directory owned by the current user (mode 0700)."
    );
    Ok(())
}

pub fn lock(path: &Path) -> Result<File> {
    let fd = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?;
    fd.try_lock()
        .context("Another T3Rex process owns this session.")?;
    Ok(fd)
}

pub fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().context("Missing state directory.")?;
    let temp = parent.join(format!(".{}.pending", Id::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)?;
    let result = (|| -> Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        // The name is durable after syncing the containing directory too. Some
        // filesystems do not implement directory fsync.
        if let Ok(dir) = File::open(parent) {
            let _ = dir.sync_all();
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn read(path: &Path, max: u64) -> Result<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    ensure!(file.metadata()?.is_file(), "State must be a regular file.");
    let mut data = Vec::new();
    file.take(max + 1).read_to_end(&mut data)?;
    ensure!(data.len() as u64 <= max, "State file is too large.");
    Ok(data)
}

fn decode(bytes: &[u8]) -> Result<Book> {
    let book: Book = serde_json::from_slice(bytes)?;
    book.validate()?;
    Ok(book)
}

pub struct Store {
    pub dir: PathBuf,
    _lock: File,
    // The previous bytes have already passed validation. Never make a damaged
    // primary into the new backup.
    last: Option<Vec<u8>>,
}

impl Store {
    pub fn open(dir: PathBuf) -> Result<(Self, Book, bool)> {
        private_dir(&dir)?;
        let guard = lock(&dir.join("workspace.lock"))?;
        private_dir(&dir.join("inbox"))?;
        let file = dir.join(STATE);
        let mut recovered = false;
        let mut last = None;
        let book = match read(&file, MAX_STATE) {
            Ok(bytes) => {
                #[derive(Deserialize)]
                struct Version {
                    format: u32,
                }
                if let Ok(version) = serde_json::from_slice::<Version>(&bytes) {
                    ensure!(
                        version.format == FORMAT,
                        "Unknown workspace format. Use a matching T3Rex version."
                    );
                }
                match decode(&bytes) {
                    Ok(book) => {
                        last = Some(bytes);
                        book
                    }
                    Err(cause) => {
                        let backup = read(&dir.join(BACKUP), MAX_STATE)
                            .and_then(|bytes| decode(&bytes))
                            .with_context(|| format!("Cannot read workspace ({cause}) or its backup. Both are unchanged."))?;
                        fs::rename(&file, dir.join(format!("recovery-{}.json", Id::new_v4())))?;
                        recovered = true;
                        backup
                    }
                }
            }
            Err(e)
                if e.downcast_ref::<io::Error>()
                    .is_some_and(|e| e.kind() == ErrorKind::NotFound) =>
            {
                if dir.join(BACKUP).try_exists()? {
                    recovered = true;
                    decode(&read(&dir.join(BACKUP), MAX_STATE)?)?
                } else {
                    Book::default()
                }
            }
            Err(e) => return Err(e),
        };
        let mut store = Self {
            dir,
            _lock: guard,
            last,
        };
        if recovered {
            store.save(&book)?;
        }
        Ok((store, book, recovered))
    }

    pub fn save(&mut self, book: &Book) -> Result<()> {
        book.validate()?;
        let next = serde_json::to_vec(book)?;
        ensure!(
            next.len() as u64 <= MAX_STATE,
            "Workspace is full. Remove old drafts."
        );
        if self.last.as_ref() == Some(&next) {
            return Ok(());
        }
        if let Some(old) = &self.last {
            atomic(&self.dir.join(BACKUP), old)?;
        }
        atomic(&self.dir.join(STATE), &next)?;
        self.last = Some(next);
        Ok(())
    }

    pub fn pending(&self) -> Result<Vec<PathBuf>> {
        let mut items = fs::read_dir(self.dir.join("inbox"))?
            .filter_map(|e| e.ok())
            .filter(|e| e.path().extension().is_some_and(|ext| ext == "json"))
            .map(|e| (e.metadata().and_then(|m| m.modified()).ok(), e.path()))
            .collect::<Vec<_>>();
        items.sort();
        Ok(items.into_iter().map(|(_, path)| path).collect())
    }

    pub fn deliver(&mut self, book: &mut Book, path: &Path) -> Result<Option<Id>> {
        let item: Handoff = serde_json::from_slice(&read(path, MAX_DRAFT as u64 * 6 + 16384)?)?;
        ensure!(path == item.path(&self.dir), "Invalid handoff ID.");
        if book.handoffs.contains(&item.id) {
            self.remove_delivered(path)?;
            return Ok(None);
        }
        ensure!(
            item.folder.is_absolute() && item.text.len() <= MAX_DRAFT,
            "Invalid shell handoff."
        );
        let mut next = book.clone();
        let source = if next.locate(item.source).is_some() {
            item.source
        } else {
            // The shell can still be running in a closed pane. Its draft must
            // not end up in the currently focused project.
            if next.panes.contains_key(&item.source) {
                next.edit(
                    crate::workspace::Edit::Reopen {
                        id: Some(item.source),
                    },
                    crate::layout::Rect::default(),
                )?;
                item.source
            } else {
                next.open(item.folder.clone(), false)
            }
        };
        let id = next.insert(source, Kind::Agent, item.place, item.folder, &item.text)?;
        next.handoffs.push(item.id);
        // Keep recent receipts for recovery. An old receipt is still needed if
        // its file survived a failed unlink or its absence cannot be verified.
        if next.handoffs.len() > RECENT_HANDOFFS {
            let mut old = next.handoffs.len() - RECENT_HANDOFFS;
            let inbox = self.dir.join("inbox");
            next.handoffs.retain(|receipt| {
                if old == 0 {
                    return true;
                }
                old -= 1;
                inbox
                    .join(format!("{receipt}.json"))
                    .try_exists()
                    .unwrap_or(true)
            });
        }
        self.save(&next)?;
        *book = next;
        // The draft is already durable. Always refresh its pane. A leftover
        // inbox file takes the receipt path on the next pass and retries cleanup.
        let _ = self.remove_delivered(path);
        Ok(Some(id))
    }

    fn remove_delivered(&self, path: &Path) -> Result<()> {
        fs::remove_file(path).context("Could not remove the processed inbox file.")?;
        if let Ok(dir) = File::open(self.dir.join("inbox")) {
            let _ = dir.sync_all();
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
pub struct Handoff {
    id: Id,
    source: Id,
    folder: PathBuf,
    place: Place,
    text: String,
}

impl Handoff {
    fn path(&self, root: &Path) -> PathBuf {
        root.join("inbox").join(format!("{}.json", self.id))
    }

    fn deposit(&self, root: &Path) -> Result<()> {
        ensure!(root.join("inbox").is_dir(), "No active T3Rex profile.");
        ensure!(self.text.len() <= MAX_DRAFT, "Draft exceeds 512 KiB.");
        atomic(&self.path(root), &serde_json::to_vec(self)?)
    }
}

pub fn agent(args: impl Iterator<Item = String>) -> Result<()> {
    let mut placement = None;
    let mut words = Vec::new();
    let mut flags = true;
    for a in args {
        if flags {
            let option = match a.as_str() {
                "-h" | "--help" => {
                    println!(
                        "agent [--split | --below | --here | --tab] [--] [prompt]\nPipe UTF-8 text to add context. Always opens an unsent draft."
                    );
                    return Ok(());
                }
                "--" => {
                    flags = false;
                    continue;
                }
                "--split" => Some(Place::Split),
                "--below" => Some(Place::Below),
                "--here" => Some(Place::Here),
                "--tab" => Some(Place::Tab),
                _ if a.starts_with('-') => bail!("Unknown flag {a}. See agent --help."),
                _ => None,
            };
            if let Some(place) = option {
                ensure!(placement.replace(place).is_none(), "Choose one placement.");
                continue;
            }
        }
        words.push(a);
    }
    let source = env::var("T3REX_PANE")
        .context("Run agent inside a T3Rex shell.")?
        .parse()?;
    let mut text = words.join(" ");
    let mut stdin = io::stdin().lock();
    if !stdin.is_terminal() {
        let mut context = Vec::new();
        stdin
            .by_ref()
            .take(MAX_DRAFT as u64 + 1)
            .read_to_end(&mut context)?;
        ensure!(context.len() <= MAX_DRAFT, "Piped text exceeds 512 KiB.");
        let raw = String::from_utf8(context).context("Pipe UTF-8 text, not binary data.")?;
        ensure!(!raw.contains('\0'), "Binary input is not supported.");
        if !raw.is_empty() {
            if !text.is_empty() {
                text.push_str("\n\n");
            }
            text.push_str(&raw);
        }
    }
    Handoff {
        id: Id::new_v4(),
        source,
        folder: env::current_dir()?.canonicalize()?,
        place: placement.unwrap_or(Place::Tab),
        text,
    }
    .deposit(&home()?)?;
    eprintln!("Draft queued in T3Rex. Review it before sending.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn exclusive_writer_atomic_recovery_and_unknown_version() -> Result<()> {
        let parent = tempdir()?;
        let dir = parent.path().join("state");
        let (mut db, mut b, recovered) = Store::open(dir.clone())?;
        assert!(!recovered);
        assert!(Store::open(dir.clone()).is_err());
        let id = b.open(parent.path().to_owned(), false);
        db.save(&b)?;
        let saved = b.clone();
        b.panes.get_mut(&id).unwrap().title = "version 2".into();
        db.save(&b)?;
        drop(db);
        let path = dir.join(STATE);
        assert_eq!(path.metadata()?.permissions().mode() & 0o777, 0o600);
        fs::write(&path, b"{")?;
        let (db, book, recovered) = Store::open(dir.clone())?;
        assert!(recovered);
        assert_eq!(book, saved);
        assert_eq!(decode(&fs::read(&path)?)?, saved);
        drop(db);
        let newer = br#"{"format":999}"#;
        fs::write(&path, newer)?;
        assert!(Store::open(dir).is_err());
        assert_eq!(fs::read(path)?, newer);
        Ok(())
    }

    #[test]
    fn inbox_recovers_after_a_crash_between_save_and_unlink() -> Result<()> {
        let parent = tempdir()?;
        let dir = parent.path().join("state");
        let (mut db, mut b, _) = Store::open(dir.clone())?;
        let source = b.open(parent.path().to_owned(), false);
        let message = Handoff {
            id: Id::new_v4(),
            source,
            folder: parent.path().to_owned(),
            place: Place::Here,
            text: "Review\n\nλ 🦖".into(),
        };
        let file = message.path(&dir);
        message.deposit(&dir)?;
        assert_eq!(db.pending()?, vec![file.clone()]);
        let id = db.deliver(&mut b, &file)?.unwrap();
        assert_eq!(b.panes[&id].draft, message.text);
        assert_eq!(b.panes[&id].thread, None);
        drop(db);
        message.deposit(&dir)?;
        let (mut db, mut restarted, _) = Store::open(dir)?;
        assert!(db.deliver(&mut restarted, &file)?.is_none());
        assert_eq!(restarted, b);
        assert!(db.pending()?.is_empty());
        Ok(())
    }

    #[test]
    fn old_receipts_expire_only_after_inbox_cleanup() -> Result<()> {
        let parent = tempdir()?;
        let dir = parent.path().join("state");
        let (mut db, mut book, _) = Store::open(dir.clone())?;
        let source = book.open(parent.path().to_owned(), false);
        let message = |text: &str| Handoff {
            id: Id::new_v4(),
            source,
            folder: parent.path().to_owned(),
            place: Place::Here,
            text: text.to_string(),
        };
        let first = message("first");
        let second = message("second");
        first.deposit(&dir)?;
        let pane = db.deliver(&mut book, &first.path(&dir))?.unwrap();
        first.deposit(&dir)?;
        book.handoffs
            .extend((0..RECENT_HANDOFFS).map(|_| Id::new_v4()));
        second.deposit(&dir)?;
        assert_eq!(db.deliver(&mut book, &second.path(&dir))?, Some(pane));
        assert!(book.handoffs.contains(&first.id));
        assert_eq!(book.handoffs.len(), RECENT_HANDOFFS + 1);
        assert!(db.deliver(&mut book, &first.path(&dir))?.is_none());
        let third = message("third");
        third.deposit(&dir)?;
        db.deliver(&mut book, &third.path(&dir))?;
        assert_eq!(book.panes[&pane].draft, "first\n\nsecond\n\nthird");
        assert!(!book.handoffs.contains(&first.id));
        assert_eq!(book.handoffs.len(), RECENT_HANDOFFS);
        Ok(())
    }

    #[test]
    fn corrupt_primary_without_backup_is_preserved() -> Result<()> {
        let parent = tempdir()?;
        let dir = parent.path().join("state");
        private_dir(&dir)?;
        let path = dir.join(STATE);
        fs::write(&path, b"corrupt")?;
        assert!(Store::open(dir).is_err());
        assert_eq!(fs::read(&path)?, b"corrupt");
        Ok(())
    }
}

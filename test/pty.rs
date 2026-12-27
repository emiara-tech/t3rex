//! These tests use real kernel PTYs, a shell and an isolated profile. They never
//! contact a provider or open the user's shell startup files.
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    fs,
    io::{BufRead, BufReader},
    os::unix::net::UnixStream,
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
use t3rex_core::{
    layout::Id,
    pty::{self, Event, Request, Size},
    store::Store,
    workspace::Kind,
};
use tempfile::tempdir;

struct Owner(Child);
impl Drop for Owner {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Screen {
    socket: BufReader<UnixStream>,
    text: String,
    pid: Option<u32>,
    live: bool,
    resets: usize,
}

impl Screen {
    fn attach(id: Id) -> Result<Self> {
        let until = Instant::now() + Duration::from_secs(5);
        let socket = loop {
            if let Some(s) = pty::connect(id)? {
                break s;
            }
            ensure!(Instant::now() < until, "Terminal did not start.");
            std::thread::sleep(Duration::from_millis(10));
        };
        socket.set_read_timeout(Some(Duration::from_secs(8)))?;
        let mut screen = Self {
            socket: BufReader::new(socket),
            text: String::new(),
            pid: None,
            live: false,
            resets: 0,
        };
        while !screen.live {
            screen.read()?;
        }
        Ok(screen)
    }

    fn read(&mut self) -> Result<bool> {
        let mut line = String::new();
        ensure!(self.socket.read_line(&mut line)? != 0, "Early terminal EOF");
        match serde_json::from_str::<Event>(&line)? {
            Event::Attached { pid } => self.pid = Some(pid),
            Event::Live => self.live = true,
            Event::Exit { .. } => return Ok(false),
            Event::Reset => {
                self.resets += 1;
                self.live = false;
                self.text.clear();
            }
            Event::Output { data } => self
                .text
                .push_str(&String::from_utf8_lossy(&STANDARD.decode(data)?)),
        }
        Ok(true)
    }

    fn command(&self, text: &str) -> Result<()> {
        pty::send(
            self.socket.get_ref(),
            &Request::Input {
                text: format!("{text}\r"),
            },
        )
    }

    fn until(&mut self, what: &str) -> Result<()> {
        let limit = Instant::now() + Duration::from_secs(12);
        while !self.text.contains(what) {
            ensure!(
                Instant::now() < limit && self.read()?,
                "Missing {what} from PTY"
            );
        }
        Ok(())
    }
}

fn git(cwd: &Path, args: &[&str]) -> Result<()> {
    let status = Command::new("git")
        .current_dir(cwd)
        .args(args)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .status()?;
    ensure!(status.success(), "git fixture failed");
    Ok(())
}

fn owner(id: Id, dir: &Path, home: &Path, shell_home: &Path) -> Result<Owner> {
    Ok(Owner(
        Command::new(env!("CARGO_BIN_EXE_t3rex-core"))
            .args(["broker", &id.to_string(), "84", "28"])
            .current_dir(dir)
            .env_clear()
            .env("HOME", shell_home)
            .env("PATH", "/usr/bin:/bin")
            .env("SHELL", "/bin/sh")
            .env("T3REX_HOME", home)
            .env("T3CODE_DEV_AUTH_TOKEN", "private-fixture")
            .env("OSC7577_TOKEN", "private-fixture")
            .env("LANG", "en_US.UTF-8")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()?,
    ))
}

#[test]
fn a_stalled_client_gets_a_bounded_replay_and_the_shell_stays_responsive() -> Result<()> {
    let root = tempdir()?;
    let home = root.path().join("profile");
    let (_store, mut book, _) = Store::open(home.clone())?;
    let id = book.open(root.path().to_owned(), false);
    let mut process = owner(id, root.path(), &home, root.path())?;
    let mut screen = Screen::attach(id)?;
    let pid = screen.pid;
    screen.command("stty -echo; export CHECK=preserved; printf 'test-%s\\n' ready")?;
    screen.until("test-ready")?;
    // Leave the socket unread while producing well over the replay budget.
    // File creation is independent evidence that the shell was not blocked.
    screen
        .command("yes abcdefghijklmnop | head -n 800000; printf 'flood-done\\n'; : > complete")?;
    let deadline = Instant::now() + Duration::from_secs(30);
    while !root.path().join("complete").exists() {
        ensure!(Instant::now() < deadline, "The PTY stopped draining.");
        std::thread::sleep(Duration::from_millis(20));
    }
    while screen.resets == 0 || !screen.live || !screen.text.contains("flood-done") {
        ensure!(screen.read()?, "PTY ended before replay finished.");
    }
    assert!(!screen.text.contains("test-ready"));
    assert!(screen.text.len() <= (8 << 20) + 65536);
    let mut resumed = Screen::attach(id)?;
    assert_eq!(resumed.pid, pid);
    assert!(resumed.text.len() <= 8 << 20);
    assert!(resumed.text.contains("flood-done"));
    resumed.text.clear();
    resumed.command("printf 'still-%s\\n' \"$CHECK\"; exit")?;
    resumed.until("still-preserved")?;
    while resumed.read()? {}
    assert!(process.0.wait()?.success());
    Ok(())
}

#[test]
fn resize_detach_and_pipe_a_real_diff_without_sending() -> Result<()> {
    let root = tempdir()?;
    let path = fs::canonicalize(root.path())?;
    let dir = path.join("a checkout");
    fs::create_dir_all(dir.join("doc"))?;
    git(&dir, &["init", "-q", "-b", "main"])?;
    fs::write(dir.join("doc/file.txt"), "before\n")?;
    git(&dir, &["add", "."])?;
    git(
        &dir,
        &[
            "-c",
            "user.name=Example",
            "-c",
            "user.email=nobody@example.invalid",
            "commit",
            "-qm",
            "Fixture",
        ],
    )?;
    fs::write(dir.join("doc/file.txt"), "after λ\n")?;
    let home = path.join("profile");
    let (mut store, mut book, _) = Store::open(home.clone())?;
    let id = book.open(dir.clone(), false);
    let mut owner = owner(id, &dir, &home, &path)?;
    let mut screen = Screen::attach(id)?;
    let pid = screen.pid.context("No shell pid")?;
    screen.command("stty -echo; printf 'ready %s\\n' go")?;
    screen.until("ready go")?;
    screen.command("test -z \"$T3CODE_DEV_AUTH_TOKEN$OSC7577_TOKEN\" && printf 'env-safe\\n'")?;
    screen.until("env-safe")?;
    screen.command(
        "stty raw -echo; printf 'binary-ready\\n'; dd bs=1 count=4 2>/dev/null | od -A n -t x1; stty sane -echo; printf 'binary-done\\n'",
    )?;
    screen.until("binary-ready")?;
    pty::send(
        screen.socket.get_ref(),
        &Request::Binary {
            data: STANDARD.encode([0x1b, 0x80, 0xf3, 0xff]),
        },
    )?;
    screen.until("binary-done")?;
    assert!(
        screen
            .text
            .lines()
            .any(|line| line.split_whitespace().eq(["1b", "80", "f3", "ff"]))
    );
    screen.command(
        "printf 'mount %s\\n' \"$TERM\"; stty size; cd doc; export DINO=detach; printf 'cwd-ok\\n'",
    )?;
    screen.until("mount xterm-256color")?;
    screen.until("28 84")?;
    screen.until("cwd-ok")?;
    assert_eq!(pty::cwd(pid).as_deref(), Some(dir.join("doc").as_path()));
    pty::send(
        screen.socket.get_ref(),
        &Request::Resize {
            size: Size {
                cols: 121,
                rows: 33,
            },
        },
    )?;
    screen.command(
        "stty size; git diff | agent --split 'Review these changes'; printf 'shell-pipe-ok\\n'",
    )?;
    screen.until("33 121")?;
    screen.until("shell-pipe-ok")?;
    let entries = store.pending()?;
    assert_eq!(entries.len(), 1);
    let draft = store.deliver(&mut book, &entries[0])?.unwrap();
    let p = &book.panes[&draft];
    assert_eq!(p.kind, Kind::Agent);
    assert_eq!(p.folder, dir.join("doc"));
    assert!(p.draft.starts_with("Review these changes\n\ndiff --git"));
    assert!(p.draft.contains("+after λ"));
    assert!(p.thread.is_none());
    screen.command("printf '漢字 🌍\\n'; sleep .2; printf 'kept-%s\\n' \"$DINO\"")?;
    screen.until("漢字")?;
    drop(screen);
    let mut next = Screen::attach(id)?;
    assert_eq!(next.pid, Some(pid));
    next.until("漢字")?;
    next.until("kept-detach")?;
    next.command("printf 'more' | agent --here; printf 'done-here\\n'")?;
    next.until("done-here")?;
    assert_eq!(store.deliver(&mut book, &store.pending()?[0])?, Some(draft));
    assert!(book.panes[&draft].draft.ends_with("\n\nmore"));
    next.command("yes abcdefghijklmnop | head -n 40000; printf 'long-end\\n'; exit 0")?;
    next.until("long-end")?;
    assert!(next.text.len() > 650_000);
    while next.read()? {}
    assert!(owner.0.wait()?.success());
    assert!(pty::connect(id)?.is_none());
    Ok(())
}

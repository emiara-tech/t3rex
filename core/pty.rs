//! Each PTY has its own detached owner. The desktop can restart without closing
//! the master fd. A slow or absent graphical client never stalls the shell.
use crate::{layout::Id, store};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    net::Shutdown,
    os::unix::{
        fs::symlink,
        net::{UnixListener, UnixStream},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};

const CAPACITY: usize = 8 << 20;
const CHUNK: usize = 32 << 10;

#[derive(Debug, Serialize, Deserialize, Clone, Copy)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

impl From<Size> for PtySize {
    fn from(s: Size) -> Self {
        Self {
            rows: s.rows.clamp(2, 1000),
            cols: s.cols.clamp(2, 2000),
            pixel_width: 0,
            pixel_height: 0,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Request {
    Input { text: String },
    Binary { data: String },
    Resize { size: Size },
    Stop,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Attached { pid: u32 },
    Output { data: String },
    Reset,
    Live,
    Exit { status: String },
}

pub fn send(mut stream: &UnixStream, message: &impl Serialize) -> Result<()> {
    let mut data = serde_json::to_vec(message)?;
    data.push(b'\n');
    stream.write_all(&data)?;
    Ok(())
}

pub fn bin_dir(home: &Path) -> Result<PathBuf> {
    let dir = home.join("bin");
    store::private_dir(&dir)?;
    let binary = env::current_exe()?;
    for name in ["agent", "t3rex"] {
        let name = dir.join(name);
        if fs::read_link(&name).ok().as_ref() != Some(&binary) {
            ensure!(
                !name.exists() || name.is_symlink(),
                "An unrelated file already exists in the helper directory."
            );
            let temp = dir.join(Id::new_v4().to_string());
            symlink(&binary, &temp)?;
            fs::rename(temp, name)?;
        }
    }
    Ok(dir)
}

#[cfg(target_os = "linux")]
pub fn cwd(pid: u32) -> Option<PathBuf> {
    let dir = fs::read_link(format!("/proc/{pid}/cwd")).ok()?;
    dir.is_dir().then_some(dir)
}

#[cfg(target_os = "macos")]
pub fn cwd(pid: u32) -> Option<PathBuf> {
    use std::{ffi::OsStr, mem::MaybeUninit, os::unix::ffi::OsStrExt};
    let mut info = MaybeUninit::<libc::proc_vnodepathinfo>::zeroed();
    let length = size_of::<libc::proc_vnodepathinfo>() as i32;
    // SAFETY: proc_pidinfo receives a writable buffer of the exact structure size.
    // Do not read its contents unless the kernel filled the whole structure.
    let got = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            info.as_mut_ptr().cast(),
            length,
        )
    };
    if got != length {
        return None;
    }
    let info = unsafe { info.assume_init() };
    let path: Vec<_> = info
        .pvi_cdir
        .vip_path
        .iter()
        .flatten()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    let dir = PathBuf::from(OsStr::from_bytes(&path));
    (dir.is_absolute() && dir.is_dir()).then_some(dir)
}

/// The parent of a process, and the process group that has the keyboard of its terminal.
#[cfg(target_os = "linux")]
fn relations(pid: u32) -> Option<(u32, Option<u32>)> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The command name can contain spaces and parentheses. Count from its end.
    let (_, fields) = stat.rsplit_once(')')?;
    let fields: Vec<_> = fields.split_whitespace().take(6).collect();
    let number = |i: usize| fields.get(i)?.parse().ok();
    Some((number(1)?, number(5)))
}

#[cfg(target_os = "macos")]
fn relations(pid: u32) -> Option<(u32, Option<u32>)> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let length = size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: proc_pidinfo receives a writable buffer of the exact structure size.
    // Do not read its contents unless the kernel filled the whole structure.
    let got = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            length,
        )
    };
    let info = (got == length).then(|| unsafe { info.assume_init() })?;
    Some((info.pbi_ppid, Some(info.e_tpgid)))
}

pub fn parent(pid: u32) -> Option<u32> {
    Some(relations(pid)?.0)
}

/// The process group that has the keyboard. A shell takes it back for its prompt.
pub fn foreground(pid: u32) -> Option<u32> {
    relations(pid)?.1
}

#[cfg(target_os = "linux")]
pub fn arguments(pid: u32) -> Vec<String> {
    let line = fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
    String::from_utf8_lossy(&line)
        .split_terminator('\0')
        .map(Into::into)
        .collect()
}

#[cfg(target_os = "macos")]
pub fn arguments(pid: u32) -> Vec<String> {
    let words = ps(pid, "args=").unwrap_or_default();
    words.split_whitespace().map(Into::into).collect()
}

#[cfg(target_os = "macos")]
fn ps(pid: u32, field: &str) -> Option<String> {
    let mut command = Command::new("ps");
    command.args(["-ww", "-o", field, "-p", &pid.to_string()]);
    let output = command.stderr(Stdio::null()).output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!text.is_empty()).then_some(text)
}

/// Some projects start a second shell inside the first. It waits for commands like the outer
/// one unless it was given a script.
fn waits_for_commands(args: &[String]) -> bool {
    const SHELLS: [&str; 8] = ["bash", "dash", "elvish", "fish", "ksh", "nu", "sh", "zsh"];
    let Some((first, mut rest)) = args.split_first() else {
        return false;
    };
    let name = first.rsplit('/').next().unwrap_or(first);
    if !SHELLS.contains(&name.trim_start_matches('-')) {
        return false;
    }
    while let Some((flag, more)) = rest.split_first() {
        rest = match flag.as_str() {
            "--rcfile" | "--init-file" => more.get(1..).unwrap_or_default(),
            _ if flag.starts_with('-') => more,
            _ => return false,
        };
    }
    true
}

/// The program running in a shell, or None while the shell waits at its prompt.
pub fn program(pid: u32) -> Option<String> {
    let front = foreground(pid).filter(|&front| front != pid)?;
    let args = arguments(front);
    if waits_for_commands(&args) {
        // A subshell that does part of a command is a copy of the shell it came from.
        let copy = parent(front).is_some_and(|parent| arguments(parent) == args);
        return copy.then(|| "a subshell".into());
    }
    let mut words = args.into_iter();
    let first = words.next().unwrap_or_else(|| "a program".into());
    let name = first.rsplit('/').next().unwrap_or(&first).to_owned();
    let line = std::iter::once(name).chain(words).collect::<Vec<_>>();
    let line = line.join(" ");
    Some(line.chars().filter(|c| !c.is_control()).take(90).collect())
}

/// The terminal device a shell runs on.
#[cfg(target_os = "linux")]
pub fn device(pid: u32) -> Option<PathBuf> {
    let path = fs::read_link(format!("/proc/{pid}/fd/0")).ok()?;
    path.starts_with("/dev").then_some(path)
}

#[cfg(target_os = "macos")]
pub fn device(pid: u32) -> Option<PathBuf> {
    let name = ps(pid, "tty=")?;
    name.starts_with("tty")
        .then(|| Path::new("/dev").join(name))
}

/// A program that takes a whole line without showing it is asking for a secret. Line editors
/// also turn echo off, but they read key by key.
pub fn secret(device: &Path) -> bool {
    use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};
    let Ok(tty) = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK)
        .open(device)
    else {
        return false;
    };
    let mut mode = std::mem::MaybeUninit::<libc::termios>::zeroed();
    // SAFETY: tcgetattr receives an open descriptor and a writable structure. It is only
    // read after the call reports success.
    let flags = unsafe {
        if libc::tcgetattr(tty.as_raw_fd(), mode.as_mut_ptr()) != 0 {
            return false;
        }
        mode.assume_init().c_lflag
    };
    flags & libc::ICANON != 0 && flags & libc::ECHO == 0
}

// sockaddr_un has just 104 bytes for the path on macOS. The random per-pane
// UUID and a private owner-checked directory keep paths short on both hosts.
pub fn address(id: Id) -> Result<PathBuf> {
    // SAFETY: geteuid takes no arguments.
    let uid = unsafe { libc::geteuid() };
    let dir = PathBuf::from(format!("/tmp/t3rex-exact-{uid}"));
    store::private_dir(&dir)?;
    Ok(dir.join(id.to_string()))
}

pub fn connect(id: Id) -> Result<Option<UnixStream>> {
    let path = address(id)?;
    match UnixStream::connect(path) {
        Ok(stream) => Ok(Some(stream)),
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) =>
        {
            Ok(None)
        }
        Err(e) => Err(e.into()),
    }
}

pub fn launch(id: Id, dir: &Path, home: &Path, size: Size) -> Result<UnixStream> {
    ensure!(
        dir.is_dir(),
        "The original working directory is unavailable."
    );
    let mut cmd = Command::new(env::current_exe()?);
    cmd.arg("broker")
        .arg(id.to_string())
        .arg(size.cols.to_string())
        .arg(size.rows.to_string())
        .current_dir(dir)
        .env("T3REX_HOME", home)
        .env_remove("T3REX_OPEN")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: no allocation or locks in the post-fork child. Give the owner
    // an independent session so closing the launching terminal is harmless.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = cmd.spawn()?;
    let until = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(stream) = connect(id)? {
            thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(stream);
        }
        if child.try_wait()?.is_some() {
            bail!("The terminal owner exited. Check SHELL and the project folder.");
        }
        if Instant::now() > until {
            let _ = child.kill();
            let _ = child.wait();
            bail!("Timed out starting the terminal.");
        }
        thread::sleep(Duration::from_millis(15));
    }
}

#[derive(Default)]
struct History {
    bytes: VecDeque<u8>,
    start: u64,
    client: u64,
    connected: Option<UnixStream>,
    exit: Option<String>,
}

impl History {
    fn end(&self) -> u64 {
        self.start + self.bytes.len() as u64
    }
    fn append(&mut self, data: &[u8]) {
        let trim = (self.bytes.len() + data.len()).saturating_sub(CAPACITY);
        self.bytes.drain(..trim);
        self.start += trim as u64;
        self.bytes.extend(data);
    }
}

#[derive(Default)]
struct Shared {
    state: Mutex<History>,
    changed: Condvar,
}

impl Shared {
    fn stream(&self, conn: &UnixStream, generation: u64, pid: u32) -> Result<()> {
        send(conn, &Event::Attached { pid })?;
        let (mut pos, mut live_at) = {
            let h = self.state.lock().unwrap();
            (h.start, Some(h.end()))
        };
        loop {
            if live_at == Some(pos) {
                send(conn, &Event::Live)?;
                live_at = None;
            }
            let mut h = self.state.lock().unwrap();
            while h.client == generation && h.end() == pos && h.exit.is_none() {
                h = self.changed.wait(h).unwrap();
            }
            if h.client != generation {
                return Ok(());
            }
            if pos < h.start {
                // A stalled renderer fell behind by the entire history. Restart
                // its parser, then replay the retained tail without answering DSR.
                pos = h.start;
                live_at = Some(h.end());
                drop(h);
                send(conn, &Event::Reset)?;
                continue;
            }
            if pos == h.end()
                && let Some(status) = h.exit.clone()
            {
                drop(h);
                return send(conn, &Event::Exit { status });
            }
            let end = (pos + CHUNK as u64).min(live_at.unwrap_or(h.end()));
            let offset = h.start;
            let data: Vec<_> = h
                .bytes
                .range((pos - offset) as usize..(end - offset) as usize)
                .copied()
                .collect();
            drop(h);
            pos = end;
            send(
                conn,
                &Event::Output {
                    data: STANDARD.encode(data),
                },
            )?;
        }
    }

    fn detach(&self, generation: u64) {
        let mut h = self.state.lock().unwrap();
        if h.client == generation {
            h.client += 1;
            if let Some(socket) = h.connected.take() {
                let _ = socket.shutdown(Shutdown::Both);
            }
            self.changed.notify_all();
        }
    }
}

struct RemoveSocket(PathBuf);
impl Drop for RemoveSocket {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub fn executable(path: &Path) -> bool {
    path.is_file() && rustix::fs::access(path, rustix::fs::Access::EXEC_OK).is_ok()
}

pub fn shell() -> PathBuf {
    env::var_os("SHELL")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && executable(p))
        .unwrap_or_else(|| "/bin/sh".into())
}

pub fn serve(id: Id, size: Size) -> Result<()> {
    let home = store::home()?;
    let dir = env::current_dir()?;
    let bin = bin_dir(&home)?;
    let path = address(id)?;
    let _owner = store::lock(&path.with_extension("lock"))?;
    if path.try_exists()? {
        fs::remove_file(&path)?;
    }
    let shell = shell();
    let mut command = CommandBuilder::new(&shell);
    command.arg("-i");
    command.cwd(&dir);
    let old = env::var_os("PATH").unwrap_or_else(|| "/usr/bin:/bin".into());
    command.env(
        "PATH",
        env::join_paths(std::iter::once(bin).chain(env::split_paths(&old)))?,
    );
    command.env("SHELL", shell);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "T3Rex");
    command.env("T3REX_HOME", &home);
    command.env("T3REX_PANE", id.to_string());
    for name in [
        "TERM_PROGRAM_VERSION",
        "TMUX",
        "TMUX_PANE",
        "STY",
        "OSC7577_TOKEN",
        "T3CODE_DEV_AUTH_TOKEN",
        "T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN",
        // Launched from an agent, the app would pass on that conversation's identity.
        "T3CODE_THREAD_ID",
        "T3CODE_MCP_SERVER",
        "T3REX_SSH",
        "T3REX_SSH_CONFIG",
    ] {
        command.env_remove(name);
    }
    let pair = native_pty_system().openpty(size.into())?;
    let mut reader = pair.master.try_clone_reader()?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer()?));
    let master = Arc::new(Mutex::new(pair.master));
    let mut child = pair.slave.spawn_command(command)?;
    drop(pair.slave);
    let pid = child.process_id().context("No shell process ID")?;
    let listener = UnixListener::bind(&path)?;
    let _cleanup = RemoveSocket(path);
    let shared = Arc::new(Shared::default());
    let logs = shared.clone();
    let (done, drained) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let mut buf = [0; CHUNK];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    logs.state.lock().unwrap().append(&buf[..n]);
                    logs.changed.notify_all();
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        let _ = done.send(());
    });
    let clients = shared.clone();
    let killer = Arc::new(Mutex::new(child.clone_killer()));
    thread::spawn(move || {
        for socket in listener.incoming().flatten() {
            let generation = {
                let mut h = clients.state.lock().unwrap();
                if h.exit.is_some() {
                    break;
                }
                if let Some(old) = h.connected.take() {
                    let _ = old.shutdown(Shutdown::Both);
                }
                h.client += 1;
                h.connected = socket.try_clone().ok();
                h.client
            };
            clients.changed.notify_all();
            let Ok(read) = socket.try_clone() else {
                clients.detach(generation);
                continue;
            };
            let (work, control, output, kill) = (
                clients.clone(),
                master.clone(),
                writer.clone(),
                killer.clone(),
            );
            thread::spawn(move || {
                let mut input = BufReader::new(read);
                let mut line = Vec::new();
                loop {
                    line.clear();
                    let length = input.by_ref().take(2_000_001).read_until(b'\n', &mut line);
                    if !matches!(length, Ok(1..=2_000_000)) || !line.ends_with(b"\n") {
                        break;
                    }
                    if work.state.lock().unwrap().client != generation {
                        break;
                    }
                    match serde_json::from_slice::<Request>(&line) {
                        Ok(Request::Input { text }) => {
                            if output.lock().unwrap().write_all(text.as_bytes()).is_err() {
                                break;
                            }
                        }
                        // Legacy mouse protocols encode positions above 95 as raw bytes.
                        // Passing these through a UTF-8 string corrupts input in TUIs.
                        Ok(Request::Binary { data }) => {
                            let Ok(bytes) = STANDARD.decode(data) else {
                                continue;
                            };
                            if output.lock().unwrap().write_all(&bytes).is_err() {
                                break;
                            }
                        }
                        Ok(Request::Resize { size }) => {
                            let _ = control.lock().unwrap().resize(size.into());
                        }
                        Ok(Request::Stop) => {
                            let _ = kill.lock().unwrap().kill();
                            break;
                        }
                        Err(_) => break,
                    }
                }
                work.detach(generation);
            });
            let copy = clients.clone();
            thread::spawn(move || {
                let _ = copy.stream(&socket, generation, pid);
                copy.detach(generation);
            });
        }
    });
    let status = child.wait()?.to_string();
    let _ = drained.recv_timeout(Duration::from_millis(450));
    let mut h = shared.state.lock().unwrap();
    h.exit = Some(status);
    shared.changed.notify_all();
    let _ = shared
        .changed
        .wait_timeout_while(h, Duration::from_secs(3), |h| h.connected.is_some());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_nested_shell_is_a_prompt_and_a_script_is_not() {
        let prompt = |line: &str| {
            waits_for_commands(
                &line
                    .split_whitespace()
                    .map(Into::into)
                    .collect::<Vec<String>>(),
            )
        };
        for line in [
            "zsh",
            "-bash",
            "/usr/bin/fish --login",
            "bash --rcfile /tmp/pixi.sh",
            "bash --init-file env.sh -i",
        ] {
            assert!(prompt(line), "{line}");
        }
        for line in [
            "",
            "bash build.sh",
            "/bin/sh -c make",
            "bash --rcfile env.sh deploy.sh",
            "node server.js",
            "ssh host",
        ] {
            assert!(!prompt(line), "{line}");
        }
    }
}

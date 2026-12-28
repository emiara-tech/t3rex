//! The way in for agents. A private socket beside the PTY sockets takes one call per
//! connection and answers it once. Closing the connection cancels the call.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::{self, BufRead, BufReader, Read},
    net::Shutdown,
    os::unix::net::{UnixListener, UnixStream},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};
use t3rex_core::{layout::Id, pty, store};

const MAX_CALL: u64 = 4 << 20;
const MAX_CALLS: usize = 48;

/// Set once the agent no longer listens to a call.
pub type Gone = Arc<AtomicBool>;

/// Where a call comes from. T3 Code names the conversation in an agent pane. An agent
/// started in a shell is known by that shell's pane.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Caller {
    pub thread: Option<String>,
    pub pane: Option<Id>,
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Call {
    pub tool: String,
    #[serde(default)]
    pub input: Value,
    pub caller: Caller,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Reply {
    pub text: String,
    #[serde(default)]
    pub failed: bool,
}

pub struct Door {
    socket: PathBuf,
    address: PathBuf,
}

impl Drop for Door {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.address);
        let _ = fs::remove_file(&self.socket);
    }
}

fn address(home: &Path) -> PathBuf {
    home.join("control")
}

fn socket(home: &Path) -> Option<PathBuf> {
    let id: Id = fs::read_to_string(address(home)).ok()?.parse().ok()?;
    pty::address(id).ok()
}

/// Listen for calls. The profile directory holds the socket's random name, so its path stays
/// within the limit of a socket address wherever the profile lives.
pub fn open(
    home: &Path,
    answer: impl Fn(Call, Gone) -> Result<String> + Send + Sync + 'static,
) -> Result<Door> {
    // A crash leaves the last socket behind. The profile lock makes this service its only owner.
    if let Some(old) = socket(home) {
        let _ = fs::remove_file(old);
    }
    let id = Id::new_v4();
    let door = Door {
        socket: pty::address(id)?,
        address: address(home),
    };
    let listener = UnixListener::bind(&door.socket)?;
    store::atomic(&door.address, id.to_string().as_bytes())?;
    let answer = Arc::new(answer);
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let answer = answer.clone();
            thread::spawn(move || {
                let _ = serve(&stream, |call, gone| {
                    ensure!(
                        Arc::strong_count(&answer) <= MAX_CALLS,
                        "T3Rex is busy with other calls. Try again shortly."
                    );
                    answer(call, gone)
                });
                let _ = stream.shutdown(Shutdown::Both);
            });
        }
    });
    Ok(door)
}

fn serve(stream: &UnixStream, answer: impl FnOnce(Call, Gone) -> Result<String>) -> Result<()> {
    let mut input = BufReader::new(stream.try_clone()?);
    let mut line = Vec::new();
    input.by_ref().take(MAX_CALL).read_until(b'\n', &mut line)?;
    let gone = Gone::default();
    let watch = gone.clone();
    thread::spawn(move || {
        let _ = io::copy(&mut input, &mut io::sink());
        watch.store(true, Ordering::Relaxed);
    });
    let reply = serde_json::from_slice(&line)
        .context("Invalid call.")
        .and_then(|call| answer(call, gone))
        .map_or_else(
            |error| Reply {
                text: format!("{error:#}"),
                failed: true,
            },
            |text| Reply {
                text,
                failed: false,
            },
        );
    pty::send(stream, &reply)
}

/// Ask the running app. `hold` receives the connection. Shutting it down cancels the call.
pub fn call(home: &Path, call: &Call, hold: impl FnOnce(UnixStream)) -> Result<Reply> {
    let stream = socket(home)
        .and_then(|path| UnixStream::connect(path).ok())
        .context("T3Rex isn't open, so there is no window to share. Carry on without it.")?;
    hold(stream.try_clone()?);
    pty::send(&stream, call)?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line)?;
    ensure!(!line.is_empty(), "T3Rex closed before it could answer.");
    Ok(serde_json::from_str(&line)?)
}

//! Line-oriented desktop service. Layout and persistence stay here. Node owns
//! T3 protocol I/O. Neither the web content nor the PTYs receive T3 credentials.
mod agents;
mod calls;
use crate::control;
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    env,
    io::{self, BufRead, BufReader, BufWriter, Write},
    net::Shutdown,
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::mpsc::{self, SyncSender},
    thread,
    time::{Duration, Instant},
};
use t3rex_core::{
    layout::{Id, Rect},
    pty::{self, Event, Request, Size},
    store::{self, Store},
    workspace::{Book, Edit, Kind, MAX_DRAFT, Place},
};

type Tx = SyncSender<Incoming>;
type Job = Box<dyn FnOnce(&mut Studio<'_>) + Send>;
enum Incoming {
    Page(String),
    Term(Id, Id, Event),
    Gone(Id, Id),
    Bridge(Id, Value),
    Offline(Id),
    /// A step of an agent's call. Its own thread waits, so this one never has to.
    Job(Job),
    End,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Op {
    Sync,
    Projects,
    Bounds {
        width: f64,
        height: f64,
    },
    Open {
        folder: PathBuf,
        kind: Option<Kind>,
        #[serde(default)]
        duplicate: bool,
    },
    Edit {
        edit: Edit,
    },
    Add {
        source: Id,
        kind: Kind,
        place: Place,
        #[serde(default)]
        text: String,
    },
    Forget {
        id: Id,
    },
    Mount {
        id: Id,
        size: Size,
        #[serde(default)]
        restart: bool,
    },
    Input {
        id: Id,
        text: String,
    },
    Binary {
        id: Id,
        data: String,
    },
    Size {
        id: Id,
        size: Size,
    },
    Draft {
        id: Id,
        text: String,
        base: String,
    },
    Reviewed {
        id: Id,
    },
    Preferences {
        id: Id,
        value: Value,
    },
    Resume {
        id: Id,
        thread: String,
    },
    Action {
        id: Id,
        data: Value,
    },
    Image {
        id: Id,
        path: String,
        ticket: Id,
    },
    Reveal {
        id: Id,
        path: String,
    },
    Browse {
        url: String,
    },
    Seen {
        ticket: Id,
        seen: agents::Seen,
    },
    Answer {
        note: Id,
        choice: Option<usize>,
    },
    Connect {
        source: Id,
    },
}

fn emit(value: impl Serialize) -> Result<()> {
    let mut out = BufWriter::new(io::stdout().lock());
    serde_json::to_writer(&mut out, &value)?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}

fn notify(message: impl AsRef<str>) -> Result<()> {
    emit(json!({"op":"notice","message":message.as_ref()}))
}

struct Terminal {
    generation: Id,
    stream: UnixStream,
    pid: Option<u32>,
    /// Earlier output has been replayed.
    live: bool,
    /// How much has arrived, and when.
    output: u64,
    heard: Instant,
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}

struct Bridge {
    generation: Id,
    input: ChildStdin,
    opened: HashSet<Id>,
}

impl Bridge {
    fn start(tx: Tx) -> Result<Self> {
        let folder = env::current_exe()?
            .parent()
            .context("No helper folder")?
            .to_owned();
        // A macOS bundle reserves Contents/Helpers for signed executables.
        // A standalone copy of the service keeps its adapter alongside it.
        let script = if cfg!(target_os = "macos") && folder.ends_with("Contents/Helpers") {
            folder.join("../Resources/Studio/bridge.cjs")
        } else {
            folder.join("bridge.cjs")
        };
        ensure!(
            script.is_file(),
            "Missing T3 adapter. Rebuild the application."
        );
        let bundled = folder.join("node");
        let node = if bundled.is_file() {
            bundled
        } else {
            PathBuf::from("node")
        };
        let mut child = Command::new(node)
            .arg(script)
            .current_dir(folder)
            .env_remove("T3REX_OPEN")
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .context("Install Node 22.18 or newer to use agent panes.")?;
        let generation = Id::new_v4();
        let input = child.stdin.take().context("No adapter input.")?;
        let output = child.stdout.take().context("No adapter output.")?;
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if let Ok(message) = serde_json::from_str(&line)
                    && tx.send(Incoming::Bridge(generation, message)).is_err()
                {
                    break;
                }
            }
            let _ = child.wait();
            let _ = tx.send(Incoming::Offline(generation));
        });
        Ok(Self {
            generation,
            input,
            opened: HashSet::new(),
        })
    }

    fn send(&mut self, message: Value) -> Result<()> {
        let mut data = serde_json::to_vec(&message)?;
        data.push(b'\n');
        self.input
            .write_all(&data)
            .context("The T3 adapter disconnected.")
    }

    fn reconcile(&mut self, book: &Book) -> Result<()> {
        for id in self.opened.clone() {
            if book.locate(id).is_none() {
                self.send(json!({"id":id,"kind":"close"}))?;
                self.opened.remove(&id);
            }
        }
        for (&id, p) in &book.panes {
            if p.kind == Kind::Agent && book.locate(id).is_some() && !self.opened.contains(&id) {
                self.send(json!({"id":id,"kind":"open","thread":p.thread,"folder":p.folder}))?;
                self.opened.insert(id);
            }
        }
        Ok(())
    }
}

struct Studio<'a> {
    peer: Option<&'a crate::remote::Peer>,
    store: Store,
    book: Book,
    bounds: Rect,
    terms: HashMap<Id, Terminal>,
    media: HashMap<Id, crate::media::Root>,
    bridge: Option<Bridge>,
    projects: Option<(Id, Instant)>,
    retry: Instant,
    tx: Tx,
    retry_files: HashMap<PathBuf, Instant>,
    // Sent text is cleared only when the matching request is accepted.
    submissions: HashMap<Id, (String, String)>,
    agents: agents::Agents,
}

impl Drop for Studio<'_> {
    fn drop(&mut self) {
        self.take_back();
    }
}

impl Studio<'_> {
    fn snapshot(&self, focus: bool) -> Result<()> {
        let map = self.book.tab().map(|t| t.geometry(self.bounds));
        emit(
            json!({"op":"book","book":self.book,"geometry":map,"focus":focus,
                    "sending":self.submissions.keys().collect::<Vec<_>>(),
                    "platform":self.peer.map_or(env::consts::OS, |p| p.platform.as_str()),
                    "remote":self.peer.map(|p| &p.name),"home":env::var_os("HOME").map(PathBuf::from)}),
        )
    }

    fn save(&mut self, next: Book) -> Result<()> {
        self.store.save(&next)?;
        self.agents.moved(self.book.current(), next.current());
        self.book = next;
        Ok(())
    }

    fn connect_agents(&mut self) -> Result<()> {
        let wanted = self
            .book
            .panes
            .values()
            .any(|p| p.kind == Kind::Agent && self.book.locate(p.id).is_some());
        if !wanted && self.projects.is_none() {
            self.bridge.take();
            return Ok(());
        }
        if self.bridge.is_none() && Instant::now() >= self.retry {
            self.retry = Instant::now() + Duration::from_secs(6);
            match Bridge::start(self.tx.clone()) {
                Ok(bridge) => self.bridge = Some(bridge),
                Err(e) => return self.offline(&e.to_string()),
            }
        }
        if let Some(b) = &mut self.bridge {
            b.reconcile(&self.book)?;
        }
        Ok(())
    }

    fn offline(&mut self, why: &str) -> Result<()> {
        self.bridge.take();
        if self.projects.take().is_some() {
            emit(json!({"op":"projects","message":why}))?;
        }
        self.media.clear();
        if !self.submissions.is_empty() {
            self.submissions.clear();
            self.snapshot(false)?;
        }
        self.retry = Instant::now() + Duration::from_secs(4);
        for p in self.book.panes.values().filter(|p| p.kind == Kind::Agent) {
            emit(json!({"op":"agent","id":p.id,"data":{"kind":"offline","message":why}}))?;
        }
        Ok(())
    }

    fn changed(&mut self, focus: bool) -> Result<()> {
        self.terms.retain(|id, _| self.book.locate(*id).is_some());
        self.media.retain(|id, _| self.book.locate(*id).is_some());
        self.tidy();
        self.snapshot(focus)?;
        self.show()?;
        self.connect_agents()
    }

    fn folder(&self, id: Id) -> Result<PathBuf> {
        let pane = self.book.panes.get(&id).context("Pane is gone.")?;
        Ok(self
            .terms
            .get(&id)
            .and_then(|t| t.pid)
            .and_then(pty::cwd)
            .unwrap_or_else(|| pane.folder.clone()))
    }

    fn mount(&mut self, id: Id, size: Size, restart: bool) -> Result<()> {
        let p = self.book.panes.get(&id).context("Terminal was removed.")?;
        ensure!(
            p.kind == Kind::Shell && self.book.locate(id).is_some(),
            "Terminal is closed."
        );
        if let Some(t) = self.terms.get(&id) {
            return pty::send(&t.stream, &Request::Resize { size });
        }
        let stream = if let Some(s) = pty::connect(id)? {
            s
        } else if !p.started || restart {
            let s = pty::launch(id, &p.folder, &self.store.dir, size)?;
            let mut book = self.book.clone();
            book.panes.get_mut(&id).unwrap().started = true;
            self.save(book)?;
            s
        } else {
            self.agents.ended(id);
            return terminal(
                id,
                Event::Exit {
                    status: "This shell has ended. Start a new one to continue.".into(),
                },
            );
        };
        stream.set_write_timeout(Some(Duration::from_secs(2)))?;
        pty::send(&stream, &Request::Resize { size })?;
        let generation = Id::new_v4();
        let rx = stream.try_clone()?;
        let tx = self.tx.clone();
        thread::spawn(move || {
            for line in BufReader::new(rx).lines().map_while(Result::ok) {
                let Ok(event) = serde_json::from_str(&line) else {
                    break;
                };
                if tx.send(Incoming::Term(id, generation, event)).is_err() {
                    return;
                }
            }
            let _ = tx.send(Incoming::Gone(id, generation));
        });
        self.terms.insert(
            id,
            Terminal {
                generation,
                stream,
                pid: None,
                live: false,
                output: 0,
                heard: Instant::now(),
            },
        );
        self.agents.started(id);
        Ok(())
    }

    fn frame(&mut self, id: Id, gen_id: Id, event: Event) -> Result<()> {
        let Some(t) = self.terms.get_mut(&id).filter(|t| t.generation == gen_id) else {
            return Ok(());
        };
        match &event {
            Event::Attached { pid } => t.pid = Some(*pid),
            Event::Output { data } => {
                t.output += data.len() as u64;
                t.heard = Instant::now();
            }
            Event::Live => t.live = true,
            Event::Reset => t.live = false,
            Event::Exit { .. } => {
                self.terms.remove(&id);
                self.agents.ended(id);
                self.show()?;
            }
        }
        terminal(id, event)
    }

    fn action(&mut self, id: Id, mut data: Value) -> Result<()> {
        ensure!(
            self.book
                .panes
                .get(&id)
                .is_some_and(|p| p.kind == Kind::Agent)
                && self.book.locate(id).is_some(),
            "Agent pane closed."
        );
        let kind = data["kind"]
            .as_str()
            .context("Missing T3 action.")?
            .to_owned();
        ensure!(
            matches!(
                kind.as_str(),
                "send"
                    | "delegate"
                    | "steer"
                    | "approve"
                    | "answer"
                    | "register"
                    | "older"
                    | "retry"
                    | "stop"
                    | "model"
                    | "catalog"
                    | "runtime"
                    | "mode"
                    | "fork"
                    | "startServer"
                    | "startQueued"
                    | "promoteQueued"
                    | "removeQueued"
                    | "editQueued"
                    | "item"
                    | "historyPage"
                    | "stream"
                    | "diff"
            ),
            "Unsupported T3 action."
        );
        if kind == "retry" && self.bridge.is_none() {
            self.retry = Instant::now();
            return self.connect_agents();
        }
        ensure!(self.bridge.is_some(), "Reconnect the T3 adapter first.");
        let submission = if matches!(kind.as_str(), "send" | "delegate" | "steer") {
            let text = data["text"].as_str().context("Missing text.")?;
            let nonce = data["nonce"].as_str().context("Missing request ID.")?;
            ensure!(
                !text.trim().is_empty() && text.len() <= MAX_DRAFT,
                "Check the size of the draft."
            );
            ensure!(
                !self.submissions.contains_key(&id),
                "Still sending this message."
            );
            let mut next = self.book.clone();
            let p = next.panes.get_mut(&id).unwrap();
            ensure!(
                !p.unconfirmed,
                "Review the last delivery in History before resending."
            );
            ensure!(
                p.draft == text,
                "The draft changed. Review it before sending."
            );
            p.unconfirmed = true;
            self.save(next)?;
            Some((nonce.to_string(), text.to_string()))
        } else {
            None
        };
        data["id"] = json!(id);
        if let Err(e) = self.bridge.as_mut().unwrap().send(data) {
            self.snapshot(false)?;
            return Err(e);
        }
        if let Some(submission) = submission {
            self.submissions.insert(id, submission);
        }
        Ok(())
    }

    fn list_projects(&mut self) -> Result<()> {
        if self.projects.is_some() {
            return Ok(());
        }
        let ticket = Id::new_v4();
        self.projects = Some((ticket, Instant::now()));
        self.retry = Instant::now();
        self.connect_agents()?;
        if let Some(bridge) = &mut self.bridge
            && let Err(e) = bridge.send(json!({"kind":"projects","ticket":ticket}))
        {
            self.offline(&e.to_string())?;
        }
        Ok(())
    }

    fn response(&mut self, gen_id: Id, mut data: Value) -> Result<()> {
        if !self.bridge.as_ref().is_some_and(|b| b.generation == gen_id) {
            return Ok(());
        }
        if data["kind"] == "projects" {
            if let Some((ticket, _)) = self.projects
                && data["ticket"] == json!(ticket)
            {
                self.projects = None;
                emit(
                    json!({"op":"projects","locations":data["locations"],"message":data["message"]}),
                )?;
                self.connect_agents()?;
            }
            return Ok(());
        }
        let id: Id = serde_json::from_value(data["id"].clone())?;
        let Some(pane) = self.book.panes.get(&id) else {
            return Ok(());
        };
        if self.book.locate(id).is_none() || pane.kind != Kind::Agent {
            return Ok(());
        }
        // The browser gets display data only. Directory identity comes from the
        // adapter that bound the conversation and never from a Markdown link.
        let root = data.as_object_mut().and_then(|o| o.remove("media"));
        let kind = data["kind"].as_str().unwrap_or_default();
        if kind == "offline" || kind == "state" {
            self.media.remove(&id);
        }
        if kind == "open" {
            if let Some(thread) = data["thread"].as_str() {
                return self.page(Op::Resume {
                    id,
                    thread: thread.into(),
                });
            }
        } else if kind == "state" {
            let mut p = pane.clone();
            if let Some(t) = data["thread"].as_str() {
                ensure!(
                    p.thread.as_deref().is_none_or(|old| old == t),
                    "Unexpected T3 conversation."
                );
                p.thread = Some(t.into());
                if let Some(folder) = data["path"].as_str().map(PathBuf::from)
                    && folder.is_absolute()
                {
                    p.folder = folder;
                }
            }
            if let Some(title) = data["title"]
                .as_str()
                .filter(|t| !t.trim().is_empty() && *t != "Loading…")
            {
                p.title = title
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(145)
                    .collect();
            }
            if &p != pane {
                let mut next = self.book.clone();
                next.panes.insert(id, p);
                self.save(next)?;
                self.snapshot(false)?;
            }
            self.introduce(id, &data)?;
            if let Some(root) = root.filter(|v| !v.is_null()) {
                let root: crate::media::Root = serde_json::from_value(root)?;
                let pane = &self.book.panes[&id];
                if pane.thread.is_some() && root.path == pane.folder {
                    self.media.insert(id, root);
                }
            }
        } else if matches!(kind, "error" | "ok") {
            if let Some((nonce, text)) = self.submissions.get(&id)
                && data["nonce"].as_str() == Some(nonce.as_str())
            {
                let mut next = self.book.clone();
                let p = next.panes.get_mut(&id).unwrap();
                if kind == "ok" && p.draft == *text {
                    p.draft.clear();
                }
                p.unconfirmed = data["uncertain"] == true;
                self.submissions.remove(&id);
                if let Err(error) = self.save(next) {
                    self.snapshot(false)?;
                    emit(json!({"op":"agent","id":id,"data":{"kind":"error",
                        "nonce":data["nonce"],"message":"Could not store the response. Check History."}}))?;
                    return Err(error);
                }
                self.snapshot(false)?;
            }
        } else if kind == "offline" && self.submissions.remove(&id).is_some() {
            self.snapshot(false)?;
        }
        emit(json!({"op":"agent","id":id,"data":data}))
    }

    fn page(&mut self, op: Op) -> Result<()> {
        match op {
            Op::Projects => self.list_projects(),
            Op::Sync => {
                self.terms.clear();
                self.agents.forget_view();
                if let Some(b) = &mut self.bridge {
                    b.send(json!({"kind":"sync"}))?;
                }
                self.changed(false)
            }
            Op::Bounds { width, height } => {
                self.bounds = Rect::window(width, height);
                let map = self.book.tab().map(|t| t.geometry(self.bounds));
                emit(json!({"op":"geometry","geometry":map}))
            }
            Op::Mount { id, size, restart } => {
                if let Err(e) = self.mount(id, size, restart) {
                    self.agents.ended(id);
                    terminal(
                        id,
                        Event::Exit {
                            status: e.to_string(),
                        },
                    )?;
                }
                Ok(())
            }
            Op::Input { id, text } => {
                self.typed(id, &text)?;
                let t = self.terms.get(&id).context("Terminal disconnected.")?;
                pty::send(&t.stream, &Request::Input { text })
            }
            Op::Binary { id, data } => {
                let t = self.terms.get(&id).context("Terminal disconnected.")?;
                pty::send(&t.stream, &Request::Binary { data })
            }
            Op::Size { id, size } => {
                if let Some(t) = self.terms.get(&id) {
                    pty::send(&t.stream, &Request::Resize { size })?;
                }
                Ok(())
            }
            Op::Draft { id, text, base } => match self.store_draft(id, &text, &base) {
                Ok(merged) => emit(json!({"op":"saved","id":id,"merged":merged})),
                Err(e) => emit(json!({"op":"saveFailed","id":id,"message":e.to_string(),
                        "stored":self.book.panes.get(&id).map(|p| &p.draft)})),
            },
            Op::Reviewed { id } => {
                ensure!(
                    !self.submissions.contains_key(&id),
                    "Wait for T3 to acknowledge the message."
                );
                let mut next = self.book.clone();
                let p = next.panes.get_mut(&id).context("Draft was removed.")?;
                p.unconfirmed = false;
                self.save(next)?;
                self.snapshot(false)
            }
            Op::Preferences { id, value } => {
                let mut next = self.book.clone();
                let p = next.panes.get_mut(&id).context("Pane was removed.")?;
                ensure!(
                    p.kind == Kind::Agent && value.is_object() && value.to_string().len() < 8192,
                    "Invalid preferences."
                );
                p.preferences = Some(value);
                self.save(next)
            }
            Op::Action { id, data } => {
                let nonce = data["nonce"].clone();
                if let Err(e) = self.action(id, data) {
                    emit(
                        json!({"op":"agent","id":id,"data":{"kind":"error","nonce":nonce,"message":e.to_string()}}),
                    )?;
                }
                Ok(())
            }
            Op::Image { id, path, ticket } => {
                let url = self.media.get(&id).and_then(|root| root.data(&path).ok());
                emit(json!({"op":"image","ticket":ticket,"url":url}))
            }
            Op::Reveal { .. } | Op::Browse { .. } if self.peer.is_some() => {
                bail!("Opening desktop applications is disabled on remote hosts.")
            }
            Op::Reveal { id, path } => self
                .media
                .get(&id)
                .context("Connect to the checkout to show this file.")?
                .reveal(&path),
            Op::Browse { url } => crate::media::browse(&url),
            Op::Seen { ticket, seen } => {
                if let Some(call) = self.agents.looks.remove(&ticket) {
                    let _ = call.try_send(seen);
                }
                Ok(())
            }
            Op::Answer { note, choice } => self.answered(note, choice),
            Op::Connect { source } => {
                ensure!(!self.book.paused, "Let agents back in first.");
                let mut next = self.book.clone();
                let folder = self.folder(source)?;
                let id = next.insert(source, Kind::Shell, Place::Split, folder, "")?;
                self.save(next)?;
                self.changed(true)?;
                calls::invite(&self.tx, id);
                Ok(())
            }
            other => {
                let mut next = self.book.clone();
                let mut focus = true;
                match other {
                    Op::Open {
                        folder,
                        duplicate,
                        kind,
                    } => {
                        ensure!(
                            folder.is_absolute() && folder.is_dir(),
                            "Choose a project directory."
                        );
                        next.open_with(
                            folder.canonicalize()?,
                            duplicate,
                            kind.unwrap_or(Kind::Shell),
                        );
                    }
                    Op::Add {
                        source,
                        kind,
                        place,
                        text,
                    } => {
                        ensure!(
                            text.is_empty() || kind == Kind::Agent,
                            "Only agent drafts accept text."
                        );
                        next.insert(source, kind, place, self.folder(source)?, &text)?;
                    }
                    Op::Edit { edit } => {
                        focus = !matches!(
                            edit,
                            Edit::Resize { .. }
                                | Edit::TextSize { .. }
                                | Edit::Rename { .. }
                                | Edit::Focus { .. }
                                | Edit::Reorder { .. }
                                | Edit::Agents { .. }
                                | Edit::Pause { .. }
                        );
                        if let Edit::Close { id } = &edit {
                            ensure!(
                                !self.submissions.contains_key(id),
                                "Wait for T3 to acknowledge the message."
                            );
                            if self.terms.contains_key(id) {
                                let dir = self.folder(*id)?;
                                next.panes.get_mut(id).unwrap().folder = dir;
                            }
                        }
                        next.edit(edit, self.bounds)?;
                    }
                    Op::Forget { id } => {
                        ensure!(
                            !self.submissions.contains_key(&id),
                            "Wait for T3 to acknowledge the message."
                        );
                        let is_shell = next.panes.get(&id).is_some_and(|p| p.kind == Kind::Shell);
                        next.forget(id)?;
                        next.validate()?;
                        if is_shell {
                            if let Some(t) = self.terms.get(&id) {
                                pty::send(&t.stream, &Request::Stop)?;
                            } else if let Some(stream) = pty::connect(id)? {
                                pty::send(&stream, &Request::Stop)?;
                            }
                        }
                    }
                    Op::Resume { id, thread } => {
                        next.resume(id, thread)?;
                    }
                    _ => unreachable!(),
                }
                let losses = self.losses(&next);
                self.save(next)?;
                self.tell(losses);
                self.changed(focus)
            }
        }
    }

    fn store_draft(&mut self, id: Id, text: &str, base: &str) -> Result<Option<String>> {
        let mut next = self.book.clone();
        let p = next.panes.get_mut(&id).context("Draft was removed.")?;
        ensure!(
            p.kind == Kind::Agent && text.len() <= MAX_DRAFT,
            "Draft exceeds 512 KiB."
        );
        // A handoff may have arrived while the composer was editing its local
        // version. Only append the new context, never overwrite an unrelated edit.
        let stored = std::mem::replace(&mut p.draft, text.to_owned());
        if stored != base && stored != text && !stored.is_empty() {
            let tail = if base.is_empty() {
                &stored
            } else if let Some(tail) = stored
                .strip_prefix(base)
                .and_then(|s| s.strip_prefix("\n\n"))
            {
                tail
            } else {
                bail!("Draft updated elsewhere. Compare both versions before saving.");
            };
            p.append(tail)?;
        }
        let merged = (p.draft != text).then(|| p.draft.clone());
        self.save(next)?;
        Ok(merged)
    }

    fn inbox(&mut self) -> Result<()> {
        let files = self.store.pending()?;
        if files.is_empty() {
            self.retry_files.clear();
            return Ok(());
        }
        let now = Instant::now();
        if !self.retry_files.is_empty() {
            let remaining: HashSet<_> = files.iter().collect();
            self.retry_files.retain(|file, _| remaining.contains(file));
        }
        let pending = files
            .into_iter()
            .filter(|f| self.retry_files.get(f).is_none_or(|at| now >= *at))
            .take(128)
            .collect::<Vec<_>>();
        for file in pending {
            let from = self.book.current();
            match self.store.deliver(&mut self.book, &file) {
                Ok(delivered) => {
                    self.agents.moved(from, self.book.current());
                    self.retry_files.remove(&file);
                    if delivered.is_some() {
                        self.changed(true)?;
                    }
                }
                Err(e) => {
                    if self
                        .retry_files
                        .insert(file, now + Duration::from_secs(3))
                        .is_none()
                    {
                        notify(format!(
                            "Kept a shell handoff in the inbox. Retrying automatically. {e}"
                        ))?;
                    }
                }
            }
        }
        Ok(())
    }

    fn handle(&mut self, incoming: Incoming) -> Result<()> {
        match incoming {
            Incoming::Page(text) => {
                self.page(serde_json::from_str(&text).context("Invalid desktop request.")?)
            }
            Incoming::Term(id, generation, data) => self.frame(id, generation, data),
            Incoming::Gone(id, generation) => self.frame(
                id,
                generation,
                Event::Exit {
                    status: "Connection lost. Reattach to continue.".into(),
                },
            ),
            Incoming::Bridge(generation, data) => self.response(generation, data),
            Incoming::Offline(generation) => {
                if self
                    .bridge
                    .as_ref()
                    .is_some_and(|b| b.generation == generation)
                {
                    self.offline(
                        "T3 adapter stopped. Your draft is stored locally. Reconnecting…",
                    )?;
                }
                Ok(())
            }
            Incoming::Job(work) => {
                work(self);
                Ok(())
            }
            Incoming::End => Ok(()),
        }
    }
}

fn terminal(id: Id, event: Event) -> Result<()> {
    emit(json!({"op":"terminal","id":id,"event":event}))
}

pub fn fatal(error: &anyhow::Error) {
    let _ = emit(json!({"op":"fatal","message":format!("{error:#}")}));
}

pub fn run(folder: Option<&Path>, peer: Option<&crate::remote::Peer>) -> Result<()> {
    serve(folder, peer).inspect_err(fatal)
}

fn serve(folder: Option<&Path>, peer: Option<&crate::remote::Peer>) -> Result<()> {
    if peer.is_some() && folder.is_some_and(|dir| !dir.is_dir()) {
        bail!("The requested folder is unavailable on the remote host.");
    }
    let (store, mut book, recovered) = Store::open(store::home()?)?;
    pty::bin_dir(&store.dir)?;
    if let Some(dir) = folder.filter(|p| p.is_absolute() && p.is_dir()) {
        book.open(dir.canonicalize()?, false);
    }
    let (tx, rx) = mpsc::sync_channel(32);
    let reader = tx.clone();
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            // An editor write carries the saved and edited 512 KiB drafts.
            // A JSON escape can take six bytes per input byte.
            if line.len() < 8 * 1024 * 1024 && reader.send(Incoming::Page(line)).is_err() {
                return;
            }
        }
        let _ = reader.send(Incoming::End);
    });
    let mut app = Studio {
        peer,
        store,
        book,
        bounds: Rect::window(1050., 660.),
        terms: HashMap::new(),
        media: HashMap::new(),
        bridge: None,
        projects: None,
        retry: Instant::now(),
        tx,
        retry_files: HashMap::new(),
        submissions: HashMap::new(),
        agents: agents::Agents::default(),
    };
    app.store.save(&app.book)?;
    app.changed(true)?;
    if recovered {
        notify("Restored the previous workspace after a damaged save. The original was kept.")?;
    }
    let calls = app.tx.clone();
    let _door = control::open(&app.store.dir, move |call, gone| {
        calls::answer(&calls, call, gone)
    })
    .inspect_err(|e| {
        let _ = notify(format!("Agents cannot reach this window. {e}"));
    });
    let mut tick = Instant::now();
    loop {
        if tick.elapsed() >= Duration::from_millis(220) {
            tick = Instant::now();
            if let Err(e) = app.inbox() {
                notify(e.to_string())?;
            }
            app.check_secrets()?;
            if app
                .projects
                .is_some_and(|(_, start)| start.elapsed() > Duration::from_secs(30))
            {
                app.projects = None;
                emit(
                    json!({"op":"projects","message":"T3 Code did not return a project list. Try again."}),
                )?;
                if let Err(e) = app.connect_agents() {
                    app.offline(&e.to_string())?;
                }
            }
            if app.bridge.is_none()
                && app.retry <= tick
                && let Err(e) = app.connect_agents()
            {
                notify(e.to_string())?;
            }
        }
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(Incoming::End) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Ok(message) => {
                if let Err(e) = app.handle(message) {
                    notify(e.to_string())?;
                }
            }
        }
    }
    Ok(())
}

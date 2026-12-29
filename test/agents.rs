//! An agent works in real shells through the real MCP server. The test plays the page and the
//! person in front of it. Nothing here contacts a provider or reads the user's startup files.
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        mpsc::{self, Receiver},
    },
    thread,
    time::{Duration, Instant},
};
use t3rex_core::{
    layout::Id,
    pty::{self, Request},
    store,
    workspace::{Book, Kind, Place},
};
use tempfile::{TempDir, tempdir};

const PATIENCE: Duration = Duration::from_secs(20);

/// Just enough of a terminal to read what a plain shell prints.
#[derive(Default)]
struct Screen {
    lines: Vec<Vec<char>>,
    column: usize,
    escape: String,
    bracketed: bool,
}

impl Screen {
    fn write(&mut self, text: &str) {
        for c in text.chars() {
            if self.lines.is_empty() {
                self.lines.push(vec![]);
            }
            let line = self.lines.last_mut().unwrap();
            if c == '\x1b' || !self.escape.is_empty() {
                self.escape.push(c);
                self.finish_escape();
            } else if c == '\n' {
                self.lines.push(vec![]);
            } else if c == '\r' {
                self.column = 0;
            } else if c == '\x08' {
                self.column = self.column.saturating_sub(1);
            } else if !c.is_control() {
                line.resize(line.len().max(self.column + 1), ' ');
                line[self.column] = c;
                self.column += 1;
            }
        }
    }

    fn finish_escape(&mut self) {
        let Some(code) = self.escape.strip_prefix("\x1b[") else {
            if self.escape.len() > 1 && !self.escape.starts_with("\x1b]")
                || self.escape.ends_with('\x07')
            {
                self.escape.clear();
            }
            return;
        };
        let Some(last) = code.chars().last().filter(|c| c.is_ascii_alphabetic()) else {
            return;
        };
        let line = self.lines.last_mut().unwrap();
        let count = code.trim_end_matches(last).parse().unwrap_or(1);
        match last {
            'K' => line.truncate(self.column),
            'C' => self.column += count,
            'h' | 'l' if code.starts_with("?2004") => self.bracketed = last == 'h',
            _ => {}
        }
        self.escape.clear();
    }

    /// Answer a request the way the page does.
    fn read(&self, ask: &Value) -> Value {
        let mut lines: Vec<String> = self.lines.iter().map(|l| l.iter().collect()).collect();
        let mark = lines.len().saturating_sub(1);
        if let Some(since) = ask["since"].as_u64() {
            lines.drain(..since as usize);
            let bare = |text: &str| text.split_whitespace().collect::<String>();
            let typed = bare(ask["typed"].as_str().unwrap_or_default());
            if !typed.is_empty()
                && lines
                    .first()
                    .is_some_and(|line| bare(line).contains(&typed))
            {
                lines.remove(0);
            }
        }
        let found = ask["find"]
            .as_str()
            .is_some_and(|text| lines.iter().any(|line| line.contains(text)));
        let above = lines
            .len()
            .saturating_sub(ask["lines"].as_u64().unwrap_or(40) as usize);
        json!({
            "text": lines[above..].join("\n"), "above": above, "found": found,
            "bracketed": self.bracketed, "mark": mark
        })
    }
}

#[derive(Default)]
struct Page {
    book: Value,
    agents: Value,
    notices: Vec<String>,
    screens: HashMap<String, Screen>,
    mounted: HashSet<String>,
    selection: Option<(String, String)>,
    idle: f64,
}

impl Page {
    fn text(&self, id: &str) -> String {
        let screen = self.screens.get(id);
        screen.map_or_else(String::new, |s| {
            let lines: Vec<String> = s.lines.iter().map(|l| l.iter().collect()).collect();
            lines.join("\n")
        })
    }

    fn focus(&self) -> &str {
        let session = self.book["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|session| session["id"] == self.book["active"])
            .unwrap();
        let tab = session["tabs"].as_array().unwrap();
        let tab = tab.iter().find(|tab| tab["id"] == session["active"]);
        tab.unwrap()["focus"].as_str().unwrap()
    }
}

/// Run a line in a shell that no window shows, until a line of its output is this one.
fn directly(id: &str, line: &str, output: &str) -> Result<()> {
    let stream = pty::connect(id.parse()?)?.context("The shell is gone.")?;
    stream.set_read_timeout(Some(PATIENCE))?;
    pty::send(&stream, &Request::Input { text: line.into() })?;
    let mut screen = Screen::default();
    for event in BufReader::new(stream).lines() {
        let event: Value = serde_json::from_str(&event?)?;
        if let Some(data) = event["data"].as_str() {
            screen.write(&String::from_utf8_lossy(&STANDARD.decode(data)?));
        }
        let mut lines = screen.lines.iter().map(|l| l.iter().collect::<String>());
        if lines.any(|line| line == output) {
            return Ok(());
        }
    }
    bail!("Never saw {output}.")
}

/// A failed check must not keep the shells from being cleaned up.
fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The way in to the service. Closing it closes the window.
type Input = Mutex<Option<ChildStdin>>;

/// The desktop service with a page attached.
struct Window {
    root: TempDir,
    service: Child,
    input: Arc<Input>,
    page: Arc<Mutex<Page>>,
}

impl Drop for Window {
    fn drop(&mut self) {
        let _ = self.service.kill();
        let _ = self.service.wait();
        // Shells outlive the service on purpose, so end each one and see it go.
        for id in &self.page().mounted {
            if let Ok(Some(mut stream)) = pty::connect(id.parse().unwrap()) {
                let _ = pty::send(&stream, &Request::Stop);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                let _ = std::io::copy(&mut stream, &mut std::io::sink());
            }
        }
    }
}

fn command(root: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_t3rex-core"));
    command
        .env_clear()
        .env("HOME", root)
        .env("PATH", "/usr/bin:/bin")
        .env("SHELL", "/bin/sh")
        .env("PS1", "$ ")
        .env("LANG", "en_US.UTF-8")
        .env("T3REX_HOME", root.join("profile"))
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    command
}

fn send(input: &Input, message: &Value) {
    if let Some(input) = lock(input).as_mut() {
        let _ = writeln!(input, "{message}");
    }
}

impl Window {
    /// Open a project with one shell, and optionally a T3 conversation beside it.
    fn open(thread: Option<&str>) -> Result<Self> {
        let root = tempdir()?;
        let folder = root.path().canonicalize()?.join("project");
        std::fs::create_dir(&folder)?;
        let mut book = Book::default();
        let shell = book.open(folder.clone(), false);
        if let Some(thread) = thread {
            let agent = book.insert(shell, Kind::Agent, Place::Split, folder, "")?;
            book.panes.get_mut(&agent).unwrap().thread = Some(thread.into());
            book.focus(shell)?;
        }
        // Only the service takes the lock. A child that another test starts at the same time
        // would hold on to one taken here.
        let profile = root.path().join("profile");
        store::private_dir(&profile)?;
        store::atomic(&profile.join("workspace.json"), &serde_json::to_vec(&book)?)?;
        let mut service = command(root.path()).arg("studio").spawn()?;
        let input = Arc::new(Mutex::new(service.stdin.take()));
        let page = Arc::new(Mutex::new(Page::default()));
        let output = BufReader::new(service.stdout.take().unwrap());
        let (reply, state) = (input.clone(), page.clone());
        thread::spawn(move || {
            for line in output.lines().map_while(Result::ok) {
                let event: Value = serde_json::from_str(&line).unwrap();
                for answer in receive(&mut lock(&state), &event) {
                    send(&reply, &answer);
                }
            }
        });
        let window = Self {
            root,
            service,
            input,
            page,
        };
        window.send(json!({"op":"bounds","width":1400,"height":900}));
        let shell = shell.to_string();
        window.until("the first prompt", |page| page.text(&shell).contains('$'))?;
        Ok(window)
    }

    fn page(&self) -> MutexGuard<'_, Page> {
        lock(&self.page)
    }

    fn send(&self, message: Value) {
        send(&self.input, &message);
    }

    fn keys(&self, id: &str, text: &str) {
        self.send(json!({"op":"input","id":id,"text":text}));
    }

    /// Close the window as the desktop does. The shells stay.
    fn close(&mut self) -> Result<()> {
        lock(&self.input).take();
        ensure!(self.service.wait()?.success());
        Ok(())
    }

    fn until(&self, what: &str, check: impl Fn(&Page) -> bool) -> Result<()> {
        let limit = Instant::now() + PATIENCE;
        loop {
            {
                let page = lock(&self.page);
                if check(&page) {
                    return Ok(());
                }
                ensure!(
                    Instant::now() < limit,
                    "Never saw {what}.\nagents: {}\nnotices: {:?}\n{}",
                    page.agents,
                    page.notices,
                    page.screens
                        .keys()
                        .map(|id| format!("--- {id}\n{}", page.text(id)))
                        .collect::<Vec<_>>()
                        .join("\n")
                );
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn panes(&self, kind: &str) -> Vec<String> {
        let page = lock(&self.page);
        let panes = page.book["panes"].as_object().unwrap();
        panes
            .iter()
            .filter(|(_, pane)| pane["kind"] == kind)
            .map(|(id, _)| id.clone())
            .collect()
    }

    fn agent(&self, environment: &[(&str, &str)]) -> Result<Agent> {
        let mut command = command(self.root.path());
        command
            .arg("mcp")
            .envs(environment.iter().copied())
            .env_remove("T3REX_HOME")
            .env("T3REX_HOME", self.root.path().join("profile"));
        Agent::start(command)
    }
}

fn receive(page: &mut Page, event: &Value) -> Vec<Value> {
    let mut answers = vec![];
    let mut mount = |page: &mut Page, id: &str| {
        if page.mounted.insert(id.to_owned()) {
            answers.push(json!({"op":"mount","id":id,"size":{"cols":130,"rows":40}}));
        }
    };
    match event["op"].as_str().unwrap() {
        "book" => {
            page.book = event["book"].clone();
            let shown = event["geometry"]["panes"].as_object().cloned();
            for id in shown.unwrap_or_default().keys() {
                if page.book["panes"][id]["kind"] == "shell" {
                    mount(page, id);
                }
            }
        }
        "attach" => mount(page, event["id"].as_str().unwrap()),
        "agents" => page.agents = event.clone(),
        "notice" => page.notices.push(event["message"].as_str().unwrap().into()),
        "terminal" if event["event"]["type"] == "output" => {
            let data = event["event"]["data"].as_str().unwrap();
            let text = String::from_utf8_lossy(&STANDARD.decode(data).unwrap()).into_owned();
            let id = event["id"].as_str().unwrap();
            page.screens.entry(id.into()).or_default().write(&text);
        }
        "look" => {
            let mut screens = serde_json::Map::new();
            for ask in event["panes"].as_array().unwrap() {
                let id = ask["id"].as_str().unwrap();
                if let Some(screen) = page.screens.get(id) {
                    screens.insert(id.into(), screen.read(ask));
                }
            }
            let mut tiles = json!({});
            if let Some((id, text)) = &page.selection {
                tiles[id] = json!({"selection":text});
            }
            answers.push(json!({"op":"seen","ticket":event["ticket"],"seen":{
                "focused":true,"idle":page.idle,"tiles":tiles,"screens":screens
            }}));
        }
        _ => {}
    }
    answers
}

/// An agent's end of the MCP server.
struct Agent {
    child: Child,
    input: ChildStdin,
    output: Receiver<Value>,
    early: HashMap<u64, Value>,
    next: u64,
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Agent {
    fn start(mut command: Command) -> Result<Self> {
        let mut child = command.spawn()?;
        let input = child.stdin.take().unwrap();
        let lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let (tx, output) = mpsc::channel();
        thread::spawn(move || {
            for line in lines.map_while(Result::ok) {
                let _ = tx.send(serde_json::from_str(&line).expect("only MCP on stdout"));
            }
        });
        Ok(Self {
            child,
            input,
            output,
            early: HashMap::new(),
            next: 0,
        })
    }

    fn write(&mut self, message: &Value) -> Result<()> {
        Ok(writeln!(self.input, "{message}")?)
    }

    fn ask(&mut self, method: &str, mut params: Value) -> Result<u64> {
        self.next += 1;
        params["_meta"] = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {"name":"claude-code","version":"1"},
            "io.modelcontextprotocol/clientCapabilities": {}
        });
        self.write(&json!({"jsonrpc":"2.0","id":self.next,"method":method,"params":params}))?;
        Ok(self.next)
    }

    fn answer(&mut self, id: u64) -> Result<Value> {
        let limit = Instant::now() + Duration::from_secs(60);
        loop {
            if let Some(message) = self.early.remove(&id) {
                return Ok(message);
            }
            let left = limit.saturating_duration_since(Instant::now());
            let message = self.output.recv_timeout(left).context("No answer.")?;
            self.early
                .insert(message["id"].as_u64().unwrap_or(0), message);
        }
    }

    fn begin(&mut self, tool: &str, input: Value) -> Result<u64> {
        self.ask("tools/call", json!({"name":tool,"arguments":input}))
    }

    /// The text of a tool's answer. A failed call is an error here.
    fn end(&mut self, id: u64) -> Result<String> {
        let message = self.answer(id)?;
        let result = &message["result"];
        ensure!(result["resultType"] == "complete", "{message}");
        let text = result["content"][0]["text"].as_str().unwrap().to_owned();
        ensure!(result["isError"] == false, "{text}");
        Ok(text)
    }

    fn call(&mut self, tool: &str, input: Value) -> Result<String> {
        let id = self.begin(tool, input)?;
        self.end(id)
    }

    /// Stop listening to a call, as when the person interrupts the agent.
    fn cancel(&mut self, id: u64) -> Result<()> {
        let params = json!({"requestId":id,"reason":"The person pressed Escape."});
        self.write(&json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":params}))
    }

    fn refused(&mut self, tool: &str, input: Value) -> String {
        self.call(tool, input).expect_err("a refusal").to_string()
    }
}

fn short(id: &str) -> String {
    id.replace('-', "")[..4].to_owned()
}

#[track_caller]
fn has(text: &str, parts: &[&str]) {
    for part in parts {
        assert!(text.contains(part), "Expected {part:?} in:\n{text}");
    }
}

#[test]
fn the_protocol_works_with_and_without_a_handshake_and_a_window() -> Result<()> {
    let root = tempdir()?;
    let mut mcp = command(root.path());
    mcp.arg("mcp");
    let mut agent = Agent::start(mcp)?;
    let id = agent.ask("server/discover", json!({}))?;
    let found = agent.answer(id)?;
    assert_eq!(found["result"]["supportedVersions"], json!(["2026-07-28"]));
    assert_eq!(found["result"]["resultType"], "complete");
    has(
        found["result"]["instructions"].as_str().unwrap(),
        &["look before you ask"],
    );
    let id = agent.ask("tools/list", json!({}))?;
    let list = agent.answer(id)?["result"].clone();
    let names: Vec<_> = list["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| &t["name"])
        .collect();
    assert_eq!(
        names,
        [
            "look", "run", "suggest", "type", "open", "arrange", "point", "doctor"
        ]
    );
    assert_eq!(list["cacheScope"], "public");
    has(&agent.refused("look", json!({})), &["T3Rex isn't open"]);

    // A newer client learns which version to use. An older one shakes hands.
    let newer = json!({"io.modelcontextprotocol/protocolVersion":"2030-01-01"});
    agent
        .write(&json!({"jsonrpc":"2.0","id":90,"method":"tools/list","params":{"_meta":newer}}))?;
    let error = agent.answer(90)?["error"].clone();
    assert_eq!(error["code"], -32022);
    assert_eq!(
        error["data"],
        json!({"supported":["2026-07-28"],"requested":"2030-01-01"})
    );
    let hello =
        json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"old"}});
    agent.write(&json!({"jsonrpc":"2.0","id":91,"method":"initialize","params":hello}))?;
    let hello = agent.answer(91)?["result"].clone();
    assert_eq!(hello["protocolVersion"], "2025-06-18");
    assert_eq!(hello["serverInfo"]["name"], "t3rex");
    agent.write(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))?;
    for (id, method, code) in [(92, "ping", 0), (93, "resources/list", -32601)] {
        agent.write(&json!({"jsonrpc":"2.0","id":id,"method":method}))?;
        assert_eq!(
            agent.answer(id)?["error"]["code"].as_i64().unwrap_or(0),
            code
        );
    }
    let unknown = json!({"name":"format_disk"});
    agent.write(&json!({"jsonrpc":"2.0","id":94,"method":"tools/call","params":unknown}))?;
    assert_eq!(agent.answer(94)?["error"]["code"], -32602);
    writeln!(agent.input, "{{")?;
    assert_eq!(agent.answer(0)?["error"]["code"], -32700);

    // The end of input is the end of the server.
    let mut mcp = command(root.path());
    let mut child = mcp.arg("mcp").stdin(Stdio::null()).spawn()?;
    assert!(child.wait()?.success());
    Ok(())
}

#[test]
fn setup_starts_in_a_private_shell_and_doctor_respects_window_access() -> Result<()> {
    let window = Window::open(None)?;
    let shell = window.panes("shell")[0].clone();
    let mut agent = window.agent(&[("T3REX_PANE", &shell)])?;
    has(
        &agent.call("doctor", json!({}))?,
        &["Shell found", "Set up T3Rex"],
    );
    has(
        &agent.refused("doctor", json!({"folder":"/"})),
        &["no arguments"],
    );
    window.send(json!({"op":"privateShell", "ticket":uuid::Uuid::new_v4()}));
    window.until("setup shell", |page| page.focus() != shell)?;
    let private = window.page().focus().to_owned();
    assert_eq!(window.page().book["panes"][&private]["agents"], "hidden");
    let mut local = window.agent(&[("T3REX_PANE", &private)])?;
    has(&local.refused("doctor", json!({})), &["private"]);
    assert!(!agent.call("look", json!({}))?.contains(&short(&private)));
    Ok(())
}

#[test]
fn an_agent_works_beside_the_person_without_taking_over() -> Result<()> {
    let window = Window::open(Some("thread-1"))?;
    let (theirs, me) = (
        window.panes("shell")[0].clone(),
        window.panes("agent")[0].clone(),
    );
    let mut agent = window.agent(&[("T3CODE_THREAD_ID", "thread-1")])?;

    // "What does this mean?" is about the shell they came from.
    window.keys(&theirs, "echo 'no such *ptr*'\r");
    window.until("the output", |page| {
        page.text(&theirs).matches("ptr").count() > 1
    })?;
    window.send(json!({"op":"edit","edit":{"action":"focus","id":theirs}}));
    window.send(json!({"op":"edit","edit":{"action":"focus","id":me}}));
    window.until("the agent in focus", |page| page.focus() == me)?;
    window.page().selection = Some((theirs.clone(), "*ptr*".into()));
    let seen = agent.call("look", json!({}))?;
    has(
        &seen,
        &[
            &format!(
                "You are {}, in tab 1. The person is here in your pane.",
                short(&me)
            ),
            &format!("They left {} just now.", short(&theirs)),
            &format!("They have selected in {}:\n> *ptr*", short(&theirs)),
            &format!(
                "Tab 1 (in view): {} 43% | {} 57%",
                short(&theirs),
                short(&me)
            ),
            &format!("{}  the person's shell, left, ", short(&theirs)),
            "at the prompt",
            &format!("Pane {}. All of its text:\n", short(&theirs)),
            "no such *ptr*",
        ],
    );

    // Work the person should see happens in a shell of the agent's own.
    let ran = agent.call("run", json!({"command":"echo \"made in $PWD\"; sleep 1"}))?;
    let own = window
        .panes("shell")
        .into_iter()
        .find(|id| *id != theirs)
        .unwrap();
    has(
        &ran,
        &[
            &format!("Finished in {} after", short(&own)),
            "\n\nmade in /",
        ],
    );
    assert!(!ran.contains("echo"), "{ran}");
    let page = window.page();
    assert_eq!(page.focus(), me);
    assert_eq!(page.book["panes"][&own]["opener"], json!(me));
    drop(page);
    // Quick commands and failures are plain output, and the idle shell is used again.
    let ran = agent.call("run", json!({"command":"(exit 3); echo \"exit $?\""}))?;
    has(&ran, &["exit 3", &short(&own)]);
    assert_eq!(window.panes("shell").len(), 2);

    // A server never ends. Its text says that it is ready, and the person can step in.
    let serve = "sh -c 'sleep .3; echo listening on 1; sleep 60; true'";
    let ran = agent.call(
        "run",
        json!({"command":serve,"until":"listening on 1","wait":20}),
    )?;
    has(&ran, &["\"listening on 1\" appeared", "It keeps running."]);
    let other = agent.call("run", json!({"command":"echo elsewhere"}))?;
    has(&other, &["elsewhere"]);
    assert!(!other.contains(&short(&own)), "{other}");
    let busy = agent.refused("run", json!({"command":"echo no","pane":short(&own)}));
    has(&busy, &["is running sh -c sleep"]);
    let seen = agent.call("type", json!({"pane":short(&own),"keys":["C-c"]}))?;
    has(&seen, &["at the prompt", "^C"]);

    // Their own shell is not the agent's to run things in.
    let refused = agent.refused("run", json!({"command":"true","pane":short(&theirs)}));
    has(&refused, &["is the person's shell. Use suggest"]);
    Ok(())
}

#[test]
fn work_goes_where_the_person_looks() -> Result<()> {
    let window = Window::open(Some("thread-3"))?;
    let mut agent = window.agent(&[("T3CODE_THREAD_ID", "thread-3")])?;
    let mut opened = |tool: &str, input: Value| -> Result<String> {
        let before = window.panes("shell");
        agent.call(tool, input)?;
        let new = |id: &String| !before.contains(id);
        window
            .panes("shell")
            .into_iter()
            .find(new)
            .context("a shell")
    };
    let beside = opened("run", json!({"command":"echo first"}))?;
    let apart = opened("open", json!({"kind":"shell","place":"tab"}))?;
    let mut run = |input: Value| agent.call("run", input);
    let ran = run(json!({"command":"pwd"}))?;
    has(&ran, &[&short(&beside)]);
    assert!(!ran.contains("does not see"), "{ran}");
    let ran = run(json!({"command":"pwd","pane":short(&apart)}))?;
    has(
        &ran,
        &["The person does not see it now, because it is in tab 2.\n\n/"],
    );
    window.send(json!({"op":"edit","edit":{"action":"focus","id":apart}}));
    window.until("the other tab", |page| page.focus() == apart)?;
    let ran = run(json!({"command":"pwd"}))?;
    has(&ran, &[&short(&apart)]);
    assert!(!ran.contains("does not see"), "{ran}");
    Ok(())
}

#[test]
fn a_suggestion_waits_for_the_persons_return() -> Result<()> {
    let mut window = Window::open(Some("thread-2"))?;
    let shell = window.panes("shell")[0].clone();
    let mut agent = window.agent(&[("T3CODE_THREAD_ID", "thread-2")])?;
    let waits = |page: &Page| page.agents["panes"][&shell]["asks"] == "run";

    let call = agent.begin("suggest", json!({"command":"echo \"deployed $((40+2))\""}))?;
    window.until("the suggestion", |page| {
        waits(page) && page.text(&shell).contains("deployed")
    })?;
    thread::sleep(Duration::from_millis(400));
    assert!(!window.page().text(&shell).contains("deployed 42"));
    window.keys(&shell, "\r");
    let said = agent.end(call)?;
    has(&said, &["The person ran it. Finished", "deployed 42"]);
    window.until("a quiet pane", |page| {
        page.agents["panes"][&shell].is_null()
    })?;

    let call = agent.begin("suggest", json!({"command":"echo plan"}))?;
    window.until("the suggestion", waits)?;
    window.keys(&shell, " B");
    window.keys(&shell, "\r");
    let said = agent.end(call)?;
    has(
        &said,
        &[
            "The person edited the command and ran it.",
            "echo plan B",
            "\nplan B",
        ],
    );

    let call = agent.begin("suggest", json!({"command":"echo never"}))?;
    window.until("the suggestion", waits)?;
    window.keys(&shell, "\x03");
    has(
        &agent.end(call)?,
        &["cleared the command", "without running it"],
    );

    // The agent can go on. It hears about the answer later.
    let said = agent.call("suggest", json!({"command":"echo later","wait":0}))?;
    has(
        &said,
        &["is at the person's prompt", "when they press Return"],
    );
    let call = agent.begin("look", json!({"wait":30}))?;
    thread::sleep(Duration::from_millis(400));
    window.keys(&shell, "\r");
    let said = agent.end(call)?;
    has(
        &said,
        &["Since your last call: The person ran `echo later`"],
    );

    // An unfinished line is theirs.
    window.keys(&shell, "git com");
    window.until("their line", |page| page.text(&shell).contains("git com"))?;
    let refused = agent.refused("suggest", json!({"command":"echo no"}));
    has(&refused, &["The person has an unfinished line"]);
    window.keys(&shell, "\x15");

    // Nothing would say who typed a command that is still there when the window opens again.
    agent.call("suggest", json!({"command":"echo orphan","wait":0}))?;
    window.close()?;
    directly(&shell, "echo after\r", "after")
}

#[test]
fn an_answer_that_comes_later_reaches_the_agent_whatever_it_does_next() -> Result<()> {
    let window = Window::open(Some("thread-5"))?;
    let shell = window.panes("shell")[0].clone();
    let mut agent = window.agent(&[("T3CODE_THREAD_ID", "thread-5")])?;
    let later = |command: &str| json!({"command":command,"wait":0});
    let press = |key: &str| -> Result<()> {
        window.keys(&shell, key);
        let quiet = |page: &Page| page.agents["panes"][&shell].is_null();
        window.until("an answer", quiet)
    };

    // The next call may use the same shell, look at it or fail.
    agent.call("suggest", later("echo one"))?;
    press("\r")?;
    window.until("the output", |page| page.text(&shell).contains("\none"))?;
    let said = agent.call("suggest", later("echo two"))?;
    has(
        &said,
        &["The person ran `echo one` in", "is at the person's prompt"],
    );
    press("\x03")?;
    let said = agent.call("look", json!({"pane":short(&shell)}))?;
    has(&said, &["The person cleared `echo two` in"]);
    agent.call("suggest", later("echo three"))?;
    press("\x03")?;
    let said = agent.refused("run", json!({"command":"true","pane":"ffffff"}));
    has(
        &said,
        &["The person cleared `echo three` in", "No open pane here"],
    );

    // Following the shell means waiting for the person, too.
    agent.call("suggest", later("sleep .5; echo $((2+2)) done"))?;
    let call = agent.begin("look", json!({"pane":short(&shell),"wait":20}))?;
    thread::sleep(Duration::from_millis(400));
    press("\r")?;
    let said = agent.end(call)?;
    has(
        &said,
        &["The person ran `sleep .5", "at the prompt", "4 done"],
    );

    let question = json!({"pane":short(&shell),"note":"Ship it?","choices":["Yes","No"]});
    let call = agent.begin("point", question)?;
    let shown = |page: &Page| page.agents["notes"][0]["id"].is_string();
    window.until("the question", shown)?;
    agent.cancel(call)?;
    thread::sleep(Duration::from_millis(200));
    let note = window.page().agents["notes"][0]["id"].clone();
    window.send(json!({"op":"answer","note":note,"choice":0}));
    window.until("an answer", |page| !shown(page))?;
    let said = agent.call("point", json!({"pane":short(&shell),"note":"Thanks."}))?;
    has(&said, &["To \"Ship it?\" the person answered \"Yes\"."]);

    // Closing a pane ends the wait for it.
    let start = Instant::now();
    let call = agent.begin("run", json!({"command":"sleep 30","wait":40}))?;
    let work = |page: &Page| {
        let mut panes = page.agents["panes"].as_object()?.iter();
        let (id, _) = panes.find(|(_, pane)| pane["doing"] == "sleep 30")?;
        Some(id.clone())
    };
    window.until("the work", |page| work(page).is_some())?;
    let own = work(&window.page()).unwrap();
    window.send(json!({"op":"edit","edit":{"action":"close","id":own}}));
    let said = agent.end(call).unwrap_err().to_string();
    has(
        &said,
        &[
            &format!("The person closed {}.", short(&own)),
            "That pane was closed.",
        ],
    );
    assert!(start.elapsed() < Duration::from_secs(15));

    // Without a shell of theirs the agent opens one for its suggestions, and only one.
    window.send(json!({"op":"edit","edit":{"action":"close","id":shell}}));
    let shells = |page: &Page| page.book["closed"].as_array().map_or(0, Vec::len);
    window.until("no shell", |page| shells(page) == 2)?;
    let place = |said: String| said.split_once(" in ").unwrap().1[..4].to_owned();
    let first = place(agent.call("suggest", later("echo first"))?);
    let second = place(agent.call("suggest", later("echo second"))?);
    assert_eq!(first, second);
    let said = agent.call("look", json!({}))?;
    has(&said, &[&format!("{first}  the person's shell, ")]);
    Ok(())
}

#[test]
fn the_person_decides_about_keys_notes_and_pauses() -> Result<()> {
    let window = Window::open(None)?;
    let shell = window.panes("shell")[0].clone();
    // This agent was started in a second shell, which tells it where it is.
    window.send(json!({"op":"add","source":shell,"kind":"shell","place":"split"}));
    window.until("a second shell", |page| page.mounted.len() == 2)?;
    let me = window
        .panes("shell")
        .into_iter()
        .find(|id| *id != shell)
        .unwrap();
    let mut agent = window.agent(&[("T3REX_PANE", &me)])?;
    let note = |page: &Page, text: &str| {
        let notes = page.agents["notes"].as_array();
        let found = notes.and_then(|n| n.iter().find(|n| n["text"].to_string().contains(text)));
        found.cloned()
    };
    let answer = |text: &str, choice: Value| -> Result<()> {
        window.until(text, |page| note(page, text).is_some())?;
        let note = note(&window.page(), text).unwrap();
        window.send(json!({"op":"answer","note":note["id"],"choice":choice}));
        Ok(())
    };

    let keys = json!({"pane":short(&shell),"text":"echo typed-$((1+1))","keys":["Enter"]});
    let call = agent.begin("type", keys.clone())?;
    answer("Claude wants to type in this shell.", json!(1))?;
    has(
        &agent.end(call).unwrap_err().to_string(),
        &["has not let agents type"],
    );
    let call = agent.begin("type", keys.clone())?;
    answer("Claude wants to type in this shell.", json!(0))?;
    has(&agent.end(call)?, &["open to agents", "typed-2"]);
    has(&agent.call("type", keys)?, &["typed-2"]);

    // A password is for the person to type. They see where it is wanted.
    let secret = "stty -echo; read -r x; stty echo; echo \"got ${#x}\"";
    let asked = agent.call(
        "run",
        json!({"command":secret,"pane":short(&shell),"wait":1}),
    )?;
    has(
        &asked,
        &["asks for a password", "Only the person can type that"],
    );
    assert_eq!(
        window.page().agents["panes"][&shell],
        json!({"by":"Claude","doing":"This shell","asks":"secret"})
    );
    let refused = agent.refused(
        "type",
        json!({"pane":short(&shell),"text":"guess","keys":["Enter"]}),
    );
    has(&refused, &["Leave that to the person"]);
    window.keys(&shell, "hunter2\r");
    let seen = agent.call(
        "look",
        json!({"pane":short(&shell),"until":"got 7","wait":20}),
    )?;
    has(&seen, &["got 7"]);
    window.until("no more request", |page| {
        page.agents["panes"][&shell].is_null()
    })?;

    let ask = json!({
        "pane":short(&shell),"text":"got 7","note":"Keep this one?","choices":["Keep it","Drop it"]
    });
    let call = agent.begin("point", ask.clone())?;
    answer("Keep this one?", json!(1))?;
    has(&agent.end(call)?, &["The person chose \"Drop it\"."]);
    let missing = agent.refused("point", json!({"pane":short(&shell),"text":"nowhere"}));
    has(&missing, &["not in the pane"]);

    // An agent that stops listening leaves the shell to others at once.
    let slow = json!({"command":"sleep 60","pane":short(&shell),"wait":50});
    let call = agent.begin("run", slow)?;
    window.until("the work", |page| {
        page.agents["panes"][&shell]["doing"] == "sleep 60"
    })?;
    agent.cancel(call)?;
    window.until("a free pane", |page| page.agents["panes"][&shell].is_null())?;
    has(
        &agent.call("type", json!({"pane":short(&shell),"keys":["C-c"]}))?,
        &["at the prompt"],
    );
    assert!(!agent.early.contains_key(&call));

    // Pausing ends what agents wait for and takes down their notes.
    let call = agent.begin("point", ask)?;
    window.until("the question", |page| {
        note(page, "Keep this one?").is_some()
    })?;
    window.send(json!({"op":"edit","edit":{"action":"pause","on":true}}));
    has(
        &agent.end(call).unwrap_err().to_string(),
        &["The person paused agents"],
    );
    window.until("no note", |page| page.agents["notes"] == json!([]))?;
    has(
        &agent.refused("look", json!({})),
        &["The person paused agents"],
    );
    has(
        &agent.refused("doctor", json!({})),
        &["The person paused agents"],
    );
    window.send(json!({"op":"edit","edit":{"action":"pause","on":false}}));
    window.until("agents back", |page| page.book["paused"] == false)?;

    // A pane they keep to themselves is only known to exist.
    window.keys(&shell, "cd /usr\r");
    window.send(json!({"op":"edit","edit":{"action":"agents","id":shell,"access":"hidden"}}));
    window.until("privacy", |page| {
        page.book["panes"][&shell]["agents"] == "hidden"
    })?;
    let seen = agent.call("look", json!({}))?;
    has(&seen, &["the person keeps this pane private"]);
    assert!(!seen.contains("got 7"), "{seen}");
    has(
        &agent.refused("look", json!({"pane":short(&shell)})),
        &["keeps", "private"],
    );
    let beside = json!({"kind":"shell","place":"below","pane":short(&shell)});
    let opened = agent.call("open", beside)?;
    assert!(!opened.contains("/usr"), "{opened}");
    Ok(())
}

#[test]
fn the_window_can_be_arranged_but_not_while_the_person_types() -> Result<()> {
    let window = Window::open(Some("thread-4"))?;
    let (shell, me) = (
        window.panes("shell")[0].clone(),
        window.panes("agent")[0].clone(),
    );
    let mut agent = window.agent(&[("T3CODE_THREAD_ID", "thread-4")])?;
    window.page().idle = 60.;

    std::fs::create_dir(window.root.path().join("project/docs"))?;
    let place = json!({"kind":"shell","place":"tab","name":"docs","folder":"docs"});
    has(
        &agent.call("open", place)?,
        &["Tab 2 \"docs\": ", "/project/docs"],
    );
    let docs = window
        .panes("shell")
        .into_iter()
        .find(|id| *id != shell)
        .unwrap();
    let asked = json!({"kind":"agent","place":"below","draft":"Review the docs"});
    has(&agent.call("open", asked)?, &["has an unsent draft"]);
    let peer = window
        .panes("agent")
        .into_iter()
        .find(|id| *id != me)
        .unwrap();
    let page = window.page();
    assert_eq!(page.focus(), shell);
    assert_eq!(page.book["panes"][&peer]["draft"], "Review the docs");
    assert!(page.book["panes"][&peer]["thread"].is_null());
    drop(page);

    let [a, b, c, d] = [&shell, &me, &peer, &docs].map(|id| short(id));
    let layout = format!("({a} / {d}) 60% | ({b} / {c})");
    has(
        &agent.call("arrange", json!({"layout":layout}))?,
        &[&format!("{layout} 40%")],
    );
    assert_eq!(window.page().focus(), shell);
    let refused = agent.refused("arrange", json!({"layout":format!("{a} | {b}")}));
    has(&refused, &["Name every pane"]);

    window.page().idle = 0.2;
    let refused = agent.refused("arrange", json!({"focus":d}));
    has(&refused, &["The person is typing"]);
    window.page().idle = 60.;
    has(
        &agent.call("arrange", json!({"zoom":d}))?,
        &[&format!("zoomed on {d}")],
    );
    assert_eq!(window.page().focus(), docs);
    let said = agent.call("point", json!({"pane":c,"note":"Ready for you."}))?;
    has(&said, &[&format!("because it is behind {d}.")]);
    has(
        &agent.refused("arrange", json!({"close":d})),
        &["Leave closing it to them"],
    );
    agent.call("arrange", json!({"zoom":"none","focus":b}))?;
    agent.call("arrange", json!({"close":d}))?;
    let page = window.page();
    assert_eq!(page.focus(), me);
    assert_eq!(page.book["closed"][0]["pane"], json!(docs));
    assert!(
        page.notices
            .iter()
            .any(|text| text.contains("brings it back"))
    );
    Ok(())
}

#[test]
fn an_agent_with_a_bare_environment_still_knows_its_pane() -> Result<()> {
    let window = Window::open(None)?;
    let shell = window.panes("shell")[0].clone();
    let helper: PathBuf = window.root.path().join("profile/bin/t3rex");
    let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"look"}});
    std::fs::write(window.root.path().join("project/call"), format!("{call}\n"))?;
    // T3REX_PANE and T3REX_HOME are both gone, as Codex does it.
    let line = format!("(cat call; sleep 3) | env -i {} mcp\r", helper.display());
    window.keys(&shell, &line);
    window.until("the answer", |page| page.text(&shell).contains("isError"))?;
    let page = window.page();
    has(
        &page.text(&shell),
        &[&format!("You are {}, in tab 1.", short(&shell))],
    );
    let _: Id = shell.parse()?;
    Ok(())
}

#[test]
fn connecting_leaves_each_agents_settings_to_its_own_command() -> Result<()> {
    let root = tempdir()?;
    let bin = root.path().join("bin");
    std::fs::create_dir(&bin)?;
    // Stand-ins that note how they were called. A child writes each one, because a file that
    // this process still has open cannot be run.
    let install = |name: &str, last: &str| -> Result<()> {
        let script = format!("#!/bin/sh\necho \"{name} $*\" >> \"$HOME/calls\"\n{last}\n");
        let write = "printf %s \"$1\" > \"$0\"; chmod 700 \"$0\"";
        let mut shell = Command::new("/bin/sh");
        shell.args(["-c", write]).arg(bin.join(name)).arg(script);
        ensure!(shell.status()?.success());
        Ok(())
    };
    let run = |mode: &str| -> Result<(bool, String, String)> {
        let _ = std::fs::remove_file(root.path().join("calls"));
        let mut command = command(root.path());
        let output = command
            .env("PATH", &bin)
            .arg(mode)
            .stderr(Stdio::piped())
            .output()?;
        let said = String::from_utf8(output.stdout)? + &String::from_utf8(output.stderr)?;
        let calls = std::fs::read_to_string(root.path().join("calls")).unwrap_or_default();
        Ok((output.status.success(), said, calls))
    };
    let (done, said, _) = run("connect")?;
    assert!(!done);
    has(&said, &["Found no agent to connect", "/bin/t3rex mcp"]);

    install("claude", "")?;
    install("vibe", "")?;
    let (done, said, calls) = run("connect")?;
    assert!(done, "{said}");
    has(&said, &["Connected Claude Code and Vibe."]);
    let helper = root.path().join("profile/bin/t3rex");
    assert!(helper.exists());
    let helper = helper.display();
    assert_eq!(
        calls.lines().collect::<Vec<_>>(),
        [
            "claude mcp remove --scope user t3rex",
            &format!("claude mcp add --scope user t3rex -- {helper} mcp"),
            "vibe mcp remove t3rex",
            &format!("vibe mcp add t3rex --transport stdio --command {helper} --arg mcp"),
        ]
    );
    let (done, said, calls) = run("disconnect")?;
    assert!(done, "{said}");
    has(&said, &["Disconnected Claude Code and Vibe."]);
    assert_eq!(calls.lines().count(), 2);

    // One that refuses says why, and does not keep the others from working.
    install("codex", "echo 'codex: no such command' >&2; exit 2")?;
    let (done, said, _) = run("connect")?;
    assert!(!done);
    has(
        &said,
        &[
            "Connected Claude Code and Vibe.",
            "Codex did not accept T3Rex:\ncodex: no such command",
        ],
    );
    Ok(())
}

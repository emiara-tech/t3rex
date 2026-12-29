//! The calls an agent can make. Each runs on its own thread as plain blocking code and
//! touches the workspace only in short jobs on the main loop. A call that waits never holds
//! up the person, and it ends as soon as they pause agents or the agent gives up on it.
use super::{
    Incoming, Job, Studio, Tx,
    agents::{Arrange, ENDED, Note, Open, Reply, Screen, Seen, lines, passage},
    emit,
};
use crate::control::{Call, Gone};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    sync::{atomic::Ordering, mpsc},
    thread,
    time::{Duration, Instant},
};
use t3rex_core::{
    layout::Id,
    pty,
    workspace::{Access, Edit, Kind},
};

const TICK: Duration = Duration::from_millis(90);
/// Some agents give up on a call after a minute.
const PATIENCE: f64 = 50.;
const LINES: usize = 200;
const TEXT: usize = 40_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Look {
    pane: Option<String>,
    lines: Option<usize>,
    until: Option<String>,
    wait: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Run {
    command: String,
    pane: Option<String>,
    until: Option<String>,
    wait: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Suggest {
    command: String,
    pane: Option<String>,
    wait: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Type {
    pane: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    keys: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Point {
    pane: Option<String>,
    text: Option<String>,
    #[serde(default)]
    note: String,
    #[serde(default)]
    choices: Vec<String>,
}

struct Turn {
    tx: Tx,
    me: Id,
    gone: Gone,
}

/// Something to put right when a call ends, however it ends.
struct After(Tx, Option<Job>);

impl Drop for After {
    fn drop(&mut self) {
        if let Some(job) = self.1.take() {
            let _ = self.0.send(Incoming::Job(job));
        }
    }
}

/// What to wait for in a shell.
struct Watch {
    id: Id,
    pid: u32,
    /// Where the command's output starts.
    mark: Option<u64>,
    command: String,
    until: Option<String>,
    deadline: Instant,
    /// A command was just entered, so an idle shell may only be slow to start it.
    fresh: bool,
    /// The shell turns on bracketed paste at its prompt, which tells a prompt from a pause.
    bracketed: bool,
}

impl Watch {
    /// The output of the command, or the screen when there is none.
    fn ask(&self, lines: usize) -> Value {
        match self.mark {
            Some(mark) => json!({"since":mark,"typed":self.command,"lines":lines}),
            None => json!({}),
        }
    }
}

enum End {
    Finished,
    Found,
    Gone,
    Time,
}

struct Outcome {
    end: End,
    /// The command has not ended yet.
    running: bool,
    /// The person typed in the shell too.
    joined: bool,
    secret: bool,
    took: Duration,
}

pub(super) fn answer(tx: &Tx, call: Call, gone: Gone) -> Result<String> {
    let caller = call.caller;
    let me = job(tx, move |s| s.recognise(&caller))?;
    let turn = Turn {
        tx: tx.clone(),
        me,
        gone,
    };
    let result = turn.act(&call.tool, call.input);
    // An agent that has stopped listening gets the news with its next call.
    let news = turn.with(move |s| Ok(s.agents.news.remove(&me)));
    let Ok(Some(news)) = news else {
        return result;
    };
    let news = format!("Since your last call: {}", news.join(" "));
    match result {
        Ok(text) => Ok(format!("{news}\n\n{text}")),
        Err(error) => bail!("{news}\n\n{error:#}"),
    }
}

/// Type the setup command into a shell the person just opened for it.
pub(super) fn invite(tx: &Tx, id: Id) {
    let turn = Turn {
        tx: tx.clone(),
        me: id,
        gone: Gone::default(),
    };
    thread::spawn(move || -> Result<()> {
        turn.ready(id)?;
        turn.prompt(id)?;
        turn.with(move |s| s.press(id, "t3rex connect".into()))
    });
}

fn input<T: DeserializeOwned>(input: Value) -> Result<T> {
    serde_json::from_value(input).map_err(|error| anyhow::anyhow!("Check the input: {error}."))
}

fn job<T: Send + 'static>(
    tx: &Tx,
    work: impl FnOnce(&mut Studio<'_>) -> Result<T> + Send + 'static,
) -> Result<T> {
    const CLOSING: &str = "T3Rex is closing.";
    let (done, result) = mpsc::sync_channel(1);
    let work = move |studio: &mut Studio<'_>| {
        let _ = done.send(work(studio));
    };
    let sent = tx.send(Incoming::Job(Box::new(work)));
    sent.ok().context(CLOSING)?;
    result.recv().context(CLOSING)?
}

/// Text that looks different from what it does. The person has to be able to judge it.
fn unseen(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
}

fn line(command: &str) -> Result<String> {
    let command = command.trim();
    ensure!(!command.is_empty(), "Give a command.");
    ensure!(
        !command.contains(['\n', '\r']),
        "Give a single line. Join commands with && or put them in a script."
    );
    ensure!(
        !command.chars().any(unseen),
        "The command contains control or invisible characters."
    );
    ensure!(
        command.len() <= 4000,
        "That command is too long. Put it in a script."
    );
    Ok(command.to_owned())
}

/// What a terminal sends for a key. The names are those of tmux, which agents know.
fn key(name: &str, app: bool) -> Result<String> {
    let cursor = |letter| format!("\x1b{}{letter}", if app { 'O' } else { '[' });
    let mut letters = name.chars();
    if let (Some(letter), None) = (letters.next(), letters.next())
        && !unseen(letter)
    {
        return Ok(letter.into());
    }
    if let Some(rest) = name.strip_prefix("M-") {
        return Ok(format!("\x1b{}", key(rest, app)?));
    }
    if let Some(letter) = name.strip_prefix("C-").and_then(|rest| rest.bytes().next())
        && name.len() == 3
        && (letter.is_ascii_alphabetic() || b"@[\\]^_".contains(&letter))
    {
        return Ok(char::from(letter & 0x1f).into());
    }
    Ok(match name.to_ascii_lowercase().as_str() {
        "enter" | "return" => "\r".into(),
        "tab" => "\t".into(),
        "s-tab" | "btab" => "\x1b[Z".into(),
        "escape" | "esc" => "\x1b".into(),
        "space" => " ".into(),
        "backspace" | "bspace" => "\x7f".into(),
        "delete" | "dc" => "\x1b[3~".into(),
        "pageup" | "ppage" => "\x1b[5~".into(),
        "pagedown" | "npage" => "\x1b[6~".into(),
        "up" => cursor('A'),
        "down" => cursor('B'),
        "right" => cursor('C'),
        "left" => cursor('D'),
        "home" => cursor('H'),
        "end" => cursor('F'),
        _ => bail!("Unknown key {name}. Use names such as Enter, Escape, Up, C-c or M-b."),
    })
}

fn wait(seconds: Option<f64>, default: f64) -> Duration {
    Duration::from_secs_f64(
        seconds
            .filter(|s| s.is_finite())
            .unwrap_or(default)
            .clamp(0., PATIENCE),
    )
}

/// Keep the end of a long text, where a terminal shows what matters.
fn shorten(screen: &mut Screen) {
    let Some(extra) = screen.text.len().checked_sub(TEXT) else {
        return;
    };
    let mut from = screen.text.ceil_char_boundary(extra);
    from += screen.text[from..].find('\n').map_or(0, |end| end + 1);
    screen.above += screen.text[..from].lines().count();
    screen.text.drain(..from);
}

/// Which part of a pane a text shows.
fn part(kind: Kind, lines: Option<usize>) -> &'static str {
    match (kind, lines) {
        (Kind::Agent, _) => "The latest messages",
        (_, Some(_)) => "The last lines",
        (_, None) => "On screen",
    }
}

impl Turn {
    fn act(&self, tool: &str, what: Value) -> Result<String> {
        match tool {
            "look" => self.look(input(what)?),
            "run" => self.run(input(what)?),
            "suggest" => self.suggest(input(what)?),
            "type" => self.type_keys(input(what)?),
            "open" => self.open(input(what)?),
            "arrange" => self.arrange(input(what)?),
            "point" => self.point(input(what)?),
            "doctor" => {
                ensure!(what == json!({}), "The setup check takes no arguments.");
                let me = self.me;
                let folder = self.with(move |s| {
                    ensure!(
                        s.book.panes[&me].agents != Access::Hidden,
                        "The person keeps this pane private."
                    );
                    s.folder(me)
                })?;
                let report = crate::setup::report(crate::setup::Check::Connect, Some(&folder));
                self.with(move |s| {
                    ensure!(
                        s.book.panes[&me].agents != Access::Hidden,
                        "The person keeps this pane private."
                    );
                    ensure!(s.folder(me)? == folder, "Your folder changed. Check again.");
                    Ok(crate::setup::summary(&report))
                })
            }
            other => bail!("T3Rex has no tool called {other}."),
        }
    }

    fn with<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut Studio<'_>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let me = self.me;
        ensure!(
            !self.gone.load(Ordering::Relaxed),
            "The call was cancelled."
        );
        job(&self.tx, move |studio| {
            studio.welcome(me)?;
            work(studio)
        })
    }

    fn after(&self, work: impl FnOnce(&mut Studio<'_>) -> Result<()> + Send + 'static) -> After {
        let work = move |studio: &mut Studio<'_>| {
            let _ = work(studio);
        };
        After(self.tx.clone(), Some(Box::new(work)))
    }

    fn rest(&self) {
        thread::sleep(TICK);
    }

    /// Have the page read the window. It answers after drawing all output sent to it so far.
    fn see(&self, panes: Vec<Value>) -> Result<Seen> {
        let (tx, seen) = mpsc::sync_channel(1);
        let (ticket, me) = (Id::new_v4(), self.me);
        self.with(move |s| {
            s.agents.looks.insert(ticket, tx);
            emit(json!({"op":"look","ticket":ticket,"by":s.known(me),"panes":panes}))
        })?;
        seen.recv_timeout(Duration::from_secs(8)).or_else(|_| {
            self.with(move |s| Ok(s.agents.looks.remove(&ticket)))?;
            bail!("The T3Rex window did not answer. Try again in a moment.")
        })
    }

    fn screen(&self, id: Id, ask: Value) -> Result<Screen> {
        let mut what = json!({"id":id});
        what.as_object_mut()
            .unwrap()
            .extend(ask.as_object().cloned().unwrap_or_default());
        let mut seen = self.see(vec![what])?;
        let mut screen = seen.screens.remove(&id).unwrap_or_default();
        shorten(&mut screen);
        Ok(screen)
    }

    /// Wait for a shell to run. One that has not been on screen since the app started is
    /// loaded first. None means that it has ended.
    fn ready(&self, id: Id) -> Result<Option<u32>> {
        let until = Instant::now() + Duration::from_secs(8);
        let mut asked = false;
        loop {
            let load = !asked;
            let state = self.with(move |s| {
                let (session, tab) = s.at(id)?;
                if let Some(term) = s.terms.get(&id).filter(|t| t.live) {
                    return Ok(Some(term.pid));
                }
                if s.ended(id) {
                    return Ok(Some(None));
                }
                if load {
                    let tree = &s.book.sessions[session].tabs[tab].tree;
                    let rect = tree.arrange(s.bounds).panes[&id];
                    emit(json!({"op":"attach","id":id,"rect":rect}))?;
                }
                Ok(None)
            })?;
            if let Some(pid) = state {
                return Ok(pid);
            }
            ensure!(Instant::now() < until, "The shell did not start in time.");
            asked = true;
            self.rest();
        }
    }

    /// Wait until a shell that may still be starting shows its prompt.
    fn prompt(&self, id: Id) -> Result<Screen> {
        let until = Instant::now() + Duration::from_secs(6);
        loop {
            let pulse = self.with(move |s| s.pulse(id))?;
            let screen = self.screen(id, json!({}))?;
            // Shells turn on bracketed paste when they are ready to read a command.
            let quiet = Duration::from_millis(400);
            let quiet = pulse.is_some_and(|p| p.output > 0 && p.quiet > quiet);
            if screen.bracketed || quiet || Instant::now() > until {
                return Ok(screen);
            }
            self.rest();
        }
    }

    /// Wait for a command to end, for text to appear, or for the time to run out.
    fn follow(&self, watch: &Watch) -> Result<Outcome> {
        let (me, id, pid) = (self.me, watch.id, watch.pid);
        let device = pty::device(pid);
        let (mut front, mut waits, mut busy) = (None, true, false);
        let start = Instant::now();
        let mut worked = start;
        let mut read = None;
        let mut outcome = Outcome {
            end: End::Time,
            running: false,
            joined: false,
            secret: false,
            took: Duration::ZERO,
        };
        outcome.end = loop {
            let late = Instant::now() >= watch.deadline;
            let (pulse, ended) = self.with(move |s| Ok((s.pulse(id)?, s.ended(id))))?;
            let Some(pulse) = pulse else {
                // Without an end the window is only loading its terminals again.
                if ended || late {
                    break if ended { End::Gone } else { End::Time };
                }
                self.rest();
                continue;
            };
            // Asking who has the keyboard is cheap. Asking what it runs is less so.
            let group = pty::foreground(pid);
            if waits || group != front {
                front = group;
                waits = pty::program(pid).is_none();
            }
            let secret = device.as_deref().is_some_and(pty::secret);
            if secret != outcome.secret {
                outcome.secret = secret;
                self.with(move |s| s.secret(me, id, secret))?;
            }
            // The shell can also ask for a secret itself.
            outcome.running = !waits || secret;
            if outcome.running {
                (busy, worked) = (true, Instant::now());
            }
            outcome.took = start.elapsed();
            outcome.joined |= pulse.typed.is_some_and(|at| at > start);
            if let Some(until) = &watch.until
                && read != Some(pulse.output)
            {
                read = Some(pulse.output);
                let mut ask = watch.ask(1);
                ask["find"] = json!(until);
                if self.screen(id, ask)?.found {
                    break End::Found;
                }
            }
            let quiet = |ms| pulse.quiet >= Duration::from_millis(ms);
            let settled = if busy || !watch.fresh {
                worked.elapsed() >= Duration::from_millis(150) && quiet(150)
            } else {
                // The shell ran it by itself, or has not started it yet.
                outcome.took >= Duration::from_millis(600) && quiet(350)
            };
            let idle = !outcome.running && settled;
            if idle && (!watch.bracketed || self.screen(id, json!({}))?.bracketed) {
                break End::Finished;
            }
            if late {
                break End::Time;
            }
            self.rest();
        };
        Ok(outcome)
    }

    /// Say how a command went and show what it printed. `more` is what else to say about it.
    fn report(&self, watch: &Watch, outcome: &Outcome, more: &str) -> Result<String> {
        let id = watch.id;
        let screen = self.screen(id, watch.ask(LINES))?;
        let name = self.with(move |s| Ok(s.called(id)))?;
        let took = outcome.took.as_secs_f64();
        let until = watch.until.as_deref().unwrap_or_default();
        let mut said = match outcome.end {
            End::Finished if until.is_empty() => format!("Finished in {name} after {took:.0} s."),
            End::Finished => {
                format!("Finished in {name} after {took:.0} s without printing \"{until}\".")
            }
            End::Found if outcome.running => {
                format!("\"{until}\" appeared in {name} after {took:.0} s. It keeps running.")
            }
            End::Found => format!("\"{until}\" appeared in {name} after {took:.0} s."),
            End::Gone => format!("The shell {name} ended."),
            _ if outcome.secret => format!(
                "It asks for a password or another secret in {name}. Only the person can type that, and T3Rex shows them where. Call look with pane {name} and wait to hear how it goes on."
            ),
            _ => format!(
                "Still running in {name} after {took:.0} s. Call look with pane {name} and wait to hear when it finishes."
            ),
        };
        if outcome.joined {
            said += " The person typed in it too.";
        }
        said += more;
        Ok(if screen.full {
            format!("{said}\n\n{}", passage(&screen, "On screen"))
        } else if screen.text.trim().is_empty() {
            format!("{said} It printed nothing.")
        } else if screen.above > 0 {
            let above = lines(screen.above, "earlier");
            format!("{said}\n\n({above})\n{}", screen.text)
        } else {
            format!("{said}\n\n{}", screen.text)
        })
    }

    fn look(&self, ask: Look) -> Result<String> {
        let me = self.me;
        let lines = ask.lines.map(|n| n.clamp(1, 2000));
        let deadline = Instant::now() + wait(ask.wait, 0.);
        let Some(name) = ask.pane else {
            ensure!(
                ask.until.is_none(),
                "Name the pane in which the text should appear."
            );
            let news = move |s: &mut Studio<'_>| Ok(s.agents.news.contains_key(&me));
            while Instant::now() < deadline && !self.with(news)? {
                self.rest();
            }
            let view = self.with(move |s| Ok(s.view(me)))?;
            let panes = view.iter().map(|id| json!({"id":id,"lines":lines}));
            let mut seen = self.see(panes.collect())?;
            return self.with(move |s| {
                let mut text = s.survey(me, &seen)?;
                if let Some((id, mut screen)) = view.and_then(|id| seen.screens.remove_entry(&id)) {
                    shorten(&mut screen);
                    let part = passage(&screen, part(s.kind(id), lines));
                    text += &format!("\n\nPane {}. {part}", s.called(id));
                }
                Ok(text)
            });
        };
        let (id, kind) = self.with(move |s| {
            let id = s.find(me, &name)?;
            Ok((id, s.kind(id)))
        })?;
        let what = json!({"id":id,"lines":lines,"find":ask.until});
        let mut found = false;
        if kind == Kind::Agent {
            loop {
                let seen = self.see(vec![what.clone()])?;
                found = seen.screens.get(&id).is_some_and(|screen| screen.found);
                let working = seen.tiles.get(&id).is_some_and(|tile| tile.working);
                if found || (ask.until.is_none() && !working) || Instant::now() >= deadline {
                    break;
                }
                thread::sleep(Duration::from_millis(600));
            }
        } else if let Some(pid) = self.ready(id)?
            && deadline > Instant::now()
        {
            // A command of its own can still wait for the person there.
            let mut fresh = false;
            while Instant::now() < deadline && self.with(move |s| Ok(s.asks(me, id)))? {
                fresh = true;
                self.rest();
            }
            let watch = Watch {
                id,
                pid,
                mark: None,
                command: String::new(),
                until: ask.until.clone(),
                deadline,
                fresh,
                bracketed: false,
            };
            found = matches!(self.follow(&watch)?.end, End::Found);
        }
        let mut seen = self.see(vec![what])?;
        self.with(move |s| {
            let mut screen = seen.screens.remove(&id).unwrap_or_default();
            shorten(&mut screen);
            let missed = ask.until.filter(|_| !found && !screen.found);
            let missed = missed.map(|text| format!("\n\"{text}\" has not appeared."));
            Ok(format!(
                "{}{}\n\n{}",
                s.portrait(me, id, "", &seen),
                missed.unwrap_or_default(),
                passage(&screen, part(kind, lines))
            ))
        })
    }

    /// Put a command at a shell's prompt. `suggest` leaves Return to the person.
    fn enter(
        &self,
        id: Id,
        command: String,
        until: Option<String>,
        patience: Duration,
        suggest: bool,
    ) -> Result<Watch> {
        let me = self.me;
        let pid = self.ready(id)?.context(ENDED)?;
        let bracketed = self.prompt(id)?.bracketed;
        let mark = self.screen(id, json!({"mark":true,"typed":command}))?.mark;
        let (text, suggest) = (command.clone(), suggest.then(|| self.gone.clone()));
        self.with(move |s| s.enter(me, id, &text, bracketed, suggest))?;
        Ok(Watch {
            id,
            pid,
            mark,
            command,
            until: until.filter(|text| !text.is_empty()),
            deadline: Instant::now() + patience,
            fresh: true,
            bracketed,
        })
    }

    fn run(&self, ask: Run) -> Result<String> {
        let me = self.me;
        let command = line(&ask.command)?;
        let (doing, pane) = (command.clone(), ask.pane);
        let id = self.with(move |s| s.shell_for(me, pane.as_deref(), &doing))?;
        let _free = self.after(move |s| s.release(id));
        // Even an agent that does not wait should hear that a command failed to start.
        let patience = wait(ask.wait, 30.).max(Duration::from_secs(1));
        let watch = self.enter(id, command, ask.until, patience, false)?;
        let outcome = self.follow(&watch)?;
        let place = self.with(move |s| Ok(s.out_of_view(id)))?;
        self.report(&watch, &outcome, &place)
    }

    fn suggest(&self, ask: Suggest) -> Result<String> {
        let me = self.me;
        let command = line(&ask.command)?;
        let pane = ask.pane;
        let id = self.with(move |s| s.shell_to_ask(me, pane.as_deref()))?;
        let _free = self.after(move |s| s.release(id));
        let mut watch = self.enter(id, command, None, wait(ask.wait, 30.), true)?;
        let name = self.with(move |s| Ok(s.called(id)))?;
        let edited = loop {
            let late = Instant::now() >= watch.deadline;
            match self.with(move |s| s.verdict(id))? {
                Reply::Ran { edited } => break edited,
                Reply::Cleared => {
                    return Ok(format!(
                        "The person cleared the command in {name} without running it."
                    ));
                }
                Reply::Waiting if late => {
                    return Ok(format!(
                        "The command is at the person's prompt in {name}. It runs when they press Return. Carry on, or call look with wait and no pane to hear what they did."
                    ));
                }
                Reply::Waiting => self.rest(),
            }
        };
        let outcome = self.follow(&watch)?;
        let mut said = "The person ran it.";
        if edited {
            said = "The person edited the command and ran it.";
            // Show the line itself, since it is no longer the one suggested.
            watch.command.clear();
        }
        Ok(format!("{said} {}", self.report(&watch, &outcome, "")?))
    }

    fn type_keys(&self, ask: Type) -> Result<String> {
        let me = self.me;
        ensure!(
            !ask.text.is_empty() || !ask.keys.is_empty(),
            "Give text, keys or both."
        );
        ensure!(ask.keys.len() <= 60, "Press at most 60 keys at once.");
        ensure!(
            ask.text.len() <= 20_000,
            "That text is too long. Write it to a file."
        );
        let text = ask.text.replace("\r\n", "\n");
        ensure!(
            !text.chars().any(|c| unseen(c) && !matches!(c, '\n' | '\t')),
            "The text contains control or invisible characters. Use keys for those."
        );
        // Find mistakes before anything is typed.
        for name in &ask.keys {
            key(name, false)?;
        }
        let name = ask.pane;
        let (id, access) = self.with(move |s| {
            let id = s.find(me, &name)?;
            ensure!(id != me, "You run in {name} yourself.");
            ensure!(
                s.kind(id) == Kind::Shell,
                "{name} is a conversation. Only the person writes there."
            );
            Ok((id, s.book.panes[&id].agents))
        })?;
        if access != Access::Run {
            self.consent(id)?;
        }
        self.with(move |s| s.claim(me, id, "typing"))?;
        let _free = self.after(move |s| s.release(id));
        let pid = self.ready(id)?.context(ENDED)?;
        ensure!(
            !pty::device(pid).as_deref().is_some_and(pty::secret),
            "The program asks for a password or another secret. Leave that to the person."
        );
        let screen = self.screen(id, json!({}))?;
        let mut presses = vec![];
        if !text.is_empty() {
            presses.push(if screen.bracketed && text.contains('\n') {
                format!("\x1b[200~{text}\x1b[201~")
            } else {
                text.replace('\n', "\r")
            });
        }
        for name in &ask.keys {
            presses.push(key(name, screen.app_keys)?);
        }
        for press in presses {
            // Programs take keys that arrive all at once for a paste.
            self.with(move |s| s.press(id, press))?;
            thread::sleep(Duration::from_millis(35));
        }
        let start = Instant::now();
        loop {
            self.rest();
            let pulse = self.with(move |s| s.pulse(id))?.context(ENDED)?;
            let quiet = pulse.quiet.min(start.elapsed()) >= Duration::from_millis(250);
            if quiet || start.elapsed() >= Duration::from_secs(3) {
                break;
            }
        }
        let mut seen = self.see(vec![json!({"id":id})])?;
        self.with(move |s| {
            let screen = seen.screens.remove(&id).unwrap_or_default();
            Ok(format!(
                "{}\n\n{}",
                s.portrait(me, id, "", &seen),
                passage(&screen, "On screen")
            ))
        })
    }

    /// Ask the person to let agents use one of their shells.
    fn consent(&self, id: Id) -> Result<()> {
        let (me, gone) = (self.me, self.gone.clone());
        let note = self.with(move |s| {
            s.withdraw(|_, note| note.consent && note.agent == me)?;
            s.leave(Note {
                agent: me,
                pane: id,
                text: format!("{} wants to type in this shell.", s.agent(me)),
                find: None,
                choices: vec!["Let agents use this shell".into(), "Not now".into()],
                consent: true,
                answer: None,
                gone,
            })
        })?;
        let _gone = self.after(move |s| s.withdraw(|id, _| id == note));
        let answer = self.answer(note, Duration::from_secs_f64(PATIENCE - 10.))?;
        self.with(move |s| {
            let name = s.called(id);
            ensure!(
                answer == Some(Some(0)),
                "The person has not let agents type in {name}. Use a shell of your own, or suggest a command."
            );
            let mut next = s.book.clone();
            let access = Access::Run;
            next.edit(Edit::Agents { id, access }, s.bounds)?;
            s.save(next)?;
            s.changed(false)
        })
    }

    /// Wait for the person's answer to a note.
    fn answer(&self, note: Id, patience: Duration) -> Result<Option<Option<usize>>> {
        let until = Instant::now() + patience;
        loop {
            let answer = self.with(move |s| Ok(s.reply(note)))?;
            if answer.is_some() || Instant::now() >= until {
                return Ok(answer);
            }
            self.rest();
        }
    }

    fn point(&self, ask: Point) -> Result<String> {
        let me = self.me;
        let text = ask.note.trim().to_owned();
        let find = ask.text.filter(|text| !text.trim().is_empty());
        let choices = ask.choices;
        if text.is_empty() && find.is_none() && choices.is_empty() {
            self.with(move |s| s.withdraw(|_, note| !note.consent && note.agent == me))?;
            return Ok("Your note is gone.".into());
        }
        ensure!(
            text.chars().count() <= 600,
            "Keep the note under 600 characters. The rest belongs in your reply."
        );
        ensure!(
            choices.is_empty() || (2..=6).contains(&choices.len()),
            "Give 2 to 6 choices, or none."
        );
        ensure!(
            choices
                .iter()
                .all(|choice| !choice.trim().is_empty() && choice.chars().count() <= 80),
            "Keep each choice under 80 characters."
        );
        ensure!(
            choices.is_empty() || !text.is_empty(),
            "Put the question in the note."
        );
        let name = ask.pane.context("Name the pane to point at.")?;
        let (id, kind) = self.with(move |s| {
            let id = s.find(me, &name)?;
            Ok((id, s.kind(id)))
        })?;
        if let Some(quote) = &find {
            ensure!(
                kind == Kind::Shell,
                "Only text in a shell can be highlighted. Leave text out to put the note on the conversation."
            );
            self.ready(id)?;
            ensure!(
                self.screen(id, json!({"find":quote}))?.found,
                "That text is not in the pane. Copy it from what look shows, within one line."
            );
        }
        let (options, gone) = (choices.clone(), self.gone.clone());
        let note = self.with(move |s| {
            s.leave(Note {
                agent: me,
                pane: id,
                text,
                find,
                choices: options,
                consent: false,
                answer: None,
                gone,
            })
        })?;
        if choices.is_empty() {
            let place = self.with(move |s| Ok(s.out_of_view(id)))?;
            return Ok(format!("It stays there until the person closes it.{place}"));
        }
        let answer = self.answer(note, Duration::from_secs_f64(PATIENCE - 5.))?;
        Ok(match answer {
            Some(Some(choice)) => format!("The person chose \"{}\".", choices[choice]),
            Some(None) => "The person closed the question without an answer.".into(),
            None => "The person has not answered yet. The question stays there, and your next call brings the answer. To wait for it, call look with wait and no pane.".into(),
        })
    }

    /// The layout as it is now.
    fn outline(&self) -> Result<String> {
        let me = self.me;
        let seen = self.see(vec![])?;
        self.with(move |s| s.outline(me, &seen))
    }

    fn open(&self, ask: Open) -> Result<String> {
        let me = self.me;
        let (id, kind, name) = self.with(move |s| {
            let id = s.open(me, &ask)?;
            Ok((id, s.kind(id), s.called(id)))
        })?;
        if kind == Kind::Shell {
            self.ready(id)?.context(ENDED)?;
        }
        Ok(format!("Opened {name}.\n\n{}", self.outline()?))
    }

    fn arrange(&self, ask: Arrange) -> Result<String> {
        let me = self.me;
        let seen = self.see(vec![])?;
        let typing = seen.focused && seen.idle < 3.;
        self.with(move |s| s.arrange(me, &ask, typing))?;
        self.outline()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_suggested_line_is_what_it_looks_like() {
        assert_eq!(line("  cargo test  ").unwrap(), "cargo test");
        assert!(line("printf 'λ 🦖'").is_ok());
        for hidden in [
            "",
            "  ",
            "ls\nrm -rf x",
            "ls\rrm",
            "ls \x1b[A",
            "echo \u{202e}txt",
            "a\u{200b}b",
        ] {
            assert!(line(hidden).is_err(), "{hidden:?}");
        }
    }

    #[test]
    fn keys_have_the_names_that_tmux_gives_them() {
        for (name, plain, app) in [
            ("Enter", "\r", "\r"),
            ("Up", "\x1b[A", "\x1bOA"),
            ("C-c", "\x03", "\x03"),
            ("C-[", "\x1b", "\x1b"),
            ("M-b", "\x1bb", "\x1bb"),
            ("M-Left", "\x1b\x1b[D", "\x1b\x1bOD"),
            ("BTab", "\x1b[Z", "\x1b[Z"),
            ("G", "G", "G"),
            ("é", "é", "é"),
        ] {
            assert_eq!(key(name, false).unwrap(), plain, "{name}");
            assert_eq!(key(name, true).unwrap(), app, "{name}");
        }
        for unknown in ["", "C-", "C-é", "Hyper", "C-cc", "\x07"] {
            assert!(key(unknown, false).is_err(), "{unknown:?}");
        }
    }

    #[test]
    fn a_long_text_keeps_its_end() {
        let mut long = Screen {
            text: "0123456789 é\n".repeat(9000),
            ..Screen::default()
        };
        shorten(&mut long);
        assert!(long.text.len() <= TEXT && long.text.starts_with("0123"));
        assert_eq!(long.above + long.text.lines().count(), 9000);
    }
}
